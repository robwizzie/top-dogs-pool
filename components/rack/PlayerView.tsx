"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { getSupabaseBrowser } from "@/lib/rack/supabase/browser";
import type { MatchSetup } from "@/lib/rack/rules/match";
import { GAME_TYPES } from "@/lib/rack/rules/race";
import type { HeadToHeadRow, PlayerStatsRow, ProfileRow } from "@/lib/rack/types";
import { skillFor } from "@/lib/rack/types";
import type { LeaderboardRow } from "./LeaderboardView";
import { RackPatch, type RackPatchKind } from "./RackPatch";
import { Avatar, Card, EmptyState, Pill, PoolBallLoader } from "./ui";

type Line = {
  match_id: string;
  score: number;
  race_to: number;
  matches: {
    id: string;
    game_type: string;
    ended_at: string | null;
    winner_id: string | null;
    is_casual: boolean | null;
    status: string;
    setup: MatchSetup | null;
  } | null;
};

const CASE: { kind: RackPatchKind; key: keyof LeaderboardRow }[] = [
  { kind: "champion", key: "titles" },
  { kind: "sweep", key: "sweeps" },
  { kind: "mini-sweep", key: "mini_sweeps" },
  { kind: "break-and-run", key: "break_and_runs" },
  { kind: "8-on-break", key: "eight_on_breaks" },
  { kind: "9-on-snap", key: "nine_on_snaps" },
];

/**
 * Anyone's Rack Up page: record, the patches they've earned (and the ones
 * still to chase), recent form and who they've played. Public, like the rest
 * of the stats — a guest has one too.
 */
