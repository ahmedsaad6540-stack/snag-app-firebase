import "dotenv/config"
import cron from "node-cron"
import pino from "pino"
import { initFirebase, FieldValue } from "./firebase.js"
import { WhatsAppClient } from "./whatsapp.js"
import { DEFAULT_SHIFTS, DEFAULT_TIMEZONE, getShiftForDate, shiftToArabic } from "./shifts.js"
import { analyzeMessage, generateExecutiveSummary } from "./aiAnalyzer.js"
import {
  buildGroupReminderMessage,
  buildSingleTaskReminderMessage,
  buildExecutiveReportMessage,
} from "./reminders.js"

const logger = pino({ level: process.env.LOG_LEVEL || "info" })
const { db } = initFirebase()

const COL_STATUS = "wa_bot_status"
const COL_CONFIG = "wa_config"
const COL_GROUPS = "wa_groups"
const COL_TASKS = "wa_tasks"
const COL_MESSAGES = "wa_messages"
const COL_REPORTS = "wa_shift_reports"
const COL_REMINDERS = "wa_reminders"
const COL_COMMANDS = "wa_commands"

const DEFAULT_SETTINGS = {
  mode: "pilot", // "pilot" | "production"
  pilotMaxGroups: Number(process.env.PILOT_MAX_GROUPS || 2),
  productionMaxGroups: 15,
  timezone: DEFAULT_TIMEZONE,
  shifts: DEFAULT_SHIFTS,
  autoRemindersEnabled: true,
  reminderCooldownHours: 3,
  maxTasksPerReminder: 12,
  autoSendReportsToManagementGroup: false,
  managementGroupId: "",
  staffDirectory: [], // [{ phone, name, role, dept }]
}

let settings = { ...DEFAULT_SETTINGS }
let groupsMap = new Map() // groupId -> group config doc
let cronJobs = []

function resolveStaffName(phone, fallbackName = "") {
  const clean = String(phone || "").replace(/\D/g, "")
  if (clean) {
    const match = (settings.staffDirectory || []).find(
      (s) => String(s.phone || "").replace(/\D/g, "") === clean ||
        (s.phone && clean.endsWith(String(s.phone).replace(/\D/g, "").slice(-10)))
    )
    if (match?.name) return match.name
  }
  return fallbackName || (clean ? `+${clean}` : "غير معروف")
}

function getActiveMonitoredGroups() {
  const maxAllowed =
    settings.mode === "production"
      ? Number(settings.productionMaxGroups || 15)
      : Number(settings.pilotMaxGroups || 2)
  const monitored = []
  for (const g of groupsMap.values()) {
    if (g.monitored) monitored.push(g)
  }
  return monitored.slice(0, maxAllowed)
}

function isGroupMonitored(groupId) {
  return getActiveMonitoredGroups().some((g) => g.groupId === groupId)
}

