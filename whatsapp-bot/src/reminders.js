import { formatShortDateAr, shiftToArabic } from "./shifts.js"
import { deptToArabic } from "./aiAnalyzer.js"

/**
 * Formats an automatic reminder message to post inside a WhatsApp group,
 * listing pending tasks per assignee with actual WhatsApp @mentions JIDs.
 */
export function buildGroupReminderMessage({ groupName, tasks, maxItems = 12, includeTeamFooter = true }) {
  const active = (tasks || []).filter(t => t.status !== "done")
  if (!active.length) return null

  const sorted = [...active].sort((a, b) => {
    const score = (t) => (t.status === "overdue" ? 0 : t.isMentionTask ? 1 : t.priority === "urgent" ? 2 : 3)
    return score(a) - score(b) || String(a.reportDate || "").localeCompare(String(b.reportDate || ""))
  })

  const slice = sorted.slice(0, maxItems)
  const mentionJids = new Set()

  // Group by assignee so each person sees their exact pending items & dates
  const byAssignee = new Map()
  for (const t of slice) {
    const key = t.assigneePhone || t.assigneeName || "الفريق"
    if (!byAssignee.has(key)) {
      byAssignee.set(key, {
        name: t.assigneeName || "",
        phone: t.assigneePhone || "",
        items: [],
      })
    }
    byAssignee.get(key).items.push(t)
  }

  const lines = [
    `🔔 *تذكير تلقائي بالبنود المفتوحة*`,
    groupName ? `📌 الجروب: ${groupName}` : "",
    `📊 إجمالي البنود غير المنتهية: ${active.length}`,
    "",
  ].filter((l, i) => l !== "" || i === 3)

  for (const entry of byAssignee.values()) {
    let headerLabel = entry.name || "الفريق ككل"
    if (entry.phone && /^\d{8,16}$/.test(entry.phone)) {
      const jid = `${entry.phone}@s.whatsapp.net`
      mentionJids.add(jid)
      headerLabel = `@${entry.phone}${entry.name && !entry.name.includes(entry.phone) ? ` (${entry.name})` : ""}`
    }
    lines.push(`👤 *${headerLabel}:*`)
    for (const t of entry.items) {
      const dateLabel = formatShortDateAr(t.reportDate)
      const statusTag = t.status === "overdue" ? "🔴 متأخر" : t.status === "in_progress" ? "🟡 جاري" : "🟠 مفتوح"
      const mentionTag = t.isMentionTask ? " [منشن]" : ""
      const loc = t.location ? ` (${t.location})` : ""
      lines.push(`  • ${statusTag}${mentionTag} — ${t.title}${loc} | من يوم ${dateLabel}`)
    }
    lines.push("")
  }

  if (active.length > maxItems) {
    lines.push(`➕ وعدد (${active.length - maxItems}) بند إضافي مسجل على لوحة المتابعة.`)
    lines.push("")
  }

  if (includeTeamFooter) {
    lines.push(`✅ عند الانتهاء يرجى الرد على رسالة البلاغ أو كتابة *"تم"* لتحديث الحالة تلقائياً.`)
  }

  return {
    text: lines.join("\n").trim(),
    mentions: Array.from(mentionJids),
    taskIds: slice.map(t => t.id),
  }
}

/**
 * Formats a concise single-task reminder message (used from dashboard "تذكير فوري")
 */
export function buildSingleTaskReminderMessage(task) {
  const mentionJids = []
  let who = task.assigneeName || "الفريق"
  if (task.assigneePhone && /^\d{8,16}$/.test(task.assigneePhone)) {
    mentionJids.push(`${task.assigneePhone}@s.whatsapp.net`)
    who = `@${task.assigneePhone}${task.assigneeName ? ` (${task.assigneeName})` : ""}`
  }
  const dateLabel = formatShortDateAr(task.reportDate)
  const shiftLabel = shiftToArabic(task.shift)
  const deptLabel = deptToArabic(task.dept)

  const lines = [
    `🔔 *تذكير متابعة بند*`,
    `👤 ${who}`,
    `📌 البند: ${task.title}`,
    `🏷️ القسم/الفئة: ${deptLabel} — ${task.category || "عام"}`,
    task.location ? `📍 الموقع: ${task.location}` : "",
    `📅 مسجل منذ يوم: ${dateLabel} (شيفت ${shiftLabel})`,
    `📊 الحالة الحالية: ${task.status === "overdue" ? "متأخر 🔴" : task.status === "in_progress" ? "جاري التنفيذ 🟡" : "مفتوح 🟠"}`,
    "",
    `يرجى التحديث أو الرد بـ *"تم"* فور الانتهاء.`,
  ].filter(Boolean)

  return {
    text: lines.join("\n"),
    mentions: mentionJids,
    taskIds: [task.id],
  }
}

/**
 * Formats the end-of-3-shifts Executive Summary report for WhatsApp group posting
 */
export function buildExecutiveReportMessage(report) {
  const dateLabel = formatShortDateAr(report.reportDate)
  const shiftLabel = shiftToArabic(report.shift)
  const stats = report.stats || {}

  const lines = [
    `📊 *التقرير التنفيذي اليومي — ${shiftLabel}*`,
    `📅 التاريخ: ${dateLabel}`,
    "━━━━━━━━━━━━━━━━━━",
    `• إجمالي المهام والأوردرات: *${stats.total || 0}*`,
    `• أوردرات الصيانة: *${stats.maintenanceCount || 0}*`,
    `• ✅ المنجز: *${stats.done || 0}*`,
    `• 🟠 المفتوح: *${stats.open || 0}*`,
    `• 🟡 جاري التنفيذ: *${stats.inProgress || 0}*`,
    `• 🔴 المتأخر (أيام سابقة): *${stats.overdue || 0}*`,
    `• 🏷️ تكليفات بمنشن (@): *${stats.mentionTotal || 0}* (مفتوح: ${stats.mentionOpen || 0})`,
    "",
  ]

  const deptEntries = Object.entries(stats.byDept || {})
  if (deptEntries.length) {
    lines.push(`*📂 التوزيع حسب القسم:*`)
    for (const [dept, d] of deptEntries) {
      lines.push(`  • ${deptToArabic(dept)}: ${d.total} (منجز ${d.done} | مفتوح ${d.open + d.inProgress + d.overdue})`)
    }
    lines.push("")
  }

  const catEntries = Object.entries(stats.byCategory || {}).sort((a, b) => b[1] - a[1]).slice(0, 6)
  if (catEntries.length) {
    lines.push(`*🔧 أبرز الفئات:* ${catEntries.map(([c, n]) => `${c} (${n})`).join(" • ")}`)
    lines.push("")
  }

  if (report.executiveSummary) {
    lines.push(`*📝 الملخص التنفيذي:*`)
    lines.push(report.executiveSummary)
    lines.push("")
  }

  if ((report.openOperationalHighlights || []).length) {
    lines.push(`*⚠️ أبرز البنود التشغيلية المفتوحة:*`)
    for (const h of report.openOperationalHighlights.slice(0, 5)) {
      lines.push(`  • ${h}`)
    }
    lines.push("")
  }

  lines.push(`_تم التوليد تلقائياً عبر نظام متابعة العمليات — Snag App_`)
  return lines.join("\n")
}
