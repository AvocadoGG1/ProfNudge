/** Nudges go out the day after term end (+1), +8 days and +22 days. */
export const NUDGE_OFFSETS = [1, 8, 22];
export const MAX_NUDGES = NUDGE_OFFSETS.length;

/** Never email about the same professor twice within this many days, even when catching up. */
export const MIN_GAP_DAYS = 7;

const addDays = (isoDate: string, days: number) => {
  const d = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

const isDate = (iso: string) =>
  /^\d{4}-\d{2}-\d{2}/.test(iso) && !Number.isNaN(Date.parse(`${iso.slice(0, 10)}T00:00:00Z`));

/**
 * Is the next nudge for this professor due on `today` (YYYY-MM-DD)?
 * It is due once end date + its offset has passed AND at least MIN_GAP_DAYS have
 * passed since the last nudge, so a professor tracked late (or a missed cron run)
 * doesn't get several nudges on back-to-back days.
 * Values no real row should have are never due: one bad row must not throw and stop the whole job.
 */
export function isDue(endDate: string, nudgesSent: number, lastNudgedAt: string | null, today: string): boolean {
  if (!Number.isInteger(nudgesSent) || nudgesSent < 0 || nudgesSent >= MAX_NUDGES) return false;
  if (!isDate(endDate) || (lastNudgedAt && !isDate(lastNudgedAt))) return false;
  if (addDays(endDate, NUDGE_OFFSETS[nudgesSent]!) > today) return false;
  return !lastNudgedAt || addDays(lastNudgedAt, MIN_GAP_DAYS) <= today;
}
