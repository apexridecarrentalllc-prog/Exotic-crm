"use client";

import { formatAmount } from "@/lib/invoice-constants";

export interface InvoiceTotalsProps {
  subtotal: number;
  taxRate?: number;
  taxAmount?: number;
  withholdingTax?: number;
  totalAmount: number;
  currency?: string;
  className?: string;
}

export function InvoiceTotals({
  subtotal,
  taxRate = 0,
  taxAmount = 0,
  totalAmount,
  className = "",
}: InvoiceTotalsProps) {
  return (
    <div className={`space-y-2 ${className}`}>
      {taxAmount > 0 && (
        <>
          <div className="flex justify-between text-sm text-muted-foreground">
            <span>Subtotal</span>
            <span>AED {formatAmount(subtotal)}</span>
          </div>
          <div className="flex justify-between text-sm text-muted-foreground">
            <span>Tax ({taxRate}%)</span>
            <span>AED {formatAmount(taxAmount)}</span>
          </div>
        </>
      )}
      <div className="flex justify-between border-t pt-2 font-semibold">
        <span>Total</span>
        <span>AED {formatAmount(totalAmount)}</span>
      </div>
    </div>
  );
}
