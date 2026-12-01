"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Play,
  Share2,
  Undo2,

} from "lucide-react";
import { getSupabaseBrowser } from "@/lib/rack/supabase/browser";
import {
  BYE,
  downstreamOf,
  lossesByPlayer,
  readyMatches,
  resolveBracket,
  type MatchResults,
  type ResolvedMatch,
} from "@/lib/rack/rules/bracket";
import { buildSetup, initialState, type MatchState } from "@/lib/rack/rules/match";
import { targetFor } from "@/lib/rack/rules/race";
import {
  skillFor,
  tournamentSettings,
  type ProfileRow,
  type TournamentMatchRow,
  type TournamentRow,

} from "@/lib/rack/types";
import type { RoomMember } from "@/lib/rack/hooks/useRoom";
import { errorMessage, setCurrentMatch, settleTournamentSlot } from "@/lib/rack/table";
import { RackPatch } from "./RackPatch";
import { BracketTree, Lives, LivesStrip } from "./tournament/BracketTree";
import { TournamentSetup } from "./tournament/TournamentSetup";
import { TournamentTools } from "./tournament/TournamentTools";
import { destinationOf, pathFor } from "@/lib/rack/rules/highlights";
import { recapLines, useTournamentRecap } from "@/lib/rack/hooks/useTournamentRecap";
import { describeHeadToHead, useHeadToHead } from "@/lib/rack/hooks/useHeadToHead";
import { celebrate } from "@/lib/rack/celebrate";
import { shareResultsCard } from "@/lib/rack/shareImage";
import {
  Avatar,
  Button,
  Card,
  EmptyState,
  ErrorNote,
  Note,
  Pill,
  PoolBallLoader,
} from "./ui";

type Slot = Pick<TournamentMatchRow, "id" | "bracket_match_id" | "winner_id" | "status" | "match_id">;

/**
 * Tournament runner.
 *
 * Seeding generates the entire bracket at once and stores it on the
 * tournament row, so it can be drawn before a ball is struck and every
 * subsequent round is a pure function of the results so far.
 *
 * A bracket match is either scored live — "Score it" puts it on the table and
 * the scoreboard's result fills the slot when it ends — or tapped in by hand.
 * Any result can be corrected; correcting one clears everything downstream of
 * it, because those pairings may no longer be the ones that were played.
 */
