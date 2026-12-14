
import "dotenv/config";
import cron from "node-cron";
import app from "./app.js";
import { startReminderScheduler } from "./services/reminderService.js";
import { finalizeExpiredRewardPeriods } from "./services/rewardAdminService.js";
import { warnIfClientUrlMisconfigured } from "./services/kadepNotificationService.js";

const PORT = process.env.PORT || 5000;

async function finalizeRewardPeriods() {
  try {
    await finalizeExpiredRewardPeriods();
  } catch (err) {
    console.error("Gagal memeriksa periode reward yang berakhir:", err.message);
  }
}

app.listen(PORT, () => {
  console.log(`Enventory API running on http://localhost:${PORT}`);
  warnIfClientUrlMisconfigured();
  startReminderScheduler();
  // Pemeriksaan berikutnya juga mengambil periode yang terlewat saat server berhenti.
  cron.schedule("* * * * *", finalizeRewardPeriods, { timezone: "Asia/Jakarta", noOverlap: true });
  void finalizeRewardPeriods();
});
