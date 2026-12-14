import { NextRequest, NextResponse } from "next/server";
import { withAuth } from "@/lib/auth-helpers";
import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/auth-helpers";
import { companySchema } from "@/lib/validations";
import { toNum, safeInt } from "@/lib/utils";
import { findCompanyWithSameName, lockCompanyNames } from "@/lib/company-name";
import { serializedTransaction } from "@/lib/serialized-transaction";
import { canViewFinancials } from "@/lib/auth-helpers";
import { escapeRegex } from "@/lib/search";
import { companyBalance, getBalanceSummary } from "@/lib/company-balance";
import { validateQuery } from "@/lib/query-params";
import { CompanyType } from "@prisma/client";

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 10;
const SORT_FIELDS = ["name", "createdAt", "currency"] as const;
const SORT_ORDERS = ["asc", "desc"] as const;

async function getHandler(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const badQuery = validateQuery(searchParams, { type: { oneOf: Object.values(CompanyType) } });
    if (badQuery) return badQuery;
    const search = searchParams.get("search")?.trim() || undefined;
    const type = searchParams.get("type") || undefined;
    const isActiveParam = searchParams.get("isActive");
    const isActive =
      isActiveParam === null || isActiveParam === ""
        ? undefined
        : isActiveParam === "true";
    const page = Math.max(1, safeInt(searchParams.get("page"), DEFAULT_PAGE));
    const limit = Math.min(200, Math.max(1, safeInt(searchParams.get("limit"), DEFAULT_LIMIT)));
    const sortBy = SORT_FIELDS.includes(searchParams.get("sortBy") as (typeof SORT_FIELDS)[number])
      ? (searchParams.get("sortBy") as (typeof SORT_FIELDS)[number])
      : "createdAt";
    const sortOrder = SORT_ORDERS.includes(searchParams.get("sortOrder") as (typeof SORT_ORDERS)[number])
      ? (searchParams.get("sortOrder") as (typeof SORT_ORDERS)[number])
      : "desc";

    const where: Record<string, unknown> = {};
    if (search) {
      where.name = { contains: escapeRegex(search), mode: "insensitive" };
    }
    if (type) {
      where.type = { has: type };
    }
    if (typeof isActive === "boolean") {
      where.isActive = isActive;
    }

    const [companies, total, matching] = await Promise.all([
      prisma.company.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { [sortBy]: sortOrder },
        include: {
          contacts: { where: { isPrimary: true }, take: 1 },
          _count: { select: { invoices: true, shipmentStages: true } },
        },
      }),
      prisma.company.count({ where }),
      prisma.company.findMany({ where, select: { id: true } }),
    ]);
    // Balances are financial data: roles without that permission get zeros and a flag, never the real figures.
    const session = await (await import("@/lib/auth")).auth();
    const showMoney = canViewFinancials(session?.user?.role);
    const summary = showMoney
      ? await getBalanceSummary(matching.map((c) => c.id))
      : { receivable: 0, customerCredit: 0 };

    const companyIds = companies.map((c) => c.id);
    const [invoiceSums, paymentSums] = await Promise.all([
      prisma.invoice.groupBy({
        by: ["companyId"],
        where: {
          companyId: { in: companyIds },
          status: { not: "CANCELLED" },
        },
        _sum: { totalAmount: true },
      }),
      prisma.payment.groupBy({
        by: ["companyId"],
        where: { companyId: { in: companyIds } },
        _sum: { amount: true },
      }),
    ]);

    const invoiceMap = new Map(
      invoiceSums.map((i) => [
        i.companyId,
        {
          totalInvoiced: toNum(i._sum.totalAmount),
        },
      ])
    );
    const paymentMap = new Map(
      paymentSums.map((p) => [p.companyId, toNum(p._sum.amount)])
    );

    const data = companies.map((c) => {
      const inv = invoiceMap.get(c.id);
      const totalInvoiced = showMoney ? inv?.totalInvoiced ?? 0 : 0;
      const totalPaid = showMoney ? paymentMap.get(c.id) ?? 0 : 0;
      // Net balance (advances count as received); negative = company has credit.
      const outstandingBalance = companyBalance(totalInvoiced, totalPaid);
      return {
        id: c.id,
        name: c.name,
        type: c.type,
        isActive: c.isActive,
        paymentTerms: c.paymentTerms,
        currency: c.currency,
        totalInvoiced,
        totalPaid,
        outstandingBalance,
        primaryContact: c.contacts[0]
          ? {
              id: c.contacts[0].id,
              name: c.contacts[0].name,
              email: c.contacts[0].email,
              phone: c.contacts[0].phone,
              designation: c.contacts[0].designation,
            }
          : null,
        createdAt: c.createdAt,
        _count: c._count,
      };
    });

    return NextResponse.json({
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      summary,
      financialVisible: showMoney,
    });
  } catch (error) {
    console.error("GET /api/companies:", error);
    return NextResponse.json(
      { error: "Internal Server Error", message: "Failed to list companies" },
      { status: 500 }
    );
  }
}

