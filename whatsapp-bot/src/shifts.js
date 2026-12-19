/**
 * Shift & Cairo-timezone utilities for the 3-shift operational day:
 *   - morning (صباحي)
 *   - evening (مسائي)
 *   - night   (ليلي)
 */

export const DEFAULT_TIMEZONE = process.env.TZ || "Africa/Cairo"

export const DEFAULT_SHIFTS = {
  morning: { labelAr: "صباحي", labelEn: "Morning", start: "07:00", end: "15:00" },
  evening: { labelAr: "مسائي", labelEn: "Evening", start: "15:00", end: "23:00" },
  night:   { labelAr: "ليلي",  labelEn: "Night",   start: "23:00", end: "07:00" },
}

export function getZonedParts(date = new Date(), timeZone = DEFAULT_TIMEZONE) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  })
  const map = {}
  for (const part of fmt.formatToParts(date)) {
    if (part.type !== "literal") map[part.type] = part.value
  }
  const hour = Number(map.hour === "24" ? 0 : map.hour)
  const minute = Number(map.minute)
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour,
    minute,
    totalMinutes: hour * 60 + minute,
    dateStr: `${map.year}-${map.month}-${map.day}`,
    timeStr: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
  }
}

function parseHM(hm, fallback) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hm || "").trim())
  if (!m) return fallback
  return Number(m[1]) * 60 + Number(m[2])
}

function inRange(nowMin, startMin, endMin) {
  if (startMin === endMin) return true
  if (startMin < endMin) return nowMin >= startMin && nowMin < endMin
  // Overnight shift (e.g. 23:00 → 07:00)
  return nowMin >= startMin || nowMin < endMin
}

export function getShiftForDate(date = new Date(), shiftsConfig = DEFAULT_SHIFTS, timeZone = DEFAULT_TIMEZONE) {
  const parts = getZonedParts(date, timeZone)
  const merged = {
    morning: { ...DEFAULT_SHIFTS.morning, ...(shiftsConfig?.morning || {}) },
    evening: { ...DEFAULT_SHIFTS.evening, ...(shiftsConfig?.evening || {}) },
    night:   { ...DEFAULT_SHIFTS.night,   ...(shiftsConfig?.night || {}) },
  }

  for (const key of ["morning", "evening", "night"]) {
    const startMin = parseHM(merged[key].start, 0)
    const endMin = parseHM(merged[key].end, 0)
    if (inRange(parts.totalMinutes, startMin, endMin)) {
      // If overnight night shift and hour is before end (e.g. 00:00–06:59), operational day is the previous calendar date
      let opDateStr = parts.dateStr
      if (key === "night" && startMin > endMin && parts.totalMinutes < endMin) {
        const prev = new Date(date.getTime() - 24 * 60 * 60 * 1000)
        opDateStr = getZonedParts(prev, timeZone).dateStr
      }
      return {
        shift: key,
        labelAr: merged[key].labelAr,
        labelEn: merged[key].labelEn,
        reportDate: opDateStr,
        calendarDate: parts.dateStr,
        timeStr: parts.timeStr,
      }
    }
  }

  return {
    shift: "morning",
    labelAr: merged.morning.labelAr,
    labelEn: merged.morning.labelEn,
    reportDate: parts.dateStr,
    calendarDate: parts.dateStr,
    timeStr: parts.timeStr,
  }
}

export function shiftToArabic(shift) {
  if (shift === "morning") return "صباحي"
  if (shift === "evening") return "مسائي"
  if (shift === "night") return "ليلي"
  if (shift === "daily_summary") return "ملخص الـ 3 شيفتات"
  return shift || "غير محدد"
}

export function formatShortDateAr(dateStr) {
  if (!dateStr) return ""
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr))
  if (!m) return String(dateStr)
  return `${m[3]}/${m[2]}/${m[1]}`
}
