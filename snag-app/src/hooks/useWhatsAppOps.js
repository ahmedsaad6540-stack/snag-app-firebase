import { useEffect, useMemo, useState, useCallback } from "react"
import {
  collection,
  doc,
  onSnapshot,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  query,
  orderBy,
  limit,
  serverTimestamp,
  arrayUnion,
} from "firebase/firestore"
import { db } from "../lib/firebase.js"

export const WA_DEPARTMENTS = [
  { id: "maintenance",  icon: "🔧", labelAr: "الصيانة",      labelEn: "Maintenance",  color: "#f59e0b" },
  { id: "operations",   icon: "⚙️", labelAr: "التشغيل",      labelEn: "Operations",   color: "#38bdf8" },
  { id: "security",     icon: "🛡️", labelAr: "الأمن",        labelEn: "Security",     color: "#8b5cf6" },
  { id: "housekeeping", icon: "🧹", labelAr: "النظافة",      labelEn: "Housekeeping", color: "#10b981" },
  { id: "safety",       icon: "🦺", labelAr: "السيفتي",      labelEn: "Safety",       color: "#ef4444" },
  { id: "landscape",    icon: "🌿", labelAr: "اللاندسكيب",   labelEn: "Landscape",    color: "#22c55e" },
  { id: "other",        icon: "📌", labelAr: "أخرى",         labelEn: "Other",        color: "#64748b" },
]

export const WA_SHIFTS_DEFAULT = {
  morning: { labelAr: "صباحي", labelEn: "Morning", start: "07:00", end: "15:00" },
  evening: { labelAr: "مسائي", labelEn: "Evening", start: "15:00", end: "23:00" },
  night:   { labelAr: "ليلي",  labelEn: "Night",   start: "23:00", end: "07:00" },
}

export const WA_DEFAULT_SETTINGS = {
  mode: "pilot", // "pilot" | "production"
  pilotMaxGroups: 2,
  productionMaxGroups: 15,
  timezone: "Africa/Cairo",
  shifts: WA_SHIFTS_DEFAULT,
  autoRemindersEnabled: true,
  reminderCooldownHours: 3,
  maxTasksPerReminder: 12,
  autoSendReportsToManagementGroup: false,
  managementGroupId: "",
  staffDirectory: [],
}

export function getDeptMeta(deptId) {
  return WA_DEPARTMENTS.find(d => d.id === deptId) || WA_DEPARTMENTS[WA_DEPARTMENTS.length - 1]
}

export function getShiftMeta(shiftId) {
  if (shiftId === "morning") return { id: "morning", icon: "🌅", labelAr: "صباحي", labelEn: "Morning", color: "#f59e0b" }
  if (shiftId === "evening") return { id: "evening", icon: "🌆", labelAr: "مسائي", labelEn: "Evening", color: "#a855f7" }
  if (shiftId === "night")   return { id: "night",   icon: "🌙", labelAr: "ليلي",  labelEn: "Night",   color: "#38bdf8" }
  if (shiftId === "daily_summary") return { id: "daily_summary", icon: "📊", labelAr: "ملخص الـ 3 شيفتات", labelEn: "3-Shift Daily Summary", color: "#10b981" }
  return { id: shiftId || "unknown", icon: "⏱️", labelAr: "غير محدد", labelEn: "N/A", color: "#64748b" }
}

export function getCurrentShiftInfo(shiftsConfig = WA_SHIFTS_DEFAULT) {
  const now = new Date()
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
  const map = {}
  for (const p of fmt.formatToParts(now)) {
    if (p.type !== "literal") map[p.type] = p.value
  }
  const h = Number(map.hour === "24" ? 0 : map.hour)
  const m = Number(map.minute)
  const totalMin = h * 60 + m
  const dateStr = `${map.year}-${map.month}-${map.day}`

  const toMin = (hm, fb) => {
    const match = /^(\d{1,2}):(\d{2})$/.exec(String(hm || ""))
    return match ? Number(match[1]) * 60 + Number(match[2]) : fb
  }
  const inRange = (val, start, end) => (start < end ? val >= start && val < end : val >= start || val < end)

  for (const key of ["morning", "evening", "night"]) {
    const cfg = shiftsConfig?.[key] || WA_SHIFTS_DEFAULT[key]
    const s = toMin(cfg.start, 0)
    const e = toMin(cfg.end, 0)
    if (inRange(totalMin, s, e)) {
      let reportDate = dateStr
      if (key === "night" && s > e && totalMin < e) {
        const prev = new Date(now.getTime() - 86400000)
        const pm = {}
        for (const p of fmt.formatToParts(prev)) {
          if (p.type !== "literal") pm[p.type] = p.value
        }
        reportDate = `${pm.year}-${pm.month}-${pm.day}`
      }
      return { shift: key, reportDate, meta: getShiftMeta(key) }
    }
  }
  return { shift: "morning", reportDate: dateStr, meta: getShiftMeta("morning") }
}

