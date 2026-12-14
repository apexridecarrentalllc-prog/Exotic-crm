import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

const MAX_ATTEMPTS = 12;

/**
 * Runs a transaction and starts it again when another request changed the same document first.
 * Have the transaction WRITE the document it is guarding before reading anything: two requests
 * then cannot both pass the same check.
 */
export async function serializedTransaction<T>(
  fn: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(fn, { maxWait: 10_000, timeout: 20_000 });
    } catch (error) {
      // P2034: write conflict. P2002: two requests created the same unique row at once.
      const retry =
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === "P2034" || error.code === "P2002");
      if (!retry || attempt >= MAX_ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, 20 * attempt + Math.random() * 50));
    }
  }
}

/**
 * Call first inside serializedTransaction before reading an invoice you are about to change.
 * Every route that changes an invoice writes it this way, so two of them cannot work from the same
 * old copy (for example an edit putting an old balance back over a new payment).
 */
export async function lockInvoice(tx: Prisma.TransactionClient, id: string): Promise<void> {
  await tx.invoice.updateMany({ where: { id }, data: { updatedAt: new Date() } });
}
