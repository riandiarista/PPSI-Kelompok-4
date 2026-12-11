import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRewardWinnerEmail,
  enqueueRewardWinnerNotification,
} from "../src/services/rewardWinnerNotificationService.js";

const base = {
  winnerName: "Budi <b>Santoso</b>",
  periodName: "Semester Ganjil 2026",
  startedAt: "2026-08-01",
  endedAt: "2026-12-10",
  rewardName: "Peminjam Paling Disiplin",
  rewardDescription: "Poin tertinggi pada periode.",
  points: 85,
  level: "teladan",
  onTimeCount: 9,
  participantCount: 24,
  rewardUrl: "https://enventory.test/peminjam/poin",
};

test("email pemenang memuat periode, poin, reward, dan tautan", () => {
  const { subject, text, html } = buildRewardWinnerEmail(base);
  assert.match(subject, /Pemenang Semester Ganjil 2026/);
  assert.match(text, /1 Agustus 2026 – 10 Desember 2026/);
  assert.match(text, /mengungguli 23 peminjam lain/);
  assert.match(text, /Poin periode\s+: 85 poin/);
  assert.match(html, /Peminjam Paling Disiplin/);
  assert.match(html, /Teladan/);
  assert.match(html, /https:\/\/enventory\.test\/peminjam\/poin/);
});

test("nama pemenang di-escape dan pesan Kadep opsional", () => {
  const without = buildRewardWinnerEmail(base);
  assert.ok(!without.html.includes("<b>Santoso</b>"));
  assert.match(without.html, /Budi &lt;b&gt;Santoso&lt;\/b&gt;/);
  assert.ok(!without.html.includes("Pesan dari Ketua Departemen"));

  const withNote = buildRewardWinnerEmail({ ...base, note: "Pertahankan!" });
  assert.match(withNote.html, /Pesan dari Ketua Departemen/);
  assert.match(withNote.text, /"Pertahankan!"/);
});

test("satu-satunya peserta tidak disebut mengungguli peminjam lain", () => {
  const { text } = buildRewardWinnerEmail({ ...base, participantCount: 1 });
  assert.ok(!text.includes("mengungguli"));
  assert.match(text, /poin tertinggi pada periode ini/);
});

test("antrean menolak ID tidak valid dan dilewati saat test", () => {
  assert.deepEqual(enqueueRewardWinnerNotification("abc"), { queued: false, reason: "invalid_award_id" });
  assert.equal(enqueueRewardWinnerNotification(1).reason, "skipped_in_test_context");
});
