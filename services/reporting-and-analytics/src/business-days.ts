/**
 * specs/005: the monthly attendance report is due on the third business day of the following month
 * (R.S.G. 326-2017-MINEDU, numeral 6.2.1). Business days are Monday to Friday minus the non-working
 * dates in the calendar. Lima has no daylight saving time, so its day ends at 05:00 UTC.
 */
export const BUSINESS_DAYS_TO_REMIT = 3;
const PERIOD = /^(\d{4})-(0[1-9]|1[0-2])$/;
const LIMA_OFFSET_HOURS = 5;

export type DeadlineStatus = "A_TIEMPO" | "FUERA_DE_PLAZO" | "EN_PLAZO" | "VENCIDO";

export interface RemissionDeadline {
  /** Deadline date (YYYY-MM-DD, Lima). */
  date: string;
  /** First instant after the deadline day in Lima. */
  endsAt: Date;
}

export function remissionDeadline(period: string, nonWorking: ReadonlySet<string>): RemissionDeadline {
  const match = PERIOD.exec(period);
  if (!match) throw new RangeError(`Invalid period ${period}; expected YYYY-MM`);
  // Day 1 of the following month (Date.UTC normalizes month 12 to January of the next year).
  const day = new Date(Date.UTC(Number(match[1]), Number(match[2]), 1));
  let counted = 0;
  for (;;) {
    const iso = day.toISOString().slice(0, 10);
    const weekday = day.getUTCDay();
    if (weekday !== 0 && weekday !== 6 && !nonWorking.has(iso)) counted += 1;
    if (counted === BUSINESS_DAYS_TO_REMIT) {
      const endsAt = new Date(day);
      endsAt.setUTCDate(endsAt.getUTCDate() + 1);
      endsAt.setUTCHours(LIMA_OFFSET_HOURS);
      return { date: iso, endsAt };
    }
    day.setUTCDate(day.getUTCDate() + 1);
  }
}

/** A_TIEMPO / FUERA_DE_PLAZO once the first version exists; EN_PLAZO / VENCIDO before that. */
export function classifyDeadline(deadline: RemissionDeadline, firstSubmittedAt: Date | null, now: Date): DeadlineStatus {
  if (firstSubmittedAt) return firstSubmittedAt < deadline.endsAt ? "A_TIEMPO" : "FUERA_DE_PLAZO";
  return now < deadline.endsAt ? "EN_PLAZO" : "VENCIDO";
}
