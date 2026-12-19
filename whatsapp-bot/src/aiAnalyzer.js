import { shiftToArabic, formatShortDateAr } from "./shifts.js"

const GEMINI_API_KEY = () => (process.env.GEMINI_API_KEY || "").trim()
const GEMINI_MODEL = () => (process.env.GEMINI_MODEL || "gemini-2.0-flash").trim()

const DEPT_LABELS = {
  maintenance: "صيانة",
  operations: "تشغيل",
  security: "أمن",
  housekeeping: "نظافة",
  safety: "سيفتي",
  landscape: "لاندسكيب",
  other: "تشغيل عام",
}

export function deptToArabic(dept) {
  return DEPT_LABELS[dept] || dept || "تشغيل عام"
}

/**
 * Rule-based Egyptian/Arabic operational message analyzer (fallback & pre-filter)
 */
function ruleBasedAnalyzeMessage({ text, quotedText, groupDept, hasMentions, mediaType }) {
  const raw = String(text || "").trim()
  const lower = raw.toLowerCase()
  const combined = `${raw} ${quotedText || ""}`.toLowerCase()

  const closeRegex = /(^|[\s,،.!])(تم|خلص|خلصت|خلصنا|اتقفل|اتفقل|اتصلح|اتنفذ|انتهى|منجز|تم التنفيذ|تم الاصلاح|تم الإصلاح|تم التقفيل|done|closed|fixed|solved|completed)([\s,،.!]|$)/i
  const progressRegex = /(جاري|شغال|شغالين|في الطريق|تحت التنفيذ|لسه شغال|متابع|مستني|قطعة غيار|بانتظار|تحت الفحص|working|in[\s-]?progress|pending|waiting)/i
  const issueRegex = /(عطل|مكسور|كسر|تسريب|مشكلة|ملاحظة|بلاغ|أوردر|اوردر|تغيير|صيانة|تنظيف|نضافة|نظافة|انقطاع|فاصل|طافي|طفاية|خطر|سيفتي|كاميرا|بوابة|حمام|تكييف|لمبة|كشاف|موتور|مضخة|أسانسير|اسانسير|مصعد|باب|قفل|مطلوب|لازم|يرجى|عايزين|شوف|راجع|تعديل|تركيب|فحص|اصلاح|إصلاح|حريق|دخان|ريحة|زبالة|قمامة|ميه|ماء|رطوبة|issue|fault|leak|broken|repair|clean|safety|urgent|wo\b)/i
  const urgentRegex = /(عاجل|طارئ|خطر|حريق|دخان|ماس كهربائي|توقف تام|غرق|انقطاع كامل|فورا|فوراً|اسعاف|إسعاف|urgent|emergency|critical|fire|hazard)/i
  const chatterRegex = /^(صباح الخير|صباح النور|مساء الخير|مساء النور|السلام عليكم|وعليكم السلام|تمام|أوك|اوك|ok|👍|🙏|✅|شكرا|شكراً|الله ينور|تسلم|تسلم ايدك|ماشي|حاضر|يعطيك العافية|جزاك الله خيرا)[!.\s🙏👍❤️🌹]*$/i

  // Detect department & category
  let dept = groupDept || "operations"
  let category = "عام"

  if (/(كهربا|لمبة|كشاف|فيشة|بريزة|لوحة|قاطع|ماس|اضاءة|إضاءة|تيار|كابل|إنارة)/.test(combined)) {
    dept = groupDept === "operations" ? "maintenance" : dept
    category = "كهرباء"
  } else if (/(سباك|تسريب|مياه|ميه|صرف|حوض|حنفية|محبس|سيفون|ماسورة|بلاعة|طلمبة|مضخة|شطاف)/.test(combined)) {
    dept = groupDept === "operations" ? "maintenance" : dept
    category = "سباكة"
  } else if (/(تكييف|تبريد|تشيلر|فريون|دكت|فان كويل|مروحة|hvac|ac\b)/.test(combined)) {
    dept = groupDept === "operations" ? "maintenance" : dept
    category = "تكييف"
  } else if (/(اسانسير|أسانسير|مصعد|موتور|ميكانيك|سلم كهرب|مولد|طرمبة)/.test(combined)) {
    dept = groupDept === "operations" ? "maintenance" : dept
    category = "ميكانيكا ومصاعد"
  } else if (/(بلاط|سيراميك|دهان|حائط|باب|زجاج|قفل|مقبض|كالون|سقف|تشطيب|مدني|مفصلة)/.test(combined)) {
    dept = groupDept === "operations" ? "maintenance" : dept
    category = "مدني وتشطيبات"
  } else if (/(نظاف|نضاف|زبال|قمام|مسح|غسيل|معطر|مناديل|صابون|حمام|هاوس|housekeeping)/.test(combined)) {
    dept = "housekeeping"
    category = "نظافة"
  } else if (/(امن|أمن|كاميرا|بوابة|جارد|دخول|مخالفة|باركنج|جراج|حراسة|cctv)/.test(combined)) {
    dept = "security"
    category = "أمن وكاميرات"
  } else if (/(سيفتي|سلامة|طفاية|حريق|خروج|طوارئ|خطر|دخان|انذار|إنذار|safety|ppe)/.test(combined)) {
    dept = "safety"
    category = "سيفتي وسلامة"
  } else if (/(زراعة|لاندسكيب|ري|شجر|نجيلة|نبات)/.test(combined)) {
    dept = "landscape"
    category = "لاندسكيب"
  }

  // Location hint extraction
  const locMatch = raw.match(/((?:حمام\s+)?الدور\s+(?:الأول|الاول|الثاني|التاني|الثالث|التالت|الرابع|الخامس|الأرضي|الارضي|\S+)|مبنى\s+\S+|بيزمنت\s*\S*|جراج\s*\S*|بوابة\s+\S+|مدخل\s+\S+|حمام\s+\S+|غرفة\s+\S+|مكتب\s+\S+|وحدة\s+\S+|سطح|ممر\s+\S+)/i)
  const location = locMatch ? locMatch[1].trim() : ""

  const priority = urgentRegex.test(combined) ? "urgent" : "normal"

  // Short greetings / pure chatter
  if (!raw && mediaType === "text") {
    return { action: "ignore", reason: "empty", confidence: 1 }
  }
  if (raw && chatterRegex.test(raw) && !quotedText && !hasMentions) {
    return { action: "ignore", reason: "chatter", confidence: 0.9 }
  }

  // Explicit closure of a quoted/existing task
  if (closeRegex.test(lower) && (quotedText || raw.length <= 60)) {
    return {
      action: "close_task",
      status: "done",
      dept,
      category,
      location,
      priority,
      summary: raw.slice(0, 120) || "تم الإغلاق",
      confidence: quotedText ? 0.9 : 0.72,
    }
  }

  // Status update -> in progress
  if (progressRegex.test(lower) && (quotedText || !issueRegex.test(lower))) {
    return {
      action: "update_task",
      status: "in_progress",
      dept,
      category,
      location,
      priority,
      summary: raw.slice(0, 140),
      confidence: quotedText ? 0.85 : 0.68,
    }
  }

  // Mentioned handoff or new operational task / fault / media report
  const isMedia = mediaType === "image" || mediaType === "audio" || mediaType === "video"
  if (hasMentions || issueRegex.test(lower) || (isMedia && raw.length > 0)) {
    const cleanTitle = raw.replace(/@\d{6,}/g, "").replace(/\s+/g, " ").trim().slice(0, 90)
    return {
      action: "create_task",
      status: "open",
      title: cleanTitle || (mediaType === "image" ? `بلاغ مصوّر (${category})` : mediaType === "audio" ? `بلاغ صوتي (${category})` : `مهمة ${category}`),
      description: raw || "",
      dept,
      category,
      location,
      priority,
      confidence: hasMentions || issueRegex.test(lower) ? 0.82 : 0.65,
    }
  }

  return { action: "ignore", reason: "no_task_signal", confidence: 0.6 }
}

