"use client";

import Link from "next/link";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/Button";
import type { UserRole } from "@/types";

/** Shows its content only to this role and above; others get a clear message instead of a blank page. */
export function RequireRole({ role, children }: { role: UserRole; children: React.ReactNode }) {
  const { hasRole, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (!hasRole(role)) {
    return (
      <div className="space-y-4 p-6">
        <p className="text-destructive">You do not have permission to view this page.</p>
        <Link href="/">
          <Button variant="outline">Back to dashboard</Button>
        </Link>
      </div>
    );
  }
  return <>{children}</>;
}