function classifyChatLine(text, defaultDept = "operations") {
  const raw = String(text || "").trim()
  const lower = raw.toLowerCase()
  const closeRe = /(^|[\s,،.!])(تم|خلص|خلصت|خلصنا|اتقفل|اتصلح|اتنفذ|انتهى|منجز|تم التنفيذ|تم الاصلاح|تم الإصلاح|done|closed|fixed|solved|completed)([\s,،.!]|$)/i
  const progRe = /(جاري|شغال|شغالين|في الطريق|تحت التنفيذ|مستني|قطعة غيار|بانتظار|working|in[\s-]?progress|pending)/i
  const issueRe = /(عطل|مكسور|تسريب|مشكلة|ملاحظة|بلاغ|أوردر|اوردر|تغيير|صيانة|تنظيف|نضافة|نظافة|انقطاع|فاصل|طفاية|خطر|سيفتي|كاميرا|بوابة|حمام|تكييف|لمبة|كشاف|موتور|مضخة|أسانسير|مصعد|قفل|مطلوب|لازم|يرجى|فحص|إصلاح|اصلاح|حريق|دخان|زبالة|issue|fault|leak|broken|repair|urgent|wo\b)/i
  const urgentRe = /(عاجل|طارئ|خطر|حريق|دخان|ماس كهربائي|توقف تام|غرق|فورا|فوراً|urgent|emergency|critical)/i

  const mentions = [...raw.matchAll(/@([^\s@,،.:;!?]{2,25})/g)].map(m => m[1])
  let dept = defaultDept
  let category = "عام"

  if (/(كهربا|لمبة|كشاف|فيشة|بريزة|لوحة|قاطع|اضاءة|إضاءة)/.test(lower)) { dept = "maintenance"; category = "كهرباء" }
  else if (/(سباك|تسريب|مياه|ميه|صرف|حوض|حنفية|محبس|سيفون|ماسورة|مضخة)/.test(lower)) { dept = "maintenance"; category = "سباكة" }
  else if (/(تكييف|تبريد|تشيلر|فريون|دكت|مروحة|hvac|ac\b)/.test(lower)) { dept = "maintenance"; category = "تكييف" }
  else if (/(اسانسير|أسانسير|مصعد|موتور|ميكانيك|مولد)/.test(lower)) { dept = "maintenance"; category = "ميكانيكا ومصاعد" }
  else if (/(بلاط|سيراميك|دهان|باب|زجاج|قفل|مقبض|كالون|سقف)/.test(lower)) { dept = "maintenance"; category = "مدني وتشطيبات" }
  else if (/(نظاف|نضاف|زبال|قمام|مسح|غسيل|مناديل|صابون|حمام|هاوس)/.test(lower)) { dept = "housekeeping"; category = "نظافة" }
  else if (/(امن|أمن|كاميرا|بوابة|جارد|دخول|باركنج|جراج|حراسة)/.test(lower)) { dept = "security"; category = "أمن وكاميرات" }
  else if (/(سيفتي|سلامة|طفاية|حريق|طوارئ|خطر|دخان|انذار|إنذار)/.test(lower)) { dept = "safety"; category = "سيفتي وسلامة" }
  else if (/(زراعة|لاندسكيب|ري|شجر|نجيلة)/.test(lower)) { dept = "landscape"; category = "لاندسكيب" }

  const locMatch = raw.match(/((?:حمام\s+)?الدور\s+(?:الأول|الاول|الثاني|التاني|الثالث|التالت|الرابع|الخامس|الأرضي|الارضي|\S+)|مبنى\s+\S+|بيزمنت\s*\S*|جراج\s*\S*|بوابة\s+\S+|مدخل\s+\S+|حمام\s+\S+|غرفة\s+\S+|مكتب\s+\S+|وحدة\s+\S+|سطح|ممر\s+\S+)/i)
  const location = locMatch ? locMatch[1].trim() : ""

  if (closeRe.test(lower) && raw.length <= 70) return { action: "close_task", dept, category, location, mentions }
  if (progRe.test(lower)) return { action: "update_task", dept, category, location, mentions }
  if (mentions.length > 0 || issueRe.test(lower)) {
    return {
      action: "create_task",
      dept,
      category,
      location,
      priority: urgentRe.test(lower) ? "urgent" : "normal",
      mentions,
    }
  }
  return { action: "ignore", dept, category, location, mentions }
}

