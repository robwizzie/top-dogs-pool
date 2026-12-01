"use client";

import { useEffect, useRef, useState } from "react";
import type { Moment } from "@/lib/rack/rules/highlights";
import type { PlayerCard } from "@/lib/rack/hooks/usePlayerCards";
import { Avatar } from "./ui";
import { RackPatch, patchArtLabel } from "./RackPatch";

const INTRO_MS = 3000;

/**
 * Walk-up intros: when a match starts, each player gets the whole screen for
 * three seconds — photo, name, level, record and their best patch.
 */
export function WalkUpIntro({
  players,
  onDone,
}: {
  players: { id: string; name: string; skill: number; card: PlayerCard | undefined }[];
  onDone: () => void;
}) {
  const [step, setStep] = useState(0);
  const done = useRef(onDone);
  done.current = onDone;

  useEffect(() => {
    if (step >= players.length) {
      done.current();
      return;
    }
    const t = setTimeout(() => setStep((s) => s + 1), INTRO_MS);
    return () => clearTimeout(t);
  }, [step, players.length]);

  const p = players[step];
  if (!p) return null;
  const c = p.card;
  const games = c ? c.wins + c.losses : 0;

  return (
    <div
      key={p.id}
      className="rack-pop fixed inset-0 z-50 flex flex-col items-center justify-center gap-[3vmin] bg-[hsl(var(--rack-bg))] text-center"
      role="status"
    >
      <div className="rack-champion pointer-events-none absolute inset-0 opacity-70" aria-hidden />
      <p className="relative text-[2.6vmin] uppercase tracking-[0.5em] text-[hsl(var(--rack-accent))]">
        {step === 0 ? "Breaking" : "And facing them"}
      </p>
      <div className="relative">
        <Avatar name={p.name} url={c?.avatarUrl} size={260} ring />
      </div>
      <p className="relative font-[family-name:var(--rack-font-display)] text-[13vmin] leading-none tracking-wide">
        {p.name}
      </p>
      <div className="relative flex flex-wrap items-center justify-center gap-[4vmin] text-[3.4vmin]">
        {p.skill > 0 && <span>SL {p.skill}</span>}
        {games > 0 && (
          <span>
            {c!.wins}–{c!.losses}
          </span>
        )}
        {c && c.streak >= 3 && <span className="text-[hsl(var(--rack-secondary))]">🔥 {c.streak} straight</span>}
        {games === 0 && <span className="text-[hsl(var(--rack-fg-muted))]">First match on the books</span>}
      </div>
      {c?.bestPatch && (
        <div className="relative flex items-center gap-[2vmin]">
          <RackPatch kind={c.bestPatch} size={150} showLabel={false} delay={400} />
          <span className="text-[2.4vmin] uppercase tracking-[0.3em] text-[hsl(var(--rack-fg-muted))]">
            {patchArtLabel(c.bestPatch)}
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * The beat after a rack: a quick flash for a normal rack, the patch slammed
 * on screen for a break-and-run, 8 on the break or 9 on the snap.
 */
export function RackMomentOverlay({ moment, name }: { moment: Moment; name: string }) {
  if (moment.kind === "rack") {
    return (
      <div
        className="rack-pop pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-[hsl(var(--rack-bg))]/70 backdrop-blur-sm"
        role="status"
      >
        <p className="font-[family-name:var(--rack-font-display)] text-[16vmin] leading-none tracking-wide text-[hsl(var(--rack-accent))] drop-shadow-[0_0_40px_hsl(var(--rack-accent)/0.5)]">
          Rack — {name}
        </p>
      </div>
    );
  }
  return (
    <div
      className="rack-pop pointer-events-none fixed inset-0 z-40 flex flex-col items-center justify-center gap-[3vmin] bg-[hsl(var(--rack-bg))]/85 backdrop-blur"
      role="status"
    >
      <div className="rack-champion pointer-events-none absolute inset-0" aria-hidden />
      <RackPatch kind={moment.patch} size={360} showLabel={false} />
      <p className="relative font-[family-name:var(--rack-font-display)] text-[10vmin] leading-none tracking-wide">
        {patchArtLabel(moment.patch)}!
      </p>
      <p className="relative text-[4vmin] text-[hsl(var(--rack-accent))]">{name}</p>
    </div>
  );
}
