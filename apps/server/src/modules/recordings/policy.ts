import type { WeeklySchedule } from "../../db/schema.js";

export type PolicyLike = {
  mode: "off" | "continuous" | "motion" | "scheduled";
  schedule: WeeklySchedule | null;
  manualUntil: Date | null;
};

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

/** Ranges use local server time; an end before start wraps past midnight (e.g. 22:00–06:00). */
export function isWithinSchedule(schedule: WeeklySchedule | null, date: Date): boolean {
  if (!schedule) return false;
  const day = date.getDay();
  const minutes = date.getHours() * 60 + date.getMinutes();
  const today = schedule[String(day) as keyof WeeklySchedule] ?? [];
  const yesterday = schedule[String((day + 6) % 7) as keyof WeeklySchedule] ?? [];
  for (const r of today) {
    const s = toMinutes(r.start);
    const e = toMinutes(r.end);
    if (s === e) return true;
    if (s < e ? minutes >= s && minutes < e : minutes >= s) return true;
  }
  for (const r of yesterday) {
    const s = toMinutes(r.start);
    const e = toMinutes(r.end);
    if (s > e && minutes < e) return true;
  }
  return false;
}

export function isManualActive(policy: Pick<PolicyLike, "manualUntil">, now = new Date()) {
  return Boolean(policy.manualUntil && policy.manualUntil > now);
}

/**
 * Whether MediaMTX should be writing segments right now.
 * Motion mode records continuously into a short-lived buffer; the retention job keeps only
 * segments around motion events, which is what makes pre-event footage possible.
 */
export function shouldRecord(policy: PolicyLike | null | undefined, now = new Date()): boolean {
  if (!policy) return false;
  if (isManualActive(policy, now)) return true;
  switch (policy.mode) {
    case "continuous":
    case "motion":
      return true;
    case "scheduled":
      return isWithinSchedule(policy.schedule, now);
    default:
      return false;
  }
}

export const MOTION_BUFFER_MINUTES = 5;
