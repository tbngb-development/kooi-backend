import cron from "node-cron";
import type { ChargeDueTelephonyRentalsUseCase } from "../../application/use-cases/billing/charge-due-telephony-rentals.use-case";
import type { Logger } from "../../../../shared/logging/logger.interface";

type ScheduledTask = ReturnType<typeof cron.schedule>;

/**
 * Periodically charges monthly rentals for active Sarvam telephony connections
 * whose nextDueDate has arrived.
 */
export class TelephonyRentalScheduler {
  private task: ScheduledTask | null = null;
  private isRunning = false;

  constructor(
    private readonly chargeDueUseCase: ChargeDueTelephonyRentalsUseCase,
    private readonly logger?: Logger,
    private readonly cronExpression = "*/15 * * * *",
  ) {}

  start(): void {
    if (this.task) {
      this.logger?.warn("Telephony rental scheduler already running", {
        action: "scheduler.start",
        jobId: "telephony-rental",
      });
      return;
    }

    if (!cron.validate(this.cronExpression)) {
      this.logger?.error(
        "Invalid cron expression for telephony rental scheduler",
        undefined,
        {
          action: "scheduler.invalid_cron",
          jobId: "telephony-rental",
          cronExpression: this.cronExpression,
        },
      );
      return;
    }

    this.task = cron.schedule(
      this.cronExpression,
      async () => {
        if (this.isRunning) {
          this.logger?.warn(
            "Telephony rental scheduler — previous run still in progress, skipping",
            {
              action: "scheduler.skip",
              jobId: "telephony-rental",
            },
          );
          return;
        }

        this.isRunning = true;
        try {
          await this.chargeDueUseCase.execute();
        } catch (err) {
          this.logger?.error(
            "Telephony rental scheduler unhandled error",
            err,
            {
              action: "scheduler.error",
              jobId: "telephony-rental",
            },
          );
        } finally {
          this.isRunning = false;
        }
      },
      { timezone: "Asia/Kolkata" },
    );

    this.logger?.info("Telephony rental scheduler started", {
      action: "scheduler.started",
      jobId: "telephony-rental",
      cronExpression: this.cronExpression,
      timezone: "Asia/Kolkata",
    });
  }

  stop(): void {
    if (this.task) {
      this.task.stop();
      this.task = null;
      this.logger?.info("Telephony rental scheduler stopped", {
        action: "scheduler.stopped",
        jobId: "telephony-rental",
      });
    }
  }
}
