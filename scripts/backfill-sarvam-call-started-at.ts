import "dotenv/config";
import prisma from "../src/shared/config/database/prisma";
import { parseValidDate } from "../src/modules/webhooks/domain/rules/sarvam-attempt.rules";

const BATCH_SIZE = 500;
const isDryRun = process.argv.includes("--dry-run");

type FallbackSource = "start_datetime" | "executed_at" | "timestamp" | "createdAt";

function resolveStartedAt(
  callHistory: unknown,
  createdAt: Date,
): { date: Date; source: FallbackSource } {
  const firstEntry =
    Array.isArray(callHistory) &&
    callHistory.length > 0 &&
    callHistory[0] &&
    typeof callHistory[0] === "object"
      ? (callHistory[0] as Record<string, unknown>)
      : null;

  if (firstEntry) {
    const startDatetime = parseValidDate(firstEntry.start_datetime);
    if (startDatetime) {
      return { date: startDatetime, source: "start_datetime" };
    }

    const executedAt = parseValidDate(firstEntry.executed_at);
    if (executedAt) {
      return { date: executedAt, source: "executed_at" };
    }

    const timestamp = parseValidDate(firstEntry.timestamp);
    if (timestamp) {
      return { date: timestamp, source: "timestamp" };
    }
  }

  return { date: createdAt, source: "createdAt" };
}

async function main(): Promise<void> {
  const counts: Record<FallbackSource, number> = {
    start_datetime: 0,
    executed_at: 0,
    timestamp: 0,
    createdAt: 0,
  };

  let cursorId: string | undefined;
  let scanned = 0;
  let updated = 0;

  console.log(
    `Starting Sarvam Call.startedAt backfill (${isDryRun ? "DRY RUN" : "LIVE"})...`,
  );

  while (true) {
    const batch = await prisma.call.findMany({
      where: {
        provider: "SARVAM",
        startedAt: null,
      },
      select: {
        id: true,
        callHistory: true,
        createdAt: true,
      },
      orderBy: { id: "asc" },
      take: BATCH_SIZE,
      ...(cursorId ? { skip: 1, cursor: { id: cursorId } } : {}),
    });

    if (batch.length === 0) break;

    scanned += batch.length;
    cursorId = batch[batch.length - 1].id;

    for (const row of batch) {
      const { date, source } = resolveStartedAt(row.callHistory, row.createdAt);
      counts[source] += 1;

      if (!isDryRun) {
        const result = await prisma.call.updateMany({
          where: {
            id: row.id,
            startedAt: null,
          },
          data: {
            startedAt: date,
          },
        });
        updated += result.count;
      }
    }
  }

  console.log("Backfill summary:");
  console.log(`  Scanned rows (startedAt IS NULL): ${scanned}`);
  console.log(`  ${isDryRun ? "Would update" : "Updated"} rows: ${isDryRun ? scanned : updated}`);
  console.log("  Source breakdown:", counts);
}

main()
  .catch((err) => {
    console.error("Sarvam startedAt backfill failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
