"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getSupabaseBrowser } from "../supabase/browser";
import {
  initialState,
  reduce,
  replay,
  type MatchEvent,
  type MatchSetup,
  type MatchState,
} from "../rules/match";
import type { AppendEventResult, MatchRow } from "../types";

export type LiveMatch = {
  /** What to render: server state with any unconfirmed taps applied on top. */
  state: MatchState | null;
  setup: MatchSetup | null;
  row: MatchRow | null;
  loading: boolean;
  error: string | null;
  /** True while a tap is in flight. */
  saving: boolean;
  /** Unconfirmed events, oldest first. */
  pending: MatchEvent[];
  /** Whether this viewer is allowed to score. */
  canScore: boolean;
  dispatch: (event: MatchEvent) => void;
  undo: () => Promise<void>;
  finalize: () => Promise<void>;
  /** No connection: taps are being kept on this phone and will sync. */
  offline: boolean;
};

/** A tap, tagged so a retry can tell whether the server already has it. */
type Tagged = MatchEvent & { eid?: string };

const pendingKey = (matchId: string) => `rackup:pending:${matchId}`;

function isNetworkError(err: { message?: string }): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  return /failed to fetch|networkerror|network request failed|load failed|fetch failed/i.test(
    err.message ?? "",
  );
}

function readStored(matchId: string): Tagged[] {
  try {
    const raw = localStorage.getItem(pendingKey(matchId));
    return raw ? (JSON.parse(raw) as Tagged[]) : [];
  } catch {
    return [];
  }
}

/**
 * Live match state, shared across every device looking at it.
 *
 * The model is deliberately boring, because the interesting version is what
 * broke before. Server state is authoritative and arrives by realtime; local
 * taps are applied optimistically on top so the phone feels instant; each tap
 * is sent as one event with the version it was based on. If the server has
 * moved on, it says so and hands back the truth, and the queued taps are
 * replayed against it. Nothing is ever written blind.
 *
 * Writes are serialised through a promise chain: a rapid double-tap becomes
 * two ordered events rather than two racing read-modify-writes.
 */
/** How long a finished match stays undoable before its result is banked. */
export const FINALIZE_GRACE_MS = 20_000;

