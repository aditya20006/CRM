/**
 * Reads the absence window out of an automatic out-of-office reply, without a
 * model. Handles the common shapes:
 *   "from August 10 through August 21"
 *   "returning Monday, April 13"
 *   "on Monday-Tuesday and returning Wednesday morning"
 * Returns inclusive YYYY-MM-DD dates, or null when no window can be read.
 */

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTH_DAY = String.raw`(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?`;
const WEEKDAY = String.raw`(sunday|monday|tuesday|wednesday|thursday|friday|saturday)`;

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);

function monthDay(month: string, day: string, ref: Date) {
  const m = MONTHS.indexOf(month.slice(0, 3).toLowerCase());
  if (m < 0) return null;
  let d = utc(ref.getUTCFullYear(), m, Number(day));
  // "Jan 4" written in December means next year.
  if (d.getTime() < addDays(ref, -60).getTime()) d = utc(ref.getUTCFullYear() + 1, m, Number(day));
  return d;
}

/** The first given weekday on or after `from`. */
function nextWeekday(name: string, from: Date, strictlyAfter = false) {
  const target = DAYS.indexOf(name.toLowerCase());
  let d = strictlyAfter ? addDays(from, 1) : from;
  for (let i = 0; i < 7 && d.getUTCDay() !== target; i++) d = addDays(d, 1);
  return d;
}

export function parseOutOfOffice(body: string, sentAt: Date | string): { start: string; end: string } | null {
  const sent = new Date(sentAt);
  if (Number.isNaN(sent.getTime())) return null;
  const today = utc(sent.getUTCFullYear(), sent.getUTCMonth(), sent.getUTCDate());
  // Ignore the quoted message below the reply.
  const text = body.split(/\n\s*On .{5,80}wrote:|\nOn (Mon|Tue|Wed|Thu|Fri|Sat|Sun),/)[0];

  // 1) Explicit range: "from August 10 through August 21"
  const range = new RegExp(`${MONTH_DAY}\\s*(?:through|thru|to|until|till|-|–)\\s*(?:${MONTH_DAY}|(\\d{1,2})\\b)`, "i").exec(text);
  if (range) {
    const start = monthDay(range[1], range[2], today);
    const end = range[3] ? monthDay(range[3], range[4], today) : start && utc(start.getUTCFullYear(), start.getUTCMonth(), Number(range[5]));
    if (start && end && end >= start) return { start: ymd(start), end: ymd(end) };
  }

  // 2) A weekday range: "on Monday-Tuesday"
  const days = new RegExp(`${WEEKDAY}\\s*(?:-|–|to|through|and)\\s*${WEEKDAY}`, "i").exec(text);
  let start: Date | null = null;
  let end: Date | null = null;
  if (days) {
    start = nextWeekday(days[1], today);
    end = nextWeekday(days[2], start);
  }

  // 3) Return date: "returning Monday, April 13" / "back on Wednesday"
  const ret = new RegExp(`(?:returning|return|back)(?:\\s+on)?\\s+(?:${WEEKDAY}[,]?\\s*)?(?:${MONTH_DAY})?`, "i").exec(text);
  if (ret && (ret[1] || ret[2])) {
    const back = ret[2] ? monthDay(ret[2], ret[3], today) : nextWeekday(ret[1], today, true);
    if (back) {
      start ??= today;
      end ??= addDays(back, -1);
    }
  }

  if (start && end && end >= start) return { start: ymd(start), end: ymd(end) };
  return null;
}
