"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { api } from "@/lib/api";

const LINKS = [
  { href: "/documents", label: "Documents" },
  { href: "/chat", label: "Chat" },
  { href: "/settings", label: "Settings" },
];

export function AppNav({ email }: { email: string }) {
  const pathname = usePathname();
  const router = useRouter();
  async function signOut() {
    await api.post("/auth/logout").catch(() => undefined);
    router.replace("/login");
    router.refresh();
  }
  return (
    <header className="border-b border-stone-200 bg-white">
      <div className="mx-auto flex h-14 max-w-6xl items-center gap-6 px-4">
        <Link href="/documents" className="font-semibold">
          DocChat
        </Link>
        <nav className="flex gap-1 text-sm">
          {LINKS.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className={`rounded-md px-3 py-1.5 ${
                pathname.startsWith(l.href) ? "bg-stone-100 font-medium" : "text-stone-600 hover:bg-stone-50"
              }`}
            >
              {l.label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-3 text-sm text-stone-600">
          <span className="hidden sm:inline">{email}</span>
          <button onClick={signOut} className="rounded-md px-2 py-1 hover:bg-stone-100">
            Sign out
          </button>
        </div>
      </div>
    </header>
  );
}