async function updateBotStatus(patch) {
  await db.collection(COL_STATUS).doc("main").set(
    {
      ...patch,
      heartbeatAt: Date.now(),
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  )
}

async function markOverdueTasks(todayDateStr) {
  const snap = await db.collection(COL_TASKS).where("status", "in", ["open", "in_progress"]).get()
  const batch = db.batch()
  let count = 0
  for (const d of snap.docs) {
    const t = d.data()
    if (t.reportDate && t.reportDate < todayDateStr && t.status !== "overdue") {
      batch.update(d.ref, {
        status: "overdue",
        updatedAt: FieldValue.serverTimestamp(),
      })
      count++
    }
  }
  if (count > 0) await batch.commit()
  return count
}

async function handleIncomingGroupMessage(details) {
  const groupCfg = groupsMap.get(details.groupId)
  if (!groupCfg) {
    // Register newly seen group passively in wa_groups (monitored = false until enabled in app!)
    await db.collection(COL_GROUPS).doc(details.groupId).set(
      {
        groupId: details.groupId,
        name: details.groupId,
        monitored: false,
        autoRemind: false,
        dept: "operations",
        lastSeenAt: Date.now(),
      },
      { merge: true }
    )
    return
  }

  if (!isGroupMonitored(details.groupId)) return

  const shiftInfo = getShiftForDate(new Date(details.timestampMs), settings.shifts, settings.timezone)

  // On-demand group command: !تقرير / !ملخص / !summary -> Reply with Executive Summary
  const cmdText = String(details.text || "").trim().toLowerCase()
  if (cmdText === "!تقرير" || cmdText === "!ملخص" || cmdText === "!summary") {
    logger.info({ group: groupCfg.name, by: details.senderPhone }, "On-demand group summary requested")
    const report = await runShiftAnalysisAndReport({
      reportType: "daily_summary",
      targetDate: shiftInfo.reportDate,
      sendToGroup: false,
    })
    if (waClient.connected) {
      const reportText = buildExecutiveReportMessage(report)
      await waClient.sendGroupMessage(details.groupId, reportText)
    }
    return
  }

  const senderName = resolveStaffName(details.senderPhone, details.pushName)
  const mentionedNames = details.mentionedPhones.map((p) => resolveStaffName(p, `@${p}`))

  // Fetch open tasks for this group to link replies / closures accurately
  const openSnap = await db
    .collection(COL_TASKS)
    .where("groupId", "==", details.groupId)
    .where("status", "in", ["open", "in_progress", "overdue"])
    .get()
  const openTasks = openSnap.docs.map((d) => ({ id: d.id, ...d.data() }))

  const quotedMatchedTask = details.quotedId
    ? openTasks.find((t) => t.messageId === details.quotedId)
    : null

  const analysis = await analyzeMessage({
    text: details.text,
    quotedText: details.quotedText,
    groupName: groupCfg.name,
    groupDept: groupCfg.dept || "operations",
    senderName,
    mentionedNames,
    openTasksContext: openTasks,
    mediaBuffer: details.mediaBuffer || null,
    mediaMimeType: details.mediaMimeType || null,
    mediaType: details.mediaType,
  })

  let linkedTaskId = null

  if (analysis.action === "create_task") {
    const isMentionTask = details.mentionedPhones.length > 0
    const primaryAssigneePhone = isMentionTask ? details.mentionedPhones[0] : details.senderPhone
    const primaryAssigneeName = isMentionTask ? mentionedNames[0] : senderName

    const taskRef = await db.collection(COL_TASKS).add({
      title: analysis.title || details.text.slice(0, 90) || "بلاغ جديد",
      description: analysis.description || details.text || "",
      dept: analysis.dept || groupCfg.dept || "operations",
      category: analysis.category || "عام",
      location: analysis.location || "",
      priority: analysis.priority || "normal",
      status: "open",
      shift: shiftInfo.shift,
      reportDate: shiftInfo.reportDate,
      groupId: details.groupId,
      groupName: groupCfg.name || details.groupId,
      messageId: details.messageId,
      quotedMessageId: details.quotedId || null,
      senderPhone: details.senderPhone,
      senderName,
      assigneePhone: primaryAssigneePhone,
      assigneeName: primaryAssigneeName,
      isMentionTask,
      mentionedByName: isMentionTask ? senderName : "",
      mentionedPhones: details.mentionedPhones,
      mentionedNames,
      mediaType: details.mediaType,
      aiEngine: analysis.engine || "rules",
      reminderCount: 0,
      lastRemindedAt: null,
      createdAtMs: details.timestampMs,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      history: [
        {
          at: details.timestampMs,
          by: senderName,
          action: "created",
          note: isMentionTask
            ? `تم إنشاء تكليف بمنشن إلى ${mentionedNames.join("، ")}`
            : "تم رصد البلاغ تلقائياً من الجروب",
        },
      ],
    })
    linkedTaskId = taskRef.id
    logger.info({ taskId: taskRef.id, group: groupCfg.name, isMentionTask }, "Created WhatsApp task")
  } else if (analysis.action === "close_task" || analysis.action === "update_task") {
    const target =
      quotedMatchedTask ||
      openTasks.find((t) => t.id === analysis.matchedTaskId) ||
      (analysis.action === "close_task" && details.senderPhone
        ? openTasks.find((t) => t.assigneePhone === details.senderPhone)
        : null) ||
      openTasks.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0))[0]

    if (target) {
      const nextStatus = analysis.action === "close_task" ? "done" : "in_progress"
      const historyEntry = {
        at: details.timestampMs,
        by: senderName,
        action: nextStatus === "done" ? "closed" : "in_progress",
        note: details.text.slice(0, 140) || (nextStatus === "done" ? "تم الإغلاق من الجروب" : "جاري التنفيذ"),
      }
      await db.collection(COL_TASKS).doc(target.id).update({
        status: nextStatus,
        ...(nextStatus === "done" ? { completedAtMs: details.timestampMs, completedAt: FieldValue.serverTimestamp(), completedByName: senderName } : {}),
        updatedAt: FieldValue.serverTimestamp(),
        history: FieldValue.arrayUnion(historyEntry),
      })
      linkedTaskId = target.id
      logger.info({ taskId: target.id, nextStatus, by: senderName }, "Updated WhatsApp task status")
    }
  }

  // Audit feed message
  await db.collection(COL_MESSAGES).add({
    groupId: details.groupId,
    groupName: groupCfg.name || details.groupId,
    messageId: details.messageId,
    quotedMessageId: details.quotedId || null,
    senderPhone: details.senderPhone,
    senderName,
    mentionedPhones: details.mentionedPhones,
    mentionedNames,
    text: details.text,
    mediaType: details.mediaType,
    classification: analysis.action,
    aiEngine: analysis.engine || "rules",
    linkedTaskId,
    shift: shiftInfo.shift,
    reportDate: shiftInfo.reportDate,
    timestampMs: details.timestampMs,
    createdAt: FieldValue.serverTimestamp(),
  })
}

