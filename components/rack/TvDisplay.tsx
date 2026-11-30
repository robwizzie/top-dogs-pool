"use client";

import { useEffect, useRef, useState } from "react";
import { Flame, Mountain } from "lucide-react";
import { cn } from "@/lib/utils";
import { useLiveMatch } from "@/lib/rack/hooks/useLiveMatch";
import { useRoom } from "@/lib/rack/hooks/useRoom";
import { useWakeLock } from "@/lib/rack/hooks/useWakeLock";
import { useTournamentView, type TournamentView } from "@/lib/rack/hooks/useTournamentView";
import { celebrate } from "@/lib/rack/celebrate";
import { earnedPatches } from "@/lib/rack/rules/match";
import { readyMatches, lossesByPlayer, BYE } from "@/lib/rack/rules/bracket";
import { totalMatches } from "./TournamentPanel";
import { Avatar } from "./ui";
import { RackPatch } from "./RackPatch";
import { RackMomentOverlay, WalkUpIntro } from "./TvMoments";
import { usePlayerCards } from "@/lib/rack/hooks/usePlayerCards";
import { recapLines, useTournamentRecap } from "@/lib/rack/hooks/useTournamentRecap";
import { detectMoment, streakCallout, upsetCallout, type Moment } from "@/lib/rack/rules/highlights";
import { JoinQr } from "./JoinQr";
import { describeHeadToHead, useHeadToHead } from "@/lib/rack/hooks/useHeadToHead";
import { hillState, sweepWatch, type MatchState, type PlayerSide } from "@/lib/rack/rules/match";
import { raceLabel } from "@/lib/rack/rules/race";

const SCREEN = "flex min-h-dvh flex-col overflow-hidden p-[3vmin]";

/**
 * The TV view — a read-only scoreboard sized for a screen across the room.
 *
 * It subscribes to the same authoritative snapshot the phones write, so there
 * is nothing here to fall out of step: whatever the scorer's phone shows, this
 * shows, because both are rendering the same `live_state` row.
 *
 * Deliberately chrome-free: no header, no nav, no sign-in. Point a browser at
 * it and walk away. It sits outside `app/rack/(app)`, so it gets the theme
 * canvas and nothing else — no Rack Up header, and no Poolmaxxing one either.
 */
