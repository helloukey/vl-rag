import { Chat } from "@/components/Chat";

export default async function ConversationPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ q?: string }>;
}) {
  const { id } = await params;
  const { q } = await searchParams;
  return <Chat key={id} initialId={id} initialQuestion={q ?? null} />;
}
