import { buildBracket, resolveBracket, readyMatches, type MatchResults } from "@/lib/rack/rules/bracket";
import { buildSetup, initialState, reduce, replay, type MatchEvent } from "@/lib/rack/rules/match";
import { buildRecap, destinationOf, detectMoment, pathFor, streakCallout, upsetCallout } from "@/lib/rack/rules/highlights";

let failures = 0;
const check = (name: string, cond: boolean, extra?: unknown) => {
  if (!cond) { failures++; console.log("FAIL:", name, JSON.stringify(extra ?? "")); }
};

const setupFor = (a: number, b: number) => {
  const s = buildSetup({ game: "8-ball", isCasual: false, breaker: 0, players: [
    { userId: "lo", name: "Jess", skill: a }, { userId: "hi", name: "Dave", skill: b }] });
  if (!s.ok) throw new Error(s.error);
  return s.setup;
};

// --- moments ---------------------------------------------------------------
{
  const s0 = initialState(setupFor(5, 5));
  const s1 = reduce(s0, { type: "rack_won", side: 1, kind: "normal" });
  check("rack win is a rack moment", JSON.stringify(detectMoment(s0, s1)) === JSON.stringify({ kind: "rack", side: 1 }), detectMoment(s0, s1));
  const s2 = reduce(s1, { type: "rack_won", side: 0, kind: "break_and_run" });
  check("B&R is a patch moment", detectMoment(s1, s2)?.kind === "patch", detectMoment(s1, s2));
  check("turn over is nothing", detectMoment(s2, reduce(s2, { type: "turn_over" })) === null);
  check("a jump of versions is a resync, not a moment", detectMoment(s0, s2) === null);
}

// --- callouts --------------------------------------------------------------
{
  const st = setupFor(3, 6); // SL3 Jess races to 2, SL6 Dave to 5
  const ev: MatchEvent[] = [{ type: "rack_won", side: 0, kind: "normal" }];
  const s = replay(st, ev);
  check("upset alert when the SL3 leads", (upsetCallout(s) ?? "").includes("SL3 Jess is beating SL6 Dave"), upsetCallout(s));
  check("no upset at 0-0", upsetCallout(initialState(st)) === null);
  check("no upset between close levels", upsetCallout(replay(setupFor(5, 6), ev)) === null);
  check("streak callout from 3", streakCallout("Dave", 4) === "🔥 Dave has won 4 straight");
  check("no callout for 2", streakCallout("Dave", 2) === null);
}

// --- path ------------------------------------------------------------------
{
  const b = buildBracket(4, "single");
  const seeds = new Map([[1, "A"], [2, "B"], [3, "C"], [4, "D"]]);
  // seedOrder(4) = 1,4,2,3 → W1-1 A v D, W1-2 B v C
  let r = resolveBracket(b, seeds, {});
  let p = pathFor(r, "A");
  check("next is round one", p.next?.id === "W1-1" && JSON.stringify(p.nextOpponent) === JSON.stringify({ id: "D" }), p);
  const res: MatchResults = { "W1-1": { winner: "A" } };
  r = resolveBracket(b, seeds, res);
  p = pathFor(r, "A");
  check("after a win, next opponent is the other semi's winner", p.next?.id === "W2-1" && "from" in (p.nextOpponent ?? {}) , p.nextOpponent);
  check("played lists the win", p.played.length === 1 && p.played[0].won && p.played[0].opponent === "D");
  check("D is out in single elim", pathFor(r, "D").eliminated);
  check("route ids include the final", p.ids.has("W2-1"));
}

// --- recap -----------------------------------------------------------------
{
  const b = buildBracket(4, "single");
  const seeds = new Map([[1, "A"], [2, "B"], [3, "C"], [4, "D"]]);
  // Seed 4 (D) upsets seed 1 (A), then the rest by seed.
  const res: MatchResults = { "W1-1": { winner: "D" }, "W1-2": { winner: "B" } };
  let r = resolveBracket(b, seeds, res);
  for (const m of readyMatches(r)) res[m.id] = { winner: m.aId! };
  r = resolveBracket(b, seeds, res);
  const live = replay(setupFor(3, 6), [
    { type: "rack_won", side: 0, kind: "break_and_run" }, { type: "turn_over" },
    { type: "rack_won", side: 1, kind: "normal" }, { type: "rack_won", side: 0, kind: "normal" },
  ]);
  const recap = buildRecap(r, seeds, [{ bracketMatchId: "W2-1", state: live, startedAt: "2026-12-01T20:00:00Z", endedAt: "2026-12-01T20:41:00Z" }]);
  check("upset by seed", recap.biggestUpset?.winner === "D" && recap.biggestUpset.detail === "#4 seed over #1", recap.biggestUpset);
  check("longest match described", (recap.longestMatch?.detail ?? "").includes("41 min"), recap.longestMatch);
  check("most patches", recap.mostPatches?.player === "lo" && recap.mostPatches.count >= 1, recap.mostPatches);
}

// --- destinations -----------------------------------------------------------
{
  const b = buildBracket(4, "double");
  const seeds = new Map([[1, "A"], [2, "B"], [3, "C"], [4, "D"]]);
  const r = resolveBracket(b, seeds, { "W1-2": { winner: "B" } });
  const w = destinationOf(r, "W1-1", "winner");
  check("W1-1 winner goes to W2-1 vs B", w?.match.id === "W2-1" && w.opponent === "B", w);
  const l = destinationOf(r, "W1-1", "loser");
  check("W1-1 loser drops to L1-1 vs C", l?.match.id === "L1-1" && l.opponent === "C", l);
  const r2 = resolveBracket(b, seeds, {});
  const w2 = destinationOf(r2, "W1-1", "winner");
  check("unknown opponent reports the feeder", w2?.opponent === null && w2.feeder?.id === "W1-2", w2);
}

console.log(failures === 0 ? "ALL HIGHLIGHTS TESTS PASSED" : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