async function postHandler(request: NextRequest) {
  try {
    const body = await request.json();
    const parsed = companySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Bad Request", message: "Validation failed", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const { contacts, bankAccounts, ...companyData } = parsed.data;
    const session = await (await import("@/lib/auth")).auth();
    const userId = session?.user?.id;
    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const result = await serializedTransaction(async (tx) => {
      await lockCompanyNames(tx);
      const duplicate = await findCompanyWithSameName(companyData.name, undefined, tx);
      if (duplicate) return { duplicate, company: null };

      const created = await tx.company.create({
        data: {
          name: companyData.name,
          type: companyData.type,
          address: companyData.address ?? undefined,
          city: companyData.city ?? undefined,
          country: companyData.country ?? undefined,
          notes: companyData.notes ?? undefined,
          paymentTerms: companyData.paymentTerms ?? undefined,
          currency: companyData.currency ?? "AED",
          taxNumber: companyData.taxNumber ?? undefined,
          contacts:
            contacts && contacts.length > 0
              ? {
                  create: contacts.map((c) => ({
                    name: c.name,
                    designation: c.designation ?? undefined,
                    phone: c.phone ?? undefined,
                    email: c.email && c.email !== "" ? c.email : undefined,
                    isPrimary: c.isPrimary ?? false,
                  })),
                }
              : undefined,
          bankAccounts:
            bankAccounts && bankAccounts.length > 0
              ? {
                  create: bankAccounts.map((b) => ({
                    bankName: b.bankName,
                    accountNumber: b.accountNumber,
                    iban: b.iban ?? undefined,
                    branchName: b.branchName ?? undefined,
                    isDefault: b.isDefault ?? false,
                  })),
                }
              : undefined,
        },
        include: {
          contacts: true,
          bankAccounts: true,
        },
      });

      return { duplicate: null, company: created };
    });
    if (!result.company) {
      return NextResponse.json(
        { error: "Conflict", message: `A company named "${result.duplicate?.name}" already exists.` },
        { status: 409 }
      );
    }
    const company = result.company;

    await createAuditLog(
      userId,
      "CREATE",
      "Company",
      company.id,
      undefined,
      { name: company.name, type: company.type },
      request.headers.get("x-forwarded-for") ?? undefined,
      request.headers.get("user-agent") ?? undefined
    );

    return NextResponse.json(company, { status: 201 });
  } catch (error) {
    console.error("POST /api/companies:", error);
    return NextResponse.json(
      { error: "Internal Server Error", message: "Failed to create company" },
      { status: 500 }
    );
  }
}

export const GET = withAuth(getHandler);
export const POST = withAuth(postHandler, {
  roles: ["SUPER_ADMIN", "ADMIN", "ACCOUNTS_MANAGER"],
});
