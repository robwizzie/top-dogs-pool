"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowDownWideNarrow,
  Crown,
  GripVertical,
  Pencil,
  Play,
  Shuffle,
  Undo2,
  UserPlus,
} from "lucide-react";
import { getSupabaseBrowser } from "@/lib/rack/supabase/browser";
import {
  BYE,
  bracketColumns,
  buildBracket,
  downstreamOf,
  isEmptySlot,
  lossesByPlayer,
  readyMatches,
  resolveBracket,
  type BracketType,
  type MatchResults,
  type ResolvedMatch,
} from "@/lib/rack/rules/bracket";
import { buildSetup, initialState, type MatchState } from "@/lib/rack/rules/match";
import { GAME_TYPES, type GameType } from "@/lib/rack/rules/race";
import {
  skillFor,
  tournamentSettings,
  type ProfileRow,
  type TournamentMatchRow,
  type TournamentRow,
  type TournamentSettings,
} from "@/lib/rack/types";
import type { RoomMember } from "@/lib/rack/hooks/useRoom";
import { errorMessage, setCurrentMatch, settleTournamentSlot } from "@/lib/rack/table";
import { AddPlayerPanel } from "./AddPlayerPanel";
import {
  Avatar,
  Button,
  Card,
  ConfirmAction,
  EmptyState,
  ErrorNote,
  Field,
  Input,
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
  onClose,
}: {
  roomId: string;
  members: RoomMember[];
  isHost: boolean;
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
      }, "Couldn't start that match."),
    [supabase, tournament, profileOf, settings.raceTo, roomId, run],
  );

  const endTournament = useCallback(
    () =>
      run(async () => {
        if (!supabase || !tournament) return;
        const { error: err } = await supabase
          .from("tournaments")
          .update({ status: "complete", winner_id: null, completed_at: new Date().toISOString() })
          .eq("id", tournament.id);
        if (err) throw err;
        await load();
      }, "Couldn't end the tournament."),
    [supabase, tournament, load, run],
  );

  /* ---- render -------------------------------------------------------- */

  if (loading) return <PoolBallLoader label="Loading the bracket" />;

  if (!tournament || creatingNew) {
    return (
      <TournamentSetup
        roomId={roomId}
        members={members}
        isHost={isHost}
        ownerId={ownerId}
        onPlayersChanged={onPlayersChanged}
        onCreated={async () => {
          setCreatingNew(false);
          setSlots([]);
          await load();
        }}
        onCancel={() => (tournament ? setCreatingNew(false) : onClose())}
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
          <Button variant="ghost" onClick={onClose}>
            Back to table
          </Button>
        </div>
      </Card>

      <ErrorNote>{error}</ErrorNote>

      {endedEarly && (
        <Note>This tournament was ended early. The bracket below is how it stood.</Note>
      )}

      {resolved.champion && (
        <Card className="text-center">
          <Crown className="mx-auto h-8 w-8 text-[hsl(var(--rack-accent))]" />
          <p className="mt-2 font-[family-name:var(--rack-font-display)] text-3xl tracking-wide">
            {nameOf(resolved.champion)} wins it
          </p>
          <div className="mt-3 flex flex-wrap justify-center gap-2">
            {[...resolved.placements.entries()]
              .sort((a, b) => a[1] - b[1])
              .map(([id, place]) => (
                <Pill key={id} tone={place === 1 ? "accent" : "neutral"}>
                  {place === 1 ? "1st" : place === 2 ? "2nd" : "3rd"} · {nameOf(id)}
                </Pill>
              ))}
          </div>
        </Card>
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
          <ul className="space-y-2">
            {ready.map((m) => {
              const live = onTable.has(m.id);
              return (
                <li
                  key={m.id}
                  className="space-y-2 rounded-xl border border-[hsl(var(--rack-border))] px-3 py-2"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <Pill>{m.label}</Pill>
                    <span className="min-w-0 flex-1 text-sm">
                      {nameOf(m.aId)}{" "}
                      <span className="text-[hsl(var(--rack-fg-muted))]">vs</span>{" "}
                      {nameOf(m.bId)}
                    </span>
                    {live && <Pill tone="accent">On the table</Pill>}
                  </div>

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

      <BracketBoard
        resolved={resolved}
        nameOf={nameOf}
        losses={losses}
        onTable={onTable}
        onSelect={canEdit ? (id) => setEditing(id) : undefined}
      />

      {isHost && active && (
        <ConfirmAction
          className="w-full"
          variant="ghost"
          label="End tournament early"
          question="End this tournament now? The bracket is kept as it stands, with no champion, and you can start a new one."
          confirmLabel="End it"
          busy={busy}
          onConfirm={endTournament}
        />
      )}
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

function BracketBoard({
  resolved,
  nameOf,
  losses,
  onTable,
  onSelect,
}: {
  resolved: NonNullable<ReturnType<typeof resolveBracket>>;
  nameOf: (id: string | null) => string | null;
  losses: Map<string, number>;
  onTable: Set<string>;
  onSelect?: (matchId: string) => void;
}) {
  // Bye-vs-bye slots in a padded double-elimination bracket are pure noise.
  const columns = (side: "winners" | "losers" | "final") =>
    bracketColumns(resolved, side)
      .map((col) => ({ ...col, matches: col.matches.filter((m) => !isEmptySlot(m)) }))
      .filter((col) => col.matches.length > 0);

  const sides = (["winners", "losers", "final"] as const).filter(
    (side) => columns(side).length > 0,
  );

  return (
    <div className="space-y-6">
      {sides.map((side) => (
        <div key={side}>
          <h3 className="mb-2 text-sm font-semibold uppercase tracking-[0.2em] text-[hsl(var(--rack-accent))]">
            {side === "winners"
              ? resolved.bracket.type === "double"
                ? "Winners bracket"
                : "Bracket"
              : side === "losers"
                ? "Losers bracket"
                : "Finals"}
          </h3>
          <div className="flex gap-4 overflow-x-auto pb-2">
            {columns(side).map((col) => (
              <div key={col.round} className="min-w-[13rem] shrink-0 space-y-2">
                <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-[hsl(var(--rack-fg-muted))]">
                  {col.label}
                </p>
                {col.matches.map((m) => (
                  <BracketCell
                    key={m.id}
                    match={m}
                    nameOf={nameOf}
                    losses={losses}
                    live={onTable.has(m.id)}
                    onSelect={
                      onSelect && m.winnerId && !m.walkover ? () => onSelect(m.id) : undefined
                    }
                  />
                ))}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function BracketCell({
  match,
  nameOf,
  losses,
  live,
  onSelect,
}: {
  match: ResolvedMatch;
  nameOf: (id: string | null) => string | null;
  losses: Map<string, number>;
  live: boolean;
  onSelect?: () => void;
}) {
  const row = (id: string | null) => {
    const won = id !== null && match.winnerId === id;
    const isBye = id === BYE;
    return (
      <div
        className={[
          "flex items-center justify-between gap-2 px-2 py-1.5 text-sm",
          won && "bg-[hsl(var(--rack-accent))]/12 font-semibold text-[hsl(var(--rack-accent))]",
          isBye && "italic text-[hsl(var(--rack-fg-muted))]",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        <span className="truncate">{nameOf(id) ?? "—"}</span>
        {id && id !== BYE && (losses.get(id) ?? 0) > 0 && (
          <span className="shrink-0 text-[10px] text-[hsl(var(--rack-fg-muted))]">
            {losses.get(id)}L
          </span>
        )}
      </div>
    );
  };

  const className = [
    "block w-full divide-y divide-[hsl(var(--rack-border))] overflow-hidden rounded-lg border bg-black/20 text-left",
    live ? "border-[hsl(var(--rack-accent))]" : "border-[hsl(var(--rack-border))]",
    onSelect && "transition hover:border-[hsl(var(--rack-border-strong))]",
  ]
    .filter(Boolean)
    .join(" ");

  const body = (
    <>
      {row(match.aId)}
      {row(match.bId)}
    </>
  );

  return onSelect ? (
    <button type="button" className={className} onClick={onSelect} aria-label={`Fix ${match.label} result`}>
      {body}
      <span className="flex items-center justify-end gap-1 px-2 py-0.5 text-[10px] text-[hsl(var(--rack-fg-muted))]">
        <Pencil className="h-3 w-3" /> fix
      </span>
    </button>
  ) : (
    <div className={className}>{body}</div>
  );
}

/* ------------------------------------------------------------------------ */

const RACE_OPTIONS = [2, 3, 4, 5, 7] as const;

function defaultName(): string {
  const day = new Date().toLocaleDateString(undefined, { weekday: "long" });
  return `${day} Night Tournament`;
}

function TournamentSetup({
  roomId,
  members,
  isHost,
  ownerId,
  onPlayersChanged,
  onCreated,
  onCancel,
}: {
  roomId: string;
  members: RoomMember[];
  isHost: boolean;
  ownerId: string | null;
  onPlayersChanged: () => Promise<void>;
  onCreated: () => Promise<void>;
  onCancel: () => void;
}) {
  const supabase = getSupabaseBrowser();
  const [name, setName] = useState(defaultName);
  const [game, setGame] = useState<GameType>("8-ball");
  const [type, setType] = useState<BracketType>("single");
  const [raceTo, setRaceTo] = useState<number | null>(null);
  const [seeded, setSeeded] = useState<string[]>([]);
  const [addingPlayer, setAddingPlayer] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const profiles = useMemo(
    () => members.map((m) => m.profile).filter((p): p is ProfileRow => p !== null),
    [members],
  );
  const byId = useMemo(() => new Map(profiles.map((p) => [p.id, p])), [profiles]);

  // Someone removed from the table drops out of the seeding too.
  useEffect(() => {
    setSeeded((prev) => {
      const next = prev.filter((id) => byId.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [byId]);

  const toggle = (id: string) =>
    setSeeded((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );

  const move = (index: number, delta: number) =>
    setSeeded((prev) => {
      const next = [...prev];
      const target = index + delta;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });

  const shuffle = () =>
    setSeeded((prev) => {
      const next = [...prev];
      for (let i = next.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [next[i], next[j]] = [next[j], next[i]];
      }
      return next;
    });

  // Strongest first, so the best players get the byes and meet last.
  const sortBySkill = () =>
    setSeeded((prev) =>
      [...prev].sort(
        (a, b) =>
          (skillFor(byId.get(b)!, game) ?? 0) - (skillFor(byId.get(a)!, game) ?? 0),
      ),
    );

  const flatRace = game === "8-ball" ? raceTo : null;
  const settings: TournamentSettings = { raceTo: flatRace };
  const noSkill =
    flatRace === null
      ? seeded.filter((id) => byId.get(id) && skillFor(byId.get(id)!, game) === null)
      : [];

  const preview = useMemo(
    () => (seeded.length >= 2 ? buildBracket(seeded.length, type) : null),
    [seeded.length, type],
  );

  async function create() {
    if (!supabase || seeded.length < 2) return;
    setBusy(true);
    setError(null);
    try {
      const bracket = { ...buildBracket(seeded.length, type), settings };
      const seeds = Object.fromEntries(seeded.map((id, i) => [String(i + 1), id]));

      const { data, error: insertError } = await supabase
        .from("tournaments")
        .insert({
          room_id: roomId,
          name: name.trim() || "Tournament",
          game_type: game,
          bracket_type: type,
          bracket,
          seeds,
          status: "in_progress",
          started_at: new Date().toISOString(),
        })
        .select("id")
        .single();
      if (insertError) throw insertError;

      const { error: playersError } = await supabase.from("tournament_players").insert(
        seeded.map((userId, i) => ({
          tournament_id: data.id,
          user_id: userId,
          seed: i + 1,
        })),
      );
      // The bracket itself lives on the tournament row, so this roster is a
      // record rather than something the runner reads. Don't block on it.
      if (playersError) console.warn("tournament_players insert failed", playersError);

      await onCreated();
    } catch (err) {
      setError(errorMessage(err, "Couldn't create the tournament."));
    } finally {
      setBusy(false);
    }
  }

  if (!isHost) {
    return (
      <EmptyState title="No tournament running">
        <p>The room host can start one.</p>
        <Button className="mt-3" onClick={onCancel}>
          Back
        </Button>
      </EmptyState>
    );
  }

  return (
    <Card className="space-y-5">
      <h2 className="font-[family-name:var(--rack-font-display)] text-2xl tracking-wide">
        New tournament
      </h2>

      <Field label="Name">
        <Input value={name} onChange={(e) => setName(e.target.value)} />
      </Field>

      <Field label="Game">
        <div className="flex gap-2">
          {GAME_TYPES.map((g) => (
            <Button
              key={g}
              variant={game === g ? "primary" : "secondary"}
              onClick={() => setGame(g)}
              className="flex-1"
            >
              {g}
            </Button>
          ))}
        </div>
      </Field>

      <Field
        label="Format"
        hint={
          type === "double"
            ? "Everyone gets a second life. The winners-bracket player only has to win the grand final once."
            : "One loss and you're out."
        }
      >
        <div className="flex gap-2">
          {(["single", "double"] as const).map((t) => (
            <Button
              key={t}
              variant={type === t ? "primary" : "secondary"}
              onClick={() => setType(t)}
              className="flex-1"
            >
              {t === "single" ? "Single elim" : "Double elim"}
            </Button>
          ))}
        </div>
      </Field>

      <Field
        label="Race"
        hint={
          game === "9-ball"
            ? "9-ball is scored on points off the APA chart, so every player needs a 9-ball skill level."
            : flatRace === null
              ? "Handicapped off the APA chart — everyone needs an 8-ball skill level."
              : `Everyone races to ${flatRace}. No skill levels needed.`
        }
      >
        {game === "8-ball" && (
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant={raceTo === null ? "primary" : "secondary"}
              onClick={() => setRaceTo(null)}
            >
              APA handicap
            </Button>
            {RACE_OPTIONS.map((n) => (
              <Button
                key={n}
                size="sm"
                variant={raceTo === n ? "primary" : "secondary"}
                onClick={() => setRaceTo(n)}
              >
                Race to {n}
              </Button>
            ))}
          </div>
        )}
      </Field>

      <Field label="Entrants" hint="Tap to add. Order sets the seeding — seed 1 at the top.">
        <div className="mb-2 flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={profiles.length === 0}
            onClick={() => setSeeded(profiles.map((p) => p.id))}
          >
            Everyone at the table ({profiles.length})
          </Button>
          {seeded.length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => setSeeded([])}>
              Clear
            </Button>
          )}
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {profiles.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => toggle(p.id)}
              className={[
                "flex min-h-12 items-center gap-2 rounded-xl border px-3 text-left text-sm transition",
                seeded.includes(p.id)
                  ? "border-[hsl(var(--rack-accent))] bg-[hsl(var(--rack-accent))]/10"
                  : "border-[hsl(var(--rack-border))] hover:border-[hsl(var(--rack-border-strong))]",
              ].join(" ")}
            >
              <Avatar name={p.name} url={p.avatar_url} size={28} />
              <span className="truncate">{p.name}</span>
              <span className="ml-auto text-xs text-[hsl(var(--rack-fg-muted))]">
                SL {skillFor(p, game) ?? "—"}
              </span>
            </button>
          ))}
        </div>
        {ownerId && (
          <div className="mt-2">
            {addingPlayer ? (
              <AddPlayerPanel
                ownerId={ownerId}
                isHost={isHost}
                roomId={roomId}
                seatedIds={members.map((m) => m.user_id)}
                onSeated={async (guest) => {
                  await onPlayersChanged();
                  if (guest) setSeeded((prev) => (prev.includes(guest.id) ? prev : [...prev, guest.id]));
                }}
                onClose={() => setAddingPlayer(false)}
              />
            ) : (
              <Button variant="secondary" className="w-full" onClick={() => setAddingPlayer(true)}>
                <UserPlus className="h-4 w-4" /> Add a player
              </Button>
            )}
          </div>
        )}
      </Field>

      {seeded.length > 0 && (
        <div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[hsl(var(--rack-accent))]">
              Seeding
            </p>
            {seeded.length > 1 && (
              <div className="flex gap-2">
                <Button size="sm" variant="ghost" onClick={shuffle}>
                  <Shuffle className="h-3.5 w-3.5" /> Random draw
                </Button>
                <Button size="sm" variant="ghost" onClick={sortBySkill}>
                  <ArrowDownWideNarrow className="h-3.5 w-3.5" /> By skill
                </Button>
              </div>
            )}
          </div>
          <ol className="space-y-1">
            {seeded.map((id, i) => (
              <li
                key={id}
                className="flex items-center gap-2 rounded-lg border border-[hsl(var(--rack-border))] px-2 py-1.5 text-sm"
              >
                <GripVertical className="h-4 w-4 text-[hsl(var(--rack-fg-muted))]" />
                <span className="w-6 text-[hsl(var(--rack-accent))]">{i + 1}</span>
                <span className="flex-1 truncate">{byId.get(id)?.name}</span>
                <Button size="sm" variant="ghost" onClick={() => move(i, -1)} aria-label="Move up">
                  ↑
                </Button>
                <Button size="sm" variant="ghost" onClick={() => move(i, 1)} aria-label="Move down">
                  ↓
                </Button>
              </li>
            ))}
          </ol>
        </div>
      )}

      {noSkill.length > 0 && (
        <Note>
          {noSkill.map((id) => byId.get(id)?.name).join(", ")}{" "}
          {noSkill.length === 1 ? "has" : "have"} no {game} skill level, so{" "}
          {noSkill.length === 1 ? "their" : "those"} matches can&apos;t go on the scoreboard —
          you&apos;d tap the winner in by hand.{" "}
          {game === "8-ball" && "Pick a flat race above to score everything live."}
        </Note>
      )}

      {preview && (
        <p className="text-sm text-[hsl(var(--rack-fg-muted))]">
          {preview.size - preview.playerCount > 0
            ? `${preview.size - preview.playerCount} bye${preview.size - preview.playerCount === 1 ? "" : "s"} — the top seeds sit out round one.`
            : "No byes — the bracket is full."}
        </p>
      )}

      <ErrorNote>{error}</ErrorNote>

      <div className="flex gap-2">
        <Button variant="ghost" onClick={onCancel} className="flex-1">
          Cancel
        </Button>
        <Button
          variant="primary"
          size="lg"
          className="flex-[2]"
          disabled={busy || seeded.length < 2}
          onClick={() => void create()}
        >
          <Play className="h-4 w-4" />
          {busy ? "Creating…" : seeded.length < 2 ? "Pick at least 2" : `Start with ${seeded.length}`}
        </Button>
      </div>
    </Card>
  );
}
