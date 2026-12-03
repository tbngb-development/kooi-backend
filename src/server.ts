import { buildApp } from "./app";
import { buildContainer } from "./app/container";
import { disconnectRedis } from "./shared/config/database/redis";
import { env } from "./shared/config/env";
import { closeAllQueues } from "./shared/config/external/queue/queue.factory";

const container = buildContainer();
const app = buildApp(container);
const logger = container.logger;

const server = app.listen(env.port, () => {
  logger.info("Server started", {
    port: env.port,
    env: env.nodeEnv,
    logLevel: env.logLevel,
  });
  logger.info("Health check available", {
    path: `http://localhost:${env.port}/api/health`,
  });

  try {
    container.wallet.schedulers.bonusExpiry.start();
    container.wallet.schedulers.creditEnforcementReconciler.start();
    container.plans.schedulers.trialExpiry.start();
    container.batches.schedulers.batchProcessing.start();
    container.bolnaApiKeys.schedulers.agentClone.start();
    container.auth.schedulers.refreshTokenCleanup.start();
    container.classifier.schedulers.classifierExtraction.start();
    container.payments.schedulers.paymentReconciliation.start();
    container.teamInvitations.schedulers.invitationExpiry.start();
    container.teamInvitations.workers.invitationEmail.start();
    container.calls.schedulers.sarvamRecording?.start();
    if (env.sarvam.telephonyRentalSchedulerEnabled) {
      container.sarvamAgents.schedulers.telephonyRental.start();
      container.phoneNumbers.schedulers.phoneNumberRental?.start();
    } else {
      logger.info("Telephony rental scheduler disabled by environment config", {
        action: "scheduler.disabled",
        jobId: "telephony-rental",
        nodeEnv: env.nodeEnv,
      });
    }
    container.discordOutboxRelay.start();
    container.emailOutboxRelay.start();
    logger.info("Background schedulers started");
  } catch (err) {
    logger.error("Failed to start schedulers", err);
  }
});

// ── Graceful Shutdown ────────────────────────────────────────────
function gracefulShutdown(signal: string): void {
  logger.info("Graceful shutdown initiated", { signal });
  container.wallet.schedulers.bonusExpiry.stop();
  container.wallet.schedulers.creditEnforcementReconciler.stop();
  container.plans.schedulers.trialExpiry.stop();
  container.batches.schedulers.batchProcessing.stop();
  container.bolnaApiKeys.schedulers.agentClone.stop();
  container.auth.schedulers.refreshTokenCleanup.stop();
  container.classifier.schedulers.classifierExtraction.stop();
  container.payments.schedulers.paymentReconciliation.stop();
  void container.teamInvitations.schedulers.invitationExpiry.stop();
  void container.teamInvitations.workers.invitationEmail.stop();
  container.calls.schedulers.sarvamRecording?.stop();
  container.sarvamAgents.schedulers.telephonyRental.stop();
  container.phoneNumbers.schedulers.phoneNumberRental?.stop();
  container.discordOutboxRelay.stop();
  container.emailOutboxRelay.stop();
  server.close(async () => {
    await Promise.allSettled([closeAllQueues(), disconnectRedis()]);
    logger.info("Process terminated");
    process.exit(0);
  });

  // Terminate open keep-alive sockets so server.close does not hang on idle clients
  server.closeIdleConnections?.();
  server.closeAllConnections?.();

  setTimeout(() => {
    console.error("Forced shutdown after timeout");
    process.exit(1);
  }, 10_000);
}

process.on("SIGINT", () => gracefulShutdown("SIGINT"));
process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));

export default buildApp;
