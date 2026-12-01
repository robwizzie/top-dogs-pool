"use client";

/**
 * The end-of-night results card, drawn in the browser.
 *
 * Rendered with Canvas rather than a server image route on purpose: the
 * Worker runs on the free plan's 10 ms CPU budget, which a server-side PNG
 * render blows through (see DEPLOY-CLOUDFLARE.md). The phone that taps
 * "Share" does the work instead, and hands the file to the native share
 * sheet — straight into the group chat.
 */
export type ResultsCard = {
  tournamentName: string;
  subtitle: string; // e.g. "8-ball · double elimination · 8 players"
  champion: string;
  runnerUp?: string | null;
  third?: string | null;
  tableName: string;
  /** Night highlights, one line each (biggest upset, longest match…). */
  highlights?: string[];
};

const W = 1080;
const BASE_H = 1350;

function cssFont(variable: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  const host = document.querySelector("[data-rack]") ?? document.documentElement;
  const family = getComputedStyle(host).getPropertyValue(variable).trim();
  return family ? `${family}, ${fallback}` : fallback;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

/** Shrink the font until `text` fits in `maxWidth`. */
function fitText(ctx: CanvasRenderingContext2D, text: string, family: string, start: number, maxWidth: number) {
  let size = start;
  ctx.font = `${size}px ${family}`;
  while (ctx.measureText(text).width > maxWidth && size > 24) {
    size -= 4;
    ctx.font = `${size}px ${family}`;
  }
  return size;
}

export async function renderResultsCard(card: ResultsCard): Promise<Blob> {
  // Make sure the display face is ready, or the canvas silently falls back.
  await document.fonts?.ready;
  const display = cssFont("--font-rack-display", "'Lilita One', system-ui, sans-serif");
  const body = cssFont("--font-rack-heading", "Poppins, system-ui, sans-serif");

  const lines = (card.highlights ?? []).slice(0, 3);
  // The card grows to fit the highlights rather than cramming them.
  const H = BASE_H + (lines.length ? 60 + lines.length * 70 : 0);
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;

  // Felt-dark background with a warm glow behind the patch.
  ctx.fillStyle = "#121a20";
  ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(W / 2, 440, 40, W / 2, 440, 600);
  glow.addColorStop(0, "rgba(240, 165, 43, 0.38)");
  glow.addColorStop(0.55, "rgba(232, 82, 74, 0.12)");
  glow.addColorStop(1, "rgba(18, 26, 32, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // Gold frame.
  ctx.strokeStyle = "rgba(240, 194, 74, 0.55)";
  ctx.lineWidth = 6;
  ctx.strokeRect(36, 36, W - 72, H - 72);

  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";

  // Header.
  ctx.fillStyle = "#f0a52b";
  ctx.font = `600 30px ${body}`;
  ctx.fillText(card.tableName.toUpperCase().split("").join(" "), W / 2, 120);
  ctx.fillStyle = "#f6f1e6";
  fitText(ctx, card.tournamentName, display, 76, W - 160);
  ctx.fillText(card.tournamentName, W / 2, 210);

  // Champion patch.
  try {
    const patch = await loadImage("/patches/champion.svg");
    const size = 380;
    ctx.drawImage(patch, (W - size) / 2, 255, size, size);
  } catch {
    // The card still works without it.
  }

  // Champion name.
  ctx.fillStyle = "#f0a52b";
  ctx.font = `600 30px ${body}`;
  ctx.fillText("C H A M P I O N", W / 2, 705);
  ctx.fillStyle = "#ffffff";
  fitText(ctx, card.champion, display, 140, W - 160);
  ctx.fillText(card.champion, W / 2, 835);

  // Podium.
  const podium: [string, string | null | undefined, string][] = [
    ["2nd", card.runnerUp, "#9aa7b1"],
    ["3rd", card.third, "#e07a62"],
  ];
  let y = 950;
  for (const [label, who, color] of podium) {
    if (!who) continue;
    ctx.fillStyle = color;
    ctx.font = `700 34px ${body}`;
    ctx.fillText(label.toUpperCase(), W / 2, y);
    ctx.fillStyle = "#f6f1e6";
    fitText(ctx, who, display, 60, W - 200);
    ctx.fillText(who, W / 2, y + 62);
    y += 118;
  }

  // Highlights.
  if (lines.length) {
    y += 20;
    ctx.strokeStyle = "rgba(240, 194, 74, 0.35)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(220, y - 40);
    ctx.lineTo(W - 220, y - 40);
    ctx.stroke();
    for (const line of lines) {
      const [title, ...rest] = line.split(": ");
      ctx.fillStyle = "#f0a52b";
      ctx.font = `700 26px ${body}`;
      ctx.fillText(title.toUpperCase(), W / 2, y);
      ctx.fillStyle = "#f6f1e6";
      fitText(ctx, rest.join(": "), body, 34, W - 200);
      ctx.fillText(rest.join(": "), W / 2, y + 40);
      y += 70;
    }
  }

  // Footer.
  ctx.fillStyle = "rgba(246, 241, 230, 0.6)";
  ctx.font = `500 28px ${body}`;
  ctx.fillText(card.subtitle, W / 2, H - 100);
  ctx.fillStyle = "#e8524a";
  ctx.font = `48px ${display}`;
  ctx.fillText("RackUp", W / 2, H - 52);

  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Couldn't draw the card."))), "image/png"),
  );
}

/** Native share sheet where it can take a file; download everywhere else. */
export async function shareResultsCard(card: ResultsCard): Promise<"shared" | "downloaded" | "cancelled"> {
  const blob = await renderResultsCard(card);
  const filename = `${card.tournamentName.replace(/[^a-z0-9]+/gi, "-").toLowerCase() || "results"}.png`;
  const file = new File([blob], filename, { type: "image/png" });

  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: card.tournamentName, text: `${card.champion} wins ${card.tournamentName}!` });
      return "shared";
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return "cancelled";
      // Fall through to a download if sharing itself failed.
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return "downloaded";
}
