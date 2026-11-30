import type { SupabaseClient } from "@supabase/supabase-js";

/** Supabase errors are plain objects, not Error instances. */
export function errorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === "object" && "message" in err) {
    return String((err as { message: unknown }).message);
  }
  return fallback;
}

/**
 * Point a table at a match (or clear it) so every phone and the TV follow.
 *
 * Goes through `rack_set_current_match()`, which lets anyone seated at the
 * table do it. A plain `rooms` update only works for the host, and for anyone
 * else RLS filters it to zero rows *without an error* — the match got created
 * and nobody's screen opened it. If the RPC isn't deployed yet this falls back
 * to the direct update, and checks the row count so the failure is loud.
 */
export async function setCurrentMatch(
  supabase: SupabaseClient,
  roomId: string,
  matchId: string | null,
): Promise<void> {
  const { error } = await supabase.rpc("rack_set_current_match", {
    p_room_id: roomId,
    p_match_id: matchId,
  });
  if (!error) return;

  const missing =
    error.code === "PGRST202" || /could not find the function/i.test(error.message);
  if (!missing) throw error;

  const { data, error: updateError } = await supabase
    .from("rooms")
    .update({ current_match_id: matchId })
    .eq("id", roomId)
    .select("id");
  if (updateError) throw updateError;
  if (!data || data.length === 0) {
    throw new Error(
      "Only the table's host can put a match on the table right now. Ask them to start it, or sign in as the host on this phone.",
    );
  }
}

/**
 * Bank a finished scoreboard match as the result of its bracket slot.
 * Only fills an empty slot, so a result the host already tapped in by hand,
 * or a slot that was since cleared by a correction, is left alone.
 */
export async function settleTournamentSlot(
  supabase: SupabaseClient,
  tournamentMatchId: string,
  winnerId: string,
): Promise<void> {
  const { error } = await supabase
    .from("tournament_matches")
    .update({
      winner_id: winnerId,
      status: "completed",
      completed_at: new Date().toISOString(),
    })
    .eq("id", tournamentMatchId)
    .is("winner_id", null);
  if (error) throw error;
}
