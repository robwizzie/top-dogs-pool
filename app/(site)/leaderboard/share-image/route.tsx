/* eslint-disable @next/next/no-img-element -- Satori renders this route to a
   PNG on the server; next/image has no meaning inside an ImageResponse. */
import { ImageResponse } from "next/og";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ReactNode } from "react";
import {
  getCurrentSession,
  getLeaderboard,
  getPatchInstances,
  getSessions,
} from "@/lib/apa";
import { rankWithTies } from "@/lib/apa/rank";
import { parseTournamentMode } from "@/components/leaderboard/TournamentToggle";
import {
  attachCurrentRanks,
  attachWeekPatches,
  getWeekRecap,
} from "@/lib/apa/week";
import {
  parseSessionScope,
  resolveScope,
  scopeLabel,
} from "@/lib/session-scope";

/**
 * The weekly share card.
 *
 * Built around one question: what would make someone actually post this in
 * the group chat on a Tuesday night? The news is *this week* — the result,
 * what the team put on the board, who earned a patch — and then the whole
 * board, so everyone can find themselves.
 *
 *  · **It looks like the site.** Bebas Neue display type over Inter, the felt
 *    lamp-light, brass rules, and the #1 podium card's holo foil — rainbow
 *    sheen, foil etching, inset brass frame, rainbow avatar ring and crown.
 *  · **A share-safe canvas.** Height follows the content but aims for the
 *    1:1 … 4:5 band chat apps preview without cropping.
 *  · **Everyone on the board.** Every player in the scope is listed — nobody
 *    is folded into "+N more". A long roster goes to two columns, then the
 *    patch art and podium tighten, then the rows; only if the roster still
 *    won't fit does the canvas grow past 4:5.
 *  · **It's quick.** Only the assets the card draws are read, from small
 *    share-sized copies (public/patches/share, public/fonts/share), memoized
 *    per isolate, and the PNG is cacheable at the edge.
 */

export const runtime = "nodejs";
export const revalidate = 3600;

const WIDTH = 1080;
/** Square, the tightest crop-safe shape. */
const HEIGHT_MIN = 1080;
/** 4:5 — the tallest portrait a feed or chat preview shows whole. */
const HEIGHT_MAX = 1350;

const PAD = 56;
const FOOTER_H = 92;
const ROW_GAP = 8;
/** Comfortable row height for a single-column list. */
const ROW_H_ONE_COL = 68;
/** Comfortable row height when the list splits into two columns. */
const ROW_H_TWO_COL = 62;
/** Smallest row that still reads in a chat preview. */
const ROW_H_MIN = 52;
/** Above this many non-podium players the list splits into two columns. */
const TWO_COL_THRESHOLD = 4;
const COL_GAP = 14;
/** Smallest the hero patch art may shrink to make room for the roster. */
const PATCH_ART_MIN = 100;
/**
 * Leeway in the fit model. Being light is the expensive direction — it clips
 * a row — so the model rounds up and buys a little back here.
 */
const SAFETY = 20;

/** Inter's line box in Satori (ascent + descent + gap ≈ 1.21em, rounded up). */
function line(fontSize: number): number {
  return Math.ceil(fontSize * 1.25);
}
/** Bebas Neue's line box (ascent 0.9 + descent 0.3). */
function lineD(fontSize: number): number {
  return Math.ceil(fontSize * 1.2);
}

const DISPLAY = "Bebas Neue";
const BODY = "Inter";

const INK = "#070707";
const CREAM = "#ece1c4";
const CREAM_DIM = "#b9ad8d";
const BRASS = "#c9a24a";
const BRASS_BRIGHT = "#e0be6b";
const FELT_BRIGHT = "#2e8b57";
const POP_BRIGHT = "#e85248";

/** The site's holo foil (`.pm-holo`), flattened for a still image. */
const HOLO =
  "linear-gradient(115deg, rgba(255,214,120,0) 8%, rgba(255,214,120,0.26) 24%, rgba(120,255,200,0.24) 38%, rgba(140,170,255,0.28) 52%, rgba(255,140,200,0.24) 66%, rgba(255,214,120,0.18) 78%, rgba(255,214,120,0) 92%)";
/** A soft white glare, where the lamp catches the foil. */
const GLARE =
  "radial-gradient(circle at 78% 14%, rgba(255,255,255,0.20), rgba(255,255,255,0) 38%)";
const RAINBOW =
  "linear-gradient(135deg, #ffd678, #f59ac8, #8caaff, #78ffc8, #ffd678)";

const PLACE: Record<
  1 | 2 | 3,
  { tone: string; ring: string; tint: string; border: string }
