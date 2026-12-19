import React, { useMemo, useState } from "react"
import toast from "react-hot-toast"
import * as XLSX from "xlsx"
import { useLanguage } from "../i18n/LanguageContext.jsx"
import { canUser } from "../constants/permissions.js"
import {
  useWhatsAppOps,
  WA_DEPARTMENTS,
  getDeptMeta,
  getShiftMeta,
  getCurrentShiftInfo,
} from "../hooks/useWhatsAppOps.js"

const STATUS_META = {
  open:        { icon: "🟠", labelAr: "مفتوح",       labelEn: "Open",        bg: "rgba(249,115,22,0.16)", border: "#f97316", color: "#fdba74" },
  in_progress: { icon: "🟡", labelAr: "جاري",        labelEn: "In Progress", bg: "rgba(234,179,8,0.16)",  border: "#eab308", color: "#fde047" },
  done:        { icon: "✅", labelAr: "منجز",        labelEn: "Completed",   bg: "rgba(16,185,129,0.16)", border: "#10b981", color: "#6ee7b7" },
  overdue:     { icon: "🔴", labelAr: "متأخر",       labelEn: "Overdue",     bg: "rgba(239,68,68,0.16)",  border: "#ef4444", color: "#fca5a5" },
}

const CLS_META = {
  create_task: { labelAr: "بلاغ جديد", labelEn: "New Task", color: "#f59e0b" },
  update_task: { labelAr: "تحديث حالة", labelEn: "Update",   color: "#38bdf8" },
  close_task:  { labelAr: "إغلاق",      labelEn: "Closed",   color: "#10b981" },
  ignore:      { labelAr: "محادثة عادية", labelEn: "Chatter", color: "#64748b" },
}

function formatDateShort(dateStr) {
  if (!dateStr) return "-"
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr))
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(dateStr)
}

function formatAgeDays(dateStr, createdAtMs) {
  const base = createdAtMs || (dateStr ? new Date(`${dateStr}T00:00:00`).getTime() : Date.now())
  const diffH = Math.max(0, Math.floor((Date.now() - base) / 3600000))
  if (diffH < 1) return "الآن"
  if (diffH < 24) return `منذ ${diffH} س`
  const days = Math.floor(diffH / 24)
  return `منذ ${days} يوم`
}

