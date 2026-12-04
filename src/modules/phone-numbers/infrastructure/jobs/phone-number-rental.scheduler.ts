import cron from "node-cron";
import type { ChargePhoneNumberRentalsUseCase } from "../../application/use-cases/charge-phone-number-rentals.use-case";
import type { Logger } from "../../../../shared/logging/logger.interface";

type ScheduledTask = ReturnType<typeof cron.schedule>;

/**
 * Periodically charges monthly rentals for active assigned PhoneNumber lines
 * whose nextDueDate is null or <= now.
 */
export class PhoneNumberRentalScheduler {
  private task: ScheduledTask | null = null;
  private isRunning = false;

  constructor(
    private readonly chargeUseCase: ChargePhoneNumberRentalsUseCase,
    private readonly logger?: Logger,
    private readonly cronExpression = "*/15 * * * *",
  ) {}

  start(): void {
    if (this.task) {
      this.logger?.warn("Phone number rental scheduler already running", {
        action: "scheduler.start",
        jobId: "phone-number-rental",
      });
      return;
    }

    if (!cron.validate(this.cronExpression)) {
      this.logger?.error(
        "Invalid cron expression for phone number rental scheduler",
        undefined,
        {
          action: "scheduler.invalid_cron",
          jobId: "phone-number-rental",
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
            "Phone number rental scheduler — previous run still in progress, skipping",
            {
              action: "scheduler.skip",
              jobId: "phone-number-rental",
            },
          );
          return;
        }

        this.isRunning = true;
        try {
          await this.chargeUseCase.chargeAllDue();
        } catch (err) {
          this.logger?.error(
            "Phone number rental scheduler unhandled error",
            err,
            {
              action: "scheduler.error",
              jobId: "phone-number-rental",
            },
          );
        } finally {
          this.isRunning = false;
        }
      },
      { timezone: "Asia/Kolkata" },
    );

    this.logger?.info("Phone number rental scheduler started", {
      action: "scheduler.started",
      jobId: "phone-number-rental",
      cronExpression: this.cronExpression,
      timezone: "Asia/Kolkata",
    });
  }

  stop(): void {
    if (this.task) {
      this.task.stop();
      this.task = null;
      this.logger?.info("Phone number rental scheduler stopped", {
        action: "scheduler.stopped",
        jobId: "phone-number-rental",
      });
    }
  }
}
