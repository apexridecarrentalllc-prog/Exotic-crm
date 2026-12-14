import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { escapeRegex } from "@/lib/search";

/** Lower-case, trimmed, with runs of spaces collapsed, so "ABC  Ltd" and "abc ltd" count as the same name. */
export function normalizeCompanyName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Finds another company that already uses this name (ignoring case and extra spaces).
 * Pass excludeId when renaming a company so it does not clash with itself.
 */
export async function findCompanyWithSameName(
  name: string,
  excludeId?: string,
  db: Prisma.TransactionClient = prisma
): Promise<{ id: string; name: string } | null> {
  const wanted = normalizeCompanyName(name);
  const candidates = await db.company.findMany({
    where: {
      name: { contains: escapeRegex(wanted.split(" ")[0] ?? wanted), mode: "insensitive" },
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: { id: true, name: true },
  });
  return candidates.find((c) => normalizeCompanyName(c.name) === wanted) ?? null;
}

/**
 * Makes "is this name free?" and saving it one step, so two requests cannot both take a name.
 * Call first inside serializedTransaction: it writes a shared row that other callers must wait on.
 */
export async function lockCompanyNames(tx: Prisma.TransactionClient): Promise<void> {
  const value = `${Date.now()}-${Math.random()}`;
  await tx.systemSettings.upsert({
    where: { key: "company_name_lock" },
    create: { key: "company_name_lock", value },
    update: { value },
  });
}
