"use client";

import { Dices, Hand, ListOrdered, Play, UserPlus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { getSupabaseBrowser } from "@/lib/rack/supabase/browser";
import { BYE, buildBracket, resolveBracket, type BracketType } from "@/lib/rack/rules/bracket";
import { GAME_TYPES, type GameType } from "@/lib/rack/rules/race";
import {
  skillFor,
  tournamentSettings,
  type ProfileRow,
  type TournamentRow,
  type TournamentSettings,
} from "@/lib/rack/types";
import type { RoomMember } from "@/lib/rack/hooks/useRoom";
import { errorMessage } from "@/lib/rack/table";
import { AddPlayerPanel } from "../AddPlayerPanel";
import { Avatar, Button, Card, EmptyState, ErrorNote, Field, Input, Note } from "../ui";

type SeedMode = "random" | "skill" | "manual";

function defaultName(): string {
  const day = new Date().toLocaleDateString(undefined, { weekday: "long" });
  return `${day} Night Tournament`;
}

function shuffled<T>(xs: T[]): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Matches a bracket of this size and type will play (excluding a possible reset). */
function matchCount(n: number, type: BracketType): number {
  if (n < 2) return 0;
  return type === "single" ? n - 1 : 2 * n - 2;
}

/**
 * New tournament — or, with `existing`, changing the line-up of one that
 * hasn't recorded a result yet. Every choice is a big, labelled card, and the
 * first-round matchups are drawn before anyone presses start.
 */
export function TournamentSetup({
  roomId,
  members,
  isHost,
  ownerId,
  onPlayersChanged,
  onCreated,
  onCancel,
  existing,
}: {
  roomId: string;
  members: RoomMember[];
  isHost: boolean;
  ownerId: string | null;
  onPlayersChanged: () => Promise<void>;
  onCreated: () => Promise<void>;
  onCancel: () => void;
  /** Edit this tournament's setup instead of creating a new one. */
  existing?: TournamentRow | null;
}) {
  const supabase = getSupabaseBrowser();
  const initialSettings = tournamentSettings(existing?.bracket ?? null);
  const [name, setName] = useState(existing?.name ?? defaultName());
  const [game, setGame] = useState<GameType>(existing?.game_type ?? "8-ball");
  const [type, setType] = useState<BracketType>(existing?.bracket_type ?? "double");
  const [raceTo, setRaceTo] = useState<number | null>(existing ? initialSettings.raceTo : null);
  const [raceTouched, setRaceTouched] = useState(Boolean(existing));
  const [seeded, setSeeded] = useState<string[]>(() =>
    existing?.seeds
      ? Object.entries(existing.seeds)
          .sort((a, b) => Number(a[0]) - Number(b[0]))
          .map(([, id]) => id)
      : [],
  );
  const [mode, setMode] = useState<SeedMode>(existing ? "manual" : "random");
  const [shuffling, setShuffling] = useState(false);
  const [drawKey, setDrawKey] = useState(0);
  const [addingPlayer, setAddingPlayer] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const profiles = useMemo(
    () => members.map((m) => m.profile).filter((p): p is ProfileRow => p !== null),
    [members],
  );
  const byId = useMemo(() => new Map(profiles.map((p) => [p.id, p])), [profiles]);
  const sl = (id: string) => (byId.get(id) ? skillFor(byId.get(id)!, game) : null);

  // Someone removed from the table drops out of the line-up too.
  useEffect(() => {
    setSeeded((prev) => {
      const next = prev.filter((id) => byId.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [byId]);

  // Sensible race default: the APA chart needs everyone's skill level; if
  // anyone's missing one, start on a flat race to 2 instead.
  const missingSl = seeded.filter((id) => sl(id) === null);
  useEffect(() => {
    if (raceTouched || game !== "8-ball") return;
    setRaceTo(missingSl.length > 0 ? 2 : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missingSl.length, game, raceTouched]);

  // Keep "by skill" sorted as people are added.
  const skillKey = seeded.map((id) => `${id}:${sl(id)}`).join(",");
  useEffect(() => {
    if (mode !== "skill") return;
    setSeeded((prev) => {
      const next = [...prev].sort((a, b) => (sl(b) ?? 0) - (sl(a) ?? 0));
      return next.join() === prev.join() ? prev : next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, skillKey]);

  // The random draw: tumble through a few orders, then settle.
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  function draw() {
    if (seeded.length < 2) return;
    setShuffling(true);
    timers.current.forEach(clearTimeout);
    const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const steps = reduce ? 0 : 7;
    for (let i = 0; i <= steps; i++) {
      timers.current.push(
        setTimeout(() => {
          setSeeded((prev) => shuffled(prev));
          setDrawKey((k) => k + 1);
          if (i === steps) setShuffling(false);
        }, i * 110),
      );
    }
  }

  const toggle = (id: string) =>
    setSeeded((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (mode === "random") {
        // Drop the newcomer somewhere random rather than always last.
        const at = Math.floor(Math.random() * (prev.length + 1));
        return [...prev.slice(0, at), id, ...prev.slice(at)];
      }
      return [...prev, id];
    });

  const move = (index: number, delta: number) =>
    setSeeded((prev) => {
      const next = [...prev];
      const target = index + delta;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });

  const flatRace = game === "8-ball" ? raceTo : null;
  const settings: TournamentSettings = { raceTo: flatRace };
  const noSkill = flatRace === null ? missingSl : [];

  // First-round preview straight from the bracket engine.
  const preview = useMemo(() => {
    if (seeded.length < 2) return null;
    const bracket = buildBracket(seeded.length, type);
    const seeds = new Map(seeded.map((id, i) => [i + 1, id] as [number, string]));
    const r = resolveBracket(bracket, seeds, {});
    const first = r.matches
      .filter((m) => m.bracket === "winners" && m.round === 1)
      .sort((a, b) => a.order - b.order);
    return { bracket, first };
  }, [seeded, type]);

  async function submit() {
    if (!supabase || seeded.length < 2) return;
    setBusy(true);
    setError(null);
    try {
      const bracket = { ...buildBracket(seeded.length, type), settings };
      const seeds = Object.fromEntries(seeded.map((id, i) => [String(i + 1), id]));
      const fields = {
        name: name.trim() || "Tournament",
        game_type: game,
        bracket_type: type,
        bracket,
        seeds,
        status: "in_progress" as const,
      };

      let tid: string;
      if (existing) {
        const { error: err } = await supabase.from("tournaments").update(fields).eq("id", existing.id);
        if (err) throw err;
        tid = existing.id;
        // A new line-up invalidates any slot claims made against the old one.
        await supabase.from("tournament_matches").delete().eq("tournament_id", tid);
        await supabase.from("tournament_players").delete().eq("tournament_id", tid);
      } else {
        const { data, error: err } = await supabase
          .from("tournaments")
          .insert({ room_id: roomId, ...fields, started_at: new Date().toISOString() })
          .select("id")
          .single();
        if (err) throw err;
        tid = data.id as string;
      }

      const { error: playersError } = await supabase
        .from("tournament_players")
        .insert(seeded.map((userId, i) => ({ tournament_id: tid, user_id: userId, seed: i + 1 })));
      if (playersError) console.warn("tournament_players insert failed", playersError);

      await onCreated();
    } catch (err) {
      setError(errorMessage(err, "Couldn't save the tournament."));
    } finally {
      setBusy(false);
    }
  }

  if (!isHost) {
    return (
      <EmptyState title="No tournament running">
        <p>The table&apos;s host or a co-host can start one.</p>
        <Button className="mt-3" onClick={onCancel}>
          Back
        </Button>
      </EmptyState>
    );
  }

  const choice = (on: boolean) =>
    [
      "flex flex-1 flex-col items-start gap-1 rounded-[var(--rack-radius)] border-2 p-3 text-left transition",
      on
        ? "border-[hsl(var(--rack-primary))] bg-[hsl(var(--rack-primary))]/10 shadow-[var(--rack-shadow-sm)]"
        : "border-[hsl(var(--rack-border))] hover:border-[hsl(var(--rack-border-strong))]",
    ].join(" ");

  const n = seeded.length;
  const raceLabel =
    game === "9-ball"
      ? "APA 9-ball points"
      : flatRace === null
        ? "APA handicap"
        : flatRace === 1
          ? "one game"
          : `race to ${flatRace}`;

  return (
    <Card className="space-y-6">
      <div>
        <h2 className="font-[family-name:var(--rack-font-display)] text-3xl tracking-wide">
          {existing ? "Edit the line-up" : "New tournament"}
        </h2>
        <p className="text-sm text-[hsl(var(--rack-fg-muted))]">
          {existing
            ? "No results are in yet, so anything can change. Saving redraws the bracket."
            : "Five quick choices and the bracket draws itself."}
        </p>
      </div>

      {/* 1 · Name & game */}
      <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
        <Field label="1 · Name it">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
        </Field>
        <Field label="Game">
          <div className="flex gap-2">
            {GAME_TYPES.map((g) => (
              <Button key={g} variant={game === g ? "primary" : "secondary"} onClick={() => setGame(g)}>
                {g}
              </Button>
            ))}
          </div>
        </Field>
      </div>

      {/* 2 · Format */}
      <Field label="2 · Format">
        <div className="flex flex-col gap-2 sm:flex-row">
          {(
            [
              ["single", "Single elimination", "One loss and you're out. Quick and ruthless.", 1],
              ["double", "Double elimination", "Lose twice to go home. A winners and a losers bracket — everyone gets a second life.", 2],
            ] as const
          ).map(([t, title, blurb, hearts]) => (
            <button key={t} type="button" className={choice(type === t)} onClick={() => setType(t)} aria-pressed={type === t}>
              <span className="flex w-full items-center justify-between">
                <span className="font-semibold">{title}</span>
                <span className="text-[hsl(var(--rack-secondary))]">{"♥".repeat(hearts)}</span>
              </span>
              <span className="text-xs text-[hsl(var(--rack-fg-muted))]">{blurb}</span>
              {n >= 2 && (
                <span className="text-xs font-semibold text-[hsl(var(--rack-accent))]">
                  {matchCount(n, t)}
                  {t === "double" ? "–" + (matchCount(n, t) + 1) : ""} matches for {n} players
                </span>
              )}
            </button>
          ))}
        </div>
      </Field>

      {/* 3 · Race */}
      <Field
        label="3 · Race"
        hint={
          game === "9-ball"
            ? "9-ball is scored on APA points, so everyone needs a 9-ball skill level."
            : flatRace === null
              ? "Races come off the APA chart, so lower skill levels need fewer racks. Everyone needs an 8-ball skill level."
              : flatRace === 1
                ? "Every match is a single game. Fast, chaotic, great for big groups."
                : `Everyone races to ${flatRace}. No skill levels needed.`
        }
      >
        {game === "8-ball" ? (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(
              [
                [null, "APA handicap", "By skill level"],
                [1, "One game", "Race to 1"],
                [2, "Race to 2", "2 – 2 for all"],
                [3, "Race to 3", "3 – 3 for all"],
              ] as const
            ).map(([value, title, sub]) => (
              <button
                key={String(value)}
                type="button"
                className={choice(raceTo === value)}
                aria-pressed={raceTo === value}
                onClick={() => {
                  setRaceTo(value);
                  setRaceTouched(true);
                }}
              >
                <span className="font-semibold">{title}</span>
                <span className="text-xs text-[hsl(var(--rack-fg-muted))]">{sub}</span>
              </button>
            ))}
            <div className={`col-span-2 sm:col-span-4 ${choice(raceTo !== null && raceTo > 3)} flex-row items-center justify-between`}>
              <span>
                <span className="block font-semibold">Longer race</span>
                <span className="text-xs text-[hsl(var(--rack-fg-muted))]">Pick any race for everyone</span>
              </span>
              <span className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label="Shorter race"
                  onClick={() => {
                    setRaceTo((r) => Math.max(4, (r ?? 4) - 1));
                    setRaceTouched(true);
                  }}
                >
                  −
                </Button>
                <span className="w-16 text-center font-[family-name:var(--rack-font-display)] text-xl">
                  {raceTo !== null && raceTo > 3 ? `to ${raceTo}` : "to 4+"}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label="Longer race"
                  onClick={() => {
                    setRaceTo((r) => Math.min(9, Math.max(4, (r ?? 3) + (r !== null && r > 3 ? 1 : 0))));
                    setRaceTouched(true);
                  }}
                >
                  +
                </Button>
              </span>
            </div>
          </div>
        ) : null}
      </Field>

      {/* 4 · Players */}
      <Field label={`4 · Who's playing (${n})`}>
        <div className="mb-2 flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" disabled={profiles.length === 0} onClick={() => setSeeded(mode === "random" ? shuffled(profiles.map((p) => p.id)) : profiles.map((p) => p.id))}>
            Everyone at the table ({profiles.length})
          </Button>
          {n > 0 && (
            <Button size="sm" variant="ghost" onClick={() => setSeeded([])}>
              Clear
            </Button>
          )}
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {profiles.map((p) => {
            const on = seeded.includes(p.id);
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => toggle(p.id)}
                aria-pressed={on}
                className={[
                  "flex min-h-12 items-center gap-2 rounded-xl border px-3 text-left text-sm transition",
                  on
                    ? "border-[hsl(var(--rack-accent))] bg-[hsl(var(--rack-accent))]/10"
                    : "border-[hsl(var(--rack-border))] hover:border-[hsl(var(--rack-border-strong))]",
                ].join(" ")}
              >
                <Avatar name={p.name} url={p.avatar_url} size={28} />
                <span className="truncate">{p.name}</span>
                <span className="ml-auto text-xs text-[hsl(var(--rack-fg-muted))]">SL {skillFor(p, game) ?? "—"}</span>
                <span className={on ? "text-[hsl(var(--rack-accent))]" : "text-transparent"}>✓</span>
              </button>
            );
          })}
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
                <UserPlus className="h-4 w-4" /> Add someone who isn&apos;t listed
              </Button>
            )}
          </div>
        )}
      </Field>

      {/* 5 · Seeding */}
      {n >= 2 && (
        <Field label="5 · Seeding">
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                ["random", Dices, "Random draw", "Luck of the draw"],
                ["skill", ListOrdered, "By skill", "Best seeded top"],
                ["manual", Hand, "Manual", "You set the order"],
              ] as const
            ).map(([m, Icon, title, sub]) => (
              <button
                key={m}
                type="button"
                aria-pressed={mode === m}
                className={choice(mode === m)}
                onClick={() => {
                  setMode(m);
                  if (m === "random") draw();
                }}
              >
                <Icon className="h-5 w-5 text-[hsl(var(--rack-accent))]" />
                <span className="font-semibold">{title}</span>
                <span className="hidden text-xs text-[hsl(var(--rack-fg-muted))] sm:block">{sub}</span>
              </button>
            ))}
          </div>

          {mode === "random" && (
            <Button variant="accent" className="mt-3 w-full" disabled={shuffling} onClick={draw}>
              <Dices className={`h-4 w-4 ${shuffling ? "animate-spin" : ""}`} />
              {shuffling ? "Drawing…" : "Shuffle the draw"}
            </Button>
          )}

          <ol className="mt-3 space-y-1">
            {seeded.map((id, i) => (
              <li
                key={`${id}-${drawKey}`}
                className="rack-tumble flex items-center gap-2 rounded-lg border border-[hsl(var(--rack-border))] px-2 py-1.5 text-sm"
                style={{ animationDelay: `${i * 25}ms` }}
              >
                <span className="w-7 font-[family-name:var(--rack-font-display)] text-lg text-[hsl(var(--rack-accent))]">
                  {i + 1}
                </span>
                <Avatar name={byId.get(id)?.name ?? "?"} url={byId.get(id)?.avatar_url} size={24} />
                <span className="flex-1 truncate">{byId.get(id)?.name}</span>
                <span className="text-xs text-[hsl(var(--rack-fg-muted))]">SL {sl(id) ?? "—"}</span>
                {mode === "manual" && (
                  <>
                    <Button size="sm" variant="ghost" onClick={() => move(i, -1)} aria-label={`Move ${byId.get(id)?.name} up`} disabled={i === 0}>
                      ↑
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => move(i, 1)} aria-label={`Move ${byId.get(id)?.name} down`} disabled={i === n - 1}>
                      ↓
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ol>
        </Field>
      )}

      {/* First round preview */}
      {preview && (
        <div className="rounded-[var(--rack-radius-lg)] border border-[hsl(var(--rack-border))] bg-[hsl(var(--rack-bg-soft))] p-3">
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.2em] text-[hsl(var(--rack-accent))]">
            First round
          </p>
          <ul key={drawKey} className="rack-stagger grid gap-1.5 sm:grid-cols-2">
            {preview.first.map((m, i) => {
              const bye = m.aId === BYE || m.bId === BYE;
              const who = (id: string | null) => (id && id !== BYE ? byId.get(id)?.name ?? "?" : null);
              return (
                <li
                  key={m.id}
                  style={{ ["--i" as string]: i }}
                  className="flex items-center justify-between gap-2 rounded-lg bg-[hsl(var(--rack-surface))] px-3 py-2 text-sm"
                >
                  {bye ? (
                    <>
                      <span className="font-semibold">{who(m.aId) ?? who(m.bId)}</span>
                      <span className="text-xs text-[hsl(var(--rack-fg-muted))]">bye — straight through</span>
                    </>
                  ) : (
                    <>
                      <span className="truncate font-semibold">{who(m.aId)}</span>
                      <span className="font-[family-name:var(--rack-font-display)] text-[hsl(var(--rack-secondary))]">vs</span>
                      <span className="truncate text-right font-semibold">{who(m.bId)}</span>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
          {preview.bracket.size > n && (
            <p className="mt-2 text-xs text-[hsl(var(--rack-fg-muted))]">
              {preview.bracket.size - n} bye{preview.bracket.size - n === 1 ? "" : "s"}: a bracket needs a power-of-two
              number of spots, so the top seeds skip round one.
            </p>
          )}
        </div>
      )}

      {noSkill.length > 0 && (
        <Note>
          {noSkill.map((id) => byId.get(id)?.name).join(", ")} {noSkill.length === 1 ? "has" : "have"} no {game} skill
          level, so the APA chart can&apos;t set {noSkill.length === 1 ? "their" : "those"} races.{" "}
          {game === "8-ball" ? "Pick a flat race above, or add their level." : "Add their level to score those matches live."}
        </Note>
      )}

      <ErrorNote>{error}</ErrorNote>

      <div className="flex flex-col gap-2 sm:flex-row">
        <Button variant="ghost" onClick={onCancel} className="sm:flex-1">
          Cancel
        </Button>
        <Button
          variant="primary"
          size="lg"
          className="sm:flex-[2]"
          disabled={busy || n < 2 || shuffling}
          onClick={() => void submit()}
        >
          <Play className="h-4 w-4" />
          {busy
            ? "Saving…"
            : n < 2
              ? "Pick at least 2 players"
              : `${existing ? "Save" : "Start"} · ${type === "double" ? "Double" : "Single"} elim · ${raceLabel} · ${n}`}
        </Button>
      </div>
    </Card>
  );
}
