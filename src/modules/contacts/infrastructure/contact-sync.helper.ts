import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { normalizePhoneNumber } from "../../leads/domain/rules/phone.rules";

export type PrismaSyncClient = Pick<PrismaClient, "$queryRaw"> | Prisma.TransactionClient;

export interface ContactSyncLeadInput {
  tenantId: string;
  phone: string;
  name?: string | null;
}

const UPSERT_CHUNK_SIZE = 500;

export function cleanContactName(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function normalizeContactPhone(phone: string): string {
  const trimmed = phone.trim();
  if (!trimmed) return "";
  return normalizePhoneNumber(trimmed);
}

/**
 * Deduplicates `(tenantId, normalizedPhone)` entries in memory so PostgreSQL
 * `ON CONFLICT DO UPDATE` never touches the same target row twice in one query.
 * Latest non-null trimmed name wins.
 */
export function prepareContactSyncEntries(
  leads: ContactSyncLeadInput[],
): Array<{ tenantId: string; phone: string; name: string | null }> {
  const deduped = new Map<
    string,
    { tenantId: string; phone: string; name: string | null }
  >();

  for (const item of leads) {
    const phone = normalizeContactPhone(item.phone);
    if (!item.tenantId || !phone) continue;

    const key = `${item.tenantId}:${phone}`;
    const cleanedName = cleanContactName(item.name);
    const existing = deduped.get(key);

    if (!existing) {
      deduped.set(key, {
        tenantId: item.tenantId,
        phone,
        name: cleanedName,
      });
    } else if (cleanedName !== null) {
      existing.name = cleanedName;
    }
  }

  return Array.from(deduped.values());
}

/**
 * Bulk-upserts `Contact` records for a batch of leads and returns a map from
 * `${tenantId}:${normalizedPhone}` -> `contactId`.
 *
 * Non-null `name` overwrites an existing contact's `name`; null `name` keeps
 * the existing `Contact.name`.
 */
export async function upsertContactsForLeads(
  client: PrismaSyncClient,
  leads: ContactSyncLeadInput[],
): Promise<Map<string, string>> {
  const entries = prepareContactSyncEntries(leads);
  const contactMap = new Map<string, string>();

  if (entries.length === 0) {
    return contactMap;
  }

  for (let i = 0; i < entries.length; i += UPSERT_CHUNK_SIZE) {
    const chunk = entries.slice(i, i + UPSERT_CHUNK_SIZE);
    const values = chunk.map(
      (entry) =>
        Prisma.sql`(${randomUUID()}, ${entry.tenantId}, ${entry.phone}, ${entry.name}, NOW(), NOW())`,
    );

    const rows = await client.$queryRaw<
      Array<{ id: string; tenantId: string; phone: string }>
    >(Prisma.sql`
      INSERT INTO "Contact" ("id", "tenantId", "phone", "name", "createdAt", "updatedAt")
      VALUES ${Prisma.join(values, ", ")}
      ON CONFLICT ("tenantId", "phone")
      DO UPDATE SET
        "name" = COALESCE(EXCLUDED."name", "Contact"."name"),
        "updatedAt" = NOW()
      RETURNING "id", "tenantId", "phone"
    `);

    for (const row of rows) {
      contactMap.set(`${row.tenantId}:${row.phone}`, row.id);
    }
  }

  return contactMap;
}

/**
 * Single-lead convenience wrapper returning `contactId`.
 */
export async function upsertContactForLead(
  client: PrismaSyncClient,
  lead: ContactSyncLeadInput,
): Promise<string | null> {
  const phone = normalizeContactPhone(lead.phone);
  if (!lead.tenantId || !phone) return null;

  const map = await upsertContactsForLeads(client, [
    { tenantId: lead.tenantId, phone, name: lead.name },
  ]);

  return map.get(`${lead.tenantId}:${phone}`) ?? null;
}
