import "dotenv/config";
import prisma from "../shared/config/database/prisma";
import {
  normalizeContactPhone,
  upsertContactsForLeads,
} from "../modules/contacts/infrastructure/contact-sync.helper";

const BATCH_SIZE = 500;

async function backfillContacts(): Promise<void> {
  let processed = 0;
  let linked = 0;
  let cursorId: string | undefined;

  console.info("[BackfillContacts] Starting idempotent contact backfill...");

  while (true) {
    const leads = await prisma.lead.findMany({
      where: { contactId: null },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: BATCH_SIZE,
      ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
      select: {
        id: true,
        tenantId: true,
        phone: true,
        name: true,
      },
    });

    if (leads.length === 0) break;

    await prisma.$transaction(async (tx) => {
      const contactMap = await upsertContactsForLeads(tx, leads);

      for (const lead of leads) {
        const normalizedPhone = normalizeContactPhone(lead.phone);
        const contactId = contactMap.get(`${lead.tenantId}:${normalizedPhone}`);
        if (!contactId) continue;

        await tx.lead.update({
          where: { id: lead.id },
          data: { contactId },
        });
        linked += 1;
      }
    });

    processed += leads.length;
    cursorId = leads[leads.length - 1]?.id;
    console.info(
      `[BackfillContacts] Processed ${processed} unlinked leads (linked=${linked})`,
    );
  }

  console.info(
    `[BackfillContacts] Complete. Total processed=${processed}, linked=${linked}`,
  );
}

backfillContacts()
  .catch((err) => {
    console.error("[BackfillContacts] Failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