async function runShiftAnalysisAndReport({ reportType = "daily_summary", targetDate = null, sendToGroup = false }) {
  const nowShift = getShiftForDate(new Date(), settings.shifts, settings.timezone)
  const reportDate = targetDate || nowShift.reportDate

  await markOverdueTasks(nowShift.reportDate)

  const snap = await db.collection(COL_TASKS).get()
  const allTasks = snap.docs.map((d) => ({ id: d.id, ...d.data() }))

  const scoped = allTasks.filter((t) => {
    if (reportType === "daily_summary") {
      return t.reportDate === reportDate || t.status !== "done"
    }
    return t.reportDate === reportDate && t.shift === reportType
  })

  const stats = {
    total: scoped.length,
    maintenanceCount: scoped.filter((t) => t.dept === "maintenance").length,
    open: scoped.filter((t) => t.status === "open").length,
    inProgress: scoped.filter((t) => t.status === "in_progress").length,
    done: scoped.filter((t) => t.status === "done").length,
    overdue: scoped.filter((t) => t.status === "overdue").length,
    mentionTotal: scoped.filter((t) => t.isMentionTask).length,
    mentionOpen: scoped.filter((t) => t.isMentionTask && t.status !== "done").length,
    byDept: {},
    byCategory: {},
    byShift: { morning: 0, evening: 0, night: 0 },
    byAssignee: {},
  }

  for (const t of scoped) {
    const d = t.dept || "operations"
    if (!stats.byDept[d]) stats.byDept[d] = { total: 0, open: 0, inProgress: 0, done: 0, overdue: 0 }
    stats.byDept[d].total++
    if (t.status === "done") stats.byDept[d].done++
    else if (t.status === "in_progress") stats.byDept[d].inProgress++
    else if (t.status === "overdue") stats.byDept[d].overdue++
    else stats.byDept[d].open++

    const cat = t.category || "عام"
    stats.byCategory[cat] = (stats.byCategory[cat] || 0) + 1

    if (stats.byShift[t.shift] !== undefined) stats.byShift[t.shift]++

    const empKey = t.assigneeName || t.assigneePhone || "غير محدد"
    if (!stats.byAssignee[empKey]) stats.byAssignee[empKey] = { name: empKey, done: 0, open: 0, inProgress: 0, overdue: 0 }
    if (t.status === "done") stats.byAssignee[empKey].done++
    else if (t.status === "in_progress") stats.byAssignee[empKey].inProgress++
    else if (t.status === "overdue") stats.byAssignee[empKey].overdue++
    else stats.byAssignee[empKey].open++
  }

  const openSample = scoped.filter((t) => t.status !== "done")
  const doneSample = scoped.filter((t) => t.status === "done")

  const aiSummary = await generateExecutiveSummary({
    reportDate,
    shiftLabel: shiftToArabic(reportType),
    stats,
    openSample,
    doneSample,
  })

  const reportDoc = {
    reportDate,
    shift: reportType,
    shiftLabelAr: shiftToArabic(reportType),
    stats,
    executiveSummary: aiSummary.executiveSummary,
    openOperationalHighlights: aiSummary.openOperationalHighlights,
    recommendations: aiSummary.recommendations,
    aiEngine: aiSummary.engine,
    sentToGroup: false,
    createdAtMs: Date.now(),
    createdAt: FieldValue.serverTimestamp(),
  }

  const ref = await db.collection(COL_REPORTS).add(reportDoc)

  if (sendToGroup && waClient.connected) {
    const mgmtGroup = settings.managementGroupId
    const targets = mgmtGroup
      ? [mgmtGroup]
      : getActiveMonitoredGroups().filter((g) => g.autoRemind !== false).map((g) => g.groupId)

    const reportText = buildExecutiveReportMessage({ ...reportDoc, id: ref.id })
    for (const gid of targets) {
      try {
        await waClient.sendGroupMessage(gid, reportText)
        await db.collection(COL_REMINDERS).add({
          type: "executive_report",
          groupId: gid,
          groupName: groupsMap.get(gid)?.name || gid,
          message: reportText,
          reportId: ref.id,
          status: "sent",
          sentAtMs: Date.now(),
          createdAt: FieldValue.serverTimestamp(),
        })
      } catch (err) {
        logger.error({ err: err.message, gid }, "Failed sending executive report")
      }
    }
    await ref.update({ sentToGroup: targets.length > 0 })
  }

  return { id: ref.id, ...reportDoc }
}