export default function WhatsAppOpsModule({ currentUser, notify, onAddSnag }) {
  const { lang, tr } = useLanguage()
  const {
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
  } = useWhatsAppOps(currentUser)

  const [subTab, setSubTab] = useState("board")
  const [statusFilter, setStatusFilter] = useState("all") // all | pending | open | in_progress | done | overdue | mentions
  const [deptFilter, setDeptFilter] = useState("all")
  const [shiftFilter, setShiftFilter] = useState("all")
  const [groupFilter, setGroupFilter] = useState("all")
  const [search, setSearch] = useState("")
  const [showAddTask, setShowAddTask] = useState(false)
  const [busy, setBusy] = useState(false)
  const [selectedReportId, setSelectedReportId] = useState(null)

  // Manual task form state
  const [newTask, setNewTask] = useState({
    title: "",
    dept: "maintenance",
    category: "تكييف",
    location: "",
    assigneeName: "",
    assigneePhone: "",
    mentionedByName: "",
    isMentionTask: false,
    priority: "normal",
    groupId: "",
  })

  // Manual group & staff forms
  const [newGroup, setNewGroup] = useState({ name: "", groupId: "", dept: "maintenance" })
  const [newStaff, setNewStaff] = useState({ name: "", phone: "", role: "", dept: "maintenance" })
  const [importGroupName, setImportGroupName] = useState("جروب الصيانة (تجريبي)")
  const [importDept, setImportDept] = useState("maintenance")

  const canEdit = canUser(currentUser, "whatsapp-ops", "edit") || currentUser?.role === "admin"
  const canAdd = canUser(currentUser, "whatsapp-ops", "add") || currentUser?.role === "admin"
  const canStatus = canUser(currentUser, "whatsapp-ops", "status") || currentUser?.role === "admin"
  const canDelete = canUser(currentUser, "whatsapp-ops", "delete") || currentUser?.role === "admin"

  const shiftNow = useMemo(() => getCurrentShiftInfo(settings.shifts), [settings.shifts])
  const maxGroups = settings.mode === "production" ? (settings.productionMaxGroups || 15) : (settings.pilotMaxGroups || 2)

  // Filtered task cards
  const filteredTasks = useMemo(() => {
    const q = search.trim().toLowerCase()
    return tasks.filter(t => {
      if (statusFilter === "pending" && t.status === "done") return false
      if (statusFilter === "mentions" && !t.isMentionTask) return false
      if (["open", "in_progress", "done", "overdue"].includes(statusFilter) && t.status !== statusFilter) return false
      if (deptFilter !== "all" && t.dept !== deptFilter) return false
      if (shiftFilter !== "all" && t.shift !== shiftFilter) return false
      if (groupFilter !== "all" && t.groupId !== groupFilter) return false
      if (q) {
        const hay = `${t.title} ${t.description} ${t.assigneeName} ${t.senderName} ${t.location} ${t.category} ${t.groupName}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [tasks, statusFilter, deptFilter, shiftFilter, groupFilter, search])

  // Employee accountability aggregation
  const employees = useMemo(() => {
    const map = new Map()
    for (const t of tasks) {
      const key = t.assigneePhone || t.assigneeName || "غير محدد"
      if (!map.has(key)) {
        map.set(key, {
          key,
          name: t.assigneeName || t.assigneePhone || "غير محدد",
          phone: t.assigneePhone || "",
          dept: t.dept || "operations",
          done: 0,
          open: 0,
          inProgress: 0,
          overdue: 0,
          mentions: 0,
          pendingItems: [],
        })
      }
      const emp = map.get(key)
      if (t.isMentionTask) emp.mentions++
      if (t.status === "done") emp.done++
      else {
        if (t.status === "overdue") emp.overdue++
        else if (t.status === "in_progress") emp.inProgress++
        else emp.open++
        emp.pendingItems.push(t)
      }
    }
    return Array.from(map.values()).sort((a, b) => b.pendingItems.length - a.pendingItems.length || b.done - a.done)
  }, [tasks])

  const activeReport = useMemo(() => {
    if (!reports.length) return null
    if (selectedReportId) return reports.find(r => r.id === selectedReportId) || reports[0]
    return reports[0]
  }, [reports, selectedReportId])

  const handleRunReport = async (sendToGroup = false) => {
    setBusy(true)
    try {
      if (sendToGroup && isBotOnline && botStatus?.connected) {
        await sendBotCommand("run_report", { shift: "daily_summary", sendToGroup: true })
        toast.success(tr("تم إرسال أمر توليد وإرسال الملخص التنفيذي للبوت", "Command sent to bot to generate & post Executive Summary"))
      } else {
        const rep = await generateClientReport({ reportType: "daily_summary" })
        setSelectedReportId(rep.id)
        setSubTab("reports")
        toast.success(tr("تم توليد الملخص التنفيذي للـ 3 شيفتات بنجاح", "3-Shift Executive Summary generated"))
      }
    } catch (e) {
      toast.error(e.message)
    } finally {
      setBusy(false)
    }
  }

  const handleSendGroupReminders = async (onlyGroupId = null) => {
    if (!isBotOnline || !botStatus?.connected) {
      toast.error(tr("البوت غير متصل حالياً بواتساب — راجع تبويب الإعدادات والربط (QR)", "Bot is offline/disconnected — check Settings & QR tab"))
      setSubTab("settings")
      return
    }
    try {
      await sendBotCommand("send_reminders_now", { groupId: onlyGroupId })
      toast.success(tr("تم إرسال أمر التذكير التلقائي للجروب", "Group reminder command queued"))
    } catch (e) {
      toast.error(e.message)
    }
  }

  const handleRemindSingleTask = async (task) => {
    if (!isBotOnline || !botStatus?.connected) {
      // Friendly copy fallback when bot isn't online yet
      const txt = `تذكير متابعة بند:\n👤 ${task.assigneeName || "الفريق"}\n📌 ${task.title}\n📅 مسجل من يوم ${formatDateShort(task.reportDate)}\nيرجى الرد بـ "تم" عند الانتهاء.`
      navigator.clipboard?.writeText(txt).catch(() => {})
      toast(tr("البوت غير متصل — تم نسخ نص التذكير لإرساله يدوياً!", "Bot offline — reminder text copied to clipboard!"), { icon: "📋" })
      return
    }
    try {
      await sendBotCommand("remind_task", { taskId: task.id })
      toast.success(tr("تم جدولة التذكير على جروب الواتساب", "Task reminder queued on WhatsApp group"))
    } catch (e) {
      toast.error(e.message)
    }
  }

  const handlePromoteToSnag = async (task) => {
    if (!onAddSnag) return
    try {
      await onAddSnag({
        title: task.title,
        description: `[وارد من واتساب - ${task.groupName || "جروب"}]\n${task.description || ""}`,
        location: task.location || "",
        trade: getDeptMeta(task.dept).labelAr,
        priority: task.priority === "urgent" ? "urgent" : "medium",
        status: task.status === "done" ? "closed" : task.status === "in_progress" ? "in-progress" : "open",
        assignedTo: task.assigneeName || "",
      })
      toast.success(tr("تم تحويل البند إلى سجل الملاحظات العام", "Added to General Observations Log"))
      if (notify) notify("add", `تم تحويل بند واتساب للسجل العام: ${task.title}`)
    } catch (e) {
      toast.error(e.message)
    }
  }

  const handleCreateManualTask = async (e) => {
    e.preventDefault()
    if (!newTask.title.trim()) return
    try {
      const grp = groups.find(g => g.groupId === newTask.groupId)
      await addManualTask({
        ...newTask,
        groupName: grp?.name || "إدخال يدوي",
      })
      setNewTask({
        title: "", dept: "maintenance", category: "تكييف", location: "",
        assigneeName: "", assigneePhone: "", mentionedByName: "", isMentionTask: false,
        priority: "normal", groupId: "",
      })
      setShowAddTask(false)
      toast.success(tr("تم إضافة المهمة", "Task added"))
    } catch (err) {
      toast.error(err.message)
    }
  }

  const handleExportTasksExcel = () => {
    const rows = filteredTasks.map(t => ({
      "التاريخ": formatDateShort(t.reportDate),
      "الشيفت": getShiftMeta(t.shift).labelAr,
      "القسم": getDeptMeta(t.dept).labelAr,
      "الفئة": t.category || "عام",
      "المهمة / الأوردر": t.title,
      "الموقع": t.location || "",
      "الحالة": STATUS_META[t.status]?.labelAr || t.status,
      "منشن @": t.isMentionTask ? "نعم" : "لا",
      "المُكلِّف": t.mentionedByName || t.senderName || "",
      "المسؤول": t.assigneeName || "",
      "الهاتف": t.assigneePhone || "",
      "الجروب": t.groupName || "",
      "عدد التذكيرات": t.reminderCount || 0,
    }))
    const ws = XLSX.utils.json_to_sheet(rows)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, "WhatsApp Tasks")
    XLSX.writeFile(wb, `WhatsApp_Ops_Tasks_${stats.today}.xlsx`)
    toast.success(tr("تم تصدير ملف الإكسيل", "Excel exported"))
  }

  const handleCopyReportWhatsApp = (rep) => {
    if (!rep) return
    const st = rep.stats || {}
    const lines = [
      `📊 *التقرير التنفيذي اليومي — ${rep.shiftLabelAr || "ملخص الـ 3 شيفتات"}*`,
      `📅 ${formatDateShort(rep.reportDate)}`,
      `━━━━━━━━━━━━`,
      `• إجمالي المهام: *${st.total || 0}* (صيانة: ${st.maintenanceCount || 0})`,
      `• ✅ المنجز: *${st.done || 0}*`,
      `• 🟠 المفتوح: *${st.open || 0}* | 🟡 جاري: *${st.inProgress || 0}* | 🔴 متأخر: *${st.overdue || 0}*`,
      `• 🏷️ تكليفات بمنشن: *${st.mentionTotal || 0}* (مفتوح: ${st.mentionOpen || 0})`,
      "",
      rep.executiveSummary ? `*📝 الملخص التنفيذي:*\n${rep.executiveSummary}` : "",
      (rep.openOperationalHighlights || []).length
        ? `\n*⚠️ أبرز البنود المفتوحة:*\n${rep.openOperationalHighlights.map(h => `• ${h}`).join("\n")}`
        : "",
    ].filter(Boolean).join("\n")
    navigator.clipboard?.writeText(lines)
    toast.success(tr("تم نسخ الملخص بصيغة جاهزة للواتساب", "Report copied for WhatsApp"))
  }

  const handleImportTxtFile = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    setBusy(true)
    try {
      const txt = await file.text()
      const res = await importChatExportText(txt, { groupName: importGroupName, dept: importDept })
      toast.success(tr(`تم استيراد ${res.created} مهمة وإغلاق ${res.closed} بند تلقائياً`, `Imported ${res.created} tasks & auto-closed ${res.closed}`))
      setSubTab("board")
    } catch (err) {
      toast.error(err.message)
    } finally {
      setBusy(false)
      e.target.value = ""
    }
  }

  const connColor = (isBotOnline && botStatus?.connected)
    ? "#10b981"
    : botStatus?.state === "qr"
      ? "#f59e0b"
      : "#ef4444"

  const connLabel = (isBotOnline && botStatus?.connected)
    ? tr(`متصل (${botStatus.phone || "رقم مخصص"})`, `Connected (${botStatus.phone || "Dedicated SIM"})`)
    : botStatus?.state === "qr"
      ? tr("بانتظار مسح رمز QR", "Waiting for QR Scan")
      : tr("البوت غير متصل حالياً", "Bot Offline")

  return (
    <div style={{ direction: lang === "ar" ? "rtl" : "ltr", display: "flex", flexDirection: "column", gap: 16 }}>
      {/* ── Top Live Status Banner ── */}
      <div style={st.heroCard}>
        <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
          <div style={st.heroIcon}>💬</div>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <h2 style={{ margin: 0, fontSize: 19, fontWeight: 900, color: "#f8fafc" }}>
                {tr("مركز متابعة جروبات الواتساب والـ 3 شيفتات", "WhatsApp Operations & 3-Shift Command Center")}
              </h2>
              <span style={{ ...st.pill, background: `${connColor}22`, borderColor: connColor, color: connColor }}>
                <span style={{ width: 8, height: 8, borderRadius: 99, background: connColor, display: "inline-block" }} />
                {connLabel}
              </span>
              <span style={{ ...st.pill, background: "rgba(56,189,248,0.14)", borderColor: "#0284c7", color: "#7dd3fc" }}>
                {shiftNow.meta.icon} {tr(`الشيفت الحالي: ${shiftNow.meta.labelAr}`, `Current Shift: ${shiftNow.meta.labelEn}`)}
              </span>
              <span style={{ ...st.pill, background: "rgba(168,85,247,0.16)", borderColor: "#9333ea", color: "#d8b4fe" }}>
                {settings.mode === "pilot" ? tr("وضع التجربة", "Pilot Mode") : tr("التشغيل الكامل", "Production")}: {monitoredGroups.length} / {maxGroups} {tr("جروب", "groups")}
              </span>
            </div>
            <div style={{ fontSize: 12, color: "#94a3b8", marginTop: 5 }}>
              {tr(
                "تحليل تلقائي للرسائل والمنشن (@) والردود عبر الصباحي والمسائي والليلي • ملخص تنفيذي يومي • تذكير تلقائي على الجروب",
                "Auto-parsing messages, @mentions & replies across Morning/Evening/Night shifts • Daily executive summary • Auto group reminders"
              )}
            </div>
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            disabled={busy}
            onClick={() => handleRunReport(false)}
            style={{ ...st.actionBtn, background: "linear-gradient(135deg, #059669, #0284c7)" }}
          >
            📊 {tr("ملخص الـ 3 شيفتات الآن", "Generate 3-Shift Summary")}
          </button>
          <button
            type="button"
            onClick={() => handleSendGroupReminders(null)}
            style={{ ...st.actionBtn, background: "linear-gradient(135deg, #d97706, #ea580c)" }}
          >
            🔔 {tr("تذكير الجروبات الآن", "Remind Groups Now")}
          </button>
          <button
            type="button"
            onClick={() => setSubTab("settings")}
            style={{ ...st.actionBtn, background: "#1e293b", border: "1px solid #334155" }}
          >
            📲 {tr("الربط (QR) والإعدادات", "QR Pairing & Settings")}
          </button>
        </div>
      </div>

      {/* ── Sub Navigation Tabs ── */}
      <div style={st.subTabs}>
        {[
          { id: "board",     icon: "🗂️", label: tr(`المهام والكروت (${stats.pendingTotal} مفتوح)`, `Tasks Board (${stats.pendingTotal} open)`) },
          { id: "people",    icon: "👥", label: tr(`متابعة الموظفين (${employees.length})`, `Accountability (${employees.length})`) },
          { id: "reports",   icon: "📝", label: tr(`الملخص التنفيذي (${reports.length})`, `Executive Reports (${reports.length})`) },
          { id: "reminders", icon: "🔔", label: tr(`التذكيرات التلقائية (${reminders.length})`, `Auto Reminders (${reminders.length})`) },
          { id: "messages",  icon: "💬", label: tr(`الرسائل الواردة (${messages.length})`, `Live Feed (${messages.length})`) },
          { id: "settings",  icon: "⚙️", label: tr("الإعدادات والربط (QR)", "Settings & QR") },
        ].map(tab => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSubTab(tab.id)}
            style={{
              ...st.subTab,
              ...(subTab === tab.id ? st.subTabActive : {}),
            }}
          >
            {tab.icon} {tab.label}
          </button>
        ))}
      </div>

      {/* ── KPI Strip (Visible across Board / People / Reports) ── */}
      {["board", "people"].includes(subTab) && (
        <div style={st.kpiGrid}>
          {[
            { label: tr("إجمالي البنود", "Total Items"), value: stats.total, color: "#38bdf8", filter: "all", icon: "📦" },
            { label: tr("أوردرات الصيانة", "Maintenance WO"), value: stats.maintenanceTotal, color: "#f59e0b", filter: "maint", icon: "🔧" },
            { label: tr("مفتوحة / لم تنتهِ", "Open / Pending"), value: stats.open, color: "#fb923c", filter: "open", icon: "🟠" },
            { label: tr("جاري التنفيذ", "In Progress"), value: stats.inProgress, color: "#fde047", filter: "in_progress", icon: "🟡" },
            { label: tr("منجزة / مغلقة", "Completed"), value: stats.done, color: "#10b981", filter: "done", icon: "✅" },
            { label: tr("متأخرة (أيام سابقة)", "Overdue"), value: stats.overdue, color: "#ef4444", filter: "overdue", icon: "🔴" },
            { label: tr("منشن @ مفتوح", "Open @Mentions"), value: stats.mentionsOpen, color: "#c084fc", filter: "mentions", icon: "🏷️" },
          ].map(kpi => (
            <button
              key={kpi.label}
              type="button"
              onClick={() => {
                setSubTab("board")
                if (kpi.filter === "maint") {
                  setDeptFilter("maintenance")
                  setStatusFilter("all")
                } else {
                  setStatusFilter(kpi.filter)
                  if (kpi.filter === "all") setDeptFilter("all")
                }
              }}
              style={{
                ...st.kpiCard,
                borderColor: (statusFilter === kpi.filter || (kpi.filter === "maint" && deptFilter === "maintenance"))
                  ? kpi.color
                  : "#1e293b",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%" }}>
                <span style={{ fontSize: 12, color: "#94a3b8", fontWeight: 700 }}>{kpi.label}</span>
                <span style={{ fontSize: 16 }}>{kpi.icon}</span>
              </div>
              <div style={{ fontSize: 28, fontWeight: 900, color: kpi.color, marginTop: 4 }}>{kpi.value}</div>
            </button>
          ))}
        </div>
      )}

      {/* ══════════════════ TAB 1: TASKS BOARD ══════════════════ */}
      {subTab === "board" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={st.filterBar}>
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={tr("بحث في المهام، الأسماء، الموقع، الفئة...", "Search tasks, assignees, location...")}
              style={{ ...st.input, flex: "1 1 220px" }}
            />
            <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)} style={st.select}>
              <option value="all">{tr("كل الحالات", "All Statuses")}</option>
              <option value="pending">{tr("غير منتهية فقط (مفتوح/جاري/متأخر)", "Pending Only")}</option>
              <option value="open">{tr("🟠 مفتوح", "🟠 Open")}</option>
              <option value="in_progress">{tr("🟡 جاري التنفيذ", "🟡 In Progress")}</option>
              <option value="done">{tr("✅ منجز", "✅ Completed")}</option>
              <option value="overdue">{tr("🔴 متأخر", "🔴 Overdue")}</option>
              <option value="mentions">{tr("🏷️ تكليفات بمنشن (@) فقط", "🏷️ @Mentions Only")}</option>
            </select>
            <select value={deptFilter} onChange={e => setDeptFilter(e.target.value)} style={st.select}>
              <option value="all">{tr("كل الأقسام", "All Departments")}</option>
              {WA_DEPARTMENTS.map(d => (
                <option key={d.id} value={d.id}>{d.icon} {lang === "ar" ? d.labelAr : d.labelEn}</option>
              ))}
            </select>
            <select value={shiftFilter} onChange={e => setShiftFilter(e.target.value)} style={st.select}>
              <option value="all">{tr("كل الشيفتات", "All Shifts")}</option>
              <option value="morning">🌅 {tr("صباحي", "Morning")}</option>
              <option value="evening">🌆 {tr("مسائي", "Evening")}</option>
              <option value="night">🌙 {tr("ليلي", "Night")}</option>
            </select>
            <select value={groupFilter} onChange={e => setGroupFilter(e.target.value)} style={st.select}>
              <option value="all">{tr("كل الجروبات", "All Groups")}</option>
              {groups.map(g => (
                <option key={g.groupId} value={g.groupId}>{g.name}</option>
              ))}
            </select>
            {canAdd && (
              <button type="button" onClick={() => setShowAddTask(v => !v)} style={{ ...st.actionBtn, background: "#0ea5e9" }}>
                ➕ {tr("إضافة بند", "Add Task")}
              </button>
            )}
            <button type="button" onClick={handleExportTasksExcel} style={{ ...st.actionBtn, background: "#0f766e" }}>
              📥 {tr("إكسيل", "Excel")}
            </button>
          </div>

          {showAddTask && (
            <form onSubmit={handleCreateManualTask} style={st.panel}>
              <div style={{ fontWeight: 800, color: "#e2e8f0", marginBottom: 10 }}>
                ➕ {tr("إضافة مهمة / تكليف بمنشن يدوياً", "Add Manual Task / @Mention Handoff")}
              </div>
              <div style={st.formGrid}>
                <input required placeholder={tr("عنوان المهمة / البلاغ*", "Task title*")} value={newTask.title} onChange={e => setNewTask(p => ({ ...p, title: e.target.value }))} style={st.input} />
                <select value={newTask.dept} onChange={e => setNewTask(p => ({ ...p, dept: e.target.value }))} style={st.select}>
                  {WA_DEPARTMENTS.map(d => <option key={d.id} value={d.id}>{d.icon} {d.labelAr}</option>)}
                </select>
                <input placeholder={tr("الفئة (كهرباء / سباكة / تكييف...)", "Category")} value={newTask.category} onChange={e => setNewTask(p => ({ ...p, category: e.target.value }))} style={st.input} />
                <input placeholder={tr("الموقع / الدور / المبنى", "Location")} value={newTask.location} onChange={e => setNewTask(p => ({ ...p, location: e.target.value }))} style={st.input} />
                <input placeholder={tr("المسؤول (الاسم)", "Assignee Name")} value={newTask.assigneeName} onChange={e => setNewTask(p => ({ ...p, assigneeName: e.target.value }))} style={st.input} />
                <input placeholder={tr("رقم واتساب المسؤول (اختياري: 2010...)", "Assignee Phone (optional)")} value={newTask.assigneePhone} onChange={e => setNewTask(p => ({ ...p, assigneePhone: e.target.value }))} style={st.input} />
                <select value={newTask.priority} onChange={e => setNewTask(p => ({ ...p, priority: e.target.value }))} style={st.select}>
                  <option value="normal">{tr("عادي", "Normal")}</option>
                  <option value="urgent">{tr("🔴 عاجل", "🔴 Urgent")}</option>
                  <option value="low">{tr("منخفض", "Low")}</option>
                </select>
                <label style={{ display: "flex", alignItems: "center", gap: 8, color: "#d8b4fe", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>
                  <input type="checkbox" checked={newTask.isMentionTask} onChange={e => setNewTask(p => ({ ...p, isMentionTask: e.target.checked }))} />
                  🏷️ {tr("تكليف بمنشن (@)", "Mark as @Mention Task")}
                </label>
                {newTask.isMentionTask && (
                  <input placeholder={tr("المُكلِّف (الشخص الذي عمل منشن)", "Mentioned By")} value={newTask.mentionedByName} onChange={e => setNewTask(p => ({ ...p, mentionedByName: e.target.value }))} style={st.input} />
                )}
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <button type="submit" style={{ ...st.actionBtn, background: "#10b981" }}>💾 {tr("حفظ", "Save")}</button>
                <button type="button" onClick={() => setShowAddTask(false)} style={{ ...st.actionBtn, background: "#334155" }}>{tr("إلغاء", "Cancel")}</button>
              </div>
            </form>
          )}

          {loading ? (
            <div style={st.emptyState}>{tr("جاري تحميل المهام...", "Loading tasks...")}</div>
          ) : filteredTasks.length === 0 ? (
            <div style={st.emptyState}>
              <div style={{ fontSize: 38, marginBottom: 8 }}>📭</div>
              <div style={{ fontWeight: 800, color: "#e2e8f0", marginBottom: 4 }}>
                {tr("لا توجد مهام مطابقة حالياً", "No matching tasks yet")}
              </div>
              <div style={{ fontSize: 13, color: "#94a3b8" }}>
                {tr(
                  "ابدأ بربط رقم الواتساب المخصص من تبويب (الإعدادات والربط)، أو جرّب استيراد ملف شات .txt فوراً لاختبار الدقة.",
                  "Connect your dedicated WhatsApp number in Settings & QR, or import a .txt chat export to test parsing immediately."
                )}
              </div>
            </div>
          ) : (
            <div style={st.cardsGrid}>
              {filteredTasks.map(task => {
                const sm = STATUS_META[task.status] || STATUS_META.open
                const dm = getDeptMeta(task.dept)
                const sh = getShiftMeta(task.shift)
                return (
                  <div
                    key={task.id}
                    style={{
                      ...st.taskCard,
                      borderColor: task.status === "overdue" ? "#ef4444" : task.isMentionTask ? "#9333ea" : "#1e293b",
                    }}
                  >
                    {/* Header chips */}
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8, flexWrap: "wrap" }}>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                        <span style={{ ...st.chip, background: sm.bg, borderColor: sm.border, color: sm.color }}>
                          {sm.icon} {lang === "ar" ? sm.labelAr : sm.labelEn}
                        </span>
                        <span style={{ ...st.chip, background: `${dm.color}20`, borderColor: `${dm.color}88`, color: dm.color }}>
                          {dm.icon} {lang === "ar" ? dm.labelAr : dm.labelEn}
                        </span>
                        {task.priority === "urgent" && (
                          <span style={{ ...st.chip, background: "rgba(239,68,68,0.22)", borderColor: "#ef4444", color: "#fecaca" }}>
                            🚨 {tr("عاجل", "Urgent")}
                          </span>
                        )}
                        {task.isMentionTask && (
                          <span style={{ ...st.chip, background: "rgba(168,85,247,0.25)", borderColor: "#a855f7", color: "#e9d5ff" }}>
                            @ {tr("منشن", "Mention")}
                          </span>
                        )}
                      </div>
                      <span style={{ fontSize: 11, color: "#64748b", fontWeight: 700 }}>
                        {formatAgeDays(task.reportDate, task.createdAtMs)}
                      </span>
                    </div>

                    {/* Title & Description */}
                    <div style={{ fontWeight: 800, fontSize: 15, color: "#f8fafc", lineHeight: 1.45 }}>
                      {task.title}
                    </div>
                    {task.description && task.description !== task.title && (
                      <div style={{ fontSize: 12, color: "#94a3b8", lineHeight: 1.5 }}>{task.description}</div>
                    )}

                    {/* Mention Handoff Highlight */}
                    {task.isMentionTask && (
                      <div style={st.mentionBox}>
                        <span>🏷️ <b>{tr("تكليف مباشر:", "Handoff:")}</b></span>
                        <span>{task.mentionedByName || task.senderName || "—"}</span>
                        <span style={{ color: "#c084fc" }}>←</span>
                        <span style={{ color: "#f3e8ff", fontWeight: 800 }}>@{task.assigneeName || task.assigneePhone || "—"}</span>
                      </div>
                    )}

                    {/* Meta details */}
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, fontSize: 11, color: "#cbd5e1" }}>
                      <span>📅 {formatDateShort(task.reportDate)}</span>
                      <span>{sh.icon} {sh.labelAr}</span>
                      <span>🏷️ {task.category || "عام"}</span>
                      {task.location && <span>📍 {task.location}</span>}
                      <span>👤 {task.assigneeName || task.senderName || tr("غير مسند", "Unassigned")}</span>
                      {task.groupName && <span>💬 {task.groupName}</span>}
                      {task.reminderCount > 0 && (
                        <span style={{ color: "#fbbf24" }}>🔔 {tr(`تذكير (${task.reminderCount})`, `Reminded (${task.reminderCount})`)}</span>
                      )}
                    </div>

                    {/* Card actions */}
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: "auto", paddingTop: 8, borderTop: "1px solid #1e293b" }}>
                      {canStatus && (
                        <button
                          type="button"
                          onClick={() => cycleTaskStatus(task)}
                          style={{ ...st.smallBtn, background: "#1e293b", borderColor: sm.border, color: sm.color }}
                        >
                          🔄 {task.status === "done" ? tr("إعادة فتح", "Reopen") : task.status === "in_progress" ? tr("إنهاء ✅", "Complete ✅") : tr("بدء التنفيذ", "Start")}
                        </button>
                      )}
                      {task.status !== "done" && (
                        <button
                          type="button"
                          onClick={() => handleRemindSingleTask(task)}
                          style={{ ...st.smallBtn, background: "rgba(245,158,11,0.14)", borderColor: "#f59e0b", color: "#fcd34d" }}
                        >
                          🔔 {tr("تذكير", "Remind")}
                        </button>
                      )}
                      {onAddSnag && (
                        <button
                          type="button"
                          onClick={() => handlePromoteToSnag(task)}
                          style={{ ...st.smallBtn, background: "rgba(14,165,233,0.14)", borderColor: "#0ea5e9", color: "#7dd3fc" }}
                          title={tr("إضافة للسجل العام للملاحظات", "Push to General Observations Log")}
                        >
                          📋 {tr("للسجل العام", "To Log")}
                        </button>
                      )}
                      {canDelete && (
                        <button
                          type="button"
                          onClick={() => {
                            if (window.confirm(tr("حذف هذا البند نهائياً؟", "Delete this task?"))) deleteTask(task.id)
                          }}
                          style={{ ...st.smallBtn, background: "rgba(239,68,68,0.12)", borderColor: "#7f1d1d", color: "#fca5a5", marginInlineStart: "auto" }}
                        >
                          🗑️
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* ══════════════════ TAB 2: EMPLOYEE ACCOUNTABILITY ══════════════════ */}
      {subTab === "people" && (
        <div style={st.cardsGrid}>
          {employees.length === 0 ? (
            <div style={st.emptyState}>{tr("لا توجد بيانات موظفين بعد", "No staff activity yet")}</div>
          ) : (
            employees.map(emp => {
              const totalEmp = emp.done + emp.pendingItems.length
              const pct = totalEmp > 0 ? Math.round((emp.done / totalEmp) * 100) : 0
              return (
                <div key={emp.key} style={st.taskCard}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <div>
                      <div style={{ fontWeight: 900, fontSize: 16, color: "#f8fafc" }}>👤 {emp.name}</div>
                      <div style={{ fontSize: 11, color: "#94a3b8" }}>
                        {emp.phone ? `+${emp.phone}` : tr("بدون رقم مربوط", "No phone linked")} • {tr(`منشن: ${emp.mentions}`, `Mentions: ${emp.mentions}`)}
                      </div>
                    </div>
                    <div style={{ fontSize: 20, fontWeight: 900, color: pct >= 70 ? "#10b981" : pct >= 40 ? "#f59e0b" : "#ef4444" }}>
                      {pct}%
                    </div>
                  </div>

                  {/* Progress bar */}
                  <div style={{ height: 8, background: "#0f172a", borderRadius: 99, overflow: "hidden" }}>
                    <div style={{ width: `${pct}%`, height: "100%", background: pct >= 70 ? "#10b981" : pct >= 40 ? "#f59e0b" : "#ef4444" }} />
                  </div>

                  <div style={{ display: "flex", gap: 10, fontSize: 12, fontWeight: 700, flexWrap: "wrap" }}>
                    <span style={{ color: "#6ee7b7" }}>✅ {tr("منجز", "Done")}: {emp.done}</span>
                    <span style={{ color: "#fdba74" }}>🟠 {tr("مفتوح", "Open")}: {emp.open}</span>
                    <span style={{ color: "#fde047" }}>🟡 {tr("جاري", "In Prog")}: {emp.inProgress}</span>
                    <span style={{ color: "#fca5a5" }}>🔴 {tr("متأخر", "Overdue")}: {emp.overdue}</span>
                  </div>

                  {emp.pendingItems.length > 0 && (
                    <div style={{ background: "#0f172a", border: "1px solid #1e293b", borderRadius: 10, padding: 10, display: "flex", flexDirection: "column", gap: 6 }}>
                      <div style={{ fontSize: 11, fontWeight: 800, color: "#fbbf24" }}>
                        {tr("البنود المفتوحة حالياً:", "Currently Pending Items:")}
                      </div>
                      {emp.pendingItems.slice(0, 6).map(item => (
                        <div key={item.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, fontSize: 12, color: "#e2e8f0" }}>
                          <span>• {item.title} <span style={{ color: "#64748b", fontSize: 11 }}>({formatDateShort(item.reportDate)})</span></span>
                          <button type="button" onClick={() => handleRemindSingleTask(item)} style={{ ...st.smallBtn, padding: "2px 8px", fontSize: 10 }}>
                            🔔
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )
            })
          )}
        </div>
      )}

      {/* ══════════════════ TAB 3: EXECUTIVE REPORTS ══════════════════ */}
      {subTab === "reports" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ ...st.panel, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ fontWeight: 800, color: "#e2e8f0" }}>📑 {tr("التقرير:", "Report:")}</span>
              <select
                value={activeReport?.id || ""}
                onChange={e => setSelectedReportId(e.target.value)}
                style={st.select}
              >
                {reports.map(r => (
                  <option key={r.id} value={r.id}>
                    {formatDateShort(r.reportDate)} — {r.shiftLabelAr || getShiftMeta(r.shift).labelAr}
                  </option>
                ))}
              </select>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button type="button" disabled={busy} onClick={() => handleRunReport(false)} style={{ ...st.actionBtn, background: "#059669" }}>
                🔄 {tr("توليد ملخص الـ 3 شيفتات", "Generate Daily Summary")}
              </button>
              <button type="button" disabled={busy} onClick={() => handleRunReport(true)} style={{ ...st.actionBtn, background: "#d97706" }}>
                📤 {tr("توليد وإرسال للجروب", "Generate & Send to Group")}
              </button>
              {activeReport && (
                <button type="button" onClick={() => handleCopyReportWhatsApp(activeReport)} style={{ ...st.actionBtn, background: "#1e293b", border: "1px solid #334155" }}>
                  📋 {tr("نسخ للواتساب", "Copy for WhatsApp")}
                </button>
              )}
            </div>
          </div>

          {!activeReport ? (
            <div style={st.emptyState}>
              <div style={{ fontSize: 36, marginBottom: 8 }}>📊</div>
              <div>{tr("لم يتم توليد أي ملخص تنفيذي بعد — اضغط (توليد ملخص الـ 3 شيفتات) أعلاه.", "No reports yet — click Generate Daily Summary above.")}</div>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div style={st.panel}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
                  <div style={{ fontSize: 18, fontWeight: 900, color: "#f8fafc" }}>
                    📊 {activeReport.shiftLabelAr || getShiftMeta(activeReport.shift).labelAr} — {formatDateShort(activeReport.reportDate)}
                  </div>
                  <span style={{ fontSize: 11, color: "#94a3b8" }}>
                    {activeReport.aiEngine === "openai"
                      ? "🤖 OpenAI GPT"
                      : activeReport.aiEngine === "gemini"
                        ? "🤖 Gemini AI"
                        : "⚡ تحليل ذكي فوري"}
                    {activeReport.sentToGroup ? ` • ✅ ${tr("أُرسل للجروب", "Sent to Group")}` : ""}
                  </span>
                </div>

                {/* Narrative Executive Summary */}
                <div style={{ background: "rgba(14,116,144,0.16)", border: "1px solid #0284c7", borderRadius: 12, padding: 14, color: "#e0f2fe", fontSize: 14, lineHeight: 1.8 }}>
                  <div style={{ fontWeight: 900, color: "#38bdf8", marginBottom: 6 }}>📝 {tr("الملخص التنفيذي", "Executive Summary")}</div>
                  {activeReport.executiveSummary}
                </div>

                {/* Breakdown grid */}
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 14, marginTop: 14 }}>
                  {/* By Department */}
                  <div style={st.subPanel}>
                    <div style={{ fontWeight: 800, color: "#e2e8f0", marginBottom: 10 }}>📂 {tr("التوزيع حسب القسم", "By Department")}</div>
                    {Object.entries(activeReport.stats?.byDept || {}).map(([dept, d]) => (
                      <div key={dept} style={{ display: "flex", justifyContent: "space-between", padding: "6px 0", borderBottom: "1px solid #1e293b", fontSize: 13 }}>
                        <span style={{ color: "#e2e8f0" }}>{getDeptMeta(dept).icon} {getDeptMeta(dept).labelAr}</span>
                        <span style={{ color: "#94a3b8" }}>
                          <b style={{ color: "#f8fafc" }}>{d.total}</b> (✅{d.done} | 🟠{d.open + d.inProgress + d.overdue})
                        </span>
                      </div>
                    ))}
                  </div>

                  {/* By Category */}
                  <div style={st.subPanel}>
                    <div style={{ fontWeight: 800, color: "#e2e8f0", marginBottom: 10 }}>🔧 {tr("فئات الأعطال والمهام", "Categories Breakdown")}</div>
                    {Object.entries(activeReport.stats?.byCategory || {})
                      .sort((a, b) => b[1] - a[1])
                      .map(([cat, count]) => {
                        const pct = activeReport.stats?.total ? Math.round((count / activeReport.stats.total) * 100) : 0
                        return (
                          <div key={cat} style={{ marginBottom: 8 }}>
                            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "#cbd5e1", marginBottom: 3 }}>
                              <span>{cat}</span>
                              <b>{count} ({pct}%)</b>
                            </div>
                            <div style={{ height: 6, background: "#0f172a", borderRadius: 99, overflow: "hidden" }}>
                              <div style={{ width: `${pct}%`, height: "100%", background: "#38bdf8" }} />
                            </div>
                          </div>
                        )
                      })}
                  </div>

                  {/* By Shift */}
                  <div style={st.subPanel}>
                    <div style={{ fontWeight: 800, color: "#e2e8f0", marginBottom: 10 }}>🕒 {tr("التوزيع عبر الـ 3 شيفتات", "Across 3 Shifts")}</div>
                    {["morning", "evening", "night"].map(sKey => {
                      const sm = getShiftMeta(sKey)
                      const cnt = activeReport.stats?.byShift?.[sKey] || 0
                      return (
                        <div key={sKey} style={{ display: "flex", justifyContent: "space-between", padding: "8px 0", borderBottom: "1px solid #1e293b", fontSize: 13 }}>
                          <span style={{ color: sm.color, fontWeight: 700 }}>{sm.icon} {sm.labelAr}</span>
                          <b style={{ color: "#f8fafc" }}>{cnt}</b>
                        </div>
                      )
                    })}
                  </div>
                </div>

                {/* Open operational highlights & recommendations */}
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 14, marginTop: 14 }}>
                  <div style={st.subPanel}>
                    <div style={{ fontWeight: 800, color: "#fbbf24", marginBottom: 8 }}>⚠️ {tr("أبرز البنود التشغيلية المفتوحة", "Open Operational Highlights")}</div>
                    {(activeReport.openOperationalHighlights || []).length === 0 ? (
                      <div style={{ fontSize: 12, color: "#64748b" }}>{tr("لا توجد بنود مفتوحة", "None")}</div>
                    ) : (
                      activeReport.openOperationalHighlights.map((h, i) => (
                        <div key={i} style={{ fontSize: 12, color: "#e2e8f0", padding: "4px 0" }}>• {h}</div>
                      ))
                    )}
                  </div>
                  <div style={st.subPanel}>
                    <div style={{ fontWeight: 800, color: "#34d399", marginBottom: 8 }}>💡 {tr("التوصيات", "Recommendations")}</div>
                    {(activeReport.recommendations || []).map((rec, i) => (
                      <div key={i} style={{ fontSize: 12, color: "#e2e8f0", padding: "4px 0" }}>• {rec}</div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ══════════════════ TAB 4: REMINDERS LOG ══════════════════ */}
      {subTab === "reminders" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ ...st.panel, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
            <div>
              <div style={{ fontWeight: 800, color: "#f8fafc" }}>
                🔔 {tr("التذكيرات التلقائية على الجروبات", "Automated Group Reminders")}
              </div>
              <div style={{ fontSize: 12, color: "#94a3b8" }}>
                {settings.autoRemindersEnabled
                  ? tr(`مفعّل تلقائياً — حد أدنى ${settings.reminderCooldownHours || 3} ساعات بين كل تذكير لنفس البند`, `Enabled — ${settings.reminderCooldownHours || 3}h cooldown per task`)
                  : tr("متوقف مؤقتاً — يمكنك تفعيله من الإعدادات", "Paused — enable in Settings")}
              </div>
            </div>
            <button type="button" onClick={() => handleSendGroupReminders(null)} style={{ ...st.actionBtn, background: "#ea580c" }}>
              🚀 {tr("إرسال تذكير الآن لكل الجروبات المفعلة", "Send Reminders Now")}
            </button>
          </div>

          {reminders.length === 0 ? (
            <div style={st.emptyState}>{tr("لا توجد تذكيرات مرسلة بعد", "No reminders sent yet")}</div>
          ) : (
            reminders.map(r => (
              <div key={r.id} style={st.panel}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6, flexWrap: "wrap", gap: 6 }}>
                  <span style={{ fontWeight: 800, color: "#f8fafc" }}>💬 {r.groupName || r.groupId}</span>
                  <span style={{ fontSize: 11, color: r.status === "sent" ? "#34d399" : "#f87171", fontWeight: 700 }}>
                    {r.status === "sent" ? "✅ أُرسل" : `❌ فشل (${r.error || ""})`} • {r.sentAtMs ? new Date(r.sentAtMs).toLocaleString("ar-EG") : ""}
                  </span>
                </div>
                <pre style={{ margin: 0, whiteSpace: "pre-wrap", fontFamily: "inherit", fontSize: 12, color: "#cbd5e1", background: "#0f172a", padding: 10, borderRadius: 10 }}>
                  {r.message}
                </pre>
              </div>
            ))
          )}
        </div>
      )}

      {/* ══════════════════ TAB 5: LIVE MESSAGES FEED ══════════════════ */}
      {subTab === "messages" && (
        <div style={st.panel}>
          <div style={{ fontWeight: 800, color: "#f8fafc", marginBottom: 12 }}>
            💬 {tr("آخر الرسائل الواردة من الجروبات (للمراجعة والتدقيق)", "Recent Parsed Group Messages (Audit Feed)")}
          </div>
          {messages.length === 0 ? (
            <div style={st.emptyState}>{tr("لا توجد رسائل مسجلة بعد — تظهر هنا تلقائياً فور ربط البوت.", "No messages recorded yet.")}</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {messages.map(m => {
                const cm = CLS_META[m.classification] || CLS_META.ignore
                return (
                  <div key={m.id} style={{ background: "#0f172a", border: "1px solid #1e293b", borderRadius: 10, padding: 10 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 6, marginBottom: 4 }}>
                      <span style={{ fontWeight: 800, color: "#e2e8f0", fontSize: 13 }}>
                        {m.senderName || m.senderPhone} <span style={{ color: "#64748b", fontWeight: 400 }}>• {m.groupName}</span>
                      </span>
                      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                        {m.mediaType && m.mediaType !== "text" && (
                          <span style={{ ...st.chip, background: "#1e293b", color: "#38bdf8", borderColor: "#0284c7" }}>
                            {m.mediaType === "image" ? "🖼️ صورة" : m.mediaType === "audio" ? "🎙️ فويس" : "📎 ملف"}
                          </span>
                        )}
                        <span style={{ ...st.chip, background: `${cm.color}22`, borderColor: cm.color, color: cm.color }}>
                          {lang === "ar" ? cm.labelAr : cm.labelEn}
                        </span>
                        <span style={{ fontSize: 10, color: "#64748b" }}>
                          {m.timestampMs ? new Date(m.timestampMs).toLocaleTimeString("ar-EG", { hour: "2-digit", minute: "2-digit" }) : ""}
                        </span>
                      </div>
                    </div>
                    <div style={{ fontSize: 13, color: "#cbd5e1" }}>{m.text || `(${m.mediaType})`}</div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* ══════════════════ TAB 6: SETTINGS, QR & PILOT ══════════════════ */}
      {subTab === "settings" && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: 16 }}>
          {/* Live QR Pairing Card */}
          <div style={st.panel}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 900, color: "#f8fafc" }}>
                📲 {tr("ربط رقم الواتساب المخصص (QR)", "Dedicated WhatsApp Pairing (QR)")}
              </h3>
              <span style={{ ...st.pill, background: `${connColor}22`, borderColor: connColor, color: connColor }}>
                {connLabel}
              </span>
            </div>
            <div style={{ fontSize: 12, color: "#94a3b8", lineHeight: 1.7, marginBottom: 12 }}>
              {tr(
                "⚠️ استخدم شريحة/رقم مخصص للنظام فقط (ليس رقمك الشخصي). بعد تشغيل خدمة البوت (whatsapp-bot)، سيظهر كود QR هنا تلقائياً لمسحه من التطبيق.",
                "⚠️ Use a dedicated SIM/number for this bot only. Once whatsapp-bot is running, the QR code appears here automatically."
              )}
            </div>

            {botStatus?.qrDataUrl && !(isBotOnline && botStatus?.connected) ? (
              <div style={{ textAlign: "center", background: "#fff", borderRadius: 14, padding: 14, width: "fit-content", margin: "0 auto 12px" }}>
                <img src={botStatus.qrDataUrl} alt="WhatsApp QR Code" style={{ width: 240, height: 240, display: "block" }} />
              </div>
            ) : (
              <div style={{ background: "#0f172a", border: "1px dashed #334155", borderRadius: 12, padding: 20, textAlign: "center", color: "#94a3b8", marginBottom: 12 }}>
                {(isBotOnline && botStatus?.connected)
                  ? `✅ ${tr("الرقم متصل حالياً وجاهز لاستقبال وإرسال الرسائل:", "Connected:")} +${botStatus.phone || ""}`
                  : (botStatus?.message || tr("في انتظار تشغيل خادم البوت (whatsapp-bot/npm start)...", "Waiting for bot service to start..."))}
              </div>
            )}

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button type="button" onClick={() => sendBotCommand("refresh_groups")} style={{ ...st.actionBtn, background: "#0284c7" }}>
                🔄 {tr("تحديث قائمة الجروبات", "Refresh Groups")}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (window.confirm(tr("إعادة توليد QR وفصل الجلسة الحالية؟", "Disconnect and generate new QR?"))) {
                    sendBotCommand("relink_qr")
                  }
                }}
                style={{ ...st.actionBtn, background: "#7f1d1d" }}
              >
                🔑 {tr("فصل / QR جديد", "Relink New QR")}
              </button>
            </div>
          </div>

          {/* Shift Timings & Automation Settings */}
          <div style={st.panel}>
            <h3 style={{ margin: "0 0 12px", fontSize: 16, fontWeight: 900, color: "#f8fafc" }}>
              🕒 {tr("الشيفتات وإعدادات الأتمتة", "Shifts & Automation Settings")}
            </h3>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {["morning", "evening", "night"].map(k => {
                const sm = getShiftMeta(k)
                const cfg = settings.shifts?.[k] || {}
                return (
                  <div key={k} style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span style={{ width: 90, fontWeight: 800, color: sm.color, fontSize: 13 }}>{sm.icon} {sm.labelAr}</span>
                    <input
                      type="time"
                      value={cfg.start || "07:00"}
                      onChange={e => canEdit && saveSettings({ shifts: { ...settings.shifts, [k]: { ...cfg, start: e.target.value } } })}
                      style={st.input}
                    />
                    <span style={{ color: "#64748b" }}>←</span>
                    <input
                      type="time"
                      value={cfg.end || "15:00"}
                      onChange={e => canEdit && saveSettings({ shifts: { ...settings.shifts, [k]: { ...cfg, end: e.target.value } } })}
                      style={st.input}
                    />
                  </div>
                )
              })}

              <div style={{ borderTop: "1px solid #1e293b", paddingTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
                <label style={{ display: "flex", alignItems: "center", gap: 8, color: "#e2e8f0", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={Boolean(settings.autoRemindersEnabled)}
                    onChange={e => canEdit && saveSettings({ autoRemindersEnabled: e.target.checked })}
                  />
                  🔔 {tr("تفعيل التذكير التلقائي على الجروبات", "Enable automatic reminders on groups")}
                </label>

                <label style={{ display: "flex", alignItems: "center", gap: 8, color: "#e2e8f0", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={Boolean(settings.autoSendReportsToManagementGroup)}
                    onChange={e => canEdit && saveSettings({ autoSendReportsToManagementGroup: e.target.checked })}
                  />
                  📊 {tr("إرسال الملخص التنفيذي تلقائياً بعد الشيفت الليلي", "Auto-post Executive Summary after Night shift")}
                </label>

                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 12, color: "#cbd5e1" }}>
                  <span>{tr("الوضع:", "Mode:")}</span>
                  <select
                    value={settings.mode || "pilot"}
                    onChange={e => canEdit && saveSettings({ mode: e.target.value })}
                    style={st.select}
                  >
                    <option value="pilot">{tr("تجريبي (1–2 جروب)", "Pilot (1–2 Groups)")}</option>
                    <option value="production">{tr("إنتاج كامل (حتى 15 جروب)", "Production (up to 15 Groups)")}</option>
                  </select>
                  <span>{tr("مهلة التذكير (ساعات):", "Cooldown (hrs):")}</span>
                  <input
                    type="number"
                    min={1}
                    max={24}
                    value={settings.reminderCooldownHours || 3}
                    onChange={e => canEdit && saveSettings({ reminderCooldownHours: Math.max(1, Number(e.target.value || 3)) })}
                    style={{ ...st.input, width: 70 }}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Groups Mapping (Pilot 2 → Production 15) */}
          <div style={{ ...st.panel, gridColumn: "1 / -1" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 900, color: "#f8fafc" }}>
                📂 {tr(`الجروبات المربوطة (${monitoredGroups.length} مفعّل من أصل ${maxGroups})`, `Monitored Groups (${monitoredGroups.length}/${maxGroups})`)}
              </h3>
              <span style={{ fontSize: 12, color: "#94a3b8" }}>
                {tr("فعّل 1–2 جروب في وضع التجربة، وعند الجاهزية حوّل الوضع إلى (إنتاج كامل - حتى 15 جروب)", "Enable 1–2 groups in Pilot mode, then switch to Production (up to 15)")}
              </span>
            </div>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
              <input placeholder={tr("اسم الجروب", "Group name")} value={newGroup.name} onChange={e => setNewGroup(p => ({ ...p, name: e.target.value }))} style={st.input} />
              <input placeholder="Group JID (e.g. 1203630...@g.us)" value={newGroup.groupId} onChange={e => setNewGroup(p => ({ ...p, groupId: e.target.value }))} style={{ ...st.input, minWidth: 230 }} />
              <select value={newGroup.dept} onChange={e => setNewGroup(p => ({ ...p, dept: e.target.value }))} style={st.select}>
                {WA_DEPARTMENTS.map(d => <option key={d.id} value={d.id}>{d.icon} {d.labelAr}</option>)}
              </select>
              <button
                type="button"
                onClick={async () => {
                  if (!newGroup.name.trim() || !newGroup.groupId.trim()) return
                  await addManualGroup(newGroup)
                  setNewGroup({ name: "", groupId: "", dept: "maintenance" })
                  toast.success(tr("تمت إضافة الجروب", "Group added"))
                }}
                style={{ ...st.actionBtn, background: "#10b981" }}
              >
                ➕ {tr("إضافة يدوياً", "Add Manually")}
              </button>
            </div>

            {groups.length === 0 ? (
              <div style={{ color: "#64748b", fontSize: 13 }}>
                {tr("لم يتم اكتشاف جروبات بعد. بعد مسح QR سيقوم البوت بجلب كل الجروبات تلقائياً هنا.", "No groups discovered yet. Groups sync automatically after QR pairing.")}
              </div>
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(290px, 1fr))", gap: 10 }}>
                {groups.map(g => (
                  <div key={g.groupId} style={{ background: "#0f172a", border: `1px solid ${g.monitored ? "#10b981" : "#1e293b"}`, borderRadius: 12, padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span style={{ fontWeight: 800, color: "#f8fafc", fontSize: 14 }}>{g.name}</span>
                      <span style={{ fontSize: 11, color: "#64748b" }}>{g.participantCount ? `${g.participantCount} عضو` : ""}</span>
                    </div>
                    <div style={{ fontSize: 10, color: "#64748b", fontFamily: "monospace" }}>{g.groupId}</div>
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <select
                        value={g.dept || "operations"}
                        onChange={e => updateGroupConfig(g.groupId, { dept: e.target.value })}
                        style={{ ...st.select, padding: "4px 8px", fontSize: 12 }}
                      >
                        {WA_DEPARTMENTS.map(d => <option key={d.id} value={d.id}>{d.icon} {d.labelAr}</option>)}
                      </select>
                      <label style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 12, color: g.monitored ? "#34d399" : "#94a3b8", cursor: "pointer" }}>
                        <input
                          type="checkbox"
                          checked={Boolean(g.monitored)}
                          onChange={e => updateGroupConfig(g.groupId, { monitored: e.target.checked })}
                        />
                        {tr("متابعة", "Monitor")}
                      </label>
                      <label style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 12, color: g.autoRemind !== false ? "#fbbf24" : "#94a3b8", cursor: "pointer" }}>
                        <input
                          type="checkbox"
                          checked={g.autoRemind !== false}
                          onChange={e => updateGroupConfig(g.groupId, { autoRemind: e.target.checked })}
                        />
                        {tr("تذكير", "Auto Remind")}
                      </label>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Staff Directory for @Mention Name Resolution */}
          <div style={st.panel}>
            <h3 style={{ margin: "0 0 10px", fontSize: 16, fontWeight: 900, color: "#f8fafc" }}>
              👥 {tr("دليل الموظفين (لربط أرقام المنشن بالأسماء)", "Staff Directory (@Mention Resolution)")}
            </h3>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
              <input placeholder={tr("الاسم الرسمي", "Full name")} value={newStaff.name} onChange={e => setNewStaff(p => ({ ...p, name: e.target.value }))} style={{ ...st.input, flex: 1 }} />
              <input placeholder="2010xxxxxxxx" value={newStaff.phone} onChange={e => setNewStaff(p => ({ ...p, phone: e.target.value }))} style={{ ...st.input, width: 140 }} />
              <select value={newStaff.dept} onChange={e => setNewStaff(p => ({ ...p, dept: e.target.value }))} style={st.select}>
                {WA_DEPARTMENTS.map(d => <option key={d.id} value={d.id}>{d.labelAr}</option>)}
              </select>
              <button
                type="button"
                onClick={async () => {
                  if (!newStaff.name.trim() || !newStaff.phone.trim()) return
                  const clean = newStaff.phone.replace(/\D/g, "")
                  const nextDir = [...(settings.staffDirectory || []).filter(x => x.phone !== clean), { ...newStaff, phone: clean }]
                  await saveSettings({ staffDirectory: nextDir })
                  setNewStaff({ name: "", phone: "", role: "", dept: "maintenance" })
                  toast.success(tr("تمت إضافة الموظف", "Staff added"))
                }}
                style={{ ...st.actionBtn, background: "#0ea5e9" }}
              >
                ➕
              </button>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 220, overflowY: "auto" }}>
              {(settings.staffDirectory || []).map(emp => (
                <div key={emp.phone} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", background: "#0f172a", padding: "6px 10px", borderRadius: 8, fontSize: 12 }}>
                  <span style={{ color: "#e2e8f0" }}><b>{emp.name}</b> • +{emp.phone} • {getDeptMeta(emp.dept).labelAr}</span>
                  <button
                    type="button"
                    onClick={() => saveSettings({ staffDirectory: (settings.staffDirectory || []).filter(x => x.phone !== emp.phone) })}
                    style={{ background: "transparent", border: "none", color: "#ef4444", cursor: "pointer" }}
                  >
                    ✖
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Instant .txt Chat Export Tester */}
          <div style={st.panel}>
            <h3 style={{ margin: "0 0 8px", fontSize: 16, fontWeight: 900, color: "#f8fafc" }}>
              🧪 {tr("اختبار فوري باستيراد شات واتساب (.txt)", "Quick Test: Import WhatsApp Chat (.txt)")}
            </h3>
            <div style={{ fontSize: 12, color: "#94a3b8", marginBottom: 10, lineHeight: 1.6 }}>
              {tr(
                "يمكنك الآن اختبار تحليل الرسائل والمنشن (@) والملخص التنفيذي فوراً قبل تشغيل البوت عبر رفع ملف تصدير محادثة من واتساب.",
                "Test parsing, @mentions, and Executive Summary immediately by uploading an exported WhatsApp .txt chat file."
              )}
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <input value={importGroupName} onChange={e => setImportGroupName(e.target.value)} style={st.input} placeholder={tr("اسم الجروب", "Group name")} />
              <select value={importDept} onChange={e => setImportDept(e.target.value)} style={st.select}>
                {WA_DEPARTMENTS.map(d => <option key={d.id} value={d.id}>{d.icon} {d.labelAr}</option>)}
              </select>
              <label style={{ ...st.actionBtn, background: "#4f46e5", cursor: "pointer" }}>
                📂 {tr("اختر ملف .txt", "Choose .txt File")}
                <input type="file" accept=".txt" onChange={handleImportTxtFile} style={{ display: "none" }} />
              </label>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

const st = {
  heroCard: {
    background: "linear-gradient(135deg, rgba(15,23,42,0.96), rgba(6,78,59,0.52))",
    border: "1px solid #059669",
    borderRadius: 18,
    padding: "18px 20px",
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 14,
  },
  heroIcon: {
    width: 52,
    height: 52,
    borderRadius: 14,
    background: "linear-gradient(135deg, #10b981, #0284c7)",
    display: "grid",
    placeItems: "center",
    fontSize: 26,
    flexShrink: 0,
  },
  pill: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    padding: "3px 10px",
    borderRadius: 999,
    border: "1px solid",
    fontSize: 11,
    fontWeight: 800,
    whiteSpace: "nowrap",
  },
  actionBtn: {
    border: "none",
    color: "#fff",
    borderRadius: 10,
    padding: "9px 14px",
    fontSize: 12,
    fontWeight: 800,
    cursor: "pointer",
    whiteSpace: "nowrap",
  },
  subTabs: {
    display: "flex",
    gap: 8,
    flexWrap: "wrap",
    borderBottom: "1px solid #1e293b",
    paddingBottom: 10,
  },
  subTab: {
    background: "rgba(15,23,42,0.7)",
    border: "1px solid #1e293b",
    color: "#94a3b8",
    borderRadius: 10,
    padding: "8px 14px",
    fontSize: 13,
    fontWeight: 800,
    cursor: "pointer",
  },
  subTabActive: {
    background: "linear-gradient(135deg, #065f46, #0e7490)",
    borderColor: "#10b981",
    color: "#f0fdf4",
  },
  kpiGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
    gap: 10,
  },
  kpiCard: {
    background: "rgba(15,23,42,0.85)",
    border: "1px solid #1e293b",
    borderRadius: 14,
    padding: "12px 14px",
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    cursor: "pointer",
    textAlign: "start",
  },
  filterBar: {
    display: "flex",
    gap: 8,
    flexWrap: "wrap",
    alignItems: "center",
    background: "rgba(15,23,42,0.75)",
    border: "1px solid #1e293b",
    borderRadius: 14,
    padding: 12,
  },
  input: {
    background: "#0f172a",
    border: "1px solid #334155",
    color: "#e2e8f0",
    borderRadius: 9,
    padding: "8px 11px",
    fontSize: 12,
    outline: "none",
  },
  select: {
    background: "#0f172a",
    border: "1px solid #334155",
    color: "#e2e8f0",
    borderRadius: 9,
    padding: "8px 10px",
    fontSize: 12,
    outline: "none",
  },
  panel: {
    background: "rgba(15,23,42,0.88)",
    border: "1px solid #1e293b",
    borderRadius: 16,
    padding: 16,
  },
  subPanel: {
    background: "#0b1220",
    border: "1px solid #1e293b",
    borderRadius: 12,
    padding: 12,
  },
  formGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
    gap: 10,
  },
  cardsGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))",
    gap: 12,
  },
  taskCard: {
    background: "rgba(15,23,42,0.92)",
    border: "1px solid #1e293b",
    borderRadius: 14,
    padding: 14,
    display: "flex",
    flexDirection: "column",
    gap: 10,
  },
  chip: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    padding: "2px 8px",
    borderRadius: 999,
    border: "1px solid",
    fontSize: 11,
    fontWeight: 800,
    whiteSpace: "nowrap",
  },
  mentionBox: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    flexWrap: "wrap",
    background: "rgba(147,51,234,0.16)",
    border: "1px solid rgba(168,85,247,0.45)",
    borderRadius: 9,
    padding: "6px 10px",
    fontSize: 12,
    color: "#e9d5ff",
  },
  smallBtn: {
    border: "1px solid #334155",
    background: "#0f172a",
    color: "#e2e8f0",
    borderRadius: 8,
    padding: "5px 10px",
    fontSize: 11,
    fontWeight: 800,
    cursor: "pointer",
  },
  emptyState: {
    background: "rgba(15,23,42,0.65)",
    border: "1px dashed #334155",
    borderRadius: 14,
    padding: 36,
    textAlign: "center",
    color: "#94a3b8",
  },
}
