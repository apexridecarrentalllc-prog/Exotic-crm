import { NextResponse } from "next/server";

const OBJECT_ID = /^[a-f0-9]{24}$/i;

export type QueryRule = { id: true } | { oneOf: readonly string[] };

/**
 * Checks filter values in the query string before they reach the database. A value that can never match
 * (a text that is not an id, or a status that does not exist) would otherwise make the database throw
 * and surface as a 500 error. Returns a 400 response that names the bad filter, or null when all are fine.
 * Empty values are ignored, as the screens do for "no filter".
 */
export function validateQuery(
  searchParams: URLSearchParams,
  rules: Record<string, QueryRule>
): NextResponse | null {
  for (const [name, rule] of Object.entries(rules)) {
    const value = searchParams.get(name);
    if (value === null || value === "") continue;
    if ("id" in rule && !OBJECT_ID.test(value)) {
      return NextResponse.json(
        { error: "Bad Request", message: `Invalid ${name}: it must be a valid record id.` },
        { status: 400 }
      );
    }
    if ("oneOf" in rule && !rule.oneOf.includes(value)) {
      return NextResponse.json(
        { error: "Bad Request", message: `Invalid ${name}. Allowed values: ${rule.oneOf.join(", ")}.` },
        { status: 400 }
      );
    }
  }
  return null;
}

/** True for a 24-character hexadecimal record id. */
export function isObjectId(value: string | null | undefined): value is string {
  return !!value && OBJECT_ID.test(value);
}
