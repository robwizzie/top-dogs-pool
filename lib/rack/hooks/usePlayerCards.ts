"use client";

import { useEffect, useState } from "react";
import { getSupabaseBrowser } from "../supabase/browser";
import type { GameType } from "../rules/race";
import type { ProfileRow } from "../types";
import type { RackPatchKind } from "@/components/rack/RackPatch";

export type PlayerCard = {
  id: string;
  avatarUrl: string | null;
  wins: number;
  losses: number;
  /** Positive = current winning streak in this game. */
  streak: number;
  /** The patch worth showing off, rarest first. */
  bestPatch: RackPatchKind | null;
};

type LbRow = {
  titles: number | string;
  sweeps: number | string;
  break_and_runs: number | string;
  eight_on_breaks: number | string;
  nine_on_snaps: number | string;
  mini_sweeps: number | string;
};

// Rarest first: a title beats a sweep beats a break-and-run…
const RANKING: [keyof LbRow, RackPatchKind][] = [
  ["titles", "champion"],
  ["nine_on_snaps", "9-on-snap"],
  ["eight_on_breaks", "8-on-break"],
  ["break_and_runs", "break-and-run"],
  ["sweeps", "sweep"],
  ["mini_sweeps", "mini-sweep"],
];

/**
 * What the TV needs to introduce the players in a match. Loaded once per
 * match; a missing leaderboard function (older database) just means no patch.
 */
export function usePlayerCards(ids: string[], game: GameType | null): Map<string, PlayerCard> {
  const supabase = getSupabaseBrowser();
  const [cards, setCards] = useState<Map<string, PlayerCard>>(new Map());
  const key = ids.join(",");

  useEffect(() => {
    if (!supabase || ids.length === 0 || !game) return;
    let active = true;
    void (async () => {
      const [{ data: profiles }, { data: stats }] = await Promise.all([
        supabase.from("profiles").select("*").in("id", ids),
        supabase.from("player_stats").select("user_id, wins, losses, current_streak").in("user_id", ids).eq("game_type", game),
      ]);
      const lbs = await Promise.all(
        ids.map((id) =>
          supabase.rpc("rack_leaderboard", { p_from: null, p_to: null, p_game: null, p_user: id }),
        ),
      );
      if (!active) return;
      const out = new Map<string, PlayerCard>();
      ids.forEach((id, i) => {
        const p = ((profiles ?? []) as ProfileRow[]).find((x) => x.id === id);
        const s = ((stats ?? []) as { user_id: string; wins: number; losses: number; current_streak: number }[]).find(
          (x) => x.user_id === id,
        );
        const lb = (Array.isArray(lbs[i].data) ? lbs[i].data[0] : null) as LbRow | null;
        const best = lb ? RANKING.find(([k]) => Number(lb[k]) > 0)?.[1] ?? null : null;
        out.set(id, {
          id,
          avatarUrl: p?.avatar_url ?? null,
          wins: s?.wins ?? 0,
          losses: s?.losses ?? 0,
          streak: s?.current_streak ?? 0,
          bestPatch: best,
        });
      });
      setCards(out);
    })();
    return () => {
      active = false;
    };
    // `key` stands in for `ids`, whose identity changes every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supabase, key, game]);

  return cards;
}