export function useLiveMatch(matchId: string | null, viewerId: string | null): LiveMatch {
  const supabase = getSupabaseBrowser();

  const [row, setRow] = useState<MatchRow | null>(null);
  const [hostIds, setHostIds] = useState<string[]>([]);
  const [serverState, setServerState] = useState<MatchState | null>(null);
  const [pending, setPending] = useState<MatchEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Refs mirror state for use inside the write queue, which must not close
  // over stale renders.
  const serverStateRef = useRef<MatchState | null>(null);
  const pendingRef = useRef<MatchEvent[]>([]);
  const setupRef = useRef<MatchSetup | null>(null);
  const queueRef = useRef<Promise<void>>(Promise.resolve());

  const applyServer = useCallback((next: MatchState | null) => {
    serverStateRef.current = next;
    setServerState(next);
  }, []);

  // Unsent taps are mirrored to localStorage, so a phone that loses signal —
  // or gets its tab reloaded while it has none — still has them to send.
  const matchIdRef = useRef(matchId);
  matchIdRef.current = matchId;
  const applyPending = useCallback((next: MatchEvent[], persist = true) => {
    pendingRef.current = next;
    setPending(next);
    const id = matchIdRef.current;
    if (!persist || !id) return;
    try {
      if (next.length > 0) localStorage.setItem(pendingKey(id), JSON.stringify(next));
      else localStorage.removeItem(pendingKey(id));
    } catch {
      // Private mode or full storage: the in-memory queue still works.
    }
  }, []);

  const [offline, setOffline] = useState(false);
  const offlineRef = useRef(false);
  const markOffline = useCallback((value: boolean) => {
    offlineRef.current = value;
    setOffline(value);
  }, []);

  /**
   * Of these queued taps, the ones the server doesn't have yet. A request can
   * land and its reply still be lost; resending that tap on top of the
   * server's newer state would succeed — and count it twice.
   */
  const notYetApplied = useCallback(
    async (id: string, events: MatchEvent[]): Promise<MatchEvent[] | null> => {
      if (!supabase) return events;
      const eids = (events as Tagged[]).map((e) => e.eid).filter((x): x is string => Boolean(x));
      if (eids.length === 0) return events;
      const { data, error: err } = await supabase
        .from("match_events")
        .select("event")
        .eq("match_id", id)
        .in("event->>eid", eids);
      if (err) return null; // can't tell yet — e.g. still offline
      const have = new Set(((data ?? []) as { event: Tagged }[]).map((r) => r.event.eid));
      return events.filter((e) => !(e as Tagged).eid || !have.has((e as Tagged).eid!));
    },
    [supabase],
  );

  /* ---- initial load -------------------------------------------------- */
  useEffect(() => {
    // A different match, or none: nothing from the previous one may leak in —
    // its queued taps, its version (which realtime updates are compared
    // against) or its scoreboard, which the TV would otherwise keep showing
    // after the table moves on.
    applyServer(null);
    applyPending([], false);
    markOffline(false);
    setRow(null);
    setError(null);
    setupRef.current = null;
    if (!supabase || !matchId) {
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);

    void (async () => {
      const { data, error: err } = await supabase
        .from("matches")
        .select("*")
        .eq("id", matchId)
        .maybeSingle();

      if (!active) return;
      if (err) {
        setError(err.message);
        setLoading(false);
        return;
      }
      if (!data) {
        setError("Match not found.");
        setLoading(false);
        return;
      }

      const matchRow = data as MatchRow;
      setRow(matchRow);
      setupRef.current = matchRow.setup;

      // The room host can score too, not just the two players — the rule the
      // database enforces in rack_can_score_match(). Mirroring it here keeps
      // the buttons from being offered to someone the server will refuse.
      const { data: roomRow } = await supabase
        .from("rooms")
        .select("*")
        .eq("id", matchRow.room_id)
        .maybeSingle();
      if (active && roomRow) {
        const r = roomRow as { created_by: string; cohost_ids?: string[] | null };
        setHostIds([r.created_by, ...(r.cohost_ids ?? [])]);
      }

      // Prefer the stored snapshot. Fall back to replaying the log, which
      // covers a row written by an older client that didn't snapshot.
      if (matchRow.live_state) {
        applyServer(matchRow.live_state);
      } else if (matchRow.setup) {
        const { data: events } = await supabase
          .from("match_events")
          .select("event")
          .eq("match_id", matchId)
          .order("seq", { ascending: true });
        const log = (events ?? []).map((e) => e.event as MatchEvent);
        applyServer(replay(matchRow.setup, log));
      }

      // Taps saved while offline last time. Drop any the server already has
      // (the request landed but the reply never came back), then send the rest.
      const stored = readStored(matchId);
      if (stored.length > 0 && matchRow.status === "in_progress") {
        const remaining = (await notYetApplied(matchId, stored)) ?? stored;
        if (!active) return;
        applyPending(remaining);
        if (remaining.length > 0) markOffline(true); // the reconnect loop sends them
      } else if (stored.length > 0) {
        applyPending([]);
      }
      setLoading(false);
    })();

    return () => {
      active = false;
    };
  }, [supabase, matchId, applyServer, applyPending, markOffline, notYetApplied]);

  /* ---- resync -------------------------------------------------------- */
  // Re-read the row and take it as the truth. Used when a realtime payload
  // goes backwards (an undo on another phone lowers the version, so a plain
  // "newer wins" check would ignore it) and when a phone wakes up or the
  // socket reconnects, since realtime does not replay what was missed.
  const resync = useCallback(async () => {
    if (!supabase || !matchId) return;
    const { data } = await supabase
      .from("matches")
      .select("*")
      .eq("id", matchId)
      .maybeSingle();
    if (!data) return;
    const fresh = data as MatchRow;
    setRow(fresh);
    setupRef.current = fresh.setup ?? setupRef.current;
    if (fresh.live_state && pendingRef.current.length === 0) {
      applyServer(fresh.live_state);
    }
  }, [supabase, matchId, applyServer]);

  useEffect(() => {
    if (!matchId) return;
    const onVisible = () => {
      if (document.visibilityState === "visible") void resync();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
    };
  }, [matchId, resync]);

  /* ---- realtime ------------------------------------------------------ */
  useEffect(() => {
    if (!supabase || !matchId) return;
    let subscribedOnce = false;

    const channel = supabase
      .channel(`rack_match_${matchId}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "matches",
          filter: `id=eq.${matchId}`,
        },
        (payload) => {
          const next = payload.new as MatchRow;
          setRow(next);
          setupRef.current = next.setup ?? setupRef.current;
          const current = serverStateRef.current;
          // Ignore anything not newer than what we already have — realtime can
          // redeliver, and our own write already advanced us.
          if (next.live_state && (!current || next.live_state.version > current.version)) {
            applyServer(next.live_state);
          } else if (next.live_state && current && next.live_state.version < current.version) {
            // Either an undo elsewhere or a late echo of our own earlier write.
            // Only the database can say which, so ask it.
            void resync();
          }
        },
      )
      .subscribe((status) => {
        if (status !== "SUBSCRIBED") return;
        // The first subscribe races the initial load; any later one is a
        // reconnect after a gap in which updates may have been missed.
        if (subscribedOnce) void resync();
        subscribedOnce = true;
      });

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [supabase, matchId, applyServer, resync]);

  /* ---- writes -------------------------------------------------------- */

  const flush = useCallback(
    async (event: MatchEvent) => {
      if (!supabase || !matchId) return;

      // Retry only a handful of times. A conflict means somebody else scored
      // between our read and our write, which resolves on the next attempt; a
      // conflict that keeps repeating means something is wrong, and spinning
      // forever would be worse than surfacing it.
      const MAX_ATTEMPTS = 5;

      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        // Offline: leave it queued; the reconnect loop sends it in order.
        if (offlineRef.current) return;
        const base = serverStateRef.current;
        if (!base) return;

        // Everything still unconfirmed ahead of this event, then this one.
        const ahead = pendingRef.current.slice(
          0,
          Math.max(0, pendingRef.current.indexOf(event)),
        );
        const projected = ahead.reduce(reduce, base);
        const next = reduce(projected, event);

        const { data, error: rpcError } = await supabase.rpc(
          "rack_append_match_event",
          {
            p_match_id: matchId,
            p_expected_version: projected.version,
            p_event: event,
            p_state: next,
          },
        );

        if (rpcError && isNetworkError(rpcError)) {
          markOffline(true);
          return;
        }

        if (rpcError) {
          setError(rpcError.message);
          // Drop the optimistic event rather than leaving the scoreboard ahead
          // of the server, showing a score that was never recorded.
          applyPending(pendingRef.current.filter((e) => e !== event));
          return;
        }

        const result = (Array.isArray(data) ? data[0] : data) as
          | AppendEventResult
          | null;
        if (!result) return;

        if (result.conflict) {
          // Someone else got there first — or we did, on an earlier attempt
          // whose reply was lost. Replaying a tap the server already has
          // would count it twice, so look for it before trying again.
          if (result.live_state) applyServer(result.live_state);
          const eid = (event as Tagged).eid;
          if (eid) {
            const { data: seen } = await supabase
              .from("match_events")
              .select("seq")
              .eq("match_id", matchId)
              .gt("seq", projected.version)
              .eq("event->>eid", eid)
              .limit(1);
            if (seen && seen.length > 0) {
              applyPending(pendingRef.current.filter((e) => e !== event));
              setError(null);
              return;
            }
          }
          continue;
        }

        if (result.live_state) applyServer(result.live_state);
        applyPending(pendingRef.current.filter((e) => e !== event));
        setError(null);
        return;
      }

      setError("Couldn't save that — the scoreboard was being updated elsewhere. Try again.");
      applyPending(pendingRef.current.filter((e) => e !== event));
    },
    [supabase, matchId, applyPending, applyServer, markOffline],
  );

  const dispatch = useCallback(
    (raw: MatchEvent) => {
      if (!serverStateRef.current) return;
      const event: Tagged = { ...raw, eid: crypto.randomUUID() };
      applyPending([...pendingRef.current, event]);
      // Offline, the tap is simply queued; the buttons must stay live so the
      // match can carry on, so don't report it as "saving".
      if (!offlineRef.current) setSaving(true);
      queueRef.current = queueRef.current
        .then(() => flush(event))
        .catch((err: unknown) => {
          setError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (pendingRef.current.length === 0 || offlineRef.current) setSaving(false);
        });
    },
    [flush, applyPending],
  );

  /* ---- reconnect ----------------------------------------------------- */
  // While offline, keep checking. Once a request gets through, take the
  // server's state as the base and send the saved taps in order on top.
  const reconnect = useCallback(async () => {
    if (!supabase || !matchId || !offlineRef.current) return;
    const { data, error: err } = await supabase
      .from("matches")
      .select("*")
      .eq("id", matchId)
      .maybeSingle();
    if (err || !data) return; // still offline
    const unsent = await notYetApplied(matchId, pendingRef.current);
    if (unsent === null) return;
    const fresh = data as MatchRow;
    setRow(fresh);
    if (fresh.live_state) applyServer(fresh.live_state);
    applyPending(unsent);
    markOffline(false);
    setSaving(true);
    for (const event of [...pendingRef.current]) {
      queueRef.current = queueRef.current.then(() => flush(event));
    }
    queueRef.current = queueRef.current.finally(() => {
      if (pendingRef.current.length === 0 || offlineRef.current) setSaving(false);
    });
  }, [supabase, matchId, applyServer, applyPending, markOffline, flush, notYetApplied]);

  useEffect(() => {
    if (!offline) return;
    const tick = () => void reconnect();
    const timer = setInterval(tick, 8000);
    window.addEventListener("online", tick);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", tick);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [offline, reconnect]);

  /* ---- undo ---------------------------------------------------------- */

  const undo = useCallback(async () => {
    if (!supabase || !matchId) return;
    // Offline, the last tap hasn't reached the server — just unqueue it.
    if (offlineRef.current && pendingRef.current.length > 0) {
      applyPending(pendingRef.current.slice(0, -1));
      return;
    }
    const setup = setupRef.current;
    const current = serverStateRef.current;
    if (!setup || !current || current.version === 0) return;

    setSaving(true);
    try {
      // Read the log, drop the last event, replay. Exact by construction —
      // there is no per-action inverse that can be incomplete.
      const { data: events, error: readError } = await supabase
        .from("match_events")
        .select("seq, event")
        .eq("match_id", matchId)
        .order("seq", { ascending: true });
      if (readError) throw readError;

      const log = (events ?? []).map((e) => e.event as MatchEvent);
      const target = Math.max(0, log.length - 1);
      const rewound = target === 0 ? initialState(setup) : replay(setup, log.slice(0, target));

      const { data, error: rpcError } = await supabase.rpc("rack_rewind_match", {
        p_match_id: matchId,
        p_to_version: target,
        p_state: rewound,
      });
      if (rpcError) throw rpcError;

      const result = (Array.isArray(data) ? data[0] : data) as AppendEventResult | null;
      if (result?.live_state) applyServer(result.live_state);
      applyPending([]);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }, [supabase, matchId, applyServer, applyPending]);

  /* ---- finalize ------------------------------------------------------ */

  const finalize = useCallback(async () => {
    if (!supabase || !matchId) return;
    const { error: rpcError } = await supabase.rpc("rack_finalize_match", {
      p_match_id: matchId,
    });
    if (rpcError) setError(rpcError.message);
    else await resync();
  }, [supabase, matchId, resync]);

  const state = serverState ? pending.reduce(reduce, serverState) : null;

  const canScore = Boolean(
    viewerId && row && (row.player_ids.includes(viewerId) || hostIds.includes(viewerId)),
  );

  /* ---- settle automatically ------------------------------------------ */
  // A finished match has to be written into the lifetime tables, and waiting
  // for someone to tap a button means a phone locked at the end of the night
  // silently loses the result. The RPC is guarded by finalized_at under a row
  // lock, so every device racing to call it is harmless — exactly one does the
  // work.
  //
  // It waits a short grace period first. Settling is one-way — stats are
  // banked and an undo can no longer reach them — so a mis-tapped final rack
  // gets a window to be undone from the final panel before it is permanent.
  // Tapping "Back to the table" settles immediately.
  useEffect(() => {
    if (!row || !canScore) return;
    if (row.status !== "complete" || row.finalized_at) return;
    const timer = setTimeout(() => void finalize(), FINALIZE_GRACE_MS);
    return () => clearTimeout(timer);
  }, [row, canScore, finalize]);

  return {
    state,
    setup: setupRef.current,
    row,
    loading,
    error,
    saving,
    pending,
    canScore,
    dispatch,
    undo,
    finalize,
    offline,
  };
}
