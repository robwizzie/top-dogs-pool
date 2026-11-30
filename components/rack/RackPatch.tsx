"use client";

import Image from "next/image";
import { cn } from "@/lib/utils";
import type { PatchKind } from "@/lib/rack/rules/match";

/**
 * Patches earned at the table, drawn with the same embroidered artwork the
 * main site's Patch Watch uses, so a sweep at a house party looks like the
 * sweep on the league leaderboard. "9 on the Snap" and "Champion" have no
 * league equivalent and get their own patches in the same style.
 */
export type RackPatchKind = PatchKind | "champion";

const ART: Record<RackPatchKind, { src: string; label: string }> = {
  sweep: { src: "/patches/sweep.png", label: "Sweep" },
  "mini-sweep": { src: "/patches/mini-sweep.png", label: "Mini Sweep" },
  "break-and-run": { src: "/patches/break-and-run.png", label: "Break & Run" },
  "8-on-break": { src: "/patches/8-on-break.png", label: "8 on the Break" },
  "9-on-snap": { src: "/patches/9-on-snap.svg", label: "9 on the Snap" },
  champion: { src: "/patches/champion.svg", label: "Champion" },
};

export function patchArtLabel(kind: RackPatchKind): string {
  return ART[kind].label;
}

export function RackPatch({
  kind,
  count = 1,
  size = 96,
  who,
  delay = 0,
  showLabel = true,
  className,
}: {
  kind: RackPatchKind;
  count?: number;
  /** Rendered width/height in CSS pixels. */
  size?: number;
  /** Whose patch it is, shown under the label. */
  who?: string;
  /** Entrance delay in ms, for staggering several patches. */
  delay?: number;
  /** Hide the caption when the surrounding layout already names the patch. */
  showLabel?: boolean;
  className?: string;
}) {
  const art = ART[kind];
  return (
    <figure
      className={cn("rack-patch-in flex flex-col items-center gap-1 text-center", className)}
      style={{ animationDelay: `${delay}ms` }}
    >
      <span className="relative inline-block" style={{ width: size, height: size }}>
        <Image
          src={art.src}
          alt=""
          width={size}
          height={size}
          className="h-full w-full object-contain drop-shadow-[0_6px_10px_rgba(0,0,0,0.35)]"
        />
        {count > 1 && (
          <span className="absolute -right-1 -top-1 rounded-full bg-[hsl(var(--rack-secondary))] px-1.5 py-0.5 font-[family-name:var(--rack-font-display)] text-sm text-[hsl(var(--rack-secondary-fg))] shadow">
            ×{count}
          </span>
        )}
      </span>
      <figcaption className={showLabel ? "leading-tight" : "sr-only"}>
        <span className="block font-[family-name:var(--rack-font-heading)] text-xs font-bold uppercase tracking-wider">
          {art.label}
        </span>
        {who && <span className="block text-xs text-[hsl(var(--rack-fg-muted))]">{who}</span>}
      </figcaption>
    </figure>
  );
}
