-- ===========================================================================
-- Rack Up — fixes from the pre-tournament review
-- ===========================================================================
-- 1. ANY PLAYER AT THE TABLE CAN PUT A MATCH ON IT. Starting a match is two
--    writes: insert the match (allowed for any room member) and point
--    `rooms.current_match_id` at it (allowed for the host only, by
--    `rooms_update_host`). For anyone else the second write matched zero rows
--    under RLS, which PostgREST reports as success, so the match was created
--    and no screen — not the scorer's, not the TV — ever opened it.
--    `rack_set_current_match()` is the narrow door: it moves only that one
--    column, only for people at the table, and only to a match in that room.
--
-- 2. UNDO CANNOT REACH A SETTLED MATCH. `rack_finalize_match()` banks a
--    result into player_stats and head_to_head exactly once, guarded by
--    `finalized_at`. Rewinding afterwards left that flag set, so when the
--    match finished again — the other way — the finaliser refused, and the
--    lifetime tables kept crediting the wrong player. Refusing the rewind is
--    the honest answer; the client now holds off settling for a short grace
--    period so a mis-tapped final rack can still be undone.
--
-- Safe to run more than once. The client falls back to the old behaviour if
-- this has not been applied yet, so deploy order does not matter.
-- ===========================================================================

create or replace function public.rack_set_current_match(
  p_room_id  uuid,
  p_match_id uuid
)
returns void
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_host    uuid;
  v_current uuid;
  v_is_host boolean;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  select r.created_by, r.current_match_id into v_host, v_current
  from public.rooms r
  where r.id = p_room_id
  for update;

  if not found then
    raise exception 'room % not found', p_room_id using errcode = 'P0002';
  end if;

  v_is_host := v_host = auth.uid();

  if not v_is_host and not exists (
    select 1 from public.room_players rp
    where rp.room_id = p_room_id and rp.user_id = auth.uid()
  ) then
    raise exception 'not at this table' using errcode = '42501';
  end if;

  if p_match_id is not null then
    if not exists (
      select 1 from public.matches m
      where m.id = p_match_id and m.room_id = p_room_id
    ) then
      raise exception 'match is not at this table' using errcode = '42501';
    end if;
    -- Don't let one phone yank the table out from under a match in play.
    if not v_is_host and v_current is not null and v_current <> p_match_id and exists (
      select 1 from public.matches m
      where m.id = v_current and m.status = 'in_progress'
    ) then
      raise exception 'another match is still being played at this table'
        using errcode = '55000';
    end if;
  else
    -- Clearing: a guest of the table may only clear a match that is over.
    if not v_is_host and v_current is not null and exists (
      select 1 from public.matches m
      where m.id = v_current and m.status = 'in_progress'
    ) then
      raise exception 'the match at this table is still in progress'
        using errcode = '55000';
    end if;
  end if;

  update public.rooms set current_match_id = p_match_id where id = p_room_id;
end;
$$;

comment on function public.rack_set_current_match is
  'Points a room at a match (or clears it). Host, or anyone seated at the table; a non-host cannot displace or clear a match still in play.';

grant execute on function public.rack_set_current_match(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Undo stops at a settled match
-- ---------------------------------------------------------------------------

create or replace function public.rack_rewind_match(
  p_match_id   uuid,
  p_to_version integer,
  p_state      jsonb
)
returns table (version integer, live_state jsonb, conflict boolean)
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_current   integer;
  v_finalized timestamptz;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  if not public.rack_can_score_match(p_match_id) then
    raise exception 'not allowed to score this match' using errcode = '42501';
  end if;

  select m.version, m.finalized_at into v_current, v_finalized
  from public.matches m
  where m.id = p_match_id
  for update;

  if not found then
    raise exception 'match % not found', p_match_id using errcode = 'P0002';
  end if;

  if v_finalized is not null then
    raise exception 'this result is already in the record books and can''t be undone'
      using errcode = '55000';
  end if;

  if p_to_version < 0 or p_to_version >= v_current then
    return query
      select m.version, m.live_state, true
      from public.matches m
      where m.id = p_match_id;
    return;
  end if;

  delete from public.match_events
   where match_id = p_match_id
     and seq > p_to_version;

  update public.matches m
     set version    = p_to_version,
         live_state = p_state,
         status     = coalesce(p_state ->> 'status', 'in_progress'),
         ended_at   = case when p_state ->> 'status' = 'complete' then m.ended_at else null end,
         winner_id  = case
                        when p_state ->> 'status' = 'complete'
                             and (p_state ->> 'winner') is not null
                        then (
                          p_state -> 'players'
                                  -> (p_state ->> 'winner')::int
                                  ->> 'userId'
                        )::uuid
                        else null
                      end
   where m.id = p_match_id;

  return query
    select m.version, m.live_state, false
    from public.matches m
    where m.id = p_match_id;
end;
$$;

comment on function public.rack_rewind_match is
  'Undo: drops every event after p_to_version and stores the replayed snapshot. Refuses once the match has been settled into lifetime stats.';

grant execute on function public.rack_rewind_match(uuid, integer, jsonb) to authenticated;
