"use client";

import { useCallback, useEffect, useState } from "react";
import { getSupabaseBrowser } from "../supabase/browser";
import type { ProfileRow, RoomPlayerRow, RoomRow } from "../types";

export type RoomMember = RoomPlayerRow & { profile: ProfileRow | null };

export type LiveRoom = {
  room: RoomRow | null;
  members: RoomMember[];
  loading: boolean;
  error: string | null;
  /** Owner or co-host: runs matches, tournaments and seating. */
  isHost: boolean;
  /** The table's owner: also closes, deletes and picks co-hosts. */
  isOwner: boolean;
  refresh: () => Promise<void>;
};

/**
 * A room and everyone in it, kept live.
 *
 * Membership and the room's current match both arrive by realtime, so a player
 * joining on their phone appears on the TV without anyone refreshing, and a
 * match started by the host opens on every device at once.
 */
export function useRoom(code: string | null, viewerId: string | null): LiveRoom {
  const supabase = getSupabaseBrowser();
  const [room, setRoom] = useState<RoomRow | null>(null);
  const [members, setMembers] = useState<RoomMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadMembers = useCallback(
    async (roomId: string) => {
      if (!supabase) return;
      const { data } = await supabase
        .from("room_players")
        .select("*, profiles(*)")
        .eq("room_id", roomId)
        .order("joined_at", { ascending: true });

      setMembers(
        ((data ?? []) as (RoomPlayerRow & { profiles: ProfileRow | null })[]).map(
          ({ profiles, ...rest }) => ({ ...rest, profile: profiles }),
        ),
      );
    },
    [supabase],
  );

  const load = useCallback(async () => {
    if (!supabase || !code) {
      setLoading(false);
      return;
    }
    const { data, error: err } = await supabase
      .from("rooms")
      .select("*")
      .eq("code", code)
      .maybeSingle();

    if (err) {
      setError(err.message);
      setLoading(false);
      return;
    }
    if (!data) {
      setError(`No table with code ${code}.`);
      setRoom(null);
      setLoading(false);
      return;
    }

    const roomRow = data as RoomRow;
    setRoom(roomRow);
    setError(null);
    await loadMembers(roomRow.id);
    setLoading(false);
  }, [supabase, code, loadMembers]);

  useEffect(() => {
    setLoading(true);
    void load();
  }, [load]);

  // Realtime doesn't replay what it missed. After a phone sleeps or the wifi
  // blips, re-read instead of showing yesterday's match on the TV.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
    };
  }, [load]);

  const roomId = room?.id ?? null;
  useEffect(() => {
    if (!supabase || !roomId) return;
    let subscribedOnce = false;

    const channel = supabase
      .channel(`rack_room_${roomId}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "rooms",
          filter: `id=eq.${roomId}`,
        },
        (payload) => setRoom(payload.new as RoomRow),
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "room_players",
          filter: `room_id=eq.${roomId}`,
        },
        // The payload only carries the join row, not the joined profile, so
        // re-read rather than trying to patch a half-populated member in.
        () => void loadMembers(roomId),
      )
      .subscribe((status) => {
        if (status !== "SUBSCRIBED") return;
        if (subscribedOnce) void load();
        subscribedOnce = true;
      });

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [supabase, roomId, loadMembers, load]);

  return {
    room,
    members,
    loading,
    error,
    isHost: Boolean(
      viewerId &&
        room &&
        (room.created_by === viewerId || (room.cohost_ids ?? []).includes(viewerId)),
    ),
    isOwner: Boolean(viewerId && room && room.created_by === viewerId),
    refresh: load,
  };
}
