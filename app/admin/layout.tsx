import { AdminShell } from "@/components/admin/admin-shell";
import { AuthUserProvider } from "@/components/auth/auth-user-provider";

export default function AdminLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <AuthUserProvider>
      <AdminShell>{children}</AdminShell>
    </AuthUserProvider>
  );
}
