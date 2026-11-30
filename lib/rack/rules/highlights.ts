/**
 * The fun layer: what's worth shouting about on the TV, a player's route
 * through the bracket, and the night's recap. Pure functions over state the
 * app already has, so they're testable without a backend.
 */
import { BYE, type ResolvedBracket, type ResolvedMatch } from "./bracket";
import { earnedPatches, type MatchState, type PatchKind, type PlayerSide } from "./match";

/* -------------------------------------------------------------------------
 * Rack moments — what just happened between two snapshots
 * ---------------------------------------------------------------------- */

export type Moment =
  | { kind: "rack"; side: PlayerSide }
  | { kind: "patch"; side: PlayerSide; patch: Extract<PatchKind, "break-and-run" | "8-on-break" | "9-on-snap"> };

/**
 * The celebration-worthy thing that happened going from `prev` to `next`, if
 * any. Only ever one step: a jump of several versions (a reconnect, an undo)
 * is a resync, not a moment, and shouldn't set the TV off.
 */
export function detectMoment(prev: MatchState | null, next: MatchState | null): Moment | null {
  if (!prev || !next || next.version !== prev.version + 1) return null;
  if (next.status === "complete") return null; // the final screen has this covered
  for (const side of [0, 1] as const) {
    const a = prev.players[side];
    const b = next.players[side];
    if (b.breakAndRuns > a.breakAndRuns) return { kind: "patch", side, patch: "break-and-run" };
    if (b.nineOnSnaps > a.nineOnSnaps) return { kind: "patch", side, patch: "9-on-snap" };
    if (b.eightOnBreaks > a.eightOnBreaks && next.game === "8-ball") return { kind: "patch", side, patch: "8-on-break" };
  }
  if (next.game === "8-ball") {
    for (const side of [0, 1] as const) {
      if (next.players[side].score > prev.players[side].score) return { kind: "rack", side };
    }
  } else if (next.rack > prev.rack) {
    // 9-ball scores point by point; the rack ending is the moment. Whoever
    // was at the table sank the 9.
    return { kind: "rack", side: prev.turn };
  }
  return null;
}

/* -------------------------------------------------------------------------
 * Callouts — upsets and streaks for the TV banner
 * ---------------------------------------------------------------------- */

/** "Upset alert" when the lower skill level is ahead by a real margin. */
export function upsetCallout(state: MatchState): string | null {
  if (state.status !== "in_progress") return null;
  const [a, b] = state.players;
  if (a.skill <= 0 || b.skill <= 0) return null; // flat race: no handicap to beat
  const gap = Math.abs(a.skill - b.skill);
  if (gap < 2) return null;
  const under = a.skill < b.skill ? a : b;
  const fav = under === a ? b : a;
  // Compare progress toward each player's own race, not raw score.
  const progress = (p: typeof a) => p.score / Math.max(1, p.target);
  if (under.score === 0 || progress(under) - progress(fav) < 0.2) return null;
  return `Upset alert: SL${under.skill} ${under.name} is beating SL${fav.skill} ${fav.name}`;
}

/** "Dave has won 4 straight" for a streak of 3+ coming into the match. */
export function streakCallout(name: string, streak: number | null | undefined): string | null {
  if (!streak || streak < 3) return null;
  return `🔥 ${name} has won ${streak} straight`;
}

/* -------------------------------------------------------------------------
 * Path to the final
 * ---------------------------------------------------------------------- */

export type BracketPath = {
  /** Matches already decided that this player played, in order. */
  played: { match: ResolvedMatch; won: boolean; opponent: string | null }[];
  /** The next match they're in, if any. */
  next: ResolvedMatch | null;
  /** Who that is against: a player id, or the feeder match whose winner/loser it will be. */
  nextOpponent: { id: string } | { from: ResolvedMatch; take: "winner" | "loser" } | null;
  /** Every match on the route, for highlighting. */
  ids: Set<string>;
  eliminated: boolean;
};

export function pathFor(resolved: ResolvedBracket, playerId: string): BracketPath {
  const mine = resolved.matches
    .filter((m) => !m.walkover && (m.aId === playerId || m.bId === playerId))
    .sort((a, b) => order(a) - order(b));
  const played = mine
    .filter((m) => m.winnerId)
    .map((m) => ({
      match: m,
      won: m.winnerId === playerId,
      opponent: (m.aId === playerId ? m.bId : m.aId) ?? null,
    }));
  const next = mine.find((m) => !m.winnerId) ?? null;

  let nextOpponent: BracketPath["nextOpponent"] = null;
  if (next) {
    const otherId = next.aId === playerId ? next.bId : next.aId;
    if (otherId && otherId !== BYE) {
      nextOpponent = { id: otherId };
    } else {
      const slot = next.aId === playerId ? next.b : next.a;
      if (slot.from !== "seed") {
        const from = resolved.byId.get(slot.match);
        if (from) nextOpponent = { from, take: slot.from };
      }
    }
  }

  const limit = resolved.bracket.type === "double" ? 2 : 1;
  const losses = played.filter((p) => !p.won).length;
  return {
    played,
    next,
    nextOpponent,
    ids: new Set(mine.map((m) => m.id)),
    eliminated: losses >= limit && !next,
  };
}