async function runAutoReminders({ force = false, onlyGroupId = null } = {}) {
  if (!waClient.connected) {
    logger.warn("Skipping reminders — WhatsApp not connected")
    return { sentCount: 0 }
  }
  if (!force && !settings.autoRemindersEnabled) {
    return { sentCount: 0 }
  }

  const activeGroups = getActiveMonitoredGroups().filter((g) => {
    if (onlyGroupId) return g.groupId === onlyGroupId
    return g.autoRemind !== false
  })

  const cooldownMs = Number(settings.reminderCooldownHours || 3) * 60 * 60 * 1000
  let sentCount = 0

  for (const g of activeGroups) {
    const snap = await db
      .collection(COL_TASKS)
      .where("groupId", "==", g.groupId)
      .where("status", "in", ["open", "in_progress", "overdue"])
      .get()

    const pending = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((t) => {
        if (force) return true
        if (!t.lastRemindedAtMs) return true
        return Date.now() - t.lastRemindedAtMs >= cooldownMs
      })

    if (!pending.length) continue

    const payload = buildGroupReminderMessage({
      groupName: g.name,
      tasks: pending,
      maxItems: Number(settings.maxTasksPerReminder || 12),
    })
    if (!payload) continue

    try {
      await waClient.sendGroupMessage(g.groupId, payload.text, payload.mentions)
      sentCount++

      const batch = db.batch()
      for (const tid of payload.taskIds) {
        batch.update(db.collection(COL_TASKS).doc(tid), {
          lastRemindedAtMs: Date.now(),
          lastRemindedAt: FieldValue.serverTimestamp(),
          reminderCount: FieldValue.increment(1),
        })
      }
      await batch.commit()

      await db.collection(COL_REMINDERS).add({
        type: force ? "manual_group" : "auto_group",
        groupId: g.groupId,
        groupName: g.name || g.groupId,
        message: payload.text,
        taskIds: payload.taskIds,
        status: "sent",
        sentAtMs: Date.now(),
        createdAt: FieldValue.serverTimestamp(),
      })
      logger.info({ group: g.name, tasks: payload.taskIds.length }, "Sent group reminder")
    } catch (err) {
      await db.collection(COL_REMINDERS).add({
        type: force ? "manual_group" : "auto_group",
        groupId: g.groupId,
        groupName: g.name || g.groupId,
        message: payload.text,
        taskIds: payload.taskIds,
        status: "failed",
        error: err.message,
        sentAtMs: Date.now(),
        createdAt: FieldValue.serverTimestamp(),
      })
      logger.error({ err: err.message, group: g.name }, "Failed sending group reminder")
    }
  }

  return { sentCount }
}