export function TvDisplay({ code }: { code: string }) {
  const room = useRoom(code, null);
  const live = useLiveMatch(room.room?.current_match_id ?? null, null);
  useWakeLock();
  const tourney = useTournamentView(room.room?.id ?? null);

  // The room cheers when a match ends, so should the screen everyone's facing.
  const celebrated = useRef<string | null>(null);
  const finishedId =
    live.state?.status === "complete" && live.row ? live.row.id : null;
  useEffect(() => {
    if (!finishedId || celebrated.current === finishedId) return;
    celebrated.current = finishedId;
    void celebrate("match");
  }, [finishedId]);

  // ---- walk-up intros: once per match, only one that's just started -----
  const playerIds = live.state ? live.state.players.map((p) => p.userId) : [];
  const cards = usePlayerCards(playerIds, live.state?.game ?? null);
  const [introFor, setIntroFor] = useState<string | null>(null);
  const introduced = useRef(new Set<string>());
  useEffect(() => {
    const row = live.row;
    const st = live.state;
    if (!row || !st || introduced.current.has(row.id)) return;
    introduced.current.add(row.id);
    const justStarted =
      st.status === "in_progress" &&
      (st.version === 0 || Date.now() - new Date(row.started_at).getTime() < 90_000);
    // A TV switched on mid-match shouldn't replay the intro.
    if (justStarted) setIntroFor(row.id);
  }, [live.row, live.state]);

  // ---- rack moments ------------------------------------------------------
  const prevState = useRef<MatchState | null>(null);
  const [moment, setMoment] = useState<{ m: Moment; name: string; key: number } | null>(null);
  useEffect(() => {
    const prev = prevState.current;
    const next = live.state;
    prevState.current = next;
    if (!prev || !next || prev.players[0].userId !== next.players[0].userId) return;
    const m = detectMoment(prev, next);
    if (!m) return;
    setMoment({ m, name: next.players[m.side].name, key: Date.now() });
    if (m.kind === "patch") void celebrate("patch");
  }, [live.state]);
  useEffect(() => {
    if (!moment) return;
    const t = setTimeout(() => setMoment(null), moment.m.kind === "patch" ? 3200 : 1800);
    return () => clearTimeout(t);
  }, [moment]);

  if (room.loading) return <Splash title="Connecting…" />;
  if (room.error || !room.room) return <Splash title={`No table ${code}`} />;

  if (!live.state) {
    // Between matches, the bracket is the show.
    if (showTournament(tourney)) {
      return <TvTournament view={tourney} roomName={room.room.name} code={room.room.code} />;
    }
    return (
      <Splash
        title={room.room.name}
        subtitle={`Table ${room.room.code} — waiting for a match`}
        code={room.room.code}
      />
    );
  }

  const state = live.state;
  const hill = hillState(state);
  const watch = sweepWatch(state);
  // Upsets beat streaks: one is happening now, the other is backstory.
  const hottest = [0, 1]
    .map((i) => ({ name: state.players[i].name, streak: cards.get(state.players[i].userId)?.streak ?? 0 }))
    .sort((a, b) => b.streak - a.streak)[0];
  const callout = upsetCallout(state) ?? streakCallout(hottest.name, hottest.streak);

  return (
    <main className={SCREEN}>
      {introFor === live.row?.id && (
        <WalkUpIntro
          players={state.players.map((p) => ({ id: p.userId, name: p.name, skill: p.skill, card: cards.get(p.userId) }))}
          onDone={() => setIntroFor(null)}
        />
      )}
      {moment && !introFor && <RackMomentOverlay key={moment.key} moment={moment.m} name={moment.name} />}
      <header className="flex items-baseline justify-between text-[2.2vmin] uppercase tracking-[0.3em] text-[hsl(var(--rack-accent))]">
        <span>{room.room.name}</span>
        <span>
          {state.game} · {raceLabel(state.game, state.players[0].target, state.players[1].target)}
        </span>
        <span>
          Rack {state.rack} · {state.totalInnings} innings
        </span>
      </header>

      <div className="grid flex-1 grid-cols-2 items-center gap-[3vmin]">
        {([0, 1] as const).map((side) => (
          <TvSide
            key={side}
            state={state}
            side={side}
            onHill={hill.onHill.includes(side)}
            hillHill={hill.hillHill}
          />
        ))}
      </div>

      <footer className="flex min-h-[8vmin] items-center justify-center text-center text-[2.6vmin] uppercase tracking-[0.3em]">
        {state.status === "complete" && state.winner !== null ? (
          <div className="rack-pop flex flex-col items-center gap-[2vmin]">
            <span className="font-[family-name:var(--rack-font-display)] text-[6vmin] normal-case tracking-wide text-[hsl(var(--rack-accent))]">
              {state.players[state.winner].name} wins!
            </span>
            {earnedPatches(state).length > 0 && (
              <div className="flex gap-[3vmin] normal-case tracking-normal">
                {earnedPatches(state).map((patch, i) => (
                  <RackPatch
                    key={`${patch.kind}-${i}`}
                    kind={patch.kind}
                    count={patch.count}
                    who={state.players[patch.side].name}
                    size={150}
                    delay={300 + i * 200}
                  />
                ))}
              </div>
            )}
          </div>
        ) : watch !== null ? (
          <span className="flex items-center gap-[1.5vmin] text-[hsl(var(--rack-accent))]">
            <Flame className="h-[3vmin] w-[3vmin]" />
            Sweep on the line — {state.players[watch].name}
          </span>
        ) : hill.hillHill ? (
          <span className="text-[hsl(var(--rack-secondary))]">Hill — hill</span>
        ) : callout ? (
          <span className="rack-pop normal-case tracking-wide text-[3vmin] text-[hsl(var(--rack-secondary))]">
            {callout}
          </span>
        ) : (
          <span className="text-[hsl(var(--rack-fg-muted))]">
            {state.players[state.turn].name} at the table
          </span>
        )}
      </footer>
    </main>
  );
}

