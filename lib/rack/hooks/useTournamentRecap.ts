"use client";

import { useEffect, useState } from "react";
import { getSupabaseBrowser } from "../supabase/browser";
import type { ResolvedBracket } from "../rules/bracket";
import { buildRecap, type Recap, type ScoredMatch } from "../rules/highlights";
import type { MatchState } from "../rules/match";

/**
 * The night's highlights, once the bracket has a champion. Reads the bracket
 * slots that were played on the scoreboard; slots tapped in by hand still
 * count toward the upset (by seed).
 */
export function useTournamentRecap(
  tournamentId: string | null,
  resolved: ResolvedBracket | null,
  seeds: Record<string, string> | null,
): Recap | null {
  const supabase = getSupabaseBrowser();
  const [recap, setRecap] = useState<Recap | null>(null);
  const complete = Boolean(resolved?.complete);

  useEffect(() => {
    if (!supabase || !tournamentId || !resolved || !complete || !seeds) return;
    let active = true;
    void (async () => {
      const { data: slots } = await supabase
        .from("tournament_matches")
        .select("bracket_match_id, match_id")
        .eq("tournament_id", tournamentId)
        .not("match_id", "is", null);
      const rows = (slots ?? []) as { bracket_match_id: string; match_id: string }[];
      const { data: matches } = rows.length
        ? await supabase
            .from("matches")
            .select("id, live_state, started_at, ended_at, status")
            .in("id", rows.map((r) => r.match_id))
        : { data: [] };
      if (!active) return;
      const scored: ScoredMatch[] = [];
      for (const m of (matches ?? []) as { id: string; live_state: MatchState | null; started_at: string | null; ended_at: string | null; status: string }[]) {
        const slot = rows.find((r) => r.match_id === m.id);
        if (!slot || !m.live_state || m.status !== "complete") continue;
        scored.push({ bracketMatchId: slot.bracket_match_id, state: m.live_state, startedAt: m.started_at, endedAt: m.ended_at });
      }
      const seedMap = new Map(Object.entries(seeds).map(([k, v]) => [Number(k), v]));
      setRecap(buildRecap(resolved, seedMap, scored));
    })();
    return () => {
      active = false;
    };
    // `resolved` changes identity on every load; completion is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supabase, tournamentId, complete, seeds]);

  return recap;
}

/** The recap as short lines, for screens and the share card. */
export function recapLines(recap: Recap, nameOf: (id: string | null) => string | null): { icon: string; title: string; body: string }[] {
  const out: { icon: string; title: string; body: string }[] = [];
  if (recap.biggestUpset) {
    out.push({
      icon: "⚡",
      title: "Biggest upset",
      body: `${nameOf(recap.biggestUpset.winner)} beat ${nameOf(recap.biggestUpset.loser)} (${recap.biggestUpset.detail})`,
    });
  }
  if (recap.longestMatch) {
    out.push({
      icon: "⏱️",
      title: "Longest match",
      body: `${nameOf(recap.longestMatch.a)} vs ${nameOf(recap.longestMatch.b)} · ${recap.longestMatch.detail}`,
    });
  }
  if (recap.mostPatches) {
    out.push({
      icon: "🎖️",
      title: "Most patches",
      body: `${nameOf(recap.mostPatches.player)} · ${recap.mostPatches.count} (${recap.mostPatches.kinds.map((k) => k.replace(/-/g, " ")).join(", ")})`,
    });
  }
  return out;
}
