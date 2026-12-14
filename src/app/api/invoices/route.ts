import { NextRequest, NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { withAuth } from "@/lib/auth-helpers";
import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/auth-helpers";
import { createInvoiceSchema, MAX_AMOUNT } from "@/lib/validations";
import { toNum, safeInt } from "@/lib/utils";
import { generateInvoiceNumber } from "@/lib/invoice-number";
import { createNotificationForRole } from "@/lib/notifications";
import { parseISO, isValid, startOfDay } from "date-fns";
import { escapeRegex } from "@/lib/search";
import { roundMoney } from "@/lib/money";
import { validateQuery } from "@/lib/query-params";
import { InvoiceStatus } from "@prisma/client";

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 10;
const SORT_FIELDS = ["issueDate", "dueDate", "createdAt", "invoiceNumber", "totalAmount"] as const;
const SORT_ORDERS = ["asc", "desc"] as const;

async function getHandler(request: NextRequest) {
  try {
    const session = await (await import("@/lib/auth")).auth();
    const role = session?.user?.role as string | undefined;
    const limitFinancialData = role === "OPERATIONS_STAFF";

    const { searchParams } = new URL(request.url);
    const badQuery = validateQuery(searchParams, { status: { oneOf: Object.values(InvoiceStatus) }, companyId: { id: true }, shipmentId: { id: true } });
    if (badQuery) return badQuery;
    const search = searchParams.get("search")?.trim() || undefined;
    const status = searchParams.get("status") || undefined;
    const companyId = searchParams.get("companyId") || undefined;
    const shipmentId = searchParams.get("shipmentId") || undefined;
    const startDateParam = searchParams.get("startDate");
    const endDateParam = searchParams.get("endDate");
    const overdueOnly = searchParams.get("overdueOnly") === "true";
    const page = Math.max(1, safeInt(searchParams.get("page"), DEFAULT_PAGE));
    const limit = Math.min(50, Math.max(1, safeInt(searchParams.get("limit"), DEFAULT_LIMIT)));
    const sortBy = SORT_FIELDS.includes(searchParams.get("sortBy") as (typeof SORT_FIELDS)[number])
      ? (searchParams.get("sortBy") as (typeof SORT_FIELDS)[number])
      : "createdAt";
    const sortOrder = SORT_ORDERS.includes(searchParams.get("sortOrder") as (typeof SORT_ORDERS)[number])
      ? (searchParams.get("sortOrder") as (typeof SORT_ORDERS)[number])
      : "desc";

    const where: Prisma.InvoiceWhereInput = {};
    if (search) {
      where.OR = [
        { invoiceNumber: { contains: escapeRegex(search), mode: "insensitive" } },
        { company: { name: { contains: escapeRegex(search), mode: "insensitive" } } },
        { shipment: { referenceNumber: { contains: escapeRegex(search), mode: "insensitive" } } },
        { shipment: { goodsDescription: { contains: escapeRegex(search), mode: "insensitive" } } },
      ];
    }
    if (status) where.status = status as Prisma.EnumInvoiceStatusFilter;
    if (companyId) where.companyId = companyId;
    if (shipmentId) where.shipmentId = shipmentId;

    const dateFilter: { gte?: Date; lte?: Date } = {};
    if (startDateParam) {
      const d = parseISO(startDateParam);
      if (isValid(d)) dateFilter.gte = startOfDay(d);
    }
    if (endDateParam) {
      const d = parseISO(endDateParam);
      if (isValid(d)) dateFilter.lte = d;
    }
    if (Object.keys(dateFilter).length > 0) where.dueDate = dateFilter;

    if (overdueOnly) {
      where.dueDate = { ...((where.dueDate as object) || {}), lt: startOfDay(new Date()) };
      where.status = { in: ["SENT", "PARTIALLY_PAID"] };
    }

    const [invoices, total] = await Promise.all([
      prisma.invoice.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { [sortBy]: sortOrder },
        include: {
          company: { select: { id: true, name: true } },
          shipment: { select: { id: true, referenceNumber: true, goodsDescription: true } },
        },
      }),
      prisma.invoice.count({ where }),
    ]);

    const today = startOfDay(new Date());
    const data = invoices.map((inv) => {
      const paidAmount = limitFinancialData ? undefined : toNum(inv.paidAmount);
      const totalAmount = limitFinancialData ? undefined : toNum(inv.totalAmount);
      const balanceAmount = limitFinancialData ? undefined : toNum(inv.balanceAmount);
      const isOverdue =
        inv.status === "SENT" || inv.status === "PARTIALLY_PAID"
          ? new Date(inv.dueDate) < today
          : false;
      return {
        ...inv,
        paidAmount,
        balanceAmount,
        totalAmount,
        isOverdue,
        companyName: inv.company.name,
        shipmentReference: inv.shipment.referenceNumber,
        shipmentGoods: inv.shipment.goodsDescription,
      };
    });

    return NextResponse.json({
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
  } catch (error) {
    console.error("GET /api/invoices:", error);
    return NextResponse.json(
      { error: "Internal Server Error", message: "Failed to list invoices" },
      { status: 500 }
    );
  }
}

async function postHandler(request: NextRequest) {
  try {
    const body = await request.json();
    const parsed = createInvoiceSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Bad Request", message: "Validation failed", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const session = await (await import("@/lib/auth")).auth();
    const userId = session?.user?.id;
    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { shipmentId, companyId, dueDate, lineItems } = parsed.data;

    // The shipment and the company must exist, so a wrong id gives a clear 404 instead of a server error.
    const [shipmentExists, companyExists] = await Promise.all([
      prisma.shipment.findUnique({ where: { id: shipmentId }, select: { id: true } }),
      prisma.company.findUnique({ where: { id: companyId }, select: { id: true } }),
    ]);
    if (!shipmentExists || !companyExists) {
      return NextResponse.json(
        { error: "Not Found", message: !shipmentExists ? "Shipment not found" : "Company not found" },
        { status: 404 }
      );
    }

    let subtotal = 0;
    const lineItemData = lineItems.map((line, i) => {
      const amount = roundMoney(line.quantity * line.unitRate);
      subtotal = roundMoney(subtotal + amount);
      return {
        description: line.description,
        quantity: line.quantity,
        unitRate: line.unitRate,
        amount,
        taxRate: 0,
        sortOrder: i,
      };
    });

    // Tax is a percentage of the subtotal; the total includes it. Currency is always AED (validated).
    const taxRate = parsed.data.taxRate ?? 0;
    const taxAmount = roundMoney((subtotal * taxRate) / 100);
    const totalAmount = roundMoney(subtotal + taxAmount);
    if (totalAmount > MAX_AMOUNT) {
      return NextResponse.json({ error: "Bad Request", message: "Invoice total is too large" }, { status: 400 });
    }
    const balanceAmount = totalAmount;

    const invoiceNumber = await generateInvoiceNumber();
    const issueDate = new Date();

    const invoice = await prisma.invoice.create({
      data: {
        invoiceNumber,
        shipmentId,
        companyId,
        createdById: userId,
        status: "DRAFT",
        issueDate,
        dueDate: dueDate ?? issueDate,
        currency: "AED",
        exchangeRate: 1,
        subtotal,
        taxRate,
        taxAmount,
        withholdingTax: 0,
        totalAmount,
        paidAmount: 0,
        balanceAmount,
        notes: parsed.data.notes?.trim() || undefined,
        lineItems: {
          create: lineItemData.map((line) => ({
            description: line.description,
            quantity: line.quantity,
            unitRate: line.unitRate,
            amount: line.amount,
            taxRate: line.taxRate,
            sortOrder: line.sortOrder,
          })),
        },
      },
      include: {
        lineItems: true,
        company: true,
        shipment: true,
        createdBy: { select: { id: true, name: true, email: true } },
      },
    });

    await createAuditLog(
      userId,
      "CREATE",
      "Invoice",
      invoice.id,
      undefined,
      { invoiceNumber: invoice.invoiceNumber, companyId, shipmentId },
      request.headers.get("x-forwarded-for") ?? undefined,
      request.headers.get("user-agent") ?? undefined
    );

    await createNotificationForRole(
      "ACCOUNTS_MANAGER",
      "Invoice created",
      `Invoice ${invoice.invoiceNumber} has been created for ${invoice.company.name}.`,
      "GENERAL",
      invoice.id,
      "Invoice"
    );

    const response = {
      ...invoice,
      subtotal: toNum(invoice.subtotal),
      taxAmount: toNum(invoice.taxAmount),
      totalAmount: toNum(invoice.totalAmount),
      paidAmount: toNum(invoice.paidAmount),
      balanceAmount: toNum(invoice.balanceAmount),
      withholdingTax: toNum(invoice.withholdingTax),
      taxRate: toNum(invoice.taxRate),
      exchangeRate: toNum(invoice.exchangeRate),
    };
    return NextResponse.json(response, { status: 201 });
  } catch (error) {
    console.error("POST /api/invoices:", error);
    return NextResponse.json(
      { error: "Internal Server Error", message: "Failed to create invoice" },
      { status: 500 }
    );
  }
}

export const GET = withAuth(getHandler, { roles: ["SUPER_ADMIN", "ADMIN", "ACCOUNTS_MANAGER"] });
export const POST = withAuth(postHandler, {
  roles: ["SUPER_ADMIN", "ADMIN", "ACCOUNTS_MANAGER"],
});