function TvSide({
  state,
  side,
  onHill,
  hillHill,
}: {
  state: MatchState;
  side: PlayerSide;
  onHill: boolean;
  hillHill: boolean;
}) {
  const p = state.players[side];
  const active = state.turn === side && state.status === "in_progress";

  return (
    <section
      className={cn(
        "flex h-full flex-col items-center justify-center rounded-[2vmin] border p-[3vmin] transition",
        active
          ? "border-[hsl(var(--rack-accent))] bg-[color-mix(in_oklab,hsl(var(--rack-accent))_10%,transparent)]"
          : "border-[hsl(var(--rack-border))]",
      )}
    >
      <p className="max-w-full truncate font-[family-name:var(--rack-font-display)] text-[6vmin] leading-none tracking-wide">
        {p.name}
      </p>
      <p className="mt-[1vmin] text-[2vmin] uppercase tracking-[0.3em] text-[hsl(var(--rack-fg-muted))]">
        {[p.skill > 0 && `SL ${p.skill}`, state.breaker === side && "breaking"]
          .filter(Boolean)
          .join(" · ")}
      </p>

      <p className="my-[2vmin] font-[family-name:var(--rack-font-display)] text-[22vmin] leading-none text-[hsl(var(--rack-accent))]">
        <span key={p.score} className={p.score > 0 ? "rack-score-bump" : undefined}>
          {p.score}
        </span>
      </p>
      <p className="text-[2.4vmin] uppercase tracking-[0.3em] text-[hsl(var(--rack-fg-muted))]">
        of {p.target}
      </p>

      <div className="mt-[2vmin] flex flex-wrap justify-center gap-[1.5vmin] text-[1.8vmin] uppercase tracking-[0.2em] text-[hsl(var(--rack-fg-muted))]">
        <span>{p.innings} inn</span>
        <span>{p.safeties} safe</span>
        <span>{p.timeoutsRemaining} TO</span>
      </div>

      {(onHill || hillHill) && (
        <p
          className={cn(
            "mt-[2vmin] flex items-center gap-[1vmin] text-[2.4vmin] uppercase tracking-[0.3em]",
            hillHill ? "text-[hsl(var(--rack-secondary))]" : "text-[hsl(var(--rack-accent))]",
          )}
        >
          {hillHill ? (
            <Flame className="h-[3vmin] w-[3vmin]" />
          ) : (
            <Mountain className="h-[3vmin] w-[3vmin]" />
          )}
          {hillHill ? "Hill–hill" : "On the hill"}
        </p>
      )}
    </section>
  );
}

function Splash({ title, subtitle, code }: { title: string; subtitle?: string; code?: string }) {
  return (
    <main className={cn(SCREEN, "items-center justify-center text-center")}>
      <p className="font-[family-name:var(--rack-font-display)] text-[8vmin] tracking-wide">
        {title}
      </p>
      {subtitle && (
        <p className="mt-[2vmin] text-[2.6vmin] uppercase tracking-[0.3em] text-[hsl(var(--rack-fg-muted))]">
          {subtitle}
        </p>
      )}
      {code && <JoinQr code={code} size={220} className="mt-[5vmin] text-[2vmin]" />}
    </main>
  );
}

/* ------------------------------------------------------------------------ */

