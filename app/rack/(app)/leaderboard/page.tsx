import { RackHero } from "@/components/rack/ui";
import { LeaderboardView } from "@/components/rack/LeaderboardView";

export const metadata = { title: "Leaderboard" };

export default function RackLeaderboardPage() {
  return (
    <>
      <RackHero title="Leaderboard" subtitle="House-league wins, sweeps, patches and tournament titles — by month, season or all time." />
      <div className="mx-auto max-w-2xl px-4 py-8 sm:px-6">
        <LeaderboardView />
      </div>
    </>
  );
}
