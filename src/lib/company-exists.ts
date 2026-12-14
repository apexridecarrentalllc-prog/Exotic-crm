import { prisma } from "@/lib/prisma";

/** True when every id belongs to a company. The ids must already be well-formed. */
export async function allCompaniesExist(ids: string[]): Promise<boolean> {
  const unique = Array.from(new Set(ids));
  if (unique.length === 0) return true;
  return (await prisma.company.count({ where: { id: { in: unique } } })) === unique.length;
}
