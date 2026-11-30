"use client";

/**
 * Confetti for the moments that deserve it: a match won, a patch earned, a
 * champion crowned. Loaded lazily so it costs nothing until something is
 * worth celebrating, and skipped entirely for anyone who asked for less
 * motion.
 */
type Level = "match" | "patch" | "champion";

const COLORS = ["#e8524a", "#f0a52b", "#2a74b8", "#2e8b57", "#f4ecd8"];

export async function celebrate(level: Level = "match"): Promise<void> {
  if (typeof window === "undefined") return;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  let confetti: typeof import("canvas-confetti");
  try {
    confetti = (await import("canvas-confetti")).default;
  } catch {
    return;
  }

  if (level === "patch") {
    void confetti({ particleCount: 60, spread: 70, startVelocity: 35, origin: { y: 0.65 }, colors: COLORS });
    return;
  }

  if (level === "match") {
    void confetti({ particleCount: 110, spread: 90, origin: { y: 0.6 }, colors: COLORS });
    return;
  }

  // Champion: a few seconds of crossfire from both sides.
  const end = Date.now() + 3200;
  const frame = () => {
    void confetti({ particleCount: 6, angle: 60, spread: 60, origin: { x: 0, y: 0.7 }, colors: COLORS });
    void confetti({ particleCount: 6, angle: 120, spread: 60, origin: { x: 1, y: 0.7 }, colors: COLORS });
    if (Date.now() < end) requestAnimationFrame(frame);
  };
  frame();
  void confetti({ particleCount: 180, spread: 120, startVelocity: 45, origin: { y: 0.5 }, colors: COLORS, scalar: 1.2 });
}
