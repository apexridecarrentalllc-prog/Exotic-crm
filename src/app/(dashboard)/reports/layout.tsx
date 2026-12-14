import { RequireRole } from "@/components/shared/RequireRole";

export default function FinanceLayout({ children }: { children: React.ReactNode }) {
  return <RequireRole role="ACCOUNTS_MANAGER">{children}</RequireRole>;
}