> = {
  1: {
    tone: BRASS_BRIGHT,
    ring: RAINBOW,
    tint: "radial-gradient(90% 70% at 50% 0%, rgba(224,190,107,0.30), rgba(224,190,107,0) 65%)",
    border: "rgba(224,190,107,0.55)",
  },
  2: {
    tone: "#dcdce6",
    ring: "linear-gradient(135deg, #f2f2f8, #9a9aa8)",
    tint: "radial-gradient(90% 70% at 50% 0%, rgba(214,214,224,0.14), rgba(214,214,224,0) 65%)",
    border: "rgba(200,200,212,0.30)",
  },
  3: {
    tone: "#d9974f",
    ring: "linear-gradient(135deg, #f0b878, #8a5626)",
    tint: "radial-gradient(90% 70% at 50% 0%, rgba(217,151,79,0.16), rgba(217,151,79,0) 65%)",
    border: "rgba(194,130,63,0.32)",
  },
};

const PATCH_FILES: Record<
  string,
  { rel: string; mime: string; label: string }
> = {
  sweep: { rel: "patches/share/sweep.png", mime: "image/png", label: "Sweep" },
  "mini-sweep": {
    rel: "patches/share/mini-sweep.png",
    mime: "image/png",
    label: "Mini-sweep",
  },
  "break-and-run": {
    rel: "patches/share/break-and-run.png",
    mime: "image/png",
    label: "Break & run",
  },
  "8-on-break": {
    rel: "patches/share/8-on-break.png",
    mime: "image/png",
    label: "8 on the break",
  },
  "level-up": {
    rel: "patches/share/level-up.png",
    mime: "image/png",
    label: "Level up",
  },
  "first-win": {
    rel: "patches/share/first-win.png",
    mime: "image/png",
    label: "First win",
  },
  mvp: { rel: "patches/mvp.svg", mime: "image/svg+xml", label: "MVP" },
};

const POOL_BALL_COLORS = [
  "#c9a24a",
  "#f4c453",
  "#1e5fad",
  "#c8362f",
  "#6b3aa0",
  "#d97a2b",
  "#1f6e3d",
  "#7a2418",
];

/* ---- assets -------------------------------------------------------------
 * Per-isolate memo. These files only change on deploy, so re-reading and
 * re-encoding them on every render was pure waste. */
const bytesCache = new Map<string, Promise<Uint8Array | null>>();

function readPublicCached(relPath: string): Promise<Uint8Array | null> {
  let hit = bytesCache.get(relPath);
  if (!hit) {
    hit = readPublicFile(relPath);
    bytesCache.set(relPath, hit);
  }
  return hit;
}

async function readPublicAsDataUrl(
  relPath: string,
  mime: string,
): Promise<string | null> {
  const bytes = await readPublicCached(relPath);
  return bytes
    ? `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`
    : null;
}

/**
 * Read a file from public/. On Node hosts (Vercel, Docker, `next dev`) that's
 * the filesystem. Cloudflare Workers have no copy of public/ on disk — it is
 * uploaded as static assets — so there we go through the Workers `ASSETS`
 * binding, reached via the request context OpenNext installs on globalThis
 * (read directly so this file doesn't depend on the Cloudflare adapter).
 */
async function readPublicFile(relPath: string): Promise<Uint8Array | null> {
  try {
    return await readFile(join(process.cwd(), "public", relPath));
  } catch {
    // fall through to the Workers asset binding
  }
  try {
    const ctx = (globalThis as Record<symbol, unknown>)[
      Symbol.for("__cloudflare-context__")
    ] as
      | { env?: { ASSETS?: { fetch(url: string): Promise<Response> } } }
      | undefined;
    const assets = ctx?.env?.ASSETS;
    if (!assets) return null;
    const res = await assets.fetch(`https://assets.local/${relPath}`);
    if (!res.ok) return null;
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    return null;
  }
}

type FontSpec = {
  name: string;
  data: ArrayBuffer;
  weight: 400 | 600;
  style: "normal";
};

/**
 * Latin-subset woff files (~11–31KB each), vendored under public/fonts/share.
 * Memoized as one array: Satori caches its parsed fonts by the identity of
 * this array, so handing it the same one each time skips re-parsing.
 */
let fontsPromise: Promise<FontSpec[]> | null = null;
function loadFonts(): Promise<FontSpec[]> {
  fontsPromise ??= readFonts().then((fonts) => {
    // Don't pin a failed read for the life of the isolate.
    if (fonts.length < 3) fontsPromise = null;
    return fonts;
  });
  return fontsPromise;
}

async function readFonts(): Promise<FontSpec[]> {
  const specs = [
    { rel: "fonts/share/bebas-neue-latin-400.woff", name: DISPLAY, weight: 400 },
    { rel: "fonts/share/inter-latin-400.woff", name: BODY, weight: 400 },
    { rel: "fonts/share/inter-latin-600.woff", name: BODY, weight: 600 },
  ] as const;
  const loaded = await Promise.all(
    specs.map(async (s) => {
      const bytes = await readPublicCached(s.rel);
      if (!bytes) return null;
      const data = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer;
      const font: FontSpec = {
        name: s.name,
        data,
        weight: s.weight,
        style: "normal",
      };
      return font;
    }),
  );
  return loaded.filter((f): f is FontSpec => f !== null);
}

