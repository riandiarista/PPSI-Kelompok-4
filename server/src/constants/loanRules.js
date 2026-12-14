export const LOAN_RULES = Object.freeze({
  MAX_DURATION_DAYS: 7,
  MAX_ADVANCE_DAYS: 30,
  MAX_PURPOSE_LENGTH: 500,
});

export const WIB_OFFSET = "+07:00";

export const RETURN_DEADLINE_HOUR_WIB = 16;

export function dueAtFromPlannedEnd(plannedEndAt) {
  const endMs = new Date(plannedEndAt).getTime();
  if (!Number.isFinite(endMs)) throw new Error("planned_end_at tidak valid");
  const lastDayWib = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date(endMs - 1));
  const hh = String(RETURN_DEADLINE_HOUR_WIB).padStart(2, "0");
  return new Date(`${lastDayWib}T${hh}:00:00${WIB_OFFSET}`);
}
