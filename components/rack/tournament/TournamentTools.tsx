"use client";

import { useState } from "react";
import { getSupabaseBrowser } from "@/lib/rack/supabase/browser";
import type { RoomMember } from "@/lib/rack/hooks/useRoom";
import { tournamentSettings, type TournamentRow } from "@/lib/rack/types";
import { errorMessage } from "@/lib/rack/table";
import { Avatar, Button, Card, ConfirmAction, ErrorNote, Select } from "../ui";

/**
 * When something goes wrong mid-tournament, it should take a tap, not a
 * restart of the night. Results themselves are fixed from the bracket (the
 * pencil on any match); this is everything else.
 */
export function TournamentTools({
  tournament,
  members,
  nameOf,
  hasResults,
  liveIds,
  onChanged,
  onEditLineup,
  onClose,
}: {
  tournament: TournamentRow;
  members: RoomMember[];
  nameOf: (id: string | null) => string | null;
  /** Any result recorded yet? Line-up edits are only safe before. */
  hasResults: boolean;
  /** Player ids in a match being scored right now. */
  liveIds: Set<string>;
  onChanged: () => Promise<void>;
  onEditLineup: () => void;
  onClose: () => void;
}) {
  const supabase = getSupabaseBrowser();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [out, setOut] = useState("");
  const [sub, setSub] = useState("");
  const settings = tournamentSettings(tournament.bracket);
  const entrants = Object.entries(tournament.seeds ?? {})
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([, id]) => id);
  const bench = members.filter((m) => m.profile && !entrants.includes(m.user_id));
  const anyLive = liveIds.size > 0;

  const run = async (fn: () => Promise<void>, fallback: string) => {
    if (!supabase) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
      await onChanged();
    } catch (err) {
      setError(errorMessage(err, fallback));
    } finally {
      setBusy(false);
    }
  };

  const setRace = (raceTo: number | null) =>
    run(async () => {
      const bracket = { ...tournament.bracket!, settings: { ...settings, raceTo } };
      const { error: err } = await supabase!.from("tournaments").update({ bracket }).eq("id", tournament.id);
      if (err) throw err;
    }, "Couldn't change the race.");

  // Swap a player out for someone else everywhere they appear: their seed,
  // any slot they've played in, and any result they hold.
  const replace = () =>
    run(async () => {
      if (!out || !sub) return;
      const seeds = Object.fromEntries(
        Object.entries(tournament.seeds ?? {}).map(([k, v]) => [k, v === out ? sub : v]),
      );
      const { error: e1 } = await supabase!
        .from("tournaments")
        .update({ seeds, winner_id: tournament.winner_id === out ? sub : tournament.winner_id })
        .eq("id", tournament.id);
      if (e1) throw e1;
      for (const col of ["player1_id", "player2_id", "winner_id"] as const) {
        const { error: e } = await supabase!
          .from("tournament_matches")
          .update({ [col]: sub })
          .eq("tournament_id", tournament.id)
          .eq(col, out);
        if (e) throw e;
      }
      await supabase!
        .from("tournament_players")
        .update({ user_id: sub })
        .eq("tournament_id", tournament.id)
        .eq("user_id", out);
      setOut("");
      setSub("");
    }, "Couldn't replace that player.");

  const restart = () =>
    run(async () => {
      const { error: e1 } = await supabase!.from("tournament_matches").delete().eq("tournament_id", tournament.id);
      if (e1) throw e1;
      const { error: e2 } = await supabase!
        .from("tournaments")
        .update({ status: "in_progress", winner_id: null, completed_at: null })
        .eq("id", tournament.id);
      if (e2) throw e2;
    }, "Couldn't restart the bracket.");

  const endEarly = () =>
    run(async () => {
      const { error: err } = await supabase!
        .from("tournaments")
        .update({ status: "complete", winner_id: null, completed_at: new Date().toISOString() })
        .eq("id", tournament.id);
      if (err) throw err;
      onClose();
    }, "Couldn't end the tournament.");

  return (
    <Card className="rack-pop space-y-5">
      <div className="flex items-center justify-between">
        <h3 className="font-[family-name:var(--rack-font-display)] text-xl tracking-wide">Manage bracket</h3>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Done
        </Button>
      </div>
      <ErrorNote>{error}</ErrorNote>

      {tournament.game_type === "8-ball" && (
        <section className="space-y-2">
          <p className="text-sm font-semibold">Race for the rest of the night</p>
          <p className="text-xs text-[hsl(var(--rack-fg-muted))]">
            Applies to matches started from now on. Matches already played keep their result.
          </p>
          <div className="flex flex-wrap gap-2">
            {([null, 1, 2, 3, 5] as const).map((r) => (
              <Button
                key={String(r)}
                size="sm"
                variant={settings.raceTo === r ? "primary" : "secondary"}
                disabled={busy}
                onClick={() => void setRace(r)}
              >
                {r === null ? "APA handicap" : r === 1 ? "One game" : `Race to ${r}`}
              </Button>
            ))}
          </div>
        </section>
      )}

      <section className="space-y-2">
        <p className="text-sm font-semibold">Line-up, format and seeding</p>
        {hasResults ? (
          <p className="text-xs text-[hsl(var(--rack-fg-muted))]">
            Locked once a result is in — the bracket depends on it. Replace a player below, or restart the bracket.
          </p>
        ) : (
          <Button size="sm" variant="secondary" disabled={busy || anyLive} onClick={onEditLineup}>
            Edit line-up &amp; redraw
          </Button>
        )}
      </section>

      <section className="space-y-2">
        <p className="text-sm font-semibold">Replace a player</p>
        <p className="text-xs text-[hsl(var(--rack-fg-muted))]">
          Someone had to leave? Their replacement takes their spot and keeps their results.
        </p>
        <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
          <Select value={out} onChange={(e) => setOut(e.target.value)} aria-label="Player leaving">
            <option value="">Who&apos;s leaving…</option>
            {entrants.map((id) => (
              <option key={id} value={id} disabled={liveIds.has(id)}>
                {nameOf(id)}
                {liveIds.has(id) ? " (playing now)" : ""}
              </option>
            ))}
          </Select>
          <Select value={sub} onChange={(e) => setSub(e.target.value)} aria-label="Replacement">
            <option value="">Who&apos;s stepping in…</option>
            {bench.map((m) => (
              <option key={m.user_id} value={m.user_id}>
                {m.profile!.name}
              </option>
            ))}
          </Select>
          <Button size="sm" variant="primary" disabled={busy || !out || !sub} onClick={() => void replace()}>
            Swap in
          </Button>
        </div>
        {bench.length === 0 && (
          <p className="text-xs text-[hsl(var(--rack-fg-muted))]">
            Everyone at the table is already in. Add the replacement to the table first.
          </p>
        )}
        {out && sub && (
          <p className="flex items-center gap-2 text-sm">
            <Avatar name={nameOf(out) ?? "?"} size={20} /> {nameOf(out)} → {bench.find((m) => m.user_id === sub)?.profile?.name}
          </p>
        )}
      </section>

      <section className="grid gap-2 border-t border-[hsl(var(--rack-border))] pt-4 sm:grid-cols-2">
        <ConfirmAction
          variant="secondary"
          size="md"
          label="Restart the bracket"
          question="Clear every result and start the same bracket from round one? Seeds and players stay the same."
          confirmLabel="Restart it"
          busy={busy || anyLive}
          onConfirm={restart}
        />
        <ConfirmAction
          variant="ghost"
          size="md"
          label="End tournament early"
          question="End this tournament now? The bracket is kept as it stands, with no champion."
          confirmLabel="End it"
          busy={busy}
          onConfirm={endEarly}
        />
      </section>
      {anyLive && (
        <p className="text-xs text-[hsl(var(--rack-fg-muted))]">
          A match is being scored right now — finish or abandon it before restarting or editing the line-up.
        </p>
      )}
    </Card>
  );
}