// Winners rounds, then losers, then finals — the order things are played in.
function order(m: ResolvedMatch): number {
  const side = m.bracket === "winners" ? 0 : m.bracket === "losers" ? 0.5 : 100;
  return side + m.round * 10 + m.order / 100;
}

/* -------------------------------------------------------------------------
 * Night recap
 * ---------------------------------------------------------------------- */

/** A bracket match that was scored live, with its final snapshot. */
export type ScoredMatch = {
  bracketMatchId: string;
  state: MatchState;
  startedAt: string | null;
  endedAt: string | null;
};

export type Recap = {
  biggestUpset: { winner: string; loser: string; detail: string } | null;
  longestMatch: { a: string; b: string; detail: string } | null;
  mostPatches: { player: string; count: number; kinds: PatchKind[] } | null;
};

/**
 * The night in three lines. Upsets come from skill levels where the match was
 * scored live, otherwise from seeding — so a bracket tapped in by hand still
 * gets one.
 */
export function buildRecap(
  resolved: ResolvedBracket,
  seeds: Map<number, string>,
  scored: ScoredMatch[],
): Recap {
  const seedOf = new Map<string, number>();
  for (const [seed, id] of seeds) seedOf.set(id, seed);
  const byBracketId = new Map(scored.map((s) => [s.bracketMatchId, s]));

  // Biggest upset.
  let upset: Recap["biggestUpset"] = null;
  let upsetScore = 0;
  for (const m of resolved.matches) {
    if (m.walkover || !m.winnerId || !m.loserId || m.loserId === BYE) continue;
    const live = byBracketId.get(m.id);
    if (live) {
      const w = live.state.players.find((p) => p.userId === m.winnerId);
      const l = live.state.players.find((p) => p.userId === m.loserId);
      if (w && l && w.skill > 0 && l.skill > 0 && l.skill - w.skill >= 2) {
        const score = (l.skill - w.skill) * 10;
        if (score > upsetScore) {
          upsetScore = score;
          upset = { winner: m.winnerId, loser: m.loserId, detail: `SL${w.skill} over SL${l.skill}` };
        }
        continue;
      }
    }
    const ws = seedOf.get(m.winnerId);
    const ls = seedOf.get(m.loserId);
    if (ws && ls && ws - ls >= 2 && ws - ls > upsetScore) {
      upsetScore = ws - ls;
      upset = { winner: m.winnerId, loser: m.loserId, detail: `#${ws} seed over #${ls}` };
    }
  }

  // Longest match: most racks played, then most innings.
  let longest: Recap["longestMatch"] = null;
  let longestKey = -1;
  for (const s of scored) {
    const racks = s.state.players[0].score + s.state.players[1].score;
    const key = (s.state.game === "8-ball" ? racks : s.state.rack) * 1000 + s.state.totalInnings;
    if (key > longestKey) {
      longestKey = key;
      const mins =
        s.startedAt && s.endedAt
          ? Math.round((new Date(s.endedAt).getTime() - new Date(s.startedAt).getTime()) / 60000)
          : null;
      const parts = [
        s.state.game === "8-ball"
          ? `${s.state.players[0].score}–${s.state.players[1].score}`
          : `${s.state.rack} racks`,
        s.state.totalInnings > 0 ? `${s.state.totalInnings} innings` : null,
        mins && mins > 0 ? `${mins} min` : null,
      ].filter(Boolean);
      longest = { a: s.state.players[0].userId, b: s.state.players[1].userId, detail: parts.join(" · ") };
    }
  }

  // Most patches across the night.
  const tally = new Map<string, { count: number; kinds: Set<PatchKind> }>();
  for (const s of scored) {
    for (const p of earnedPatches(s.state)) {
      const id = s.state.players[p.side].userId;
      const t = tally.get(id) ?? { count: 0, kinds: new Set<PatchKind>() };
      t.count += p.count;
      t.kinds.add(p.kind);
      tally.set(id, t);
    }
  }
  let most: Recap["mostPatches"] = null;
  for (const [player, t] of tally) {
    if (!most || t.count > most.count) most = { player, count: t.count, kinds: [...t.kinds] };
  }

  return { biggestUpset: upset, longestMatch: longest, mostPatches: most };
}

/**
 * Where a match's winner (or loser) goes next, and who they'd meet: a known
 * player, or "whoever wins/loses" another match. Null when they're done
 * (champion, or out).
 */
export function destinationOf(
  resolved: ResolvedBracket,
  matchId: string,
  take: "winner" | "loser",
): {
  match: ResolvedMatch;
  opponent: string | null;
  feeder: ResolvedMatch | null;
  /** Whether that other spot takes the feeder's winner or loser. */
  feederTake: "winner" | "loser" | null;
} | null {
  for (const m of resolved.matches) {
    if (m.walkover && m.id === "GF-RESET") continue;
    const slots = [
      { me: m.a, other: m.b, otherId: m.bId },
      { me: m.b, other: m.a, otherId: m.aId },
    ];
    for (const s of slots) {
      if (s.me.from !== take || s.me.match !== matchId) continue;
      const known = s.otherId && s.otherId !== BYE ? s.otherId : null;
      const feeder = !known && s.other.from !== "seed" ? resolved.byId.get(s.other.match) ?? null : null;
      const feederTake = feeder && s.other.from !== "seed" ? s.other.from : null;
      return { match: m, opponent: known, feeder, feederTake };
    }
  }
  return null;
}
