import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/server";
import { AppNav } from "@/components/AppNav";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return (
    <div className="flex min-h-screen flex-col">
      <AppNav email={user.email} />
      <div className="flex flex-1 flex-col">{children}</div>
    </div>
  );
}
