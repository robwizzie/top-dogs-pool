"use client";

import { useEffect } from "react";

type WakeLockSentinel = { release: () => Promise<void> };
type WakeLockNavigator = Navigator & {
  wakeLock?: { request: (type: "screen") => Promise<WakeLockSentinel> };
};

/**
 * Keep the screen on while `enabled`. The TV display and the scorer's phone
 * both sit untouched for minutes at a time, and a blanked screen mid-match is
 * exactly when nobody is near it to wake it up. Browsers drop the lock when
 * the tab is hidden, so it is re-acquired on return. Unsupported browsers
 * simply don't get it.
 */
export function useWakeLock(enabled = true) {
  useEffect(() => {
    if (!enabled || typeof navigator === "undefined") return;
    let lock: WakeLockSentinel | null = null;
    let cancelled = false;

    const request = async () => {
      try {
        const next = (await (navigator as WakeLockNavigator).wakeLock?.request("screen")) ?? null;
        if (cancelled) void next?.release().catch(() => {});
        else lock = next;
      } catch {
        // Not supported, or denied (e.g. battery saver). Nothing to do.
      }
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void request();
    };

    void request();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      void lock?.release().catch(() => {});
    };
  }, [enabled]);
}
