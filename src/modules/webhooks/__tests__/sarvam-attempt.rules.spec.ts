import { describe, it, expect } from "vitest";
import {
  hasPendingNextActionStatus,
  parseValidDate,
  pickLatestAttemptPerLead,
} from "../domain/rules/sarvam-attempt.rules";

describe("sarvam-attempt.rules", () => {
  it("parses valid dates and rejects invalid or empty values", () => {
    expect(parseValidDate("2026-04-01T10:00:00Z")?.toISOString()).toBe(
      "2026-04-01T10:00:00.000Z",
    );
    const d = new Date("2026-04-01T10:00:00Z");
    expect(parseValidDate(d)).toBe(d);
    expect(parseValidDate(null)).toBeNull();
    expect(parseValidDate(undefined)).toBeNull();
    expect(parseValidDate("")).toBeNull();
    expect(parseValidDate("   ")).toBeNull();
    expect(parseValidDate("not-a-date")).toBeNull();
    expect(parseValidDate(new Date("invalid"))).toBeNull();
    expect(parseValidDate(12345)).toBeNull();
  });

  it("treats short_duration_retry as pending even on a COMPLETED attempt", () => {
    expect(hasPendingNextActionStatus("short_duration_retry")).toBe(true);
    expect(hasPendingNextActionStatus(null)).toBe(false);
    expect(hasPendingNextActionStatus("none")).toBe(false);
    expect(hasPendingNextActionStatus("")).toBe(false);

    const latest = pickLatestAttemptPerLead([
      {
        id: "c1",
        leadId: "l1",
        status: "COMPLETED",
        callHistory: [
          {
            attempt_id: "a1",
            retry_attempt: 0,
            status: "COMPLETED",
            next_action_status: "short_duration_retry",
          },
        ],
      },
    ]);

    expect(latest.get("l1")?.status).toBe("COMPLETED");
    expect(hasPendingNextActionStatus(latest.get("l1")?.nextActionStatus)).toBe(true);
  });
});
