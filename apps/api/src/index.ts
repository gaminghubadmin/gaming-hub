import { buildApp } from "./app";
import { env } from "./env";
import { prisma } from "@gaming-hub/db"; // API Server Entrypoint
import { verifySmtpConnection } from "./services/emailTransport";

const SCHEDULE_INTERVAL_MS = 15 * 60 * 1000;
const TOURNAMENT_SCHEDULER_INTERVAL_MS = 15 * 1000; // 15 seconds for tournament recovery

async function main() {
  const app = buildApp();

  try {
    await prisma.$connect();
    app.log.info("Database connected");

    // Non-fatal SMTP connection check on startup when EMAIL_PROVIDER=smtp.
    // Logs success or a warning but never crashes the API (req 15).
    if (env.EMAIL_PROVIDER === "smtp") {
      void verifySmtpConnection({
        info: (msg) => app.log.info(msg),
        warn: (msg) => app.log.warn(msg),
      });
    }

    // Perform crash-safe tournament state recovery & resume immediately on startup
    void import("./services/tournamentRecoveryService")
      .then(({ TournamentRecoveryService }) => TournamentRecoveryService.recoverAllTournamentStates())
      .then((summary) => app.log.info({ summary }, "Tournament crash recovery completed on startup"))
      .catch((err) => app.log.error({ err }, "Tournament crash recovery failed on startup"));
  } catch (error) {
    app.log.error({ error }, "Failed to connect to database");
    process.exit(1);
  }

  try {
    await app.listen({ port: env.PORT, host: "0.0.0.0" });
  } catch (error) {
    app.log.error({ error }, "Failed to start server");
    process.exit(1);
  }

  // Scheduled maintenance (tournament statuses, expired coupons, etc.). The
  // automation service guards against overlap, so a slow run is safe.
  const scheduler = setInterval(() => {
    void import("./services/automation")
      .then(({ runScheduledJobs }) => runScheduledJobs())
      .catch((error) => app.log.error({ error }, "scheduled jobs: failed"));
  }, SCHEDULE_INTERVAL_MS);
  void import("./services/automation")
    .then(({ runScheduledJobs }) => runScheduledJobs())
    .catch((error) => app.log.error({ error }, "scheduled jobs: initial run failed"));

  const provisionScheduler = setInterval(() => {
    void import("./services/tournamentProvisioningWorker").then(m => m.runTournamentProvisioning())
      .catch(() => app.log.error("TOURNAMENT_PROVISION_STORE_UNAVAILABLE"));
  }, 1000);

  // Tournament scheduler runs more frequently for recovery/reconciliation
  const tournamentScheduler = setInterval(() => {
    void import("./services/automation")
      .then(({ runJob }) => runJob("tournament-scheduler"))
      .catch((error) => {
        if (error?.code === "INVALID_ACTION" && error?.statusCode === 409) return;
        app.log.error({ error }, "tournament scheduler: failed");
      });
  }, TOURNAMENT_SCHEDULER_INTERVAL_MS);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, "Shutting down");
    clearInterval(scheduler);
    clearInterval(tournamentScheduler);
    clearInterval(provisionScheduler);
    try {
      await app.close();
      await prisma.$disconnect();
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, "Error during graceful shutdown");
      process.exit(1);
    }
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

void main();
