"use client";

import { Crown, Pencil, Trophy } from "lucide-react";
import { useMemo } from "react";
import {
  BYE,
  bracketColumns,
  isEmptySlot,
  lossesByPlayer,
  type BracketSide,
  type ResolvedBracket,
  type ResolvedMatch,
} from "@/lib/rack/rules/bracket";
import { pathFor } from "@/lib/rack/rules/highlights";
import type { ProfileRow } from "@/lib/rack/types";
import { Avatar } from "../ui";

/**
 * The bracket, drawn like a March Madness board: rounds as columns, each
 * match centred between the two it's fed by, and the lines between them
 * drawn from the bracket's own slot references — so they're right for single
 * elimination, both halves of double elimination, and every bye pattern.
 */

const CELL_W = 196; // match card width
const GAP_W = 44; // room for connector lines between rounds
const SLOT_H = 92; // vertical space per first-round match

type Props = {
  resolved: ResolvedBracket;
  seedOf: Map<string, number>;
  profileOf: (id: string | null) => ProfileRow | null;
  nameOf: (id: string | null) => string | null;
  onTable: Set<string>;
  /** Matches that can be played now, for the "up next" badge. */
  readyIds: Set<string>;
  follow: string | null;
  onFollow: (id: string) => void;
  /** Host only: open the fix-a-result card for a decided match. */
  onFix?: (matchId: string) => void;
  /** Skill level for the tournament's game, shown as a small tag. */
  slOf?: (id: string) => number | null;
};

export function BracketTree(props: Props) {
  const { resolved } = props;
  const route = props.follow ? pathFor(resolved, props.follow).ids : null;
  const losses = useMemo(() => lossesByPlayer(resolved), [resolved]);
  const lives = resolved.bracket.type === "double" ? 2 : 1;
  const sides: BracketSide[] =
    resolved.bracket.type === "double" ? ["winners", "losers", "final"] : ["winners"];

  return (
    <div className="space-y-6">
      {sides.map((side) => (
        <BracketSideBoard
          key={side}
          side={side}
          {...props}
          route={route}
          losses={losses}
          lives={lives}
        />
      ))}
    </div>
  );
}

