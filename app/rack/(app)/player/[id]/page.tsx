import { notFound } from "next/navigation";
import { PlayerView } from "@/components/rack/PlayerView";

export const metadata = { title: "Player" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function RackPlayerPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  return (
    <div className="mx-auto max-w-2xl px-4 py-8 sm:px-6">
      <PlayerView id={id.toLowerCase()} />
    </div>
  );
}
