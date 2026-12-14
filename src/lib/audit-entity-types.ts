/** Every record type written to the audit log. createAuditLog only accepts these. */
export const AUDIT_ENTITY_TYPES = [
  "BankAccount",
  "Company",
  "CompanyContact",
  "CreditNote",
  "Document",
  "Expense",
  "Invoice",
  "Payment",
  "Shipment",
  "User",
] as const;

export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number];