function scheduleCrons() {
  for (const job of cronJobs) job.stop()
  cronJobs = []

  const tz = settings.timezone || DEFAULT_TIMEZONE
  const shifts = settings.shifts || DEFAULT_SHIFTS
  const toCron = (hm, fallbackH) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(hm || ""))
    const h = m ? Number(m[1]) : fallbackH
    const min = m ? Number(m[2]) : 0
    return `${min} ${h} * * *`
  }

  // After Morning shift ends: shift summary + auto reminder
  cronJobs.push(
    cron.schedule(
      toCron(shifts.morning?.end, 15),
      async () => {
        logger.info("Running post-morning shift analysis & reminders")
        await runShiftAnalysisAndReport({ reportType: "morning", sendToGroup: false })
        if (settings.autoRemindersEnabled) await runAutoReminders({ force: false })
      },
      { timezone: tz }
    )
  )

  // After Evening shift ends: shift summary + auto reminder
  cronJobs.push(
    cron.schedule(
      toCron(shifts.evening?.end, 23),
      async () => {
        logger.info("Running post-evening shift analysis & reminders")
        await runShiftAnalysisAndReport({ reportType: "evening", sendToGroup: false })
        if (settings.autoRemindersEnabled) await runAutoReminders({ force: false })
      },
      { timezone: tz }
    )
  )

  // After Night (3rd) shift ends: full end-of-3-shifts Executive Summary + auto group reminders
  cronJobs.push(
    cron.schedule(
      toCron(shifts.night?.end, 7),
      async () => {
        logger.info("Running end-of-3-shifts daily Executive Summary & reminders")
        await runShiftAnalysisAndReport({
          reportType: "daily_summary",
          sendToGroup: Boolean(settings.autoSendReportsToManagementGroup),
        })
        if (settings.autoRemindersEnabled) await runAutoReminders({ force: false })
      },
      { timezone: tz }
    )
  )

  logger.info({ tz, shifts }, "Scheduled 3-shift cron jobs")
}

const waClient = new WhatsAppClient({
  logger,
  onStatus: updateBotStatus,
  onGroupsDiscovered: async (list) => {
    const batch = db.batch()
    for (const g of list) {
      const ref = db.collection(COL_GROUPS).doc(g.groupId)
      batch.set(
        ref,
        {
          groupId: g.groupId,
          name: g.name,
          participantCount: g.participantCount,
          lastSeenAt: Date.now(),
        },
        { merge: true }
      )
    }
    await batch.commit()
    logger.info({ count: list.length }, "Synced WhatsApp groups to Firestore")
  },
  onGroupMessage: handleIncomingGroupMessage,
})