export function useWhatsAppOps(currentUser) {
  const [botStatus, setBotStatus] = useState({ state: "offline", connected: false })
  const [settings, setSettings] = useState(WA_DEFAULT_SETTINGS)
  const [groups, setGroups] = useState([])
  const [tasks, setTasks] = useState([])
  const [messages, setMessages] = useState([])
  const [reports, setReports] = useState([])
  const [reminders, setReminders] = useState([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!currentUser) {
      setLoading(false)
      return
    }

    const unsubs = []

    unsubs.push(
      onSnapshot(doc(db, "wa_bot_status", "main"), (snap) => {
        if (snap.exists()) setBotStatus(snap.data())
        else setBotStatus({ state: "offline", connected: false, message: "خدمة البوت لم تعمل بعد — راجع تبويب الإعدادات والربط" })
      }, () => {})
    )

    unsubs.push(
      onSnapshot(doc(db, "wa_config", "settings"), (snap) => {
        if (snap.exists()) {
          const data = snap.data()
          setSettings({
            ...WA_DEFAULT_SETTINGS,
            ...data,
            shifts: { ...WA_SHIFTS_DEFAULT, ...(data.shifts || {}) },
          })
        }
      }, () => {})
    )

    unsubs.push(
      onSnapshot(collection(db, "wa_groups"), (snap) => {
        setGroups(snap.docs.map(d => ({ id: d.id, groupId: d.id, ...d.data() })))
      }, () => {})
    )

    unsubs.push(
      onSnapshot(query(collection(db, "wa_tasks"), orderBy("createdAtMs", "desc"), limit(500)), (snap) => {
        setTasks(snap.docs.map(d => ({ id: d.id, ...d.data() })))
        setLoading(false)
      }, () => setLoading(false))
    )

    unsubs.push(
      onSnapshot(query(collection(db, "wa_messages"), orderBy("timestampMs", "desc"), limit(150)), (snap) => {
        setMessages(snap.docs.map(d => ({ id: d.id, ...d.data() })))
      }, () => {})
    )

    unsubs.push(
      onSnapshot(query(collection(db, "wa_shift_reports"), orderBy("createdAtMs", "desc"), limit(30)), (snap) => {
        setReports(snap.docs.map(d => ({ id: d.id, ...d.data() })))
      }, () => {})
    )

    unsubs.push(
      onSnapshot(query(collection(db, "wa_reminders"), orderBy("sentAtMs", "desc"), limit(100)), (snap) => {
        setReminders(snap.docs.map(d => ({ id: d.id, ...d.data() })))
      }, () => {})
    )

    return () => unsubs.forEach(u => u && u())
  }, [currentUser?.uid])

  // Check if bot heartbeat is stale (> 3 minutes)
  const isBotOnline = useMemo(() => {
    if (!botStatus?.heartbeatAt) return false
    return Date.now() - Number(botStatus.heartbeatAt) < 180000
  }, [botStatus?.heartbeatAt])

  const monitoredGroups = useMemo(() => groups.filter(g => g.monitored), [groups])

  const saveSettings = useCallback(async (patch) => {
    await setDoc(doc(db, "wa_config", "settings"), { ...settings, ...patch }, { merge: true })
  }, [settings])

  const updateGroupConfig = useCallback(async (groupId, patch) => {
    await setDoc(doc(db, "wa_groups", groupId), { groupId, ...patch }, { merge: true })
  }, [])

  const addManualGroup = useCallback(async ({ groupId, name, dept = "maintenance" }) => {
    const cleanId = groupId.trim().endsWith("@g.us") ? groupId.trim() : `${groupId.trim()}@g.us`
    await setDoc(doc(db, "wa_groups", cleanId), {
      groupId: cleanId,
      name: name.trim(),
      dept,
      monitored: true,
      autoRemind: true,
      lastSeenAt: Date.now(),
    }, { merge: true })
  }, [])

  const addManualTask = useCallback(async (data) => {
    const shiftInfo = getCurrentShiftInfo(settings.shifts)
    const nowMs = Date.now()
    const isMentionTask = Boolean(data.isMentionTask || data.mentionedByName)
    await addDoc(collection(db, "wa_tasks"), {
      title: data.title || "",
      description: data.description || data.title || "",
      dept: data.dept || "maintenance",
      category: data.category || "عام",
      location: data.location || "",
      priority: data.priority || "normal",
      status: data.status || "open",
      shift: data.shift || shiftInfo.shift,
      reportDate: data.reportDate || shiftInfo.reportDate,
      groupId: data.groupId || "",
      groupName: data.groupName || "إدخال يدوي",
      senderPhone: "",
      senderName: currentUser?.displayName || currentUser?.email || "المشرف",
      assigneePhone: String(data.assigneePhone || "").replace(/\D/g, ""),
      assigneeName: data.assigneeName || "",
      isMentionTask,
      mentionedByName: data.mentionedByName || "",
      mentionedNames: data.assigneeName && isMentionTask ? [data.assigneeName] : [],
      mediaType: "text",
      aiEngine: "manual",
      reminderCount: 0,
      lastRemindedAtMs: null,
      createdAtMs: nowMs,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      history: [{
        at: nowMs,
        by: currentUser?.displayName || currentUser?.email || "Admin",
        action: "created",
        note: "إضافة مهمة يدوياً من لوحة متابعة واتساب",
      }],
    })
  }, [settings.shifts, currentUser])

  const updateTask = useCallback(async (taskId, patch, note = "") => {
    const nowMs = Date.now()
    const payload = {
      ...patch,
      updatedAt: serverTimestamp(),
    }
    if (patch.status === "done") {
      payload.completedAtMs = nowMs
      payload.completedAt = serverTimestamp()
      payload.completedByName = currentUser?.displayName || currentUser?.email || "Admin"
    }
    if (note) {
      payload.history = arrayUnion({
        at: nowMs,
        by: currentUser?.displayName || currentUser?.email || "Admin",
        action: patch.status || "updated",
        note,
      })
    }
    await updateDoc(doc(db, "wa_tasks", taskId), payload)
  }, [currentUser])

  const cycleTaskStatus = useCallback(async (task) => {
    const order = ["open", "in_progress", "done"]
    const idx = order.indexOf(task.status === "overdue" ? "open" : task.status)
    const next = order[(idx + 1) % order.length]
    const labels = { open: "مفتوح", in_progress: "جاري التنفيذ", done: "منجز" }
    await updateTask(task.id, { status: next }, `تم تغيير الحالة إلى: ${labels[next]}`)
  }, [updateTask])

  const deleteTask = useCallback(async (taskId) => {
    await deleteDoc(doc(db, "wa_tasks", taskId))
  }, [])

  const sendBotCommand = useCallback(async (type, extra = {}) => {
    const ref = await addDoc(collection(db, "wa_commands"), {
      type,
      ...extra,
      status: "pending",
      requestedBy: currentUser?.displayName || currentUser?.email || "Admin",
      createdAtMs: Date.now(),
      createdAt: serverTimestamp(),
    })
    return ref.id
  }, [currentUser])

  // Client-side Executive Summary generator (works even before bot server is deployed!)
  const generateClientReport = useCallback(async ({ reportType = "daily_summary", reportDate = null } = {}) => {
    const info = getCurrentShiftInfo(settings.shifts)
    const targetDate = reportDate || info.reportDate
    const scoped = tasks.filter(t => {
      if (reportType === "daily_summary") return t.reportDate === targetDate || t.status !== "done"
      return t.reportDate === targetDate && t.shift === reportType
    })

    const stats = {
      total: scoped.length,
      maintenanceCount: scoped.filter(t => t.dept === "maintenance").length,
      open: scoped.filter(t => t.status === "open").length,
      inProgress: scoped.filter(t => t.status === "in_progress").length,
      done: scoped.filter(t => t.status === "done").length,
      overdue: scoped.filter(t => t.status === "overdue").length,
      mentionTotal: scoped.filter(t => t.isMentionTask).length,
      mentionOpen: scoped.filter(t => t.isMentionTask && t.status !== "done").length,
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

      const emp = t.assigneeName || t.assigneePhone || "غير محدد"
      if (!stats.byAssignee[emp]) stats.byAssignee[emp] = { name: emp, done: 0, open: 0, inProgress: 0, overdue: 0 }
      if (t.status === "done") stats.byAssignee[emp].done++
      else if (t.status === "in_progress") stats.byAssignee[emp].inProgress++
      else if (t.status === "overdue") stats.byAssignee[emp].overdue++
      else stats.byAssignee[emp].open++
    }

    const closureRate = stats.total > 0 ? Math.round((stats.done / stats.total) * 100) : 0
    const pendingTotal = stats.open + stats.inProgress + stats.overdue
    const topCat = Object.entries(stats.byCategory).sort((a, b) => b[1] - a[1])[0]
    const shiftLabelAr = getShiftMeta(reportType).labelAr

    const summary = [
      `خلال ${shiftLabelAr} (${targetDate}) تم تسجيل إجمالي ${stats.total} بند ومهمة تشغيلية (منها ${stats.maintenanceCount} أوردر صيانة).`,
      `تم إغلاق ${stats.done} بند بنسبة إنجاز ${closureRate}%، والمتبقي قيد المتابعة ${pendingTotal} بند (${stats.open} مفتوح، ${stats.inProgress} جاري، ${stats.overdue} متأخر).`,
      topCat ? `أكثر فئة تسجيلاً: "${topCat[0]}" (${topCat[1]} بند).` : "",
      stats.mentionOpen > 0 ? `يوجد ${stats.mentionOpen} تكليف بمنشن (@) لم يُغلق بعد.` : "",
    ].filter(Boolean).join(" ")

    const openOperationalHighlights = scoped
      .filter(t => t.status !== "done")
      .slice(0, 6)
      .map(t => `${getDeptMeta(t.dept).labelAr}: ${t.title} — ${t.assigneeName || "الفريق"} (${t.reportDate || targetDate})`)

    const recommendations = []
    if (stats.overdue > 0) recommendations.push(`إعطاء أولوية قصوى لإغلاق ${stats.overdue} بند متأخر من أيام سابقة.`)
    if (stats.mentionOpen > 0) recommendations.push(`متابعة التكليفات المباشرة بمنشن (@) — عدد ${stats.mentionOpen} بند.`)
    if (closureRate < 70 && stats.total > 0) recommendations.push("تفعيل تذكير منتصف الشيفت لرفع نسبة الإغلاق.")
    if (!recommendations.length) recommendations.push("استمرار المتابعة والتوثيق بالرد بـ (تم) عند إغلاق البلاغات.")

    const docData = {
      reportDate: targetDate,
      shift: reportType,
      shiftLabelAr,
      stats,
      executiveSummary: summary,
      openOperationalHighlights,
      recommendations,
      aiEngine: "instant-dashboard",
      sentToGroup: false,
      createdAtMs: Date.now(),
      createdAt: serverTimestamp(),
    }
    const ref = await addDoc(collection(db, "wa_shift_reports"), docData)
    return { id: ref.id, ...docData }
  }, [tasks, settings.shifts])

  // Built-in WhatsApp .txt export importer for fast pilot accuracy verification
  const importChatExportText = useCallback(async (rawText, { groupName = "جروب مستورد للتجربة", dept = "maintenance" } = {}) => {
    const lines = String(rawText || "").split(/\r?\n/)
    // Matches typical WhatsApp Android/iOS exports:
    // "19/12/2026, 09:15 - Ahmed: عطل تكييف الدور الثاني"
    // "[19/12/2026, 09:15:02] Ahmed: تم"
    const lineRe = /^\[?(\d{1,2})\/(\d{1,2})\/(\d{2,4}),?\s+(\d{1,2}):(\d{2})(?::\d{2})?(?:\s*(AM|PM|ص|م))?\]?\s*(?:-\s*)?([^:]+):\s*(.+)$/i
    let created = 0
    let closed = 0
    const recentOpen = []

    for (const line of lines) {
      const m = lineRe.exec(line.trim())
      if (!m) continue
      let [, d, mo, y, hh, mm, ampm, sender, body] = m
      if (y.length === 2) y = `20${y}`
      let hour = Number(hh)
      if (ampm) {
        const isPM = ampm.toLowerCase() === "pm" || ampm === "م"
        if (isPM && hour < 12) hour += 12
        if (!isPM && hour === 12) hour = 0
      }
      const dateObj = new Date(Number(y), Number(mo) - 1, Number(d), hour, Number(mm))
      const reportDate = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`
      const shift = hour >= 7 && hour < 15 ? "morning" : hour >= 15 && hour < 23 ? "evening" : "night"
      const cls = classifyChatLine(body, dept)

      if (cls.action === "create_task") {
        const isMention = cls.mentions.length > 0
        const docRef = await addDoc(collection(db, "wa_tasks"), {
          title: body.slice(0, 90),
          description: body,
          dept: cls.dept,
          category: cls.category,
          location: cls.location || "",
          priority: cls.priority || "normal",
          status: "open",
          shift,
          reportDate,
          groupId: "imported",
          groupName,
          senderPhone: "",
          senderName: sender.trim(),
          assigneePhone: "",
          assigneeName: isMention ? cls.mentions[0] : sender.trim(),
          isMentionTask: isMention,
          mentionedByName: isMention ? sender.trim() : "",
          mentionedNames: cls.mentions,
          mediaType: "text",
          aiEngine: "txt-import",
          reminderCount: 0,
          lastRemindedAtMs: null,
          createdAtMs: dateObj.getTime(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          history: [{ at: dateObj.getTime(), by: sender.trim(), action: "created", note: "استيراد من ملف شات واتساب (.txt)" }],
        })
        recentOpen.push({ id: docRef.id, sender: sender.trim() })
        created++
      } else if (cls.action === "close_task" && recentOpen.length > 0) {
        const target = recentOpen.pop()
        await updateDoc(doc(db, "wa_tasks", target.id), {
          status: "done",
          completedAtMs: dateObj.getTime(),
          completedByName: sender.trim(),
          updatedAt: serverTimestamp(),
          history: arrayUnion({ at: dateObj.getTime(), by: sender.trim(), action: "closed", note: body }),
        })
        closed++
      }
    }
    return { created, closed }
  }, [])

  const stats = useMemo(() => {
    const info = getCurrentShiftInfo(settings.shifts)
    const today = info.reportDate
    const todayTasks = tasks.filter(t => t.reportDate === today)
    return {
      today,
      currentShift: info.shift,
      total: tasks.length,
      todayTotal: todayTasks.length,
      maintenanceTotal: tasks.filter(t => t.dept === "maintenance").length,
      open: tasks.filter(t => t.status === "open").length,
      inProgress: tasks.filter(t => t.status === "in_progress").length,
      done: tasks.filter(t => t.status === "done").length,
      overdue: tasks.filter(t => t.status === "overdue").length,
      mentionsOpen: tasks.filter(t => t.isMentionTask && t.status !== "done").length,
      mentionsTotal: tasks.filter(t => t.isMentionTask).length,
      pendingTotal: tasks.filter(t => t.status !== "done").length,
    }
  }, [tasks, settings.shifts])

  return {
    botStatus,
    isBotOnline,
    settings,
    groups,
    monitoredGroups,
    tasks,
    messages,
    reports,
    reminders,
    stats,
    loading,
    saveSettings,
    updateGroupConfig,
    addManualGroup,
    addManualTask,
    updateTask,
    cycleTaskStatus,
    deleteTask,
    sendBotCommand,
    generateClientReport,
    importChatExportText,
  }
}