export function PlayerView({ id }: { id: string }) {
  const supabase = getSupabaseBrowser();
  const [profile, setProfile] = useState<ProfileRow | null | undefined>(undefined);
  const [stats, setStats] = useState<PlayerStatsRow[]>([]);
  const [patches, setPatches] = useState<LeaderboardRow | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [h2h, setH2h] = useState<(HeadToHeadRow & { other: ProfileRow | null })[]>([]);

  useEffect(() => {
    if (!supabase) return;
    let active = true;
    void (async () => {
      const [{ data: p }, { data: s }, { data: lb }, { data: ml }, { data: hh }] = await Promise.all([
        supabase.from("profiles").select("*").eq("id", id).maybeSingle(),
        supabase.from("player_stats").select("*").eq("user_id", id),
        supabase.rpc("rack_leaderboard", { p_from: null, p_to: null, p_game: null, p_user: id }),
        supabase
          .from("match_players")
          .select("match_id, score, race_to, matches(id, game_type, ended_at, winner_id, is_casual, status, setup)")
          .eq("user_id", id)
          .limit(300),
        supabase.from("head_to_head").select("*").or(`player1_id.eq.${id},player2_id.eq.${id}`),
      ]);
      if (!active) return;
      setProfile((p as ProfileRow | null) ?? null);
      setStats((s ?? []) as PlayerStatsRow[]);
      const row = Array.isArray(lb) ? (lb[0] as LeaderboardRow | undefined) : undefined;
      setPatches(row ?? null);
      setLines(
        ((ml ?? []) as unknown as Line[])
          .filter((l) => l.matches?.status === "complete")
          .sort((a, b) => (b.matches?.ended_at ?? "").localeCompare(a.matches?.ended_at ?? "")),
      );
      const rows = (hh ?? []) as HeadToHeadRow[];
      const others = rows.map((r) => (r.player1_id === id ? r.player2_id : r.player1_id));
      const { data: people } = others.length
        ? await supabase.from("profiles").select("*").in("id", others)
        : { data: [] };
      if (!active) return;
      const byId = new Map(((people ?? []) as ProfileRow[]).map((x) => [x.id, x]));
      setH2h(
        rows
          .map((r) => ({ ...r, other: byId.get(r.player1_id === id ? r.player2_id : r.player1_id) ?? null }))
          .sort((a, b) => (b.player1_wins ?? 0) + (b.player2_wins ?? 0) - ((a.player1_wins ?? 0) + (a.player2_wins ?? 0))),
      );
    })();
    return () => {
      active = false;
    };
  }, [supabase, id]);

  if (profile === undefined) return <PoolBallLoader label="Loading the player" />;
  if (!profile) {
    return (
      <EmptyState title="Player not found">
        <Link href="/rack/leaderboard" className="underline underline-offset-4">
          Back to the leaderboard
        </Link>
      </EmptyState>
    );
  }

  const wins = stats.reduce((n, s) => n + (s.wins ?? 0), 0);
  const losses = stats.reduce((n, s) => n + (s.losses ?? 0), 0);
  const played = wins + losses;
  const form = lines.slice(0, 10);

  return (
    <div className="space-y-4">
      <Card className="flex items-center gap-4">
        <Avatar name={profile.name} url={profile.avatar_url} size={72} ring />
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2">
            <span className="truncate font-[family-name:var(--rack-font-display)] text-3xl tracking-wide">
              {profile.name}
            </span>
            {profile.is_guest && <Pill tone="accent">guest</Pill>}
          </p>
          <p className="mt-1 flex flex-wrap gap-1.5">
            {GAME_TYPES.map((g) => {
              const sl = skillFor(profile, g);
              return sl ? <Pill key={g}>{`${g} SL ${sl}`}</Pill> : null;
            })}
          </p>
        </div>
        <div className="text-right">
          <p className="font-[family-name:var(--rack-font-display)] text-3xl tabular-nums">
            {wins}–{losses}
          </p>
          <p className="text-xs text-[hsl(var(--rack-fg-muted))]">
            {played ? `${Math.round((wins / played) * 100)}% wins` : "No matches yet"}
          </p>
        </div>
      </Card>

      <Card>
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-[0.2em] text-[hsl(var(--rack-accent))]">
          Patch case
        </h2>
        <div className="grid grid-cols-3 gap-4 sm:grid-cols-6">
          {CASE.map(({ kind, key }, i) => {
            const count = patches ? Number(patches[key]) : 0;
            return (
              <div key={kind} className={count > 0 ? "" : "opacity-25 grayscale"} title={count ? undefined : "Not earned yet"}>
                <RackPatch kind={kind} count={count} size={72} delay={i * 80} />
              </div>
            );
          })}
        </div>
      </Card>

      <Card>
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-[0.2em] text-[hsl(var(--rack-accent))]">
          Form
        </h2>
        {form.length === 0 ? (
          <p className="text-sm text-[hsl(var(--rack-fg-muted))]">No finished matches yet.</p>
        ) : (
          <>
            <div className="mb-4 flex gap-1.5" aria-label="Last results, newest first">
              {form.map((l) => {
                const won = l.matches?.winner_id === id;
                return (
                  <span
                    key={l.match_id}
                    className={[
                      "flex h-8 w-8 items-center justify-center rounded-full font-[family-name:var(--rack-font-display)] text-sm",
                      won
                        ? "bg-[hsl(var(--rack-success))] text-white"
                        : "bg-[hsl(var(--rack-danger))]/80 text-white",
                    ].join(" ")}
                  >
                    {won ? "W" : "L"}
                  </span>
                );
              })}
            </div>
            <ul className="divide-y divide-[hsl(var(--rack-border))]">
              {form.map((l) => {
                const m = l.matches!;
                const opp = m.setup?.players.find((p) => p.userId !== id);
                const won = m.winner_id === id;
                return (
                  <li key={l.match_id} className="flex items-center gap-3 py-2 text-sm">
                    <span className={won ? "font-semibold text-[hsl(var(--rack-success))]" : "text-[hsl(var(--rack-danger))]"}>
                      {won ? "Won" : "Lost"}
                    </span>
                    <span className="min-w-0 flex-1 truncate">
                      vs{" "}
                      {opp ? (
                        <Link href={`/rack/player/${opp.userId}`} className="underline-offset-4 hover:underline">
                          {opp.name}
                        </Link>
                      ) : (
                        "—"
                      )}
                      <span className="text-[hsl(var(--rack-fg-muted))]">
                        {" "}· {m.game_type}
                        {m.is_casual ? " · casual" : ""}
                      </span>
                    </span>
                    <span className="text-xs text-[hsl(var(--rack-fg-muted))]">
                      {m.ended_at ? new Date(m.ended_at).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : ""}
                    </span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </Card>

      <Card>
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-[0.2em] text-[hsl(var(--rack-accent))]">
          Head to head
        </h2>
        {h2h.length === 0 ? (
          <p className="text-sm text-[hsl(var(--rack-fg-muted))]">Hasn&apos;t played anyone yet.</p>
        ) : (
          <ul className="space-y-2">
            {h2h.map((r) => {
              const mine = (r.player1_id === id ? r.player1_wins : r.player2_wins) ?? 0;
              const theirs = (r.player1_id === id ? r.player2_wins : r.player1_wins) ?? 0;
              const total = mine + theirs || 1;
              return (
                <li key={r.id}>
                  <Link
                    href={r.other ? `/rack/player/${r.other.id}` : "#"}
                    className="flex items-center gap-3 rounded-[var(--rack-radius)] px-2 py-1.5 hover:bg-[hsl(var(--rack-bg-soft))]"
                  >
                    <Avatar name={r.other?.name ?? "?"} url={r.other?.avatar_url} size={32} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">{r.other?.name ?? "Unknown"}</span>
                      <span className="mt-1 flex h-1.5 overflow-hidden rounded-full bg-[hsl(var(--rack-danger))]/50">
                        <span className="bg-[hsl(var(--rack-success))]" style={{ width: `${(mine / total) * 100}%` }} />
                      </span>
                    </span>
                    <span className="font-[family-name:var(--rack-font-display)] text-lg tabular-nums">
                      {mine}–{theirs}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
