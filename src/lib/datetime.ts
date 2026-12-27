const ZONE = "Asia/Qatar";

function qatarParts(at: Date | string | number) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "numeric",
    minute: "2-digit",
    hourCycle: "h12",
  }).formatToParts(new Date(at));
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return {
    day: pick("day"),
    month: pick("month"),
    year: pick("year"),
    hour: pick("hour"),
    minute: pick("minute"),
    dayPeriod: pick("dayPeriod").toLowerCase(),
  };
}

/** Calendar day in Qatar: dd-mm-yyyy */
export function formatQatarDate(at: Date | string | number) {
  const { day, month, year } = qatarParts(at);
  return `${day}-${month}-${year}`;
}

/** Date and time in Qatar: dd-mm-yyyy h:mm am/pm */
export function formatQatarDateTime(at: Date | string | number) {
  const { day, month, year, hour, minute, dayPeriod } = qatarParts(at);
  return `${day}-${month}-${year} ${hour}:${minute} ${dayPeriod}`;
}

export type OrderArrivalLang = "en" | "ar";
export type OrderArrivalStyle = "list" | "detail";

function qatarArrivalParts(at: Date | string | number, lang: OrderArrivalLang) {
  const parts = new Intl.DateTimeFormat(lang === "ar" ? "ar" : "en-GB", {
    timeZone: ZONE,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hourCycle: "h12",
    numberingSystem: "latn",
  }).formatToParts(new Date(at));
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  const clock = lang === "en" ? qatarParts(at) : null;
  return {
    day: pick("day"),
    month: pick("month").replace(/\.$/, ""),
    hour: clock?.hour ?? pick("hour"),
    minute: clock?.minute ?? pick("minute"),
    dayPeriod: clock?.dayPeriod ?? pick("dayPeriod"),
  };
}

/** Compact Live orders arrival stamp in Qatar. List today is clock only. */
export function formatOrderArrival(
  at: Date | string | number,
  now: Date | string | number,
  lang: OrderArrivalLang,
  style: OrderArrivalStyle,
) {
  const sameDay = qatarDateTimeParts(at).date === qatarDateTimeParts(now).date;
  const { day, month, hour, minute, dayPeriod } = qatarArrivalParts(at, lang);
  const time = `${hour}:${minute} ${dayPeriod}`;
  if (!sameDay)
    return lang === "ar"
      ? `${day} ${month}، ${time}`
      : `${day} ${month}, ${time}`;
  if (style === "list") return time;
  return lang === "ar" ? `اليوم، ${time}` : `Today, ${time}`;
}

function pad(value: number) {
  return String(value).padStart(2, "0");
}

/** Qatar calendar date and 24-hour time for date and time inputs. */
export function qatarDateTimeParts(at: Date | string | number) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(at));
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return {
    date: `${pick("year")}-${pick("month")}-${pick("day")}`,
    time: `${pick("hour")}:${pick("minute")}`,
  };
}

/** Interpret a Qatar date and time as an ISO instant. Qatar stays UTC+3. */
export function isoFromQatarDateTime(date: string, time: string) {
  if (!date || !time) return "";
  const parsed = new Date(`${date}T${time}:00+03:00`);
  if (Number.isNaN(parsed.getTime())) return "";
  const parts = qatarDateTimeParts(parsed);
  return parts.date === date && parts.time === time ? parsed.toISOString() : "";
}

/** Qatar 23:59 on the calendar day `daysFromNow` after `now`. */
export function qatarEndOfDay(daysFromNow: number, now = new Date()) {
  const { date } = qatarDateTimeParts(now);
  const [year, month, day] = date.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + daysFromNow));
  return {
    date: `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`,
    time: "23:59",
  };
}
