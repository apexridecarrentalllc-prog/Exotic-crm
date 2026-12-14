import { NextRequest, NextResponse } from "next/server";
import { safeInt } from "@/lib/utils";
import { withAuth } from "@/lib/auth-helpers";
import { prisma } from "@/lib/prisma";
import { parseISO, isValid, endOfDay } from "date-fns";
import { validateQuery } from "@/lib/query-params";

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

async function getHandler(request: NextRequest) {
  const session = await (await import("@/lib/auth")).auth();
  const role = session?.user?.role;
  if (role !== "SUPER_ADMIN") {
    return NextResponse.json({ error: "Forbidden", message: "Audit log is for SUPER_ADMIN only" }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const badQuery = validateQuery(searchParams, { userId: { id: true } });
  if (badQuery) return badQuery;
  const userId = searchParams.get("userId") || undefined;
  const entityType = searchParams.get("entityType") || undefined;
  const startDateParam = searchParams.get("startDate") || undefined;
  const endDateParam = searchParams.get("endDate") || undefined;
  const page = Math.max(1, safeInt(searchParams.get("page"), DEFAULT_PAGE));
  const limit = Math.min(MAX_LIMIT, Math.max(1, safeInt(searchParams.get("limit"), DEFAULT_LIMIT)));

  const where: { userId?: string; entityType?: string; createdAt?: { gte?: Date; lte?: Date } } = {};
  if (userId) where.userId = userId;
  if (entityType) {
    // The filter ignores letter case and surrounding spaces: "invoice" finds "Invoice".
    const wanted = entityType.trim().toLowerCase();
    const known = await prisma.auditLog.findMany({ distinct: ["entityType"], select: { entityType: true } });
    const match = known.find((k) => k.entityType.toLowerCase() === wanted);
    // No such type: use a value that cannot exist so the list is empty rather than unfiltered.
    where.entityType = match?.entityType ?? `__no_such_type__${wanted}`;
  }
  if (startDateParam || endDateParam) {
    where.createdAt = {};
    if (startDateParam) {
      const d = parseISO(startDateParam);
      if (isValid(d)) where.createdAt.gte = d;
    }
    if (endDateParam) {
      const d = endOfDay(parseISO(endDateParam));
      if (isValid(d)) where.createdAt.lte = d;
    }
  }

  const [items, total] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
      include: { user: { select: { id: true, name: true, email: true } } },
    }),
    prisma.auditLog.count({ where }),
  ]);

  const data = items.map((log) => ({
    id: log.id,
    userId: log.userId,
    userName: log.user.name,
    userEmail: log.user.email,
    action: log.action,
    entityType: log.entityType,
    entityId: log.entityId,
    oldValues: log.oldValues,
    newValues: log.newValues,
    ipAddress: log.ipAddress,
    userAgent: log.userAgent,
    createdAt: log.createdAt.toISOString(),
  }));

  return NextResponse.json({
    data,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  });
}

export const GET = withAuth(getHandler, { roles: ["SUPER_ADMIN"] });
