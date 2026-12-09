import { prisma } from "@/lib/prisma";
import { roundMoney } from "@/lib/money";
import { toNum } from "@/lib/utils";

/**
 * Single definition of a company's balance, used by every screen that shows it:
 *   balance = total invoiced (non-cancelled) - total paid (all payments, incl. advances)
 * Positive = the company owes us, negative = we hold credit for the company.
 */
export function companyBalance(totalInvoiced: number, totalPaid: number): number {
  return roundMoney(totalInvoiced - totalPaid);
}

export interface BalanceSummary {
  /** Sum of positive balances: money customers owe us. */
  receivable: number;
  /** Sum of negative balances (as a positive number): money we hold for customers. */
  customerCredit: number;
}

/**
 * Receivable / customer-credit totals. Balances are computed per company and are
 * NOT netted against each other, so an overpaid company never hides another's debt.
 * Pass companyIds to restrict to a set of companies; omit for all companies.
 */
export async function getBalanceSummary(companyIds?: string[]): Promise<BalanceSummary> {
  const scope = companyIds ? { companyId: { in: companyIds } } : {};
  const [invoiceSums, paymentSums] = await Promise.all([
    prisma.invoice.groupBy({
      by: ["companyId"],
      where: { ...scope, status: { not: "CANCELLED" } },
      _sum: { totalAmount: true },
    }),
    prisma.payment.groupBy({
      by: ["companyId"],
      where: scope,
      _sum: { amount: true },
    }),
  ]);

  const paid = new Map(paymentSums.map((p) => [p.companyId, toNum(p._sum.amount)]));
  const invoiced = new Map(invoiceSums.map((i) => [i.companyId, toNum(i._sum.totalAmount)]));
  const ids = new Set(Array.from(paid.keys()).concat(Array.from(invoiced.keys())));

  let receivable = 0;
  let customerCredit = 0;
  Array.from(ids).forEach((id) => {
    const b = companyBalance(invoiced.get(id) ?? 0, paid.get(id) ?? 0);
    if (b > 0) receivable += b;
    else if (b < 0) customerCredit += -b;
  });
  return { receivable: roundMoney(receivable), customerCredit: roundMoney(customerCredit) };
}