export function TournamentPanel({
  roomId,
  members,
  isHost,
  ownerId,
  onPlayersChanged,
  tableBusy,
  onTableChanged,
  tableName,
  onClose,
}: {
  roomId: string;
  members: RoomMember[];
  isHost: boolean;
  /** Re-read the table, so the scoreboard opens without waiting on realtime. */
  onTableChanged?: () => Promise<void>;
  /** Shown on the shareable results card. */
  tableName?: string;
  /** Signed-in account; owns any guest added from the setup screen. */
  ownerId: string | null;
  onPlayersChanged: () => Promise<void>;
  /** A match is already being scored at this table. */
  tableBusy: boolean;
  onClose: () => void;
}) {
  const supabase = getSupabaseBrowser();
  const [tournament, setTournament] = useState<TournamentRow | null>(null);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [entrants, setEntrants] = useState<Map<string, ProfileRow>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [creatingNew, setCreatingNew] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [choosingBreaker, setChoosingBreaker] = useState<string | null>(null);
  const [lastRecorded, setLastRecorded] = useState<string | null>(null);
  const [follow, setFollow] = useState<string | null>(null);
  const [managing, setManaging] = useState(false);
  const [editingLineup, setEditingLineup] = useState(false);

  const tournamentId = tournament?.id ?? null;

  // Names come from the entrants' own profiles, not from whoever is seated at
  // the table right now — removing someone from the table mid-bracket must
  // not turn them into "Unknown".
  const profileOf = useCallback(
    (id: string | null) => {
      if (!id || id === BYE) return null;
      return entrants.get(id) ?? members.find((m) => m.user_id === id)?.profile ?? null;
    },
    [entrants, members],
  );
  const nameOf = useCallback(
    (id: string | null) => {
      if (!id) return null;
      if (id === BYE) return "Bye";
      return profileOf(id)?.name ?? "Unknown";
    },
    [profileOf],
  );

  /* ---- loading ------------------------------------------------------- */

  const loadSlots = useCallback(
    async (tid: string): Promise<Slot[]> => {
      if (!supabase) return [];
      const { data, error: err } = await supabase
        .from("tournament_matches")
        .select("id, bracket_match_id, winner_id, status, match_id")
        .eq("tournament_id", tid);
      if (err) throw err;
      return (data ?? []) as Slot[];
    },
    [supabase],
  );

  /**
   * A slot being played on the scoreboard settles when that match ends. The
   * host's phone usually does it on "Back to the table", but the match may
   * have been finished — or abandoned — on another phone, so sweep here too.
   */
  const reconcile = useCallback(
    async (rows: Slot[]): Promise<boolean> => {
      if (!supabase || !isHost) return false;
      const live = rows.filter((r) => r.status === "in_progress" && r.match_id && !r.winner_id);
      if (live.length === 0) return false;
      const { data } = await supabase
        .from("matches")
        .select("id, status, winner_id, live_state")
        .in("id", live.map((r) => r.match_id!));
      let changed = false;
      for (const m of (data ?? []) as {
        id: string;
        status: string;
        winner_id: string | null;
        live_state: MatchState | null;
      }[]) {
        const slot = live.find((r) => r.match_id === m.id)!;
        if (m.status === "complete") {
          const st = m.live_state;
          const winner =
            m.winner_id ??
            (st && st.winner !== null ? st.players[st.winner].userId : null);
          if (winner) {
            await settleTournamentSlot(supabase, slot.id, winner);
            changed = true;
          }
        } else if (m.status === "abandoned") {
          await supabase
            .from("tournament_matches")
            .update({ status: "pending", match_id: null, started_at: null })
            .eq("id", slot.id)
            .is("winner_id", null);
          changed = true;
        }
      }
      return changed;
    },
    [supabase, isHost],
  );

  const load = useCallback(async () => {
    if (!supabase) return;
    try {
      // The latest tournament, finished or not: a champion stays on screen
      // until the host starts the next one.
      const { data, error: err } = await supabase
        .from("tournaments")
        .select("*")
        .eq("room_id", roomId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (err) throw err;

      const row = (data as TournamentRow | null) ?? null;
      setTournament(row);

      if (row) {
        let rows = await loadSlots(row.id);
        if (await reconcile(rows)) rows = await loadSlots(row.id);
        setSlots(rows);

        const ids = Object.values(row.seeds ?? {});
        if (ids.length > 0) {
          const { data: profiles } = await supabase.from("profiles").select("*").in("id", ids);
          setEntrants(new Map(((profiles ?? []) as ProfileRow[]).map((p) => [p.id, p])));
        }
      } else {
        setSlots([]);
      }
    } catch (err) {
      setError(errorMessage(err, "Couldn't load the tournament."));
    } finally {
      setLoading(false);
    }
  }, [supabase, roomId, loadSlots, reconcile]);

  useEffect(() => {
    void load();
  }, [load]);

  // Results land from whoever is recording them; keep every device in step.
  // Keyed on the id, not the row object, so a reload doesn't resubscribe.
  useEffect(() => {
    if (!supabase || !tournamentId) return;
    const channel = supabase
      .channel(`rack_tournament_${tournamentId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "tournament_matches",
          filter: `tournament_id=eq.${tournamentId}`,
        },
        () => void load(),
      )
      .subscribe();
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      void supabase.removeChannel(channel);
    };
  }, [supabase, tournamentId, load]);

  /* ---- derived ------------------------------------------------------- */

  const results = useMemo(() => {
    const out: MatchResults = {};
    for (const r of slots) {
      if (r.bracket_match_id && r.winner_id) out[r.bracket_match_id] = { winner: r.winner_id };
    }
    return out;
  }, [slots]);

  const onTable = useMemo(
    () =>
      new Set(
        slots
          .filter((r) => r.status === "in_progress" && r.match_id && !r.winner_id)
          .map((r) => r.bracket_match_id!),
      ),
    [slots],
  );

  const resolved = useMemo(() => {
    if (!tournament?.bracket || !tournament.seeds) return null;
    const seeds = new Map(
      Object.entries(tournament.seeds).map(([seed, id]) => [Number(seed), id]),
    );
    return resolveBracket(tournament.bracket, seeds, results);
  }, [tournament, results]);

  const settings = tournamentSettings(tournament?.bracket ?? null);
  const recap = useTournamentRecap(tournament?.id ?? null, resolved, tournament?.seeds ?? null);
  const endedEarly = tournament?.status === "complete" && !tournament.winner_id;

  // Close the tournament out once the bracket has a champion — and reopen it
  // if a correction takes the champion away again.
  useEffect(() => {
    if (!supabase || !tournament || !resolved || !isHost || endedEarly) return;
    const champ = resolved.complete ? resolved.champion : null;
    if (champ && (tournament.status !== "complete" || tournament.winner_id !== champ)) {
      const patch = {
        status: "complete" as const,
        winner_id: champ,
        completed_at: new Date().toISOString(),
      };
      setTournament({ ...tournament, ...patch });
      void supabase.from("tournaments").update(patch).eq("id", tournament.id);
    } else if (!champ && tournament.status === "complete") {
      const patch = { status: "in_progress" as const, winner_id: null, completed_at: null };
      setTournament({ ...tournament, ...patch });
      void supabase.from("tournaments").update(patch).eq("id", tournament.id);
    }
  }, [supabase, tournament, resolved, isHost, endedEarly]);

  // Crown the champion with confetti: when it happens on this screen, or on
  // opening the tournament within a few minutes of it ending.
  const wasComplete = useRef<boolean | null>(null);
  useEffect(() => {
    if (!resolved) return;
    const done = resolved.complete && !endedEarly;
    const fresh =
      wasComplete.current === null &&
      done &&
      tournament?.completed_at &&
      Date.now() - new Date(tournament.completed_at).getTime() < 5 * 60_000;
    if ((wasComplete.current === false && done) || fresh) void celebrate("champion");
    wasComplete.current = done;
  }, [resolved, endedEarly, tournament?.completed_at]);

  /* ---- host actions -------------------------------------------------- */

  const run = useCallback(async (fn: () => Promise<void>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorMessage(err, fallback));
    } finally {
      setBusy(false);
    }
  }, []);

  const recordWinner = useCallback(
    (slot: ResolvedMatch, winnerId: string) =>
      run(async () => {
        if (!supabase || !tournament) return;
        const { error: err } = await supabase.from("tournament_matches").upsert(
          {
            tournament_id: tournament.id,
            bracket_match_id: slot.id,
            round: slot.round,
            match_number: slot.order,
            bracket: slot.bracket,
            player1_id: slot.aId === BYE ? null : slot.aId,
            player2_id: slot.bId === BYE ? null : slot.bId,
            winner_id: winnerId,
            status: "completed",
            completed_at: new Date().toISOString(),
          },
          { onConflict: "tournament_id,bracket_match_id" },
        );
        if (err) throw err;
        setLastRecorded(slot.id);
        await load();
      }, "Couldn't record that result."),
    [supabase, tournament, load, run],
  );

  /** Change or clear a result, and clear everything it fed into. */
  const correct = useCallback(
    (slot: ResolvedMatch, winnerId: string | null) =>
      run(async () => {
        if (!supabase || !tournament?.bracket) return;
        const downstream = downstreamOf(tournament.bracket, slot.id);
        if (downstream.length > 0) {
          const { error: err } = await supabase
            .from("tournament_matches")
            .delete()
            .eq("tournament_id", tournament.id)
            .in("bracket_match_id", downstream);
          if (err) throw err;
        }
        if (winnerId) {
          const { error: err } = await supabase
            .from("tournament_matches")
            .update({ winner_id: winnerId, status: "completed", completed_at: new Date().toISOString() })
            .eq("tournament_id", tournament.id)
            .eq("bracket_match_id", slot.id);
          if (err) throw err;
        } else {
          const { error: err } = await supabase
            .from("tournament_matches")
            .delete()
            .eq("tournament_id", tournament.id)
            .eq("bracket_match_id", slot.id);
          if (err) throw err;
        }
        setEditing(null);
        setLastRecorded(null);
        await load();
      }, "Couldn't change that result."),
    [supabase, tournament, load, run],
  );

  /** Put a bracket match on the scoreboard. Its result fills the slot. */
  const playOnTable = useCallback(
    (slot: ResolvedMatch, breakerId: string) =>
      run(async () => {
        if (!supabase || !tournament) return;
        const first = profileOf(breakerId);
        const second = profileOf(breakerId === slot.aId ? slot.bId : slot.aId);
        if (!first || !second) throw new Error("Couldn't find both players.");
        const game = tournament.game_type;
        const built = buildSetup({
          game,
          isCasual: false,
          breaker: 0,
          raceTo: settings.raceTo,
          players: [
            { userId: first.id, name: first.name, skill: skillFor(first, game) },
            { userId: second.id, name: second.name, skill: skillFor(second, game) },
          ],
        });
        if (!built.ok) {
          throw new Error(`${built.error} Or tap the winner in by hand.`);
        }

        const now = new Date().toISOString();
        const { data: row, error: slotError } = await supabase
          .from("tournament_matches")
          .upsert(
            {
              tournament_id: tournament.id,
              bracket_match_id: slot.id,
              round: slot.round,
              match_number: slot.order,
              bracket: slot.bracket,
              player1_id: slot.aId,
              player2_id: slot.bId,
              status: "in_progress",
              started_at: now,
            },
            { onConflict: "tournament_id,bracket_match_id" },
          )
          .select("id")
          .single();
        if (slotError) throw slotError;

        const setup = built.setup;
        const { data: match, error: matchError } = await supabase
          .from("matches")
          .insert({
            room_id: roomId,
            game_type: setup.game,
            is_casual: false,
            status: "in_progress",
            setup,
            live_state: initialState(setup),
            version: 0,
            player_ids: setup.players.map((p) => p.userId),
            started_at: now,
            tournament_match_id: row.id,
          })
          .select("id")
          .single();
        if (matchError) throw matchError;

        const { error: linkError } = await supabase
          .from("tournament_matches")
          .update({ match_id: match.id })
          .eq("id", row.id);
        if (linkError) throw linkError;

        setChoosingBreaker(null);
        // RoomView swaps to the scoreboard as soon as the table points here.
        await setCurrentMatch(supabase, roomId, match.id as string);
        await onTableChanged?.();
      }, "Couldn't start that match."),
    [supabase, tournament, profileOf, settings.raceTo, roomId, run, onTableChanged],
  );



  /* ---- render -------------------------------------------------------- */

  if (loading) return <PoolBallLoader label="Loading the bracket" />;

  if (!tournament || creatingNew || editingLineup) {
    return (
      <TournamentSetup
        roomId={roomId}
        members={members}
        isHost={isHost}
        ownerId={ownerId}
        onPlayersChanged={onPlayersChanged}
        existing={editingLineup ? tournament : null}
        onCreated={async () => {
          setCreatingNew(false);
          setEditingLineup(false);
          setManaging(false);
          setSlots([]);
          await load();
        }}
        onCancel={() => {
          if (editingLineup) setEditingLineup(false);
          else if (tournament) setCreatingNew(false);
          else onClose();
        }}
      />
    );
  }

  if (!resolved) {
    return (
      <EmptyState title="Bracket not seeded">
        <Button className="mt-3" onClick={onClose}>
          Back
        </Button>
      </EmptyState>
    );
  }

  const active = tournament.status !== "complete";
  const ready = active ? readyMatches(resolved) : [];
  const losses = lossesByPlayer(resolved);
  const canEdit = isHost && !endedEarly;
  const editingMatch = editing ? resolved.byId.get(editing) ?? null : null;
  const lastMatch = lastRecorded ? resolved.byId.get(lastRecorded) ?? null : null;
  const entrantIds = Object.entries(tournament.seeds ?? {})
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([, id]) => id);
  const seedOf = new Map(entrantIds.map((id, i) => [id, i + 1] as [string, number]));
  // Record in this tournament (byes don't count) and skill level, per player.
  const record = new Map<string, { wins: number; losses: number }>();
  for (const m of resolved.matches) {
    if (m.walkover || !m.winnerId || !m.loserId || m.loserId === BYE) continue;
    const w = record.get(m.winnerId) ?? { wins: 0, losses: 0 };
    const l = record.get(m.loserId) ?? { wins: 0, losses: 0 };
    record.set(m.winnerId, { ...w, wins: w.wins + 1 });
    record.set(m.loserId, { ...l, losses: l.losses + 1 });
  }
  const slOf = (id: string | null) => {
    const p = profileOf(id);
    return p ? skillFor(p, tournament.game_type) : null;
  };
  const sideInfo = (id: string | null): MatchupSide => ({
    profile: profileOf(id),
    name: nameOf(id) ?? "—",
    seed: id ? seedOf.get(id) ?? null : null,
    sl: slOf(id),
    wins: id ? record.get(id)?.wins ?? 0 : 0,
    losses: id ? record.get(id)?.losses ?? 0 : 0,
  });
  // The race this pairing would play, shown before anyone breaks.
  const raceFor = (aId: string | null, bId: string | null): string | null => {
    if (settings.raceTo && tournament.game_type === "8-ball") {
      return settings.raceTo === 1 ? "One game" : `Race to ${settings.raceTo}`;
    }
    const ta = targetFor(tournament.game_type, slOf(aId), slOf(bId));
    const tb = targetFor(tournament.game_type, slOf(bId), slOf(aId));
    if (ta === null || tb === null) return null;
    return tournament.game_type === "9-ball" ? `${ta} – ${tb} pts` : `Race ${ta} – ${tb}`;
  };
  const liveIds = new Set(
    resolved.matches.filter((m) => onTable.has(m.id)).flatMap((m) => [m.aId, m.bId]).filter((x): x is string => Boolean(x)),
  );

  return (
    <div className="space-y-4">
      <Card className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-[0.32em] text-[hsl(var(--rack-accent))]">
            {tournament.bracket_type === "double" ? "Double elimination" : "Single elimination"}
          </p>
          <h2 className="truncate font-[family-name:var(--rack-font-display)] text-2xl tracking-wide">
            {tournament.name}
          </h2>
          <p className="text-sm text-[hsl(var(--rack-fg-muted))]">
            {tournament.game_type} ·{" "}
            {settings.raceTo && tournament.game_type === "8-ball"
              ? `race to ${settings.raceTo}`
              : "APA handicap"}{" "}
            · {resolved.bracket.playerCount} players
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {isHost && !active && (
            <Button variant="primary" onClick={() => setCreatingNew(true)}>
              New tournament
            </Button>
          )}
          {isHost && active && (
            <Button variant={managing ? "primary" : "secondary"} onClick={() => setManaging((v) => !v)}>
              ⚙ Manage bracket
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Back to table
          </Button>
        </div>
      </Card>

      <ErrorNote>{error}</ErrorNote>

      {active && <ProgressCard resolved={resolved} losses={losses} />}

      {endedEarly && (
        <Note>This tournament was ended early. The bracket below is how it stood.</Note>
      )}

      {resolved.champion && (
        <ChampionCard
          placements={[...resolved.placements.entries()].sort((a, b) => a[1] - b[1])}
          profileOf={profileOf}
          nameOf={nameOf}
          recap={recap ? recapLines(recap, nameOf) : []}
          share={{
            tournamentName: tournament.name,
            tableName: tableName ?? "Rack Up",
            subtitle: `${tournament.game_type} · ${
              tournament.bracket_type === "double" ? "double elimination" : "single elimination"
            } · ${resolved.bracket.playerCount} players`,
          }}
        />
      )}

      {managing && isHost && active && (
        <TournamentTools
          tournament={tournament}
          members={members}
          nameOf={nameOf}
          hasResults={Object.keys(results).length > 0}
          liveIds={liveIds}
          onChanged={load}
          onEditLineup={() => setEditingLineup(true)}
          onClose={() => setManaging(false)}
        />
      )}

      {editingMatch && canEdit && (
        <CorrectionCard
          match={editingMatch}
          nameOf={nameOf}
          affected={downstreamOf(resolved.bracket, editingMatch.id).filter(
            (id) => results[id] || onTable.has(id),
          ).length}
          busy={busy}
          onChange={(winner) => void correct(editingMatch, winner)}
          onCancel={() => setEditing(null)}
        />
      )}

      {ready.length > 0 && (
        <Card>
          <div className="mb-3 flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold uppercase tracking-[0.2em] text-[hsl(var(--rack-accent))]">
              Up next
            </h3>
            {isHost && lastMatch?.winnerId && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => void correct(lastMatch, null)}
              >
                <Undo2 className="h-3.5 w-3.5" /> Undo {nameOf(lastMatch.winnerId)} win
              </Button>
            )}
          </div>
          <ul className="rack-stagger space-y-2">
            {ready.map((m, index) => {
              const live = onTable.has(m.id);
              const hero = index === 0 || live;
              return (
                <li
                  key={m.id}
                  style={{ ["--i" as string]: index }}
                  className={[
                    "space-y-3 rounded-xl border px-3 py-3",
                    live
                      ? "rack-live border-[hsl(var(--rack-accent))] bg-[hsl(var(--rack-accent))]/8"
                      : hero
                        ? "border-[hsl(var(--rack-primary))]/50 bg-[hsl(var(--rack-primary))]/5"
                        : "border-[hsl(var(--rack-border))]",
                  ].join(" ")}
                >
                  <div className="flex items-center justify-between gap-2">
                    <Pill>{m.label}</Pill>
                    {live ? (
                      <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[hsl(var(--rack-secondary))]">
                        <span className="rack-live-dot" /> On the table
                      </span>
                    ) : index === 0 ? (
                      <span className="text-xs font-semibold uppercase tracking-wider text-[hsl(var(--rack-primary))]">
                        On deck
                      </span>
                    ) : null}
                  </div>
                  <Matchup
                    a={sideInfo(m.aId)}
                    b={sideInfo(m.bId)}
                    lives={resolved.bracket.type === "double" ? 2 : 1}
                    race={raceFor(m.aId, m.bId)}
                    large={hero}
                  />
                  <NextHint resolved={resolved} matchId={m.id} nameOf={nameOf} />
                  {hero && (
                    <HeadToHeadLine
                      a={m.aId}
                      b={m.bId}
                      aName={nameOf(m.aId) ?? ""}
                      bName={nameOf(m.bId) ?? ""}
                    />
                  )}

                  {isHost && choosingBreaker === m.id ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs text-[hsl(var(--rack-fg-muted))]">Who breaks?</span>
                      {[m.aId!, m.bId!].map((id) => (
                        <Button
                          key={id}
                          size="sm"
                          variant="primary"
                          disabled={busy}
                          onClick={() => void playOnTable(m, id)}
                        >
                          {nameOf(id)}
                        </Button>
                      ))}
                      <Button size="sm" variant="ghost" onClick={() => setChoosingBreaker(null)}>
                        Cancel
                      </Button>
                    </div>
                  ) : isHost ? (
                    <div className="flex flex-wrap gap-2">
                      {!live && (
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={busy || tableBusy}
                          title={tableBusy ? "Finish the match on the table first" : undefined}
                          onClick={() => setChoosingBreaker(m.id)}
                        >
                          <Play className="h-3.5 w-3.5" /> Score it
                        </Button>
                      )}
                      <Button size="sm" disabled={busy} onClick={() => void recordWinner(m, m.aId!)}>
                        {nameOf(m.aId)} won
                      </Button>
                      <Button size="sm" disabled={busy} onClick={() => void recordWinner(m, m.bId!)}>
                        {nameOf(m.bId)} won
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {isHost ? (
            <p className="mt-3 text-xs text-[hsl(var(--rack-fg-muted))]">
              &ldquo;Score it&rdquo; puts the match on the scoreboard and the TV, and fills in
              the bracket when it ends. Got one wrong? Tap any finished match in the
              bracket to fix it.
            </p>
          ) : (
            <p className="mt-3 text-xs text-[hsl(var(--rack-fg-muted))]">
              The host records results.
            </p>
          )}
          {tableBusy && isHost && (
            <p className="mt-1 text-xs text-[hsl(var(--rack-fg-muted))]">
              A match is being scored at this table — finish it to start the next one.
            </p>
          )}
        </Card>
      )}

      {follow && resolved.bracket && (
        <PathCard resolved={resolved} playerId={follow} nameOf={nameOf} onClear={() => setFollow(null)} />
      )}
      <LivesStrip
        ids={entrantIds}
        resolved={resolved}
        nameOf={nameOf}
        profileOf={profileOf}
        follow={follow}
        onFollow={(id) => setFollow((cur) => (cur === id ? null : id))}
        recordOf={(id) => record.get(id)}
      />
      <BracketTree
        resolved={resolved}
        seedOf={seedOf}
        profileOf={profileOf}
        nameOf={nameOf}
        onTable={onTable}
        readyIds={new Set(ready.map((m) => m.id))}
        follow={follow}
        onFollow={(id) => setFollow((cur) => (cur === id ? null : id))}
        onFix={canEdit ? (id) => setEditing(id) : undefined}
        slOf={(id) => slOf(id)}
      />
    </div>
  );
}

/* ------------------------------------------------------------------------ */

function CorrectionCard({
  match,
  nameOf,
  affected,
  busy,
  onChange,
  onCancel,
}: {
  match: ResolvedMatch;
  nameOf: (id: string | null) => string | null;
  affected: number;
  busy: boolean;
  onChange: (winner: string | null) => void;
  onCancel: () => void;
}) {
  const other = match.winnerId === match.aId ? match.bId : match.aId;
  return (
    <Card className="space-y-3 border-[hsl(var(--rack-accent))]/50">
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-[0.32em] text-[hsl(var(--rack-accent))]">
          Fix a result · {match.label}
        </p>
        <p className="mt-1 text-sm">
          {nameOf(match.aId)} vs {nameOf(match.bId)} —{" "}
          <strong>{nameOf(match.winnerId)}</strong> recorded as the winner.
        </p>
        {affected > 0 && (
          <p className="mt-1 text-sm text-[hsl(var(--rack-danger))]">
            {affected} later {affected === 1 ? "result depends" : "results depend"} on this one
            and will be cleared so they can be replayed with the right players.
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {other && other !== BYE && (
          <Button variant="primary" size="sm" disabled={busy} onClick={() => onChange(other)}>
            {nameOf(other)} actually won
          </Button>
        )}
        <Button variant="danger" size="sm" disabled={busy} onClick={() => onChange(null)}>
          Clear result
        </Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </Card>
  );
}

/** "Follow a player": their record so far and who's next. */
function PathCard({
  resolved,
  playerId,
  nameOf,
  onClear,
}: {
  resolved: NonNullable<ReturnType<typeof resolveBracket>>;
  playerId: string;
  nameOf: (id: string | null) => string | null;
  onClear: () => void;
}) {
  const path = pathFor(resolved, playerId);
  const won = path.played.filter((p) => p.won).length;
  const lost = path.played.length - won;
  const place = resolved.placements.get(playerId);
  const feeder = (from: ResolvedMatch) => {
    const names = [from.aId, from.bId].filter((x): x is string => Boolean(x) && x !== BYE).map((x) => nameOf(x));
    return names.length === 2 ? `${names[0]} or ${names[1]}` : `the ${from.label} result`;
  };
  return (
    <Card className="rack-pop space-y-2 border-[hsl(var(--rack-primary))]/50">
      <div className="flex items-center justify-between gap-2">
        <p className="font-[family-name:var(--rack-font-display)] text-xl tracking-wide">
          {nameOf(playerId)}&apos;s path
        </p>
        <Button size="sm" variant="ghost" onClick={onClear}>
          Clear
        </Button>
      </div>
      <p className="text-sm">
        {won}–{lost} so far
        {place ? ` · finished ${place === 1 ? "1st 🏆" : place === 2 ? "2nd" : "3rd"}` : ""}
        {path.eliminated && !place ? " · knocked out" : ""}
      </p>
      {path.played.length > 0 && (
        <p className="text-xs text-[hsl(var(--rack-fg-muted))]">
          {path.played
            .map((p) => `${p.won ? "Beat" : "Lost to"} ${nameOf(p.opponent)}`)
            .join(" → ")}
        </p>
      )}
      {path.next && (
        <p className="text-sm font-semibold text-[hsl(var(--rack-primary))]">
          Next · {path.next.label}:{" "}
          {path.nextOpponent && "id" in path.nextOpponent
            ? `vs ${nameOf(path.nextOpponent.id)}`
            : path.nextOpponent
              ? `vs the ${path.nextOpponent.take} of ${feeder(path.nextOpponent.from)}`
              : "opponent to be decided"}
        </p>
      )}
    </Card>
  );
}


/* ------------------------------------------------------------------------ */

export type MatchupSide = {
  profile: ProfileRow | null;
  name: string;
  seed: number | null;
  sl: number | null;
  wins: number;
  losses: number;
};

/**
 * Two players facing off: seed, skill level, record in this tournament and
 * lives left under each name, and the race for this match between them.
 */
export function Matchup({
  a,
  b,
  lives,
  race,
  large,
}: {
  a: MatchupSide;
  b: MatchupSide;
  lives: number;
  /** e.g. "Race 3 – 2" or "Race to 3"; null when the race can't be worked out. */
  race: string | null;
  large: boolean;
}) {
  const size = large ? 44 : 34;
  const side = (p: MatchupSide, align: "left" | "right") => {
    const facts = [
      p.seed ? `#${p.seed}` : null,
      p.sl ? `SL ${p.sl}` : null,
      p.wins + p.losses > 0 ? `${p.wins}–${p.losses}` : null,
    ].filter(Boolean);
    return (
      <div className={["flex min-w-0 flex-1 items-center gap-2", align === "right" ? "flex-row-reverse text-right" : ""].join(" ")}>
        <Avatar name={p.name} url={p.profile?.avatar_url} size={size} />
        <div className="min-w-0">
          <p className={["truncate font-[family-name:var(--rack-font-display)] tracking-wide", large ? "text-xl" : "text-base"].join(" ")}>
            {p.name}
          </p>
          <p className={["flex flex-wrap items-center gap-x-1.5 text-[11px] text-[hsl(var(--rack-fg-muted))]", align === "right" ? "justify-end" : ""].join(" ")}>
            <span>{facts.join(" · ")}</span>
            <Lives lost={p.losses} lives={lives} />
          </p>
        </div>
      </div>
    );
  };
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        {side(a, "left")}
        <span
          className={[
            "shrink-0 font-[family-name:var(--rack-font-display)] text-[hsl(var(--rack-secondary))]",
            large ? "text-2xl" : "text-base",
          ].join(" ")}
        >
          VS
        </span>
        {side(b, "right")}
      </div>
      {/* Its own line, so it never squeezes the names on a phone. */}
      {race && (
        <p className="text-center">
          <span className="inline-block rounded-full border border-[hsl(var(--rack-border))] px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[hsl(var(--rack-fg-muted))]">
            {race}
          </span>
        </p>
      )}
    </div>
  );
}

/** How far through the bracket the night is, and who's still standing. */
export function ProgressCard({
  resolved,
  losses,
}: {
  resolved: NonNullable<ReturnType<typeof resolveBracket>>;
  losses: Map<string, number>;
}) {
  const played = resolved.matches.filter((m) => !m.walkover && m.winnerId).length;
  const total = totalMatches(resolved);
  const lives = resolved.bracket.type === "double" ? 2 : 1;
  const seeds = resolved.bracket.playerCount;
  const out = [...losses.values()].filter((l) => l >= lives).length;
  const alive = seeds - out;
  const pct = total === 0 ? 0 : Math.round((played / total) * 100);
  return (
    <Card className="space-y-2">
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="font-semibold">
          {played} of {total} matches played
        </span>
        <span className="text-[hsl(var(--rack-fg-muted))]">
          {alive} {alive === 1 ? "player" : "players"} still alive
        </span>
      </div>
      <div className="rack-progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <span style={{ width: `${pct}%` }} />
      </div>
    </Card>
  );
}

/** The crowning moment: the champion patch, and the podium. */
export function ChampionCard({
  placements,
  profileOf,
  nameOf,
  share,
  recap = [],
}: {
  placements: [string, number][];
  profileOf: (id: string | null) => ProfileRow | null;
  nameOf: (id: string | null) => string | null;
  share?: { tournamentName: string; tableName: string; subtitle: string };
  /** The night's highlights, shown under the podium and on the share card. */
  recap?: { icon: string; title: string; body: string }[];
}) {
  const [sharing, setSharing] = useState<"idle" | "busy" | "downloaded">("idle");
  const place = (n: number) => nameOf(placements.find(([, p]) => p === n)?.[0] ?? null);
  async function onShare() {
    if (!share) return;
    setSharing("busy");
    try {
      const result = await shareResultsCard({
        ...share,
        champion: place(1) ?? "Champion",
        runnerUp: place(2),
        third: place(3),
        highlights: recap.map((r) => `${r.title}: ${r.body}`),
      });
      setSharing(result === "downloaded" ? "downloaded" : "idle");
    } catch {
      setSharing("idle");
    }
  }
  const [champ] = placements.find(([, p]) => p === 1) ?? [null];
  const order = [2, 1, 3]
    .map((place) => placements.find(([, p]) => p === place))
    .filter((x): x is [string, number] => Boolean(x));
  return (
    <Card className="rack-pop relative overflow-hidden text-center">
      <div className="rack-champion pointer-events-none absolute inset-0" aria-hidden />
      <div className="relative">
        <p className="text-[11px] font-semibold uppercase tracking-[0.32em] text-[hsl(var(--rack-accent))]">
          Tournament champion
        </p>
        <div className="rack-float mx-auto mt-3 w-fit">
          <RackPatch kind="champion" size={156} delay={200} showLabel={false} />
        </div>
        <p className="mt-2 font-[family-name:var(--rack-font-display)] text-4xl tracking-wide sm:text-5xl">
          {nameOf(champ)}
        </p>

        <div className="mx-auto mt-6 flex max-w-md items-end justify-center gap-3">
          {order.map(([id, place]) => (
            <div key={id} className="flex flex-1 flex-col items-center gap-2">
              <Avatar
                name={nameOf(id) ?? "?"}
                url={profileOf(id)?.avatar_url}
                size={place === 1 ? 56 : 44}
                ring={place === 1}
              />
              <p className="w-full truncate text-sm font-semibold">{nameOf(id)}</p>
              <div
                className={[
                  "flex w-full items-start justify-center rounded-t-lg pt-2 font-[family-name:var(--rack-font-display)] text-2xl",
                  place === 1
                    ? "h-24 bg-[hsl(var(--rack-gold))] text-[hsl(var(--rack-accent-fg))]"
                    : place === 2
                      ? "h-16 bg-[hsl(var(--rack-border-strong))]"
                      : "h-12 bg-[hsl(var(--rack-secondary))]/70",
                ].join(" ")}
              >
                {place}
              </div>
            </div>
          ))}
        </div>
        {recap.length > 0 && (
          <ul className="rack-stagger mx-auto mt-6 max-w-md space-y-2 text-left">
            {recap.map((r, k) => (
              <li
                key={r.title}
                style={{ ["--i" as string]: k + 3 }}
                className="flex gap-3 rounded-[var(--rack-radius)] border border-[hsl(var(--rack-border))] bg-[hsl(var(--rack-surface))]/70 px-3 py-2"
              >
                <span className="text-xl" aria-hidden>{r.icon}</span>
                <span className="min-w-0">
                  <span className="block text-[11px] font-semibold uppercase tracking-[0.2em] text-[hsl(var(--rack-accent))]">
                    {r.title}
                  </span>
                  <span className="block text-sm">{r.body}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
        {share && (
          <Button
            variant="primary"
            size="lg"
            className="mt-6 w-full sm:w-auto"
            disabled={sharing === "busy"}
            onClick={() => void onShare()}
          >
            <Share2 className="h-4 w-4" />
            {sharing === "busy"
              ? "Making the card…"
              : sharing === "downloaded"
                ? "Saved — share it anywhere"
                : "Share results"}
          </Button>
        )}
      </div>
    </Card>
  );
}

/**
 * Matches the bracket will actually play, known from the start so the
 * progress bar doesn't jump as byes resolve. Every match eliminates or
 * wounds exactly one player: single elimination needs n−1 losses, double
 * needs 2n−2 before the grand final, plus one more if the grand final has to
 * be reset.
 */
export function totalMatches(resolved: NonNullable<ReturnType<typeof resolveBracket>>): number {
  const n = resolved.bracket.playerCount;
  if (resolved.bracket.type === "single") return Math.max(0, n - 1);
  const reset = resolved.byId.get("GF-RESET");
  return Math.max(0, 2 * n - 2) + (reset && !reset.walkover ? 1 : 0);
}

/** Lifetime record between the two players on deck, if they've met. */
function HeadToHeadLine({
  a,
  b,
  aName,
  bName,
}: {
  a: string | null;
  b: string | null;
  aName: string;
  bName: string;
}) {
  const h2h = useHeadToHead(a, b);
  if (!h2h) return null;
  return (
    <p className="text-center text-xs font-semibold uppercase tracking-[0.18em] text-[hsl(var(--rack-fg-muted))]">
      {describeHeadToHead(h2h, aName, bName)}
    </p>
  );
}


/** "Winner → Semifinal vs Pete · Loser → Losers Round 2 vs Jess". */
function NextHint({
  resolved,
  matchId,
  nameOf,
}: {
  resolved: NonNullable<ReturnType<typeof resolveBracket>>;
  matchId: string;
  nameOf: (id: string | null) => string | null;
}) {
  const describe = (take: "winner" | "loser") => {
    const d = destinationOf(resolved, matchId, take);
    if (!d) return null;
    const feederNames = d.feeder
      ? [d.feeder.aId, d.feeder.bId].filter((x) => x && x !== BYE).map((x) => nameOf(x))
      : [];
    const who = d.opponent
      ? nameOf(d.opponent)
      : d.feeder && feederNames.length === 2
        ? `${d.feederTake === "loser" ? "loser" : "winner"} of ${feederNames.join(" / ")}`
        : "TBD";
    return `${take === "winner" ? "Winner" : "Loser"} → ${d.match.label} vs ${who}`;
  };
  const lines = [describe("winner"), resolved.bracket.type === "double" ? describe("loser") : null].filter(Boolean);
  if (lines.length === 0) return null;
  return (
    <p className="text-[11px] leading-snug text-[hsl(var(--rack-fg-muted))]">
      {lines.join(" · ")}
      {resolved.bracket.type === "single" && " · loser is out"}
    </p>
  );
}