function subscribeConfigAndCommands() {
  // Watch settings
  db.collection(COL_CONFIG).doc("settings").onSnapshot((snap) => {
    if (snap.exists) {
      settings = { ...DEFAULT_SETTINGS, ...snap.data() }
    } else {
      db.collection(COL_CONFIG).doc("settings").set(DEFAULT_SETTINGS, { merge: true }).catch(() => {})
    }
    scheduleCrons()
  })

  // Watch groups
  db.collection(COL_GROUPS).onSnapshot((snap) => {
    const next = new Map()
    for (const d of snap.docs) {
      next.set(d.id, { groupId: d.id, ...d.data() })
    }
    groupsMap = next
  })

  // Watch dashboard commands
  db.collection(COL_COMMANDS)
    .where("status", "==", "pending")
    .onSnapshot(async (snap) => {
      for (const change of snap.docChanges()) {
        if (change.type !== "added") continue
        const docRef = change.doc.ref
        const cmd = change.doc.data()
        await docRef.update({ status: "processing", startedAtMs: Date.now() })
        try {
          if (cmd.type === "refresh_groups") {
            const list = await waClient.refreshGroups()
            await docRef.update({ status: "done", result: { count: list.length } })
          } else if (cmd.type === "run_report") {
            const report = await runShiftAnalysisAndReport({
              reportType: cmd.shift || "daily_summary",
              targetDate: cmd.reportDate || null,
              sendToGroup: Boolean(cmd.sendToGroup),
            })
            await docRef.update({ status: "done", result: { reportId: report.id } })
          } else if (cmd.type === "send_reminders_now") {
            const res = await runAutoReminders({ force: true, onlyGroupId: cmd.groupId || null })
            await docRef.update({ status: "done", result: res })
          } else if (cmd.type === "remind_task" && cmd.taskId) {
            const taskSnap = await db.collection(COL_TASKS).doc(cmd.taskId).get()
            if (!taskSnap.exists) throw new Error("Task not found")
            const task = { id: taskSnap.id, ...taskSnap.data() }
            const msgPayload = buildSingleTaskReminderMessage(task)
            await waClient.sendGroupMessage(task.groupId, msgPayload.text, msgPayload.mentions)
            await taskSnap.ref.update({
              lastRemindedAtMs: Date.now(),
              lastRemindedAt: FieldValue.serverTimestamp(),
              reminderCount: FieldValue.increment(1),
            })
            await db.collection(COL_REMINDERS).add({
              type: "single_task",
              groupId: task.groupId,
              groupName: task.groupName || task.groupId,
              message: msgPayload.text,
              taskIds: [task.id],
              status: "sent",
              sentAtMs: Date.now(),
              createdAt: FieldValue.serverTimestamp(),
            })
            await docRef.update({ status: "done", result: { taskId: task.id } })
          } else if (cmd.type === "relink_qr") {
            await docRef.update({ status: "done" })
            await waClient.resetAuthAndRelink()
          } else {
            await docRef.update({ status: "error", error: `Unknown command: ${cmd.type}` })
          }
        } catch (err) {
          logger.error({ err: err.message, cmd }, "Command failed")
          await docRef.update({ status: "error", error: err.message })
        }
      }
    })

  // Periodic heartbeat every 60s
  setInterval(() => {
    updateBotStatus({
      connected: waClient.connected,
      monitoredGroupsCount: getActiveMonitoredGroups().length,
      mode: settings.mode,
      aiMode: process.env.OPENAI_API_KEY ? "openai" : process.env.GEMINI_API_KEY ? "gemini" : "rules",
    }).catch(() => {})
  }, 60000)
}

async function main() {
  logger.info("Starting snag-whatsapp-ops-bot...")
  subscribeConfigAndCommands()
  await waClient.start()
}

main().catch((err) => {
  logger.fatal({ err }, "Bot failed to start")
  process.exit(1)
})
