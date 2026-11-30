"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { getSupabaseBrowser } from "../supabase/browser";
import { resolveBracket, type MatchResults, type ResolvedBracket } from "../rules/bracket";
import type { ProfileRow, TournamentRow } from "../types";

export type TournamentView = {
  tournament: TournamentRow | null;
  resolved: ResolvedBracket | null;
  /** Bracket slots currently being played on the scoreboard. */
  onTable: Set<string>;
  profiles: Map<string, ProfileRow>;
};

/**
 * Read-only view of a table's latest tournament, kept live. For screens that
 * watch rather than run it — the TV. Everything here is public under RLS, so
 * it works without signing in.
 */
export function useTournamentView(roomId: string | null): TournamentView {
  const supabase = getSupabaseBrowser();
  const [tournament, setTournament] = useState<TournamentRow | null>(null);
  const [slots, setSlots] = useState<{ bracket_match_id: string | null; winner_id: string | null; status: string; match_id: string | null }[]>([]);
  const [profiles, setProfiles] = useState<Map<string, ProfileRow>>(new Map());

  const load = useCallback(async () => {
    if (!supabase || !roomId) return;
    const { data } = await supabase
      .from("tournaments")
      .select("*")
      .eq("room_id", roomId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const row = (data as TournamentRow | null) ?? null;
    setTournament(row);
    if (!row) return;
    const [{ data: rows }, { data: people }] = await Promise.all([
      supabase
        .from("tournament_matches")
        .select("bracket_match_id, winner_id, status, match_id")
        .eq("tournament_id", row.id),
      supabase.from("profiles").select("*").in("id", Object.values(row.seeds ?? {})),
    ]);
    setSlots(rows ?? []);
    setProfiles(new Map(((people ?? []) as ProfileRow[]).map((p) => [p.id, p])));
  }, [supabase, roomId]);

  useEffect(() => {
    void load();
  }, [load]);

  const tournamentId = tournament?.id ?? null;
  useEffect(() => {
    if (!supabase || !roomId) return;
    const channel = supabase.channel(`rack_tv_tournament_${roomId}`);
    if (tournamentId) {
      channel.on(
        "postgres_changes",
        { event: "*", schema: "public", table: "tournament_matches", filter: `tournament_id=eq.${tournamentId}` },
        () => void load(),
      );
    }
    // A new tournament or one ending doesn't touch tournament_matches, and
    // `tournaments` isn't on the realtime publication — so the room pointer
    // changing (every match start/finish) is the cue to look again, plus a
    // slow poll for the rest.
    channel.on(
      "postgres_changes",
      { event: "UPDATE", schema: "public", table: "rooms", filter: `id=eq.${roomId}` },
      () => void load(),
    );
    channel.subscribe();
    const poll = setInterval(() => void load(), 30_000);
    return () => {
      clearInterval(poll);
      void supabase.removeChannel(channel);
    };
  }, [supabase, roomId, tournamentId, load]);

  const resolved = useMemo(() => {
    if (!tournament?.bracket || !tournament.seeds) return null;
    const results: MatchResults = {};
    for (const r of slots) {
      if (r.bracket_match_id && r.winner_id) results[r.bracket_match_id] = { winner: r.winner_id };
    }
    const seeds = new Map(Object.entries(tournament.seeds).map(([k, v]) => [Number(k), v]));
    return resolveBracket(tournament.bracket, seeds, results);
  }, [tournament, slots]);

  const onTable = useMemo(
    () =>
      new Set(
        slots
          .filter((r) => r.status === "in_progress" && r.match_id && !r.winner_id)
          .map((r) => r.bracket_match_id!),
      ),
    [slots],
  );

  return { tournament, resolved, onTable, profiles };
}
