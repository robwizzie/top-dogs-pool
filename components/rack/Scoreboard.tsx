"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowLeftRight,
  Clock,
  Flag,
  Flame,
  Minus,
  Mountain,
  Plus,
  Shield,
  Undo2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  earnedPatches,
  hillState,
  sweepWatch,
  type MatchEvent,
  type MatchState,
  type PlayerSide,
} from "@/lib/rack/rules/match";
import { NINE_BALL_RACK_POINTS, raceLabel } from "@/lib/rack/rules/race";
import type { LiveMatch } from "@/lib/rack/hooks/useLiveMatch";
import { useWakeLock } from "@/lib/rack/hooks/useWakeLock";
import { celebrate } from "@/lib/rack/celebrate";
import { RackPatch } from "./RackPatch";
import { Button, Card, ConfirmAction, ErrorNote, Pill } from "./ui";

/**
 * The live scoreboard — the screen someone is holding while standing at the
 * table, so every control is thumb-sized and the score is legible at arm's
 * length.
 *
 * Read-only for spectators: scoring controls only render for the two players
 * and the room host, which is the same rule the database enforces.
 */
export function Scoreboard({
  live,
  onFinished,
  onAbandon,
}: {
  live: LiveMatch;
  onFinished?: () => void;
  /** Host only: scrap a match started by mistake, with no result recorded. */
  onAbandon?: () => Promise<void>;
}) {
  const { state, dispatch: rawDispatch, undo, canScore, saving, error } = live;
  const [toast, setToast] = useState<{ id: number; label: string } | null>(null);

  // Every tap from this phone gets a few seconds of one-touch undo, so a
  // mis-tap at the table is fixed where your thumb already is instead of
  // hunting for the undo button.
  const dispatch = (event: MatchEvent) => {
    rawDispatch(event);
    if (state && event.type !== "forfeit") {
      setToast({ id: Date.now(), label: describeEvent(event, state) });
    }
  };
  const [confirmForfeit, setConfirmForfeit] = useState<PlayerSide | null>(null);
  const [rackWinner, setRackWinner] = useState<PlayerSide | null>(null);
  // The scorer's phone lies on the rail between taps; don't let it lock.
  useWakeLock(canScore && state?.status === "in_progress");

  if (!state) return null;

  const hill = hillState(state);
  const watch = sweepWatch(state);
  const done = state.status === "complete";

  return (
    <div className="space-y-4">
      <ScoreHeader state={state} />

      <div className="grid gap-3 sm:grid-cols-2">
        {([0, 1] as const).map((side) => (
          <PlayerPanel
            key={side}
            state={state}
            side={side}
            onHill={hill.onHill.includes(side)}
            hillHill={hill.hillHill}
          />
        ))}
      </div>

      {watch !== null && !done && (
        <div className="flex items-center justify-center gap-2 rounded-[var(--rack-radius-lg)] border border-[hsl(var(--rack-accent))]/40 bg-[hsl(var(--rack-accent))]/10 px-4 py-3 text-center">
          <Flame className="h-4 w-4 text-[hsl(var(--rack-accent))]" />
          <span className="text-sm font-semibold tracking-wide text-[hsl(var(--rack-accent))]">
            Sweep on the line — {state.players[watch].name} is one away with a shutout
          </span>
        </div>
      )}

      {live.offline && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-[var(--rack-radius)] border border-[hsl(var(--rack-accent))]/50 bg-[hsl(var(--rack-accent))]/10 px-3 py-2 text-sm"
        >
          <span className="rack-live-dot shrink-0" />
          <span>
            No connection — keep scoring.{" "}
            {live.pending.length > 0 &&
              `${live.pending.length} ${live.pending.length === 1 ? "tap is" : "taps are"} saved on this phone and will sync when you're back online.`}
          </span>
        </div>
      )}

      <ErrorNote>{error}</ErrorNote>

      {toast && !done && (
        <UndoToast
          key={toast.id}
          label={toast.label}
          disabled={saving}
          onUndo={() => {
            setToast(null);
            void undo();
          }}
          onDone={() => setToast(null)}
        />
      )}

      {done ? (
        <FinalPanel
          state={state}
          onFinished={onFinished}
          // Until the result is banked an undo is still exact; afterwards the
          // server refuses, so don't offer it.
          onUndo={canScore && !live.row?.finalized_at ? undo : undefined}
          saving={saving}
        />
      ) : canScore ? (
        <>
          {state.game === "8-ball" ? (
            <EightBallControls
              state={state}
              rackWinner={rackWinner}
              setRackWinner={setRackWinner}
              dispatch={dispatch}
              saving={saving}
            />
          ) : (
            <NineBallControls state={state} dispatch={dispatch} saving={saving} />
          )}

          <SharedControls
            state={state}
            dispatch={dispatch}
            undo={undo}
            saving={saving}
            confirmForfeit={confirmForfeit}
            setConfirmForfeit={setConfirmForfeit}
          />

          {onAbandon && (
            <ConfirmAction
              className="w-full"
              label="Abandon match"
              question="Scrap this match? Nothing is added to anyone's record — use this for a match started by mistake. To concede, use Forfeit instead."
              confirmLabel="Abandon it"
              onConfirm={onAbandon}
            />
          )}
        </>
      ) : (
        <Card className="text-center text-sm text-[hsl(var(--rack-fg-muted))]">
          You&apos;re watching this match. Only the two players and the room host can
          score it.
        </Card>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------ */

function ScoreHeader({ state }: { state: MatchState }) {
  return (
    <div className="flex flex-wrap items-center justify-center gap-2 text-center">
      <Pill tone="accent">{state.game}</Pill>
      <Pill>
        {raceLabel(state.game, state.players[0].target, state.players[1].target)}
      </Pill>
      <Pill>Rack {state.rack}</Pill>
      <Pill>
        {state.totalInnings} {state.totalInnings === 1 ? "inning" : "innings"}
      </Pill>
      {state.isCasual && <Pill>Casual — not counted</Pill>}
    </div>
  );
}

function PlayerPanel({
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
  const breaking = state.breaker === side;

  return (
    <Card
      className={cn(
        "relative overflow-hidden transition",
        active && "border-[hsl(var(--rack-accent))] shadow-[var(--rack-shadow-lg)]",
      )}
    >
      {active && (
        <span className="absolute inset-x-0 top-0 h-1 bg-[hsl(var(--rack-accent))]" aria-hidden />
      )}

      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-[family-name:var(--rack-font-display)] text-2xl tracking-wide">
            {p.name}
          </p>
          <p className="text-xs text-[hsl(var(--rack-fg-muted))]">
            {p.skill > 0 ? `SL ${p.skill}` : "No SL"}
            {breaking && " · breaking"}
            {active && " · at the table"}
          </p>
        </div>
        <div className="text-right">
          <p className="font-[family-name:var(--rack-font-display)] text-5xl leading-none tracking-wide text-[hsl(var(--rack-accent))]">
            {/* Re-keyed on the score so the bump replays on every point. */}
            <span key={p.score} className={p.score > 0 ? "rack-score-bump" : undefined}>
              {p.score}
            </span>
          </p>
          <p className="text-xs text-[hsl(var(--rack-fg-muted))]">of {p.target}</p>
        </div>
      </div>

      <RaceMeter game={state.game} score={p.score} target={p.target} />

      <div className="mt-3 flex flex-wrap gap-1.5">
        {hillHill && onHill ? (
          <Pill tone="hot">
            <Flame className="h-3 w-3" /> Hill–hill
          </Pill>
        ) : onHill ? (
          <Pill tone="accent">
            <Mountain className="h-3 w-3" /> On the hill
          </Pill>
        ) : null}
        <Pill>
          {p.innings} {p.innings === 1 ? "inning" : "innings"}
        </Pill>
        <Pill>{p.safeties} safe</Pill>
        <Pill>
          {p.timeoutsRemaining}/{p.timeoutsRemaining + p.timeoutsUsed} TO
        </Pill>
        {p.breakAndRuns > 0 && <Pill tone="win">{p.breakAndRuns}× B&amp;R</Pill>}
        {p.eightOnBreaks > 0 && state.game === "8-ball" && (
          <Pill tone="win">{p.eightOnBreaks}× 8-on-break</Pill>
        )}
        {p.nineOnSnaps > 0 && <Pill tone="win">{p.nineOnSnaps}× 9-on-snap</Pill>}
      </div>
    </Card>
  );
}

/* ---- 8-ball -------------------------------------------------------------- */

function EightBallControls({
  state,
  rackWinner,
  setRackWinner,
  dispatch,
  saving,
}: {
  state: MatchState;
  rackWinner: PlayerSide | null;
  setRackWinner: (s: PlayerSide | null) => void;
  dispatch: LiveMatch["dispatch"];
  saving: boolean;
}) {
  if (rackWinner !== null) {
    const name = state.players[rackWinner].name;
    return (
      <Card>
        <p className="mb-3 text-center text-sm text-[hsl(var(--rack-fg-muted))]">
          How did {name} win the rack?
        </p>
        <div className="grid gap-2">
          {(
            [
              { kind: "normal", label: "Won the rack" },
              { kind: "break_and_run", label: "Break and run" },
              { kind: "eight_on_break", label: "8 on the break" },
            ] as const
          ).map((option) => (
            <Button
              key={option.kind}
              size="lg"
              variant={option.kind === "normal" ? "primary" : "secondary"}
              disabled={saving}
              onClick={() => {
                dispatch({ type: "rack_won", side: rackWinner, kind: option.kind });
                setRackWinner(null);
              }}
            >
              {option.label}
            </Button>
          ))}
          <Button variant="ghost" onClick={() => setRackWinner(null)}>
            Cancel
          </Button>
        </div>
      </Card>
    );
  }

  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {([0, 1] as const).map((side) => (
        <Button
          key={side}
          size="lg"
          variant="primary"
          disabled={saving}
          onClick={() => setRackWinner(side)}
          className="min-h-16"
        >
          Rack to {state.players[side].name}
        </Button>
      ))}
    </div>
  );
}

/* ---- 9-ball -------------------------------------------------------------- */

function NineBallControls({
  state,
  dispatch,
  saving,
}: {
  state: MatchState;
  dispatch: LiveMatch["dispatch"];
  saving: boolean;
}) {
  const side = state.turn;
  const name = state.players[side].name;
  const rackLeft = NINE_BALL_RACK_POINTS - state.rackPoints;

  return (
    <Card>
      <div className="mb-3 flex items-center justify-between text-sm">
        <span className="text-[hsl(var(--rack-fg-muted))]">
          At the table: <strong className="text-[hsl(var(--rack-fg))]">{name}</strong>
        </span>
        <Pill>{rackLeft} left in rack</Pill>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Button
          size="lg"
          variant="primary"
          disabled={saving || rackLeft <= 0}
          onClick={() => dispatch({ type: "points", side, points: 1 })}
          className="min-h-16"
        >
          <Plus className="h-4 w-4" /> Ball (1)
        </Button>
        <Button
          size="lg"
          variant="primary"
          disabled={saving || rackLeft < 2}
          onClick={() => dispatch({ type: "points", side, points: 2 })}
          className="min-h-16"
        >
          <Plus className="h-4 w-4" /> Nine (2)
        </Button>
      </div>

      <div className="mt-2 grid grid-cols-2 gap-2">
        <Button
          disabled={saving || rackLeft <= 0}
          onClick={() => dispatch({ type: "dead_balls", points: 1 })}
        >
          <Minus className="h-4 w-4" /> Dead ball
        </Button>
        <Button
          disabled={saving || rackLeft < 2}
          onClick={() => dispatch({ type: "points", side, points: 2, nineOnSnap: true })}
        >
          9 on the snap
        </Button>
      </div>

      <Button
        className="mt-2 w-full"
        variant="secondary"
        disabled={saving}
        onClick={() => dispatch({ type: "rack_end" })}
      >
        Rack over — re-rack
      </Button>
    </Card>
  );
}

/* ---- shared -------------------------------------------------------------- */

function SharedControls({
  state,
  dispatch,
  undo,
  saving,
  confirmForfeit,
  setConfirmForfeit,
}: {
  state: MatchState;
  dispatch: LiveMatch["dispatch"];
  undo: LiveMatch["undo"];
  saving: boolean;
  confirmForfeit: PlayerSide | null;
  setConfirmForfeit: (s: PlayerSide | null) => void;
}) {
  const side = state.turn;
  const p = state.players[side];

  return (
    <Card className="space-y-2">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Button disabled={saving} onClick={() => dispatch({ type: "turn_over" })}>
          <ArrowLeftRight className="h-4 w-4" /> Turn over
        </Button>
        <Button disabled={saving} onClick={() => dispatch({ type: "safety", side })}>
          <Shield className="h-4 w-4" /> Safety
        </Button>
        <Button
          disabled={saving}
          onClick={() => dispatch({ type: "defensive_shot", side })}
        >
          Defensive
        </Button>
        <Button
          disabled={saving || p.timeoutsRemaining <= 0}
          onClick={() => dispatch({ type: "timeout", side })}
          title={
            p.timeoutsRemaining <= 0
              ? `${p.name} has no timeouts left this rack`
              : undefined
          }
        >
          <Clock className="h-4 w-4" /> Timeout
        </Button>
      </div>

      <div className="flex flex-wrap gap-2 border-t border-[hsl(var(--rack-border))] pt-2">
        <Button
          variant="ghost"
          size="sm"
          disabled={saving || state.version === 0}
          onClick={() => void undo()}
        >
          <Undo2 className="h-4 w-4" /> Undo last
        </Button>

        {confirmForfeit === null ? (
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto"
            onClick={() => setConfirmForfeit(side)}
          >
            <Flag className="h-4 w-4" /> Forfeit
          </Button>
        ) : (
          <div className="ml-auto flex items-center gap-2">
            <span className="text-xs text-[hsl(var(--rack-fg-muted))]">
              Forfeit for {state.players[confirmForfeit].name}?
            </span>
            <Button
              variant="danger"
              size="sm"
              onClick={() => {
                dispatch({ type: "forfeit", side: confirmForfeit });
                setConfirmForfeit(null);
              }}
            >
              Confirm
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirmForfeit(null)}>
              Cancel
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}

/**
 * How close each player is to their race, at a glance from across the table:
 * one pip per rack in 8-ball, a bar in 9-ball where races run to 75 points.
 */
function RaceMeter({ game, score, target }: { game: MatchState["game"]; score: number; target: number }) {
  if (game === "8-ball" && target <= 12) {
    return (
      <div className="mt-3 flex gap-1.5" aria-label={`${score} of ${target} racks`}>
        {Array.from({ length: target }, (_, i) => (
          <span
            key={i}
            className={cn(
              "h-2.5 flex-1 rounded-full transition-colors duration-500",
              i < score ? "bg-[hsl(var(--rack-accent))]" : "bg-[hsl(var(--rack-border))]",
              i === target - 1 && i >= score && "ring-1 ring-[hsl(var(--rack-secondary))]/60",
            )}
          />
        ))}
      </div>
    );
  }
  const pct = Math.min(100, Math.round((score / Math.max(1, target)) * 100));
  return (
    <div className="rack-progress mt-3" aria-label={`${score} of ${target} points`}>
      <span style={{ width: `${pct}%` }} />
    </div>
  );
}

function FinalPanel({
  state,
  onFinished,
  onUndo,
  saving,
}: {
  state: MatchState;
  onFinished?: () => void;
  onUndo?: () => Promise<void>;
  saving: boolean;
}) {
  const winner = state.winner === null ? null : state.players[state.winner];
  const patches = earnedPatches(state);

  // Once per finished match on this screen, not on every re-render or resync.
  const fired = useRef(false);
  useEffect(() => {
    if (fired.current || !winner) return;
    fired.current = true;
    void celebrate(patches.length > 0 ? "champion" : "match");
  }, [winner, patches.length]);

  return (
    <Card className="rack-pop relative overflow-hidden text-center">
      <div className="rack-champion pointer-events-none absolute inset-0 opacity-60" aria-hidden />
      <div className="relative">
        <p className="text-[11px] font-semibold uppercase tracking-[0.32em] text-[hsl(var(--rack-accent))]">
          Final
        </p>
        <p className="mt-1 font-[family-name:var(--rack-font-display)] text-4xl tracking-wide sm:text-5xl">
          {winner ? `${winner.name} takes it!` : "Match over"}
        </p>
        <p className="mt-2 font-[family-name:var(--rack-font-display)] text-2xl tabular-nums">
          {state.players[0].score} — {state.players[1].score}
        </p>
        {state.forfeitedBy !== null && (
          <p className="text-sm text-[hsl(var(--rack-fg-muted))]">
            {state.players[state.forfeitedBy].name} forfeited
          </p>
        )}

        {patches.length > 0 && (
          <div className="mt-5">
            <p className="text-[11px] font-semibold uppercase tracking-[0.32em] text-[hsl(var(--rack-secondary))]">
              {patches.length === 1 ? "Patch earned" : "Patches earned"}
            </p>
            <div className="mt-3 flex flex-wrap justify-center gap-5">
              {patches.map((patch, i) => (
                <RackPatch
                  key={`${patch.kind}-${patch.side}-${i}`}
                  kind={patch.kind}
                  count={patch.count}
                  who={state.players[patch.side].name}
                  size={112}
                  delay={250 + i * 180}
                />
              ))}
            </div>
          </div>
        )}

      {state.isCasual && (
        <p className="mt-4 text-xs text-[hsl(var(--rack-fg-muted))]">
          Casual match — not added to lifetime stats.
        </p>
      )}

      {onFinished && (
        <Button variant="primary" size="lg" className="mt-5 w-full" onClick={onFinished}>
          Back to the table
        </Button>
      )}

      {onUndo && (
        <Button
          variant="ghost"
          size="md"
          className="mt-2 w-full"
          disabled={saving}
          onClick={() => void onUndo()}
        >
          <Undo2 className="h-4 w-4" /> Wrong player? Undo the last score
        </Button>
      )}
      </div>
    </Card>
  );
}

/* ------------------------------------------------------------------------ */

const UNDO_WINDOW_MS = 6000;

function describeEvent(event: MatchEvent, state: MatchState): string {
  const name = (side: PlayerSide) => state.players[side].name;
  switch (event.type) {
    case "rack_won":
      return event.kind === "break_and_run"
        ? `Break & run · ${name(event.side)}`
        : event.kind === "eight_on_break"
          ? `8 on the break · ${name(event.side)}`
          : `Rack to ${name(event.side)}`;
    case "points":
      return `+${event.points} · ${name(event.side)}`;
    case "dead_balls":
      return `Dead ball · ${event.points}`;
    case "rack_end":
      return "Rack over";
    case "turn_over":
      return "Turn over";
    case "safety":
      return `Safety · ${name(event.side)}`;
    case "defensive_shot":
      return `Defensive shot · ${name(event.side)}`;
    case "timeout":
      return `Timeout · ${name(event.side)}`;
    case "timeout_cancelled":
      return `Timeout cancelled · ${name(event.side)}`;
    default:
      return "Scored";
  }
}

/** "Rack to Dave · Undo", with a bar running down the undo window. */
function UndoToast({
  label,
  disabled,
  onUndo,
  onDone,
}: {
  label: string;
  disabled: boolean;
  onUndo: () => void;
  onDone: () => void;
}) {
  // The parent re-renders on every realtime update; keyed on the toast, the
  // timer must not restart with it.
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const t = setTimeout(() => done.current(), UNDO_WINDOW_MS);
    return () => clearTimeout(t);
  }, []);
  return (
    <div
      role="status"
      className="rack-pop fixed inset-x-3 bottom-[max(1rem,env(safe-area-inset-bottom))] z-50 mx-auto max-w-md overflow-hidden rounded-[var(--rack-radius-lg)] border border-[hsl(var(--rack-border-strong))] bg-[hsl(var(--rack-surface-raised))] shadow-[var(--rack-shadow-lg)]"
    >
      <div className="flex items-center gap-3 px-4 py-3">
        <span className="min-w-0 flex-1 truncate text-sm font-semibold">{label}</span>
        <Button size="sm" variant="secondary" disabled={disabled} onClick={onUndo}>
          <Undo2 className="h-4 w-4" /> Undo
        </Button>
      </div>
      <div
        className="rack-toast-bar h-1 bg-[hsl(var(--rack-accent))]"
        style={{ animationDuration: `${UNDO_WINDOW_MS}ms` }}
      />
    </div>
  );
}