function BracketSideBoard({
  side,
  resolved,
  route,
  losses,
  lives,
  ...rest
}: Props & {
  side: BracketSide;
  route: Set<string> | null;
  losses: Map<string, number>;
  lives: number;
}) {
  const columns = useMemo(
    () =>
      bracketColumns(resolved, side)
        .map((col) => ({ ...col, matches: col.matches.filter((m) => !isEmptySlot(m)) }))
        .filter((col) => col.matches.length > 0),
    [resolved, side],
  );
  if (columns.length === 0) return null;

  // Each column spreads its matches over the same height, so a match sits
  // centred between the pair that feed it. Positions use the match's own
  // order within its round, so hidden bye-vs-bye slots keep the spacing.
  const fullCount = (round: number) =>
    resolved.bracket.matches.filter((m) => m.bracket === side && m.round === round).length;
  const base = Math.max(...columns.map((c) => fullCount(c.round)));
  const H = Math.max(1, base) * SLOT_H;
  const isSingleFinal = resolved.bracket.type === "single" && side === "winners";
  const W = columns.length * (CELL_W + GAP_W) + (isSingleFinal ? CELL_W : 0);

  const pos = new Map<string, { x: number; y: number }>();
  columns.forEach((col, c) => {
    const count = fullCount(col.round);
    for (const m of col.matches) {
      pos.set(m.id, {
        x: c * (CELL_W + GAP_W),
        y: ((m.order - 0.5) / count) * H,
      });
    }
  });

  // Lines: from a feeding match (this side, previous column) to the match it feeds.
  const lines: { d: string; on: boolean; done: boolean }[] = [];
  for (const col of columns) {
    for (const m of col.matches) {
      const to = pos.get(m.id)!;
      for (const slot of [m.a, m.b]) {
        if (slot.from !== "winner") continue;
        const from = pos.get(slot.match);
        if (!from) continue;
        const x1 = from.x + CELL_W;
        const x2 = to.x;
        const mid = x1 + (x2 - x1) / 2;
        const src = resolved.byId.get(slot.match);
        lines.push({
          d: `M ${x1} ${from.y} H ${mid} V ${to.y} H ${x2}`,
          on: Boolean(route && route.has(m.id) && route.has(slot.match)),
          done: Boolean(src?.winnerId && src.winnerId !== BYE),
        });
      }
    }
  }

  // Single elimination: the champion's spot after the final.
  const final = isSingleFinal ? columns[columns.length - 1]?.matches[0] : null;
  const championPos = final ? pos.get(final.id) : null;
  if (final && championPos) {
    lines.push({
      d: `M ${championPos.x + CELL_W} ${championPos.y} H ${championPos.x + CELL_W + GAP_W}`,
      on: false,
      done: Boolean(final.winnerId),
    });
  }

  const title =
    side === "winners"
      ? resolved.bracket.type === "double"
        ? "Winners bracket"
        : "Bracket"
      : side === "losers"
        ? "Losers bracket · one more loss and you're out"
        : "Finals";

  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold uppercase tracking-[0.2em] text-[hsl(var(--rack-accent))]">
        {title}
      </h3>
      <div className="-mx-4 overflow-x-auto px-4 pb-3 [scrollbar-width:thin] sm:mx-0 sm:px-0">
        {/* Round labels */}
        <div className="relative mb-2 h-4" style={{ width: W }}>
          {columns.map((col, c) => (
            <p
              key={col.round}
              className="absolute top-0 truncate text-[10px] font-semibold uppercase tracking-[0.18em] text-[hsl(var(--rack-fg-muted))]"
              style={{ left: c * (CELL_W + GAP_W), width: CELL_W }}
            >
              {col.label}
            </p>
          ))}
          {championPos && (
            <p
              className="absolute top-0 text-[10px] font-semibold uppercase tracking-[0.18em] text-[hsl(var(--rack-accent))]"
              style={{ left: championPos.x + CELL_W + GAP_W }}
            >
              Champion
            </p>
          )}
        </div>

        <div className="relative" style={{ width: W, height: H }}>
          <svg className="pointer-events-none absolute inset-0" width={W} height={H} aria-hidden>
            {lines.map((l, i) => (
              <path
                key={i}
                d={l.d}
                fill="none"
                strokeWidth={l.on ? 3 : 2}
                className={
                  l.on
                    ? "stroke-[hsl(var(--rack-primary))]"
                    : l.done
                      ? "stroke-[hsl(var(--rack-accent))]/70"
                      : "stroke-[hsl(var(--rack-border-strong))]"
                }
                strokeLinejoin="round"
              />
            ))}
          </svg>

          {columns.flatMap((col) =>
            col.matches.map((m) => {
              const p = pos.get(m.id)!;
              return (
                <div
                  key={m.id}
                  className="absolute"
                  style={{ left: p.x, top: p.y, width: CELL_W, transform: "translateY(-50%)" }}
                >
                  <MatchCard
                    match={m}
                    {...rest}
                    resolved={resolved}
                    losses={losses}
                    lives={lives}
                    dim={route !== null && !route.has(m.id)}
                    live={rest.onTable.has(m.id)}
                    ready={rest.readyIds.has(m.id)}
                  />
                </div>
              );
            }),
          )}

          {final && championPos && (
            <div
              className="absolute"
              style={{ left: championPos.x + CELL_W + GAP_W, top: championPos.y, transform: "translateY(-50%)" }}
            >
              <ChampionNode id={final.winnerId} nameOf={rest.nameOf} profileOf={rest.profileOf} />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function ChampionNode({
  id,
  nameOf,
  profileOf,
}: {
  id: string | null;
  nameOf: (id: string | null) => string | null;
  profileOf: (id: string | null) => ProfileRow | null;
}) {
  if (!id || id === BYE) {
    return (
      <div className="flex h-16 w-40 flex-col items-center justify-center rounded-xl border border-dashed border-[hsl(var(--rack-border-strong))] text-[hsl(var(--rack-fg-muted))]">
        <Trophy className="h-5 w-5" />
        <span className="text-xs">Who&apos;s it gonna be?</span>
      </div>
    );
  }
  return (
    <div key={id} className="rack-pop rack-champion flex w-44 items-center gap-2 rounded-xl border border-[hsl(var(--rack-gold))] px-3 py-2 shadow-[var(--rack-shadow-lg)]">
      <Avatar name={nameOf(id) ?? "?"} url={profileOf(id)?.avatar_url} size={36} ring />
      <span className="min-w-0">
        <span className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-[0.2em] text-[hsl(var(--rack-accent))]">
          <Crown className="h-3 w-3" /> Champion
        </span>
        <span className="block truncate font-[family-name:var(--rack-font-display)] text-lg">{nameOf(id)}</span>
      </span>
    </div>
  );
}

/** Hearts for the lives a player has left in this bracket. */
export function Lives({ lost, lives, size = "sm" }: { lost: number; lives: number; size?: "sm" | "md" }) {
  if (lives <= 1) return null;
  const left = Math.max(0, lives - lost);
  return (
    <span
      className={size === "md" ? "text-sm leading-none" : "text-[11px] leading-none"}
      aria-label={`${left} of ${lives} lives left`}
      title={`${left} of ${lives} lives left`}
    >
      {Array.from({ length: lives }, (_, i) => (
        <span key={i} className={i < left ? "text-[hsl(var(--rack-secondary))]" : "text-[hsl(var(--rack-fg-muted))]/40"}>
          {i < left ? "♥" : "♡"}
        </span>
      ))}
    </span>
  );
}

function MatchCard({
  match,
  resolved,
  seedOf,
  nameOf,
  profileOf,
  losses,
  lives,
  dim,
  live,
  ready,
  follow,
  onFollow,
  onFix,
  slOf,
}: Omit<Props, "onTable" | "readyIds"> & {
  match: ResolvedMatch;
  losses: Map<string, number>;
  lives: number;
  dim: boolean;
  live: boolean;
  ready: boolean;
}) {
  const decided = Boolean(match.winnerId) && !match.walkover;
  const row = (id: string | null) => {
    const real = id !== null && id !== BYE;
    // A bye isn't a win: the player just walks through, so no ✓ or gold.
    const won = real && match.winnerId === id && !match.walkover;
    const lost = real && decided && match.loserId === id;
    const followed = real && id === follow;
    const cls = [
      "flex h-8 w-full items-center gap-1.5 px-2 text-left text-[13px]",
      won && "rack-winner-row bg-[hsl(var(--rack-accent))]/15 font-semibold",
      lost && "text-[hsl(var(--rack-fg-muted))] line-through decoration-[hsl(var(--rack-fg-muted))]/50",
      !real && "italic text-[hsl(var(--rack-fg-muted))]",
      followed && "outline outline-2 -outline-offset-2 outline-[hsl(var(--rack-primary))]",
      real && "transition hover:bg-[hsl(var(--rack-fg)/0.06)]",
    ]
      .filter(Boolean)
      .join(" ");
    const content = (
      <>
        <span className="w-4 shrink-0 text-right text-[10px] tabular-nums text-[hsl(var(--rack-fg-muted))]">
          {real ? seedOf.get(id!) ?? "" : ""}
        </span>
        {real ? (
          <Avatar name={nameOf(id) ?? "?"} url={profileOf(id)?.avatar_url} size={18} />
        ) : (
          <span className="inline-block h-[18px] w-[18px]" />
        )}
        <span className="min-w-0 flex-1 truncate">{id === BYE ? "bye" : (nameOf(id) ?? "TBD")}</span>
        {real && slOf?.(id!) ? (
          <span className="shrink-0 rounded bg-[hsl(var(--rack-fg)/0.07)] px-1 text-[9px] font-semibold tabular-nums text-[hsl(var(--rack-fg-muted))]">
            SL{slOf(id!)}
          </span>
        ) : null}
        {real && <Lives lost={losses.get(id!) ?? 0} lives={lives} />}
        {won && <span className="text-[hsl(var(--rack-accent))]" aria-label="winner">✓</span>}
      </>
    );
    return real ? (
      <button type="button" className={cls} onClick={() => onFollow(id!)} aria-label={`Follow ${nameOf(id)}`}>
        {content}
      </button>
    ) : (
      <div className={cls}>{content}</div>
    );
  };

  return (
    <div className={["relative transition-opacity", dim ? "opacity-25" : match.walkover ? "opacity-55" : ""].join(" ")}>
      {/* The badge sits on the card's top edge, like a tab, clear of names and hearts. */}
      {(live || ready) && (
        <span
          className={[
            "absolute -top-2 right-2 z-10 rounded-full px-1.5 py-px text-[9px] font-bold uppercase tracking-wider shadow",
            live
              ? "bg-[hsl(var(--rack-secondary))] text-[hsl(var(--rack-secondary-fg))]"
              : "bg-[hsl(var(--rack-primary))] text-[hsl(var(--rack-primary-fg))]",
          ].join(" ")}
        >
          {live ? "● Live" : "Up next"}
        </span>
      )}
      <div
        // Re-keyed on the result so a new winner animates in.
        key={`${match.aId}|${match.bId}|${match.winnerId}`}
        className={[
          "rack-pop overflow-hidden rounded-lg border bg-[hsl(var(--rack-surface))] shadow-[var(--rack-shadow-sm)]",
          live
            ? "rack-live border-[hsl(var(--rack-accent))]"
            : ready
              ? "border-[hsl(var(--rack-primary))]/70"
              : "border-[hsl(var(--rack-border))]",
        ].join(" ")}
      >
        <div className="divide-y divide-[hsl(var(--rack-border))]">
          {row(match.aId)}
          {row(match.bId)}
        </div>
        {onFix && decided && (
          <button
            type="button"
            onClick={() => onFix(match.id)}
            aria-label={`Fix ${match.label} result`}
            className="flex h-5 w-full items-center justify-end gap-1 border-t border-[hsl(var(--rack-border))] px-2 text-[10px] text-[hsl(var(--rack-fg-muted))] hover:bg-[hsl(var(--rack-fg)/0.06)] hover:text-[hsl(var(--rack-fg))]"
          >
            <Pencil className="h-2.5 w-2.5" /> fix result
          </button>
        )}
        {resolved.bracket.type === "double" && match.id === "GF" && !decided && (
          <p className="border-t border-[hsl(var(--rack-border))] px-2 py-1 text-[10px] text-[hsl(var(--rack-fg-muted))]">
            Losers-bracket player must win twice
          </p>
        )}
      </div>
    </div>
  );
}

/** Everyone's lives at a glance: who's safe, who's on their last, who's out. */
export function LivesStrip({
  ids,
  resolved,
  nameOf,
  profileOf,
  follow,
  onFollow,
  recordOf,
}: {
  ids: string[];
  resolved: ResolvedBracket;
  /** This tournament's W–L per player. */
  recordOf?: (id: string) => { wins: number; losses: number } | undefined;
  nameOf: (id: string | null) => string | null;
  profileOf: (id: string | null) => ProfileRow | null;
  follow: string | null;
  onFollow: (id: string) => void;
}) {
  const losses = lossesByPlayer(resolved);
  const lives = resolved.bracket.type === "double" ? 2 : 1;
  const sorted = [...ids].sort((a, b) => (losses.get(a) ?? 0) - (losses.get(b) ?? 0));
  return (
    <div>
      <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.2em] text-[hsl(var(--rack-fg-muted))]">
        {lives > 1 ? "Lives · tap anyone to follow their path" : "Players · tap anyone to follow their path"}
      </p>
      <div className="flex flex-wrap gap-1.5">
        {sorted.map((id) => {
          const lost = losses.get(id) ?? 0;
          const out = lost >= lives && resolved.champion !== id;
          const champ = resolved.champion === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onFollow(id)}
              className={[
                "flex items-center gap-1.5 rounded-full border py-1 pl-1 pr-2.5 text-sm transition",
                follow === id
                  ? "border-[hsl(var(--rack-primary))] bg-[hsl(var(--rack-primary))]/15"
                  : "border-[hsl(var(--rack-border))] hover:border-[hsl(var(--rack-border-strong))]",
                out && "opacity-45",
              ].join(" ")}
            >
              <Avatar name={nameOf(id) ?? "?"} url={profileOf(id)?.avatar_url} size={22} />
              <span className={out ? "line-through" : ""}>{nameOf(id)}</span>
              {recordOf?.(id) && (
                <span className="text-[11px] tabular-nums text-[hsl(var(--rack-fg-muted))]">
                  {recordOf(id)!.wins}–{recordOf(id)!.losses}
                </span>
              )}
              {champ ? (
                <Crown className="h-3.5 w-3.5 text-[hsl(var(--rack-gold))]" />
              ) : out ? (
                <span className="text-[10px] uppercase tracking-wider text-[hsl(var(--rack-fg-muted))]">out</span>
              ) : (
                <Lives lost={lost} lives={lives} size="md" />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
