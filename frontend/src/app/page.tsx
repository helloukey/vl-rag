import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/server";

export default async function Home() {
  redirect((await getCurrentUser()) ? "/documents" : "/login");
}
