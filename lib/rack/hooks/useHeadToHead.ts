"use client";

import { useEffect, useState } from "react";
import { getSupabaseBrowser } from "../supabase/browser";

export type HeadToHead = { aWins: number; bWins: number };

/**
 * Lifetime record between two players, from the `head_to_head` table, which
 * stores each pairing once with the lower id first. Null while loading or
 * when either side is unknown.
 */
export function useHeadToHead(a: string | null, b: string | null): HeadToHead | null {
  const supabase = getSupabaseBrowser();
  const [result, setResult] = useState<{ key: string; value: HeadToHead } | null>(null);
  const key = a && b ? `${a}|${b}` : null;

  useEffect(() => {
    if (!supabase || !a || !b || a === b) return;
    let active = true;
    const [p1, p2] = a < b ? [a, b] : [b, a];
    void supabase
      .from("head_to_head")
      .select("player1_id, player1_wins, player2_wins")
      .eq("player1_id", p1)
      .eq("player2_id", p2)
      .maybeSingle()
      .then(({ data }) => {
        if (!active) return;
        const row = data as { player1_id: string; player1_wins: number; player2_wins: number } | null;
        const p1Wins = row?.player1_wins ?? 0;
        const p2Wins = row?.player2_wins ?? 0;
        setResult({
          key: `${a}|${b}`,
          value: a === p1 ? { aWins: p1Wins, bWins: p2Wins } : { aWins: p2Wins, bWins: p1Wins },
        });
      });
    return () => {
      active = false;
    };
  }, [supabase, a, b]);

  return result && result.key === key ? result.value : null;
}

/** "Dave leads 3–1", "All square 2–2", "First meeting". */
export function describeHeadToHead(h: HeadToHead, aName: string, bName: string): string {
  if (h.aWins === 0 && h.bWins === 0) return "First meeting";
  if (h.aWins === h.bWins) return `All square ${h.aWins}–${h.bWins}`;
  return h.aWins > h.bWins
    ? `${aName} leads ${h.aWins}–${h.bWins}`
    : `${bName} leads ${h.bWins}–${h.aWins}`;
}
