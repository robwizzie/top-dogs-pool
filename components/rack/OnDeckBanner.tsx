"use client";

import { BellRing } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTournamentView } from "@/lib/rack/hooks/useTournamentView";
import { readyMatches, BYE } from "@/lib/rack/rules/bracket";
import { alertsEnabled, alertsSupported, enableAlerts, registerRackServiceWorker, sendAlert } from "@/lib/rack/alerts";
import { Button } from "./ui";

/**
 * Tells a player their bracket match is next — on screen, with a buzz, and as
 * a phone notification if they've allowed it — so nobody has to keep checking
 * the TV between games.
 */
export function OnDeckBanner({
  roomId,
  roomCode,
  viewerId,
}: {
  roomId: string;
  roomCode: string;
  viewerId: string;
}) {
  const view = useTournamentView(roomId);
  const [enabled, setEnabled] = useState(false);
  const fired = useRef(new Set<string>());

  useEffect(() => {
    void registerRackServiceWorker();
    setEnabled(alertsEnabled());
  }, []);

  const mine = useMemo(() => {
    const t = view.tournament;
    if (!t || t.status === "complete" || !view.resolved) return null;
    const ready = readyMatches(view.resolved);
    const name = (id: string | null) => (id && id !== BYE ? view.profiles.get(id)?.name ?? "your opponent" : "your opponent");
    const live = ready.find((m) => view.onTable.has(m.id) && (m.aId === viewerId || m.bId === viewerId));
    if (live) {
      const opp = live.aId === viewerId ? live.bId : live.aId;
      return { kind: "up" as const, id: live.id, opponent: name(opp), label: live.label };
    }
    // "On deck" = the first match not already on the table.
    const next = ready.find((m) => !view.onTable.has(m.id));
    if (next && (next.aId === viewerId || next.bId === viewerId)) {
      const opp = next.aId === viewerId ? next.bId : next.aId;
      return { kind: "deck" as const, id: next.id, opponent: name(opp), label: next.label };
    }
    return null;
  }, [view, viewerId]);

  useEffect(() => {
    if (!mine) return;
    const key = `${mine.kind}:${view.tournament?.id}:${mine.id}`;
    if (fired.current.has(key)) return;
    fired.current.add(key);
    void sendAlert(
      mine.kind === "up" ? "You're up!" : "You're on deck",
      mine.kind === "up"
        ? `Your match vs ${mine.opponent} is on the table.`
        : `${mine.label}: you vs ${mine.opponent} is next. Chalk up.`,
      `/rack/room/${roomCode}`,
      key,
    );
  }, [mine, view.tournament?.id, roomCode]);

  const inTournament =
    view.tournament &&
    view.tournament.status !== "complete" &&
    Object.values(view.tournament.seeds ?? {}).includes(viewerId);
  if (!inTournament) return null;

  return (
    <div
      className={[
        "flex flex-wrap items-center gap-3 rounded-[var(--rack-radius-lg)] border px-4 py-3",
        mine
          ? "rack-live rack-pop border-[hsl(var(--rack-accent))] bg-[hsl(var(--rack-accent))]/12"
          : "border-[hsl(var(--rack-border))] bg-[hsl(var(--rack-surface))]",
      ].join(" ")}
      role="status"
    >
      <BellRing className="h-5 w-5 shrink-0 text-[hsl(var(--rack-accent))]" />
      <p className="min-w-0 flex-1 text-sm">
        {mine ? (
          <>
            <strong className="font-[family-name:var(--rack-font-display)] text-lg tracking-wide">
              {mine.kind === "up" ? "You're up!" : "You're on deck"}
            </strong>{" "}
            vs {mine.opponent}
          </>
        ) : (
          "You're in the bracket. We'll tell you when you're next."
        )}
      </p>
      {alertsSupported() && !enabled && (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void enableAlerts().then(setEnabled)}
        >
          Alert my phone
        </Button>
      )}
    </div>
  );
}
