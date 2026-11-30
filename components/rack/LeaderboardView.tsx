"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { getSupabaseBrowser } from "@/lib/rack/supabase/browser";
import { Avatar, Button, Card, EmptyState, ErrorNote, Pill, PoolBallLoader } from "./ui";

export type LeaderboardRow = {
  user_id: string;
  name: string;
  avatar_url: string | null;
  is_guest: boolean;
  played: number;
  wins: number;
  losses: number;
  sweeps: number;
  mini_sweeps: number;
  break_and_runs: number;
  eight_on_breaks: number;
  nine_on_snaps: number;
  titles: number;
};

type Window = "month" | "season" | "all";
type Game = "8-ball" | "9-ball" | "both";

/** APA-style seasons: Spring Jan–Apr, Summer May–Aug, Fall Sep–Dec. */
export function seasonFor(date = new Date()): { name: string; from: Date; to: Date } {
  const y = date.getFullYear();
  const m = date.getMonth();
  if (m < 4) return { name: `Spring ${y}`, from: new Date(y, 0, 1), to: new Date(y, 4, 1) };
  if (m < 8) return { name: `Summer ${y}`, from: new Date(y, 4, 1), to: new Date(y, 8, 1) };
  return { name: `Fall ${y}`, from: new Date(y, 8, 1), to: new Date(y + 1, 0, 1) };
}

function windowRange(w: Window): { from: string | null; to: string | null; label: string } {
  const now = new Date();
  if (w === "month") {
    const from = new Date(now.getFullYear(), now.getMonth(), 1);
    return {
      from: from.toISOString(),
      to: null,
      label: now.toLocaleDateString(undefined, { month: "long", year: "numeric" }),
    };
  }
  if (w === "season") {
    const s = seasonFor(now);
    return { from: s.from.toISOString(), to: s.to.toISOString(), label: s.name };
  }
  return { from: null, to: null, label: "All time" };
}

const PATCH_ICONS: { key: keyof LeaderboardRow; src: string; label: string }[] = [
  { key: "titles", src: "/patches/champion.svg", label: "Tournament titles" },
  { key: "sweeps", src: "/patches/sweep.png", label: "Sweeps" },
  { key: "mini_sweeps", src: "/patches/mini-sweep.png", label: "Mini sweeps" },
  { key: "break_and_runs", src: "/patches/break-and-run.png", label: "Break & runs" },
  { key: "eight_on_breaks", src: "/patches/8-on-break.png", label: "8 on the break" },
  { key: "nine_on_snaps", src: "/patches/9-on-snap.svg", label: "9 on the snap" },
];

/** Small patch icons with counts — only the ones this player has earned. */
export function PatchStrip({ row, size = 28 }: { row: LeaderboardRow; size?: number }) {
  const earned = PATCH_ICONS.filter((p) => Number(row[p.key]) > 0);
  if (earned.length === 0) return null;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {earned.map((p) => (
        <span key={p.key} className="flex items-center gap-0.5" title={`${p.label}: ${row[p.key]}`}>
          <Image src={p.src} alt={p.label} width={size} height={size} className="object-contain" />
          {Number(row[p.key]) > 1 && <span className="text-xs font-semibold tabular-nums">×{row[p.key]}</span>}
        </span>
      ))}
    </span>
  );
}

