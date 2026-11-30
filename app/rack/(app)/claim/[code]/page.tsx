import { RackHero } from "@/components/rack/ui";
import { ClaimView } from "@/components/rack/ClaimView";

export const metadata = { title: "Claim your record" };

export default async function RackClaimPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return (
    <>
      <RackHero title="Claim your record" subtitle="You've been playing as a guest. Bring those results to your own account." />
      <div className="mx-auto max-w-md px-4 py-8 sm:px-6">
        <ClaimView code={code} />
      </div>
    </>
  );
}