/** Show a running tournament, or one that finished in the last few hours. */
function showTournament(view: TournamentView): boolean {
  const t = view.tournament;
  if (!t || !view.resolved) return false;
  if (t.status !== "complete") return true;
  if (!t.winner_id) return false; // ended early
  const ended = t.completed_at ? new Date(t.completed_at).getTime() : 0;
  return Date.now() - ended < 6 * 60 * 60 * 1000;
}

export function TvTournament({
  view,
  roomName,
  code,
}: {
  view: TournamentView;
  roomName: string;
  code: string;
}) {
  const { tournament, resolved, profiles, onTable } = view;
  const champion = resolved?.champion ?? null;
  const recap = useTournamentRecap(tournament?.id ?? null, resolved, tournament?.seeds ?? null);

  const celebrated = useRef(false);
  useEffect(() => {
    if (champion && !celebrated.current) {
      celebrated.current = true;
      void celebrate("champion");
    }
  }, [champion]);

  if (!tournament || !resolved) return null;
  const name = (id: string | null) =>
    !id ? "—" : id === BYE ? "Bye" : (profiles.get(id)?.name ?? "Unknown");

  if (champion) {
    const podium = [...resolved.placements.entries()].sort((a, b) => a[1] - b[1]);
    return (
      <main className={cn(SCREEN, "rack-champion items-center justify-center text-center")}>
        <p className="text-[2.6vmin] uppercase tracking-[0.4em] text-[hsl(var(--rack-accent))]">
          {tournament.name} · Champion
        </p>
        <div className="rack-float my-[3vmin]">
          <RackPatch kind="champion" size={280} delay={200} showLabel={false} />
        </div>
        <p className="rack-pop font-[family-name:var(--rack-font-display)] text-[12vmin] leading-none tracking-wide">
          {name(champion)}
        </p>
        <div className="mt-[4vmin] flex gap-[5vmin] text-[3vmin]">
          {podium.slice(1).map(([id, place]) => (
            <span key={id} className="text-[hsl(var(--rack-fg-muted))]">
              {place === 2 ? "2nd" : "3rd"} ·{" "}
              <span className="text-[hsl(var(--rack-fg))]">{name(id)}</span>
            </span>
          ))}
        </div>
        {recap && recapLines(recap, name).length > 0 && (
          <div className="rack-stagger mt-[4vmin] grid max-w-[90vw] grid-cols-1 gap-[2vmin] sm:grid-cols-3">
            {recapLines(recap, name).map((r, i) => (
              <div
                key={r.title}
                style={{ ["--i" as string]: i + 4 }}
                className="rounded-[2vmin] border border-[hsl(var(--rack-border))] bg-[hsl(var(--rack-surface))]/70 px-[2.5vmin] py-[2vmin] text-left"
              >
                <p className="text-[1.8vmin] uppercase tracking-[0.25em] text-[hsl(var(--rack-accent))]">
                  {r.icon} {r.title}
                </p>
                <p className="mt-[0.8vmin] text-[2.4vmin]">{r.body}</p>
              </div>
            ))}
          </div>
        )}
      </main>
    );
  }

  const ready = readyMatches(resolved);
  const losses = lossesByPlayer(resolved);
  const lives = resolved.bracket.type === "double" ? 2 : 1;
  const played = resolved.matches.filter((m) => !m.walkover && m.winnerId).length;
  const total = totalMatches(resolved);
  const pct = total ? Math.round((played / total) * 100) : 0;
  const alive = Object.values(tournament.seeds ?? {}).filter((id) => (losses.get(id) ?? 0) < lives);

  return (
    <main className={SCREEN}>
      <header className="flex items-baseline justify-between text-[2.2vmin] uppercase tracking-[0.3em] text-[hsl(var(--rack-accent))]">
        <span>{roomName}</span>
        <span className="font-[family-name:var(--rack-font-display)] text-[4vmin] normal-case tracking-wide text-[hsl(var(--rack-fg))]">
          {tournament.name}
        </span>
        <span>
          {played}/{total} played
        </span>
      </header>
      <div className="rack-progress mt-[2vmin] h-[1.2vmin]">
        <span style={{ width: `${pct}%` }} />
      </div>

      <section className="mt-[4vmin] flex-1">
        <p className="text-[2.4vmin] uppercase tracking-[0.35em] text-[hsl(var(--rack-fg-muted))]">
          Up next
        </p>
        <ul className="rack-stagger mt-[2vmin] space-y-[2vmin]">
          {ready.slice(0, 4).map((m, i) => {
            const live = onTable.has(m.id);
            return (
              <li
                key={m.id}
                style={{ ["--i" as string]: i }}
                className={cn(
                  "flex items-center gap-[3vmin] rounded-[2vmin] border px-[3vmin] py-[2vmin]",
                  live
                    ? "rack-live border-[hsl(var(--rack-accent))]"
                    : i === 0
                      ? "border-[hsl(var(--rack-primary))]"
                      : "border-[hsl(var(--rack-border))]",
                )}
              >
                <span className="w-[28vmin] shrink-0 text-[2vmin] uppercase tracking-[0.2em] text-[hsl(var(--rack-fg-muted))]">
                  {live ? "On the table" : i === 0 ? "On deck" : m.label}
                  {(live || i === 0) && (
                    <TvHeadToHead a={m.aId} b={m.bId} aName={name(m.aId)} bName={name(m.bId)} />
                  )}
                </span>
                <span className="flex flex-1 items-center justify-end gap-[2vmin] font-[family-name:var(--rack-font-display)] text-[5vmin] tracking-wide">
                  {name(m.aId)}
                  <Avatar name={name(m.aId)} url={profiles.get(m.aId ?? "")?.avatar_url} size={64} />
                </span>
                <span className="font-[family-name:var(--rack-font-display)] text-[4vmin] text-[hsl(var(--rack-secondary))]">
                  VS
                </span>
                <span className="flex flex-1 items-center gap-[2vmin] font-[family-name:var(--rack-font-display)] text-[5vmin] tracking-wide">
                  <Avatar name={name(m.bId)} url={profiles.get(m.bId ?? "")?.avatar_url} size={64} />
                  {name(m.bId)}
                </span>
              </li>
            );
          })}
        </ul>
      </section>

      <footer className="mt-[3vmin] flex items-end gap-[3vmin]">
        <div className="min-w-0 flex-1">
        <p className="text-[2vmin] uppercase tracking-[0.35em] text-[hsl(var(--rack-fg-muted))]">
          Still alive · {alive.length}
        </p>
        <div className="mt-[1.5vmin] flex flex-wrap gap-[1.5vmin]">
          {alive.map((id) => (
            <span
              key={id}
              className="flex items-center gap-[1vmin] rounded-full border border-[hsl(var(--rack-border))] py-[0.6vmin] pl-[0.6vmin] pr-[2vmin] text-[2.4vmin]"
            >
              <Avatar name={name(id)} url={profiles.get(id)?.avatar_url} size={32} />
              {name(id)}
              {lives > 1 && (losses.get(id) ?? 0) === 1 && (
                <span className="text-[1.8vmin] text-[hsl(var(--rack-secondary))]">last life</span>
              )}
            </span>
          ))}
        </div>
        </div>
        <JoinQr code={code} size={150} className="shrink-0 text-[1.6vmin]" />
      </footer>
    </main>
  );
}


function TvHeadToHead({ a, b, aName, bName }: { a: string | null; b: string | null; aName: string; bName: string }) {
  const h2h = useHeadToHead(a, b);
  if (!h2h) return null;
  return (
    <span className="mt-[0.8vmin] block normal-case tracking-normal text-[2.2vmin] text-[hsl(var(--rack-accent))]">
      {describeHeadToHead(h2h, aName, bName)}
    </span>
  );
}