export function LeaderboardView() {
  const supabase = getSupabaseBrowser();
  const [win, setWin] = useState<Window>("season");
  const [game, setGame] = useState<Game>("both");
  const [rows, setRows] = useState<LeaderboardRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const range = useMemo(() => windowRange(win), [win]);

  useEffect(() => {
    if (!supabase) return;
    let active = true;
    setRows(null);
    void supabase
      .rpc("rack_leaderboard", {
        p_from: range.from,
        p_to: range.to,
        p_game: game === "both" ? null : game,
        p_user: null,
      })
      .then(({ data, error: err }: { data: LeaderboardRow[] | null; error: { message: string } | null }) => {
        if (!active) return;
        if (err) {
          setError(
            /could not find the function/i.test(err.message)
              ? "The leaderboard needs the latest database update (supabase/migrations/20261201010000_rack_leaderboard.sql)."
              : err.message,
          );
          setRows([]);
          return;
        }
        setError(null);
        setRows((data ?? []).map((r) => ({ ...r, ...numeric(r) })));
      });
    return () => {
      active = false;
    };
  }, [supabase, range, game]);

  const podium = rows?.slice(0, 3) ?? [];

  return (
    <div className="space-y-4">
      <Card className="space-y-3">
        <div className="flex flex-wrap gap-2">
          {(
            [
              ["month", "This month"],
              ["season", "This season"],
              ["all", "All time"],
            ] as const
          ).map(([w, label]) => (
            <Button key={w} size="sm" variant={win === w ? "primary" : "secondary"} onClick={() => setWin(w)}>
              {label}
            </Button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          {(["both", "8-ball", "9-ball"] as const).map((g) => (
            <Button key={g} size="sm" variant={game === g ? "accent" : "ghost"} onClick={() => setGame(g)}>
              {g === "both" ? "All games" : g}
            </Button>
          ))}
        </div>
        <p className="text-xs text-[hsl(var(--rack-fg-muted))]">
          {range.label} · ranked by wins, then titles. Casual matches don&apos;t count.
        </p>
      </Card>

      <ErrorNote>{error}</ErrorNote>

      {rows === null ? (
        <PoolBallLoader label="Tallying the wins" />
      ) : rows.length === 0 ? (
        <EmptyState title="No results yet">
          <p>Finished, non-casual matches in this window will show up here.</p>
        </EmptyState>
      ) : (
        <>
          {podium.length >= 2 && (
            <Card className="rack-champion relative overflow-hidden">
              <div className="flex items-end justify-center gap-3">
                {[1, 0, 2]
                  .map((i) => podium[i])
                  .filter(Boolean)
                  .map((r) => {
                    const place = podium.indexOf(r) + 1;
                    return (
                      <Link
                        key={r.user_id}
                        href={`/rack/player/${r.user_id}`}
                        className="flex flex-1 flex-col items-center gap-1 text-center"
                      >
                        <Avatar name={r.name} url={r.avatar_url} size={place === 1 ? 64 : 48} ring={place === 1} />
                        <span className="w-full truncate text-sm font-semibold">{r.name}</span>
                        <span className="text-xs text-[hsl(var(--rack-fg-muted))]">
                          {r.wins}–{r.losses}
                        </span>
                        <span
                          className={[
                            "flex w-full items-start justify-center rounded-t-lg pt-1 font-[family-name:var(--rack-font-display)] text-xl",
                            place === 1
                              ? "h-16 bg-[hsl(var(--rack-gold))] text-[hsl(var(--rack-accent-fg))]"
                              : place === 2
                                ? "h-11 bg-[hsl(var(--rack-border-strong))]"
                                : "h-8 bg-[hsl(var(--rack-secondary))]/70",
                          ].join(" ")}
                        >
                          {place}
                        </span>
                      </Link>
                    );
                  })}
              </div>
            </Card>
          )}

          <Card className="p-0">
            <ol className="rack-stagger divide-y divide-[hsl(var(--rack-border))]">
              {rows.map((r, i) => (
                <li key={r.user_id} style={{ ["--i" as string]: Math.min(i, 12) }}>
                  <Link
                    href={`/rack/player/${r.user_id}`}
                    className="flex items-center gap-3 px-4 py-3 transition hover:bg-[hsl(var(--rack-bg-soft))]"
                  >
                    <span className="w-6 text-center font-[family-name:var(--rack-font-display)] text-lg text-[hsl(var(--rack-accent))]">
                      {i + 1}
                    </span>
                    <Avatar name={r.name} url={r.avatar_url} size={36} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate font-semibold">{r.name}</span>
                        {r.is_guest && <Pill tone="accent">guest</Pill>}
                      </span>
                      <span className="mt-1 block">
                        <PatchStrip row={r} size={24} />
                      </span>
                    </span>
                    <span className="text-right">
                      <span className="block font-[family-name:var(--rack-font-display)] text-xl tabular-nums">
                        {r.wins}–{r.losses}
                      </span>
                      <span className="block text-xs text-[hsl(var(--rack-fg-muted))]">
                        {r.played ? Math.round((r.wins / r.played) * 100) : 0}%
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ol>
          </Card>
        </>
      )}
    </div>
  );
}

/** PostgREST returns bigint as a number or a string depending on size. */
function numeric(r: LeaderboardRow): Partial<LeaderboardRow> {
  const out: Record<string, number> = {};
  for (const k of ["played", "wins", "losses", "sweeps", "mini_sweeps", "break_and_runs", "eight_on_breaks", "nine_on_snaps", "titles"] as const) {
    out[k] = Number(r[k] ?? 0);
  }
  return out as Partial<LeaderboardRow>;
}
