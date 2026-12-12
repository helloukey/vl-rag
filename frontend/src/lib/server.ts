import "server-only";
import { cookies } from "next/headers";
import type { User } from "@vl/shared";

const API = process.env.API_INTERNAL_URL ?? "http://localhost:4000";

/** Server-side session check: forwards the session cookie to the API. */
export async function getCurrentUser(): Promise<User | null> {
  const sid = (await cookies()).get("sid")?.value;
  if (!sid) return null;
  try {
    const res = await fetch(`${API}/auth/me`, { headers: { cookie: `sid=${sid}` }, cache: "no-store" });
    if (!res.ok) return null;
    return ((await res.json()) as { user: User }).user;
  } catch {
    return null;
  }
}