function fmtPoints(n: number): string {
  return n % 1 === 0 ? String(n) : n.toFixed(1);
}

function fmtDate(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/* ---- small drawn pieces ------------------------------------------------- */

function Crown({ size }: { size: number }) {
  return (
    <svg
      width={size}
      height={Math.round(size * 0.72)}
      viewBox="0 0 50 36"
      style={{ display: "flex" }}
    >
      <defs>
        <linearGradient id="crown" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fff1c2" />
          <stop offset="0.5" stopColor={BRASS_BRIGHT} />
          <stop offset="1" stopColor="#a8822f" />
        </linearGradient>
      </defs>
      <path
        d="M3 9 L14 20 L25 3 L36 20 L47 9 L43 31 L7 31 Z"
        fill="url(#crown)"
        stroke="#5c4413"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <circle cx="25" cy="3.5" r="3" fill="#fff1c2" />
      <circle cx="3.5" cy="9" r="2.6" fill="#fff1c2" />
      <circle cx="46.5" cy="9" r="2.6" fill="#fff1c2" />
    </svg>
  );
}

/** Week-over-week movement: ▲2 / ▼1 / –, drawn (the subset font has no ▲). */
function Movement({
  delta,
  size,
  bare = false,
}: {
  delta: number | undefined;
  size: number;
  /** Arrow only, for the legend. */
  bare?: boolean;
}) {
  if (delta === undefined) return null;
  if (delta === 0) {
    return (
      <div
        style={{
          display: "flex",
          width: Math.round(size * 0.9),
          height: 2,
          background: "rgba(185,173,141,0.45)",
        }}
      />
    );
  }
  const up = delta > 0;
  const color = up ? FELT_BRIGHT : POP_BRIGHT;
  const tri = Math.round(size * 0.62);
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 4,
        color,
        fontFamily: BODY,
        fontWeight: 600,
        fontSize: size,
      }}
    >
      <svg width={tri} height={tri} viewBox="0 0 10 10" style={{ display: "flex" }}>
        <path d={up ? "M5 1 L9.5 9 L0.5 9 Z" : "M5 9 L9.5 1 L0.5 1 Z"} fill={color} />
      </svg>
      {bare ? null : Math.abs(delta)}
    </div>
  );
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const session = url.searchParams.get("session") ?? undefined;
  const tournamentMode = parseTournamentMode(
    url.searchParams.get("tourneys") ?? undefined,
  );

  const [sessions, currentSession] = await Promise.all([
    getSessions(),
    getCurrentSession(),
  ]);
  const allIds = sessions.map((s) => s.id);
  const scope = parseSessionScope(session, allIds);
  const selectedIds = resolveScope(scope, allIds, currentSession?.id);
  const label = scopeLabel(selectedIds, sessions);
  const leaderScope = scope.kind === "all" ? "all" : selectedIds;

  // "This week" only means something for a single session; across a
  // multi-select or All Time there is no shared match night to recap.
  const recapSessionId =
    scope.kind !== "all" && selectedIds.size === 1
      ? [...selectedIds][0]
      : undefined;

  const [allRows, patchInstances, recap] = await Promise.all([
    getLeaderboard(leaderScope, { tournaments: tournamentMode }),
    getPatchInstances(leaderScope, { tournaments: tournamentMode }),
    recapSessionId === undefined
      ? Promise.resolve(null)
      : getWeekRecap(recapSessionId),
  ]);

  if (recap) {
    attachWeekPatches(
      recap,
      patchInstances,
      (pid) => allRows.find((r) => r.playerId === pid)?.playerName ?? null,
    );
    attachCurrentRanks(recap, allRows);
  }
  const weekPatches = recap?.patches ?? [];
  const rankDeltas = recap?.rankDeltas ?? new Map<string, number>();

  const ranked = rankWithTies(allRows, (r) => r.points);
  const podium = ranked.slice(0, 3);
  // Everyone below the podium, zero-pointers included — the card is the
  // whole board, not a highlight reel.
  const rest = ranked.slice(3);
  const heroPatches = weekPatches.slice(0, 4);

  /* ---- assets ------------------------------------------------------
   * Only what this card draws, all fetched in parallel. */
  const heroKinds = [...new Set(heroPatches.map((p) => p.kind))];
  const [fonts, logo, patchEntries, avatarEntries] = await Promise.all([
    loadFonts(),
    readPublicAsDataUrl("patches/share/logo.png", "image/png"),
    Promise.all(
      heroKinds.map(async (k) => {
        const f = PATCH_FILES[k];
        return [k, f ? await readPublicAsDataUrl(f.rel, f.mime) : null] as const;
      }),
    ),
    Promise.all(
      ranked.map(async ({ row }) => {
        if (!row.profileImage) return [row.playerId, null] as const;
        const data = await readPublicAsDataUrl(
          row.profileImage.replace(/^\//, ""),
          row.profileImage.toLowerCase().endsWith(".png")
            ? "image/png"
            : "image/jpeg",
        );
        return [row.playerId, data] as const;
      }),
    ),
  ]);
  const patchAssets: Record<string, string | null> =
    Object.fromEntries(patchEntries);
  const profileImages = new Map<string, string>();
  for (const [id, data] of avatarEntries) if (data) profileImages.set(id, data);
  const hasFonts = fonts.length === 3;
  const display = hasFonts ? DISPLAY : "sans-serif";
  const body = hasFonts ? BODY : "sans-serif";

  const totalPoints = allRows.reduce((s, r) => s + r.points, 0);
  const totalPatches = allRows.reduce(
    (s, r) =>
      s +
      r.sweeps +
      r.miniSweeps +
      r.breakAndRuns +
      r.eightOnBreaks +
      r.levelUps +
      r.firstWin +
      r.mvp,
    0,
  );

  /**
   * Three numbers, and which three depends on whether there's a week to
   * report. Without one, "patches won: 0" would be a lie of framing (it means
   * "none this week", but there is no this week) and the season total would
   * simply repeat the first card.
   */
  const stats = recap
    ? [
        { v: fmtPoints(recap.teamPoints), l: "Points this week", c: BRASS_BRIGHT },
        { v: String(weekPatches.length), l: "Patches this week", c: CREAM },
        { v: fmtPoints(totalPoints), l: "Season total", c: CREAM },
      ]
    : [
        { v: fmtPoints(totalPoints), l: "Patch points", c: BRASS_BRIGHT },
        { v: String(totalPatches), l: "Patches earned", c: CREAM },
        {
          v: String(allRows.filter((r) => r.points > 0).length),
          l: "On the board",
          c: CREAM,
        },
      ];
  const hasScore = recap?.teamScore != null && recap?.opponentScore != null;
  const won = hasScore && recap!.teamScore! > recap!.opponentScore!;
  const lost = hasScore && recap!.teamScore! < recap!.opponentScore!;

  /* ---- fitting ------------------------------------------------------
   * Satori can't measure, so the canvas is sized from a model of the blocks
   * below, built from the same constants they render with. */
  const LOGO = 112;
  const headerH =
    36 +
    Math.max(
      LOGO,
      line(19) + 6 + lineD(108) + (recap ? 10 + 12 + lineD(30) : 0),
    );
  const statsH = 26 + 2 + 14 + lineD(64) + line(17) + 14;

  const fixedFor = (art: number, compact: boolean) => {
    const patchBandH =
      heroPatches.length > 0
        ? 26 + line(18) + 12 + art + 8 + lineD(32) + line(16)
        : 0;
    // Tallest podium card (always #1): padding, crown, badge, avatar + ring,
    // name, the points figure, and the W-L line.
    const podiumH = compact
      ? 16 + 22 + 4 + (8 + lineD(20)) + 8 + (80 + 10) + 6 + lineD(32) + lineD(68) + line(18) + 18 + 2
      : 20 + 30 + 4 + (8 + lineD(22)) + 10 + (108 + 12) + 8 + lineD(38) + lineD(88) + line(19) + 22 + 2;
    return (
      6 + // rule
      headerH +
      statsH +
      patchBandH +
      26 +
      podiumH +
      FOOTER_H +
      SAFETY
    );
  };

  // Fit everyone. In order: split the list into two columns once it's long,
  // shrink the patch art, compact the podium, tighten the rows — and only if
  // the roster still won't fit inside 4:5 does the canvas grow. Taller beats
  // hiding a teammate.
  const cols = rest.length > TWO_COL_THRESHOLD ? 2 : 1;
  const rowsPerCol = Math.ceil(rest.length / cols);
  const comfyRow = cols === 1 ? ROW_H_ONE_COL : ROW_H_TWO_COL;
  const listFor = (h: number) =>
    rowsPerCol > 0 ? 20 + rowsPerCol * h + (rowsPerCol - 1) * ROW_GAP : 0;

  const baseArt =
    heroPatches.length >= 4 ? 132 : heroPatches.length === 3 ? 148 : 160;
  let patchArt = baseArt;
  let compact = false;
  let over = fixedFor(patchArt, false) + listFor(comfyRow) - HEIGHT_MAX;
  if (over > 0 && heroPatches.length > 0) {
    patchArt = Math.max(PATCH_ART_MIN, baseArt - over);
    over = fixedFor(patchArt, false) + listFor(comfyRow) - HEIGHT_MAX;
  }
  if (over > 0) {
    compact = true;
    over = fixedFor(patchArt, true) + listFor(comfyRow) - HEIGHT_MAX;
  }
  const fixedH = fixedFor(patchArt, compact);
  const rowH =
    rowsPerCol === 0
      ? 0
      : over > 0
        ? Math.max(
            ROW_H_MIN,
            Math.floor(
              (HEIGHT_MAX - fixedH - 20 - (rowsPerCol - 1) * ROW_GAP) /
                rowsPerCol,
            ),
          )
        : comfyRow;
  const HEIGHT = Math.max(HEIGHT_MIN, Math.round(fixedH + listFor(rowH)));

  // Row type scales with the row so a tight two-column list still lines up.
  const rs = rowH / ROW_H_ONE_COL;
  const rowAvatar = Math.round(Math.min(46, rowH - 16));
  /**
   * Shrink a long name to its slot rather than clip it: an ellipsis needs
   * `overflow: hidden`, and every clip path is a real cost in the rasteriser.
   * Bebas Neue averages ~0.45em per uppercase glyph (plus 1px tracking).
   */
  const nameSlot =
    (cols === 1 ? WIDTH - PAD * 2 : (WIDTH - PAD * 2 - COL_GAP) / 2) -
    32 - // row padding
    Math.round(46 * Math.max(rs, 0.85)) - // rank
    rowAvatar -
    14 * 3 - // gaps
    Math.round(100 * rs); // points + unit
  const fitName = (name: string, base: number) =>
    Math.max(
      16,
      Math.min(base, Math.floor(nameSlot / Math.max(1, name.length * 0.47))),
    );
  const restColumns: (typeof rest)[] = [];
  for (let c = 0; c < cols; c++) {
    restColumns.push(rest.slice(c * rowsPerCol, (c + 1) * rowsPerCol));
  }

  /* ---- pieces ------------------------------------------------------ */
  const avatar = (
    playerId: string,
    seed: number,
    size: number,
    ring?: { bg: string; width: number },
  ): ReactNode => {
    const src = profileImages.get(playerId);
    const face = src ? (
      <img
        src={src}
        alt=""
        width={size}
        height={size}
        style={{
          width: size,
          height: size,
          borderRadius: size,
          objectFit: "cover",
          objectPosition: "top",
        }}
      />
    ) : (
      // No photo: a pool ball, drawn the way one looks — coloured body, a
      // highlight, and a white number patch.
      <div
        style={{
          display: "flex",
          width: size,
          height: size,
          borderRadius: size,
          backgroundColor: POOL_BALL_COLORS[seed % POOL_BALL_COLORS.length],
          backgroundImage:
            "radial-gradient(circle at 32% 28%, rgba(255,255,255,0.45), rgba(255,255,255,0) 42%), radial-gradient(circle at 50% 50%, rgba(0,0,0,0) 60%, rgba(0,0,0,0.35) 100%)",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <div
          style={{
            display: "flex",
            width: Math.round(size * 0.56),
            height: Math.round(size * 0.56),
            borderRadius: size,
            background: "#f6f1e4",
            alignItems: "center",
            justifyContent: "center",
            color: "#101010",
            fontFamily: body,
            fontWeight: 600,
            fontSize: Math.round(size * 0.34),
          }}
        >
          {seed}
        </div>
      </div>
    );
    if (!ring) return face;
    return (
      <div
        style={{
          display: "flex",
          padding: ring.width,
          borderRadius: size + ring.width * 2,
          backgroundImage: ring.bg,
        }}
      >
        <div
          style={{
            display: "flex",
            padding: 3,
            borderRadius: size + 6,
            background: INK,
          }}
        >
          {face}
        </div>
      </div>
    );
  };

  const eyebrow = (text: string) => (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 14,
        fontFamily: body,
        fontWeight: 600,
        fontSize: 18,
        letterSpacing: 5,
        color: BRASS,
        textTransform: "uppercase",
      }}
    >
      {text}
      <div
        style={{
          display: "flex",
          flex: 1,
          height: 1,
          backgroundImage: `linear-gradient(90deg, rgba(201,162,74,0.45), rgba(201,162,74,0))`,
        }}
      />
    </div>
  );

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          position: "relative",
          backgroundColor: INK,
          backgroundImage: [
            // the lamp over the table
            "radial-gradient(ellipse 75% 38% at 50% 0%, rgba(46,139,87,0.38), rgba(46,139,87,0) 100%)",
            // a warm brass bounce behind the podium
            "radial-gradient(ellipse 42% 26% at 50% 60%, rgba(224,190,107,0.16), rgba(224,190,107,0) 100%)",
            `linear-gradient(170deg, #0c2219 0%, ${INK} 48%, #0f120e 100%)`,
          ].join(", "),
          color: CREAM,
          fontFamily: body,
        }}
      >
        {/* brass rule with a foil glint in it */}
        <div
          style={{
            display: "flex",
            height: 6,
            backgroundImage: `linear-gradient(90deg, ${BRASS} 0%, ${BRASS_BRIGHT} 30%, #ffd678 44%, #f59ac8 50%, #8caaff 56%, ${BRASS_BRIGHT} 70%, ${BRASS} 100%)`,
          }}
        />

        {/* ---- header ------------------------------------------------ */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 26,
            padding: `36px ${PAD}px 0 ${PAD}px`,
          }}
        >
          {logo && (
            <img
              src={logo}
              alt=""
              width={LOGO}
              height={LOGO}
              style={{ width: LOGO, height: LOGO }}
            />
          )}
          <div style={{ display: "flex", flexDirection: "column", flex: 1 }}>
            <div
              style={{
                display: "flex",
                fontWeight: 600,
                fontSize: 19,
                letterSpacing: 7,
                color: BRASS,
              }}
            >
              TOP DAWGS · PATCH WATCH
            </div>
            <div
              style={{
                display: "flex",
                alignItems: "baseline",
                gap: 18,
                marginTop: 6,
              }}
            >
              <div
                style={{
                  display: "flex",
                  fontFamily: display,
                  fontSize: 108,
                  lineHeight: 1.2,
                  letterSpacing: 2,
                  color: CREAM,
                }}
              >
                {recap ? `Week ${recap.week}` : label}
              </div>
              {recap && (
                <div
                  style={{
                    display: "flex",
                    fontFamily: display,
                    fontSize: 44,
                    letterSpacing: 2,
                    color: CREAM_DIM,
                  }}
                >
                  {label}
                </div>
              )}
            </div>

            {/* the match result — the actual news */}
            {recap && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 16,
                  marginTop: 10,
                }}
              >
                {hasScore && (
                  <div
                    style={{
                      display: "flex",
                      padding: "6px 18px",
                      borderRadius: 999,
                      fontFamily: display,
                      fontSize: 30,
                      letterSpacing: 2,
                      color: won ? "#7fe0a6" : lost ? "#ff8a80" : BRASS_BRIGHT,
                      background: won
                        ? "rgba(46,139,87,0.22)"
                        : lost
                          ? "rgba(232,82,72,0.18)"
                          : "rgba(201,162,74,0.18)",
                      border: `1px solid ${won ? "rgba(46,139,87,0.6)" : lost ? "rgba(232,82,72,0.5)" : "rgba(201,162,74,0.5)"}`,
                    }}
                  >
                    {won ? "Won" : lost ? "Lost" : "Tied"} {recap.teamScore}–
                    {recap.opponentScore}
                  </div>
                )}
                <div style={{ display: "flex", fontSize: 24, color: CREAM_DIM }}>
                  {recap.opponent ? `vs ${recap.opponent}` : ""}
                  {fmtDate(recap.date) ? ` · ${fmtDate(recap.date)}` : ""}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* ---- the numbers ------------------------------------------- */}
        <div
          style={{
            display: "flex",
            gap: 14,
            padding: `26px ${PAD}px 0 ${PAD}px`,
          }}
        >
          {stats.map((s, i) => (
            <div
              key={s.l}
              style={{
                display: "flex",
                flexDirection: "column",
                flex: 1,
                padding: "14px 22px",
                borderRadius: 18,
                backgroundImage:
                  i === 0
                    ? "linear-gradient(160deg, rgba(201,162,74,0.16), rgba(201,162,74,0.03))"
                    : "linear-gradient(160deg, rgba(255,255,255,0.06), rgba(255,255,255,0.02))",
                border: `1px solid ${i === 0 ? "rgba(201,162,74,0.40)" : "rgba(201,162,74,0.16)"}`,
              }}
            >
              <div
                style={{
                  display: "flex",
                  fontFamily: display,
                  fontSize: 64,
                  lineHeight: 1.2,
                  color: s.c,
                }}
              >
                {s.v}
              </div>
              <div
                style={{
                  display: "flex",
                  fontSize: 17,
                  fontWeight: 600,
                  color: CREAM_DIM,
                  letterSpacing: 3,
                  textTransform: "uppercase",
                }}
              >
                {s.l}
              </div>
            </div>
          ))}
        </div>

        {/* ---- patches earned this week ------------------------------ */}
        {heroPatches.length > 0 && (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              padding: `26px ${PAD}px 0 ${PAD}px`,
            }}
          >
            {eyebrow(
              `Patches earned this week${
                weekPatches.length > heroPatches.length
                  ? ` · +${weekPatches.length - heroPatches.length} more`
                  : ""
              }`,
            )}
            <div
              style={{
                display: "flex",
                justifyContent: "center",
                gap: 22,
                marginTop: 12,
              }}
            >
              {heroPatches.map((p, i) => (
                <div
                  key={`${p.playerId}-${p.kind}-${i}`}
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    flex: 1,
                  }}
                >
                  {/* a pool of light under each patch, like it's on display */}
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      width: patchArt + 60,
                      height: patchArt,
                      borderRadius: patchArt,
                      backgroundImage:
                        "radial-gradient(circle at 50% 50%, rgba(224,190,107,0.24) 0%, rgba(224,190,107,0) 62%)",
                    }}
                  >
                    {patchAssets[p.kind] ? (
                      <img
                        src={patchAssets[p.kind] as string}
                        alt=""
                        width={patchArt}
                        height={patchArt}
                        style={{ width: patchArt, height: patchArt }}
                      />
                    ) : (
                      <div style={{ display: "flex", width: patchArt, height: patchArt }} />
                    )}
                  </div>
                  <div
                    style={{
                      display: "flex",
                      fontFamily: display,
                      fontSize: 32,
                      lineHeight: 1.2,
                      letterSpacing: 1,
                      marginTop: 8,
                    }}
                  >
                    {p.playerName}
                  </div>
                  <div
                    style={{
                      display: "flex",
                      fontSize: 16,
                      fontWeight: 600,
                      color: BRASS_BRIGHT,
                      letterSpacing: 3,
                      textTransform: "uppercase",
                    }}
                  >
                    {PATCH_FILES[p.kind]?.label ?? p.kind}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ---- the board --------------------------------------------- */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            padding: `26px ${PAD}px 0 ${PAD}px`,
          }}
        >
          {/* podium — 2 · 1 · 3 */}
          <div style={{ display: "flex", alignItems: "flex-end", gap: 14 }}>
            {[1, 0, 2]
              .filter((i) => i < podium.length)
              .map((i) => {
                const { row, rank, tied } = podium[i];
                const first = i === 0;
                const place = PLACE[(Math.min(rank, 3) || 1) as 1 | 2 | 3];
                const holo = rank === 1;
                const delta = rankDeltas.get(row.playerId);
                const av = compact ? (first ? 80 : 62) : first ? 108 : 80;
                return (
                  <div
                    key={row.playerId}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      position: "relative",
                      flex: first ? 1.12 : 1,
                      padding: compact
                        ? first
                          ? "16px 14px 18px"
                          : "12px 14px 14px"
                        : first
                          ? "20px 14px 22px"
                          : "16px 14px 18px",
                      borderRadius: 24,
                      backgroundColor: first
                        ? "rgba(26,22,14,0.96)"
                        : "rgba(18,20,17,0.92)",
                      backgroundImage: holo
                        ? `${GLARE}, ${HOLO}, ${place.tint}`
                        : place.tint,
                      border: `1px solid ${place.border}`,
                      // Crisp rings only. Blurred shadows are rasterised as
                      // Gaussian filters and were most of the render time;
                      // the glow behind #1 is painted into the background.
                      boxShadow: holo
                        ? "0 0 0 1px rgba(224,190,107,0.35), 0 0 0 5px rgba(224,190,107,0.08)"
                        : "0 0 0 4px rgba(0,0,0,0.25)",
                    }}
                  >
                    {holo && (
                      <>
                        {/* foil etching */}
                        <div
                          style={{
                            display: "flex",
                            position: "absolute",
                            top: 0,
                            left: 0,
                            right: 0,
                            bottom: 0,
                            borderRadius: 24,
                            opacity: 0.07,
                            backgroundImage:
                              "repeating-linear-gradient(45deg, #ffffff 0px, #ffffff 1px, rgba(255,255,255,0) 1px, rgba(255,255,255,0) 6px)",
                          }}
                        />
                        {/* inset brass frame */}
                        <div
                          style={{
                            display: "flex",
                            position: "absolute",
                            top: 10,
                            left: 10,
                            right: 10,
                            bottom: 10,
                            borderRadius: 16,
                            border: "1px solid rgba(224,190,107,0.32)",
                          }}
                        />
                        {/* rainbow glint along the top edge */}
                        <div
                          style={{
                            display: "flex",
                            position: "absolute",
                            top: 0,
                            left: 26,
                            right: 26,
                            height: 4,
                            borderRadius: 4,
                            backgroundImage: RAINBOW.replace("135deg", "90deg"),
                          }}
                        />
                      </>
                    )}

                    {first && <Crown size={compact ? 30 : 42} />}
                    <div
                      style={{
                        display: "flex",
                        marginTop: first ? 4 : 0,
                        padding: "4px 14px",
                        borderRadius: 999,
                        fontFamily: display,
                        fontSize: compact ? 20 : 22,
                        letterSpacing: 3,
                        color: place.tone,
                        background: holo
                          ? "rgba(201,162,74,0.16)"
                          : "rgba(0,0,0,0.35)",
                        border: `1px solid ${holo ? "rgba(201,162,74,0.5)" : "rgba(255,255,255,0.12)"}`,
                      }}
                    >
                      {tied ? `T${rank}` : rank === 1 ? "1st" : rank === 2 ? "2nd" : "3rd"}
                    </div>
                    <div
                      style={{ display: "flex", marginTop: compact ? 8 : 10 }}
                    >
                      {avatar(row.playerId, i + 1, av, {
                        bg: place.ring,
                        width: first ? 4 : 3,
                      })}
                    </div>
                    <div
                      style={{
                        display: "flex",
                        fontFamily: display,
                        fontSize: compact ? (first ? 32 : 28) : first ? 38 : 32,
                        lineHeight: 1.2,
                        letterSpacing: 1,
                        marginTop: compact ? 6 : 8,
                        textAlign: "center",
                      }}
                    >
                      {row.playerName}
                    </div>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "baseline",
                        gap: 8,
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          fontFamily: display,
                          fontSize: compact
                            ? first
                              ? 68
                              : 54
                            : first
                              ? 88
                              : 66,
                          lineHeight: 1.2,
                          color: place.tone,
                          ...(holo
                            ? {
                                backgroundImage: `linear-gradient(180deg, #fff3cf 0%, ${BRASS_BRIGHT} 55%, #b8892e 100%)`,
                                backgroundClip: "text",
                                color: "transparent",
                              }
                            : {}),
                        }}
                      >
                        {fmtPoints(row.points)}
                      </div>
                      <div
                        style={{
                          display: "flex",
                          fontFamily: display,
                          fontSize: 24,
                          letterSpacing: 2,
                          color: CREAM_DIM,
                        }}
                      >
                        {row.points === 1 ? "PT" : "PTS"}
                      </div>
                    </div>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 12,
                        fontSize: first ? 19 : 18,
                        color: CREAM_DIM,
                      }}
                    >
                      {row.wins}/{row.matchesPlayed} W
                      {recap && <Movement delta={delta} size={17} />}
                    </div>
                  </div>
                );
              })}
          </div>

          {/* everyone else on the board */}
          {rest.length > 0 && (
            <div style={{ display: "flex", gap: COL_GAP, marginTop: 20 }}>
              {restColumns.map((column, c) => (
                <div
                  key={c}
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    flex: 1,
                    minWidth: 0,
                    gap: ROW_GAP,
                  }}
                >
                  {column.map(({ row, rank, tied }, i) => {
                    const scored = row.points > 0;
                    return (
                      <div
                        key={row.playerId}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 14,
                          height: rowH,
                          padding: "0 18px 0 14px",
                          borderRadius: 16,
                          backgroundImage:
                            "linear-gradient(90deg, rgba(255,255,255,0.06), rgba(255,255,255,0.025))",
                          border: "1px solid rgba(255,255,255,0.06)",
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "center",
                            width: Math.round(46 * Math.max(rs, 0.85)),
                            fontFamily: display,
                            fontSize: Math.round(32 * rs),
                            color: CREAM_DIM,
                          }}
                        >
                          {tied ? `T${rank}` : rank}
                        </div>
                        {avatar(row.playerId, c * rowsPerCol + i + 4, rowAvatar)}
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            flex: 1,
                            minWidth: 0,
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              fontFamily: display,
                              fontSize: fitName(row.playerName, Math.round(30 * rs)),
                              lineHeight: 1.15,
                              letterSpacing: 1,
                              color: scored ? CREAM : CREAM_DIM,
                            }}
                          >
                            {row.playerName}
                          </div>
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 10,
                              fontSize: Math.round(15 * rs),
                              color: CREAM_DIM,
                            }}
                          >
                            {row.wins}/{row.matchesPlayed} W
                            {recap && (
                              <Movement
                                delta={rankDeltas.get(row.playerId)}
                                size={Math.round(14 * rs)}
                              />
                            )}
                          </div>
                        </div>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "baseline",
                            gap: 5,
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              fontFamily: display,
                              fontSize: Math.round(42 * rs),
                              color: scored ? BRASS_BRIGHT : "rgba(185,173,141,0.6)",
                            }}
                          >
                            {fmtPoints(row.points)}
                          </div>
                          <div
                            style={{
                              display: "flex",
                              fontFamily: display,
                              fontSize: Math.round(17 * rs),
                              letterSpacing: 1,
                              color: CREAM_DIM,
                            }}
                          >
                            {row.points === 1 ? "PT" : "PTS"}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* ---- footer ------------------------------------------------ */}
        <div
          style={{
            display: "flex",
            marginTop: "auto",
            alignItems: "center",
            justifyContent: "space-between",
            padding: `0 ${PAD}px`,
            height: FOOTER_H,
            borderTop: "1px solid rgba(201,162,74,0.22)",
            backgroundImage:
              "linear-gradient(180deg, rgba(0,0,0,0), rgba(0,0,0,0.35))",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 12,
              fontSize: 22,
              fontWeight: 600,
              color: CREAM,
              letterSpacing: 1,
            }}
          >
            <div
              style={{
                display: "flex",
                width: 10,
                height: 10,
                borderRadius: 10,
                background: BRASS_BRIGHT,
              }}
            />
            poolmaxxing.com/leaderboard
          </div>
          {recap ? (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                fontSize: 18,
                color: CREAM_DIM,
              }}
            >
              <Movement delta={1} size={16} bare />
              <Movement delta={-1} size={16} bare />
              <div style={{ display: "flex", marginLeft: 4 }}>
                places moved this week
              </div>
            </div>
          ) : (
            <div style={{ display: "flex", fontSize: 18, color: CREAM_DIM, letterSpacing: 1 }}>
              Full board, every session
            </div>
          )}
        </div>
      </div>
    ),
    {
      width: WIDTH,
      height: HEIGHT,
      ...(hasFonts ? { fonts } : {}),
      headers: {
        // The board only moves when match data does, so let browsers and the
        // edge reuse a render instead of re-running Satori on every open.
        "Cache-Control":
          "public, max-age=300, s-maxage=900, stale-while-revalidate=86400",
      },
    },
  );
}