async function callGeminiJSON(parts, systemInstruction) {
  const apiKey = GEMINI_API_KEY()
  if (!apiKey) return null

  const model = GEMINI_MODEL()
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`

  const body = {
    systemInstruction: systemInstruction
      ? { parts: [{ text: systemInstruction }] }
      : undefined,
    contents: [{ role: "user", parts }],
    generationConfig: {
      temperature: 0.15,
      responseMimeType: "application/json",
    },
  }

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25000),
  })

  if (!res.ok) {
    const errText = await res.text().catch(() => "")
    throw new Error(`Gemini API ${res.status}: ${errText.slice(0, 200)}`)
  }

  const data = await res.json()
  const textOut = data?.candidates?.[0]?.content?.parts?.[0]?.text
  if (!textOut) return null
  return JSON.parse(textOut)
}

/**
 * Analyze a single WhatsApp operational group message (with optional quoted text & media)
 */
export async function analyzeMessage({
  text,
  quotedText = "",
  groupName = "",
  groupDept = "operations",
  senderName = "",
  mentionedNames = [],
  openTasksContext = [],
  mediaBuffer = null,
  mediaMimeType = null,
  mediaType = "text",
}) {
  const hasMentions = mentionedNames.length > 0
  const apiKey = GEMINI_API_KEY()

  if (!apiKey) {
    return {
      ...ruleBasedAnalyzeMessage({ text, quotedText, groupDept, hasMentions, mediaType }),
      engine: "rules",
    }
  }

  try {
    const openListStr = openTasksContext.slice(0, 15).map(t => (
      `- id="${t.id}" | title="${t.title}" | dept=${t.dept} | status=${t.status} | assignee="${t.assigneeName || "غير محدد"}"`
    )).join("\n")

    const systemPrompt = `أنت محلل عمليات تشغيلية محترف لمركز تجاري وإداري في مصر (صيانة، تشغيل، أمن، نظافة/هاوس كيبنج، سيفتي، لاندسكيب).
مهمتك تحليل رسالة واردة من جروب واتساب تشغيلي وتصنيفها بدقة عالية، مع فهم اللهجة المصرية العامية.
أعد كائن JSON فقط بالحقول التالية:
{
  "action": "create_task" | "update_task" | "close_task" | "ignore",
  "matchedTaskId": "معرف المهمة المفتوحة إن كان الرد تحديثاً أو إغلاقاً لمهمة قائمة، أو null",
  "title": "عنوان مختصر وواضح للمهمة بالعربية الفصحى المبسطة (إن كانت create_task)",
  "description": "وصف مختصر شامل (وإن كان فويس نوت اكتب ملخص/تفريغ واضح لما ورد في الصوت، وإن كانت صورة صف العطل الظاهر)",
  "dept": "maintenance" | "operations" | "security" | "housekeeping" | "safety" | "landscape" | "other",
  "category": "فئة مثل: كهرباء / سباكة / تكييف / ميكانيكا ومصاعد / مدني وتشطيبات / نظافة / أمن وكاميرات / سيفتي وسلامة / لاندسكيب / تشغيل عام",
  "location": "الموقع أو المبنى أو الدور إن ذُكر، وإلا نص فارغ",
  "priority": "urgent" | "normal" | "low",
  "status": "open" | "in_progress" | "done",
  "summary": "ملخص من سطر واحد للحدث",
  "confidence": 0.0
}
قواعد صارمة:
- التحيات والضحك والدردشة غير التشغيلية => "ignore".
- ردود مثل "تم" / "خلصت" / "اتقفل" / "اتصلح" / صورة بعد الإصلاح مرتبطة ببلاغ مفتوح => "close_task".
- ردود مثل "جاري" / "شغالين" / "مستني قطعة غيار" / "في الطريق" => "update_task" مع status="in_progress".
- أي بلاغ عطل أو أوردر صيانة أو تكليف بـ @mention أو طلب تشغيلي جديد => "create_task" مع status="open".`

    const userText = [
      `الجروب: ${groupName} (القسم الافتراضي: ${groupDept})`,
      `الراسل: ${senderName || "غير معروف"}`,
      hasMentions ? `الأشخاص المعمول لهم منشن (@): ${mentionedNames.join("، ")}` : `منشن: لا يوجد`,
      quotedText ? `رداً على رسالة: "${quotedText}"` : "",
      `الرسالة الحالية (${mediaType}): "${text || "(بدون نص)"}"`,
      openListStr ? `أحدث المهام المفتوحة في هذا الجروب:\n${openListStr}` : `لا توجد مهام مفتوحة حالياً في هذا الجروب.`,
    ].filter(Boolean).join("\n")

    const parts = [{ text: userText }]
    if (mediaBuffer && mediaMimeType && mediaBuffer.length <= 4 * 1024 * 1024) {
      parts.push({
        inlineData: {
          mimeType: mediaMimeType,
          data: mediaBuffer.toString("base64"),
        },
      })
    }

    const parsed = await callGeminiJSON(parts, systemPrompt)
    if (parsed && ["create_task", "update_task", "close_task", "ignore"].includes(parsed.action)) {
      return {
        ...parsed,
        dept: parsed.dept || groupDept || "operations",
        category: parsed.category || deptToArabic(parsed.dept || groupDept),
        location: parsed.location || "",
        priority: ["urgent", "normal", "low"].includes(parsed.priority) ? parsed.priority : "normal",
        engine: "gemini",
      }
    }
  } catch (err) {
    console.warn("[aiAnalyzer] Gemini fallback to rules:", err.message)
  }

  return {
    ...ruleBasedAnalyzeMessage({ text, quotedText, groupDept, hasMentions, mediaType }),
    engine: "rules",
  }
}

/**
 * Generate an end-of-3-shifts (or per-shift) executive summary report
 */
export async function generateExecutiveSummary({ reportDate, shiftLabel, stats, openSample, doneSample }) {
  const byDeptText = Object.entries(stats.byDept || {})
    .map(([k, v]) => `${deptToArabic(k)}: إجمالي ${v.total} (منجز ${v.done}، مفتوح ${v.open}، جاري ${v.inProgress}، متأخر ${v.overdue})`)
    .join("\n")

  const byCatText = Object.entries(stats.byCategory || {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([k, v]) => `${k}: ${v}`)
    .join(" | ")

  const apiKey = GEMINI_API_KEY()
  if (apiKey) {
    try {
      const prompt = `اكتب ملخصاً تنفيذياً عربياً رسمياً ومختصراً باللهجة الإدارية الواضحة لتقرير ${shiftLabel} ليوم ${formatShortDateAr(reportDate)}.
الأرقام الفعلية:
- إجمالي المهام/الأوردرات: ${stats.total}
- أوردرات الصيانة: ${stats.maintenanceCount}
- المنجز: ${stats.done}
- المفتوح: ${stats.open}
- جاري التنفيذ: ${stats.inProgress}
- المتأخر من أيام سابقة: ${stats.overdue}
- التكليفات بمنشن (@): ${stats.mentionTotal} (المفتوح منها: ${stats.mentionOpen})
التوزيع حسب القسم:
${byDeptText || "لا توجد بيانات"}
أبرز الفئات: ${byCatText || "لا توجد بيانات"}
أمثلة المهام المفتوحة الحالية:
${(openSample || []).slice(0, 12).map(t => `- [${deptToArabic(t.dept)}] ${t.title} (${t.assigneeName || "غير مسند"} - ${t.reportDate})`).join("\n") || "لا يوجد"}

أعد كائن JSON فقط بهذا الشكل:
{
  "executiveSummary": "فقرة تنفيذية واضحة من 3 إلى 5 جمل تلخص الأداء ونسبة الإغلاق وأهم الملاحظات",
  "openOperationalHighlights": ["أهم بند تشغيلي مفتوح 1", "بند 2", "..."],
  "recommendations": ["توصية عملية 1", "توصية 2"]
}`
      const parsed = await callGeminiJSON([{ text: prompt }])
      if (parsed?.executiveSummary) {
        return {
          executiveSummary: parsed.executiveSummary,
          openOperationalHighlights: Array.isArray(parsed.openOperationalHighlights) ? parsed.openOperationalHighlights : [],
          recommendations: Array.isArray(parsed.recommendations) ? parsed.recommendations : [],
          engine: "gemini",
        }
      }
    } catch (err) {
      console.warn("[aiAnalyzer] Summary Gemini fallback:", err.message)
    }
  }

  // Crisp structured fallback summary
  const closureRate = stats.total > 0 ? Math.round((stats.done / stats.total) * 100) : 0
  const pendingTotal = stats.open + stats.inProgress + stats.overdue
  const topCat = Object.entries(stats.byCategory || {}).sort((a, b) => b[1] - a[1])[0]

  const summaryLines = [
    `خلال ${shiftLabel} (${formatShortDateAr(reportDate)}) تم تسجيل إجمالي ${stats.total} مهمة/بلاغ تشغيلي (منها ${stats.maintenanceCount} أوردر صيانة).`,
    `تم إغلاق ${stats.done} بند بنسبة إنجاز ${closureRate}%، ويتبقى ${pendingTotal} بند قيد المتابعة (${stats.open} مفتوح، ${stats.inProgress} جاري، ${stats.overdue} متأخر من أيام سابقة).`,
  ]
  if (topCat) {
    summaryLines.push(`أعلى فئة تسجيلاً كانت "${topCat[0]}" بـ ${topCat[1]} بند.`)
  }
  if (stats.mentionOpen > 0) {
    summaryLines.push(`يوجد ${stats.mentionOpen} تكليف مباشر بمنشن (@) لم يُغلق بعد ويحتاج متابعة مع المسؤولين.`)
  }

  const highlights = (openSample || []).slice(0, 6).map(t => (
    `${deptToArabic(t.dept)}: ${t.title} — ${t.assigneeName || "الفريق"} (من يوم ${formatShortDateAr(t.reportDate)})`
  ))

  const recommendations = []
  if (stats.overdue > 0) recommendations.push(`إعطاء أولوية قصوى لإغلاق ${stats.overdue} بند متأخر من أيام سابقة.`)
  if (stats.mentionOpen > 0) recommendations.push(`متابعة التكليفات الموجهة بمنشن (${stats.mentionOpen} بند مفتوح).`)
  if (stats.maintenanceCount > 0 && closureRate < 70) recommendations.push("مراجعة توزيع فرق الصيانة بين الشيفتات لرفع نسبة الإغلاق.")
  if (!recommendations.length) recommendations.push("الاستمرار على نفس وتيرة المتابعة والتوثيق بالرد على البلاغات عند الإغلاق.")

  return {
    executiveSummary: summaryLines.join(" "),
    openOperationalHighlights: highlights,
    recommendations,
    engine: "rules",
  }
}

export { shiftToArabic }
