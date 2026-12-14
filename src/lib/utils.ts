import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function toNum(d: unknown): number {
  if (d == null) return 0;
  if (typeof d === "number" && !Number.isNaN(d)) return d;
  if (
    typeof d === "object" &&
    d !== null &&
    "toNumber" in d &&
    typeof (d as { toNumber: () => number }).toNumber === "function"
  ) {
    return (d as { toNumber: () => number }).toNumber();
  }
  const n = Number(d);
  return Number.isNaN(n) ? 0 : n;
}

/**
 * Reads a whole-number query value. Missing, empty or non-numeric text (for example ?page=abc)
 * gives the fallback instead of NaN, and absurdly large numbers are capped at one million, so neither
 * can break the database query with a 500 error.
 */
export function safeInt(value: string | null | undefined, fallback: number): number {
  if (value == null || value.trim() === "") return fallback;
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  // Keep the value in a sane range. A page such as 99999999999999999999 would otherwise become a "skip"
  // too large for the database and crash the list with a 500 error.
  return Math.max(-MAX_QUERY_INT, Math.min(MAX_QUERY_INT, n));
}

const MAX_QUERY_INT = 1_000_000;
