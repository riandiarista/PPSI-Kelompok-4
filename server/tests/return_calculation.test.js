import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateLateDays,
  getItemStatusAfterReturn,
} from "../src/services/returnService.js";
import { dueAtFromPlannedEnd } from "../src/constants/loanRules.js";

test("Jatuh tempo = Hari H (hari terakhir pinjam) pukul 16:00 WIB, bukan 00:00 hari berikutnya", () => {
  // Pinjam 23 Nov selama 3 hari -> planned_end_at eksklusif 26 Nov 00:00 WIB
  const plannedEnd = "2026-11-26T00:00:00+07:00";
  const due = dueAtFromPlannedEnd(plannedEnd);
  assert.equal(due.toISOString(), "2026-11-25T09:00:00.000Z"); // 25 Nov 16:00 WIB

  // Kembali 25 Nov 15:59 WIB -> tepat waktu; 16:00 tepat -> tepat waktu; 16:01 -> terlambat 1 hari
  assert.equal(calculateLateDays(due, "2026-11-25T15:59:00+07:00"), 0);
  assert.equal(calculateLateDays(due, "2026-11-25T16:00:00+07:00"), 0);
  assert.equal(calculateLateDays(due, "2026-11-25T16:01:00+07:00"), 1);
  // 25 Nov 23:00 WIB dulu dianggap tepat waktu (batas lama 00:00), sekarang terlambat
  assert.equal(calculateLateDays(due, "2026-11-25T23:00:00+07:00"), 1);

  // Tidak bergantung pada zona waktu proses: input Date / string UTC memberi hasil yang sama
  assert.equal(dueAtFromPlannedEnd(new Date("2026-11-25T17:00:00.000Z")).toISOString(), "2026-11-25T09:00:00.000Z");
});

test("Perhitungan hari keterlambatan membulatkan hari parsial ke atas", () => {
  const dueAt = "2026-11-18T10:00:00.000Z";

  assert.equal(calculateLateDays(dueAt, "2026-11-18T10:00:00.000Z"), 0);
  assert.equal(calculateLateDays(dueAt, "2026-11-18T10:00:01.000Z"), 1);
  assert.equal(calculateLateDays(dueAt, "2026-11-19T10:00:00.000Z"), 1);
  assert.equal(calculateLateDays(dueAt, "2026-11-20T10:00:01.000Z"), 3);
  assert.throws(() => calculateLateDays(dueAt, "waktu-tidak-valid"), /Format waktu/);
});

test("Status barang mengikuti kondisi saat dikembalikan", () => {
  assert.equal(getItemStatusAfterReturn("good"), "available");
  assert.equal(getItemStatusAfterReturn("minor_damage"), "maintenance");
  assert.equal(getItemStatusAfterReturn("major_damage"), "unavailable");
});
