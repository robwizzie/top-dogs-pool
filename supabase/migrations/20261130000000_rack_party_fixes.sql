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

-- ===========================================================================
-- 3. CO-HOSTS AND HANDING OVER A TABLE
-- ===========================================================================
-- Everything a host can do hung off `rooms.created_by = auth.uid()`, so if
-- the host's phone died nobody could run the tournament, record a result or
-- abandon a match. A co-host has the host's powers over play — matches,
-- tournaments, seating — while closing, deleting and choosing co-hosts stay
-- with the owner. The owner can also hand the table over outright.

alter table public.rooms
  add column if not exists cohost_ids uuid[] not null default '{}'::uuid[];

create or replace function public.rack_is_room_host(p_room_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.rooms r
    where r.id = p_room_id
      and (r.created_by = auth.uid() or auth.uid() = any(r.cohost_ids))
  );
$$;

comment on function public.rack_is_room_host(uuid) is
  'True for the table''s owner or any of its co-hosts.';

grant execute on function public.rack_is_room_host(uuid) to authenticated, anon;

-- The owner names co-hosts. A co-host has to be a real account sitting at the
-- table: a guest can't sign in, so making one a co-host would do nothing.
create or replace function public.rack_set_cohost(
  p_room_id uuid,
  p_user_id uuid,
  p_enabled boolean
)
returns void
language plpgsql
volatile
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not exists (select 1 from public.rooms where id = p_room_id and created_by = auth.uid()) then
    raise exception 'only the table''s owner can choose co-hosts' using errcode = '42501';
  end if;

  if p_enabled then
    if not exists (
      select 1 from public.room_players rp
      join public.profiles p on p.id = rp.user_id
      where rp.room_id = p_room_id and rp.user_id = p_user_id and not p.is_guest
    ) then
      raise exception 'a co-host must be signed in and seated at this table'
        using errcode = '22023';
    end if;
    update public.rooms
       set cohost_ids = array_append(array_remove(cohost_ids, p_user_id), p_user_id)
     where id = p_room_id and created_by <> p_user_id;
  else
    update public.rooms
       set cohost_ids = array_remove(cohost_ids, p_user_id)
     where id = p_room_id;
  end if;
end;
$$;

grant execute on function public.rack_set_cohost(uuid, uuid, boolean) to authenticated;

-- Hand the whole table over. The old owner stays on as a co-host so nobody
-- locks themselves out with a mis-tap.
create or replace function public.rack_transfer_host(
  p_room_id uuid,
  p_user_id uuid
)
returns void
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_owner uuid;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  select created_by into v_owner from public.rooms where id = p_room_id for update;
  if v_owner is distinct from auth.uid() then
    raise exception 'only the table''s owner can hand it over' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.room_players rp
    join public.profiles p on p.id = rp.user_id
    where rp.room_id = p_room_id and rp.user_id = p_user_id and not p.is_guest
  ) then
    raise exception 'the new host must be signed in and seated at this table'
      using errcode = '22023';
  end if;

  update public.rooms
     set created_by = p_user_id,
         cohost_ids = array_append(array_remove(array_remove(cohost_ids, p_user_id), v_owner), v_owner)
   where id = p_room_id;
end;
$$;

grant execute on function public.rack_transfer_host(uuid, uuid) to authenticated;

-- Co-hosts get the host's powers over play.
drop policy if exists matches_update_host on public.matches;
create policy matches_update_host on public.matches
  for update to authenticated
  using (public.rack_is_room_host(room_id))
  with check (public.rack_is_room_host(room_id));

drop policy if exists tournaments_insert_host on public.tournaments;
create policy tournaments_insert_host on public.tournaments
  for insert to authenticated
  with check (public.rack_is_room_host(room_id));

drop policy if exists tournaments_update_host on public.tournaments;
create policy tournaments_update_host on public.tournaments
  for update to authenticated
  using (public.rack_is_room_host(room_id))
  with check (public.rack_is_room_host(room_id));

do $$
declare
  t text;
begin
  foreach t in array array['tournament_players', 'tournament_matches'] loop
    execute format('drop policy if exists %I on public.%I', t || '_host_all', t);
    execute format($f$
      create policy %I on public.%I for all to authenticated
      using (
        exists (
          select 1 from public.tournaments tt
          where tt.id = tournament_id and public.rack_is_room_host(tt.room_id)
        )
      )
      with check (
        exists (
          select 1 from public.tournaments tt
          where tt.id = tournament_id and public.rack_is_room_host(tt.room_id)
        )
      )
    $f$, t || '_host_all', t);
  end loop;
end $$;

drop policy if exists room_players_delete on public.room_players;
create policy room_players_delete on public.room_players
  for delete to authenticated
  using (
    user_id = auth.uid()
    or public.rack_is_room_host(room_id)
    or exists (
      select 1 from public.profiles p
      where p.id = user_id and p.guest_owner = auth.uid()
    )
  );

create or replace function public.rack_can_score_match(p_match_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.matches m
    join public.rooms r on r.id = m.room_id
    where m.id = p_match_id
      and (
        r.created_by = auth.uid()            -- the table's owner
        or auth.uid() = any(r.cohost_ids)    -- a co-host
        or auth.uid() = any(m.player_ids)    -- either player at the table
        or exists (                          -- whoever entered a guest playing in it
          select 1 from public.profiles p
          where p.id = any(m.player_ids)
            and p.guest_owner = auth.uid()
        )
      )
  );
$$;

-- rack_set_current_match treats co-hosts as hosts.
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
  v_current uuid;
  v_is_host boolean;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  select r.current_match_id into v_current
  from public.rooms r
  where r.id = p_room_id
  for update;

  if not found then
    raise exception 'room % not found', p_room_id using errcode = 'P0002';
  end if;

  v_is_host := public.rack_is_room_host(p_room_id);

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
    if not v_is_host and v_current is not null and v_current <> p_match_id and exists (
      select 1 from public.matches m
      where m.id = v_current and m.status = 'in_progress'
    ) then
      raise exception 'another match is still being played at this table'
        using errcode = '55000';
    end if;
  else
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

-- ===========================================================================
-- 4. SEATING: THE HOST CAN SEAT ANYONE'S GUESTS; NOBODY SEATS INTO A CLOSED
--    OR FOREIGN TABLE
-- ===========================================================================
-- Before: only a guest's owner could seat them, at any table at all, open or
-- closed. Now a guest can be seated by their owner when the owner is at (or
-- hosts) that table, or by the table's host / co-host when the guest's owner
-- is at that table — so the host's phone can bring back a guest a friend
-- entered. Either way the table has to be open.

drop policy if exists room_players_insert_self on public.room_players;
create policy room_players_insert_self on public.room_players
  for insert to authenticated
  with check (
    user_id = auth.uid()
    and exists (select 1 from public.rooms r where r.id = room_id and r.is_active)
  );

drop policy if exists room_players_insert_guest on public.room_players;
create policy room_players_insert_guest on public.room_players
  for insert to authenticated
  with check (
    exists (select 1 from public.rooms r where r.id = room_id and r.is_active)
    and exists (
      select 1 from public.profiles g
      where g.id = user_id
        and g.is_guest
        and (
          -- Your own guest, at a table you're at or host.
          (
            g.guest_owner = auth.uid()
            and (
              public.rack_is_room_host(room_id)
              or exists (
                select 1 from public.room_players me
                where me.room_id = room_players.room_id and me.user_id = auth.uid()
              )
            )
          )
          -- Or the host seating a guest whose owner is at the table.
          or (
            public.rack_is_room_host(room_id)
            and exists (
              select 1 from public.room_players o
              where o.room_id = room_players.room_id and o.user_id = g.guest_owner
            )
          )
        )
    )
  );

-- ===========================================================================
-- 5. THE SCOREBOARD CHECKS WHAT IT IS SENT
-- ===========================================================================
-- The rules engine runs in the browser, so the server stored whatever state
-- the client handed it: one call could declare yourself the winner. Running
-- the reducer in SQL would duplicate it; these checks instead reject what no
-- honest tap can produce:
--   · the players, their order and their races can't change mid-match;
--   · a score moves by at most 2 per tap (the 9 is worth 2; a rack is 1);
--   · a match only ends with someone at their race, or by a forfeit event.
-- That leaves cheating as "tapping a lot", in public, on the TV, in the log.

create or replace function public.rack_check_transition(
  p_setup jsonb,
  p_prev  jsonb,
  p_next  jsonb,
  p_event jsonb
)
returns text
language plpgsql
immutable
as $$
declare
  i int;
  w int;
  v_prev_score int;
  v_next_score int;
begin
  if p_next is null or jsonb_typeof(p_next) <> 'object' then
    return 'state must be an object';
  end if;

  if jsonb_typeof(p_setup -> 'players') = 'array' then
    if jsonb_typeof(p_next -> 'players') <> 'array' then
      return 'state is missing its players';
    end if;
    for i in 0..1 loop
      if (p_next -> 'players' -> i ->> 'userId') is distinct from (p_setup -> 'players' -> i ->> 'userId')
         or (p_next -> 'players' -> i ->> 'target') is distinct from (p_setup -> 'players' -> i ->> 'target') then
        return 'players and races cannot change during a match';
      end if;
    end loop;
  end if;

  if jsonb_typeof(p_prev -> 'players') = 'array' and jsonb_typeof(p_next -> 'players') = 'array' then
    for i in 0..1 loop
      v_prev_score := coalesce((p_prev -> 'players' -> i ->> 'score')::int, 0);
      v_next_score := coalesce((p_next -> 'players' -> i ->> 'score')::int, 0);
      if abs(v_next_score - v_prev_score) > 2 then
        return 'a score can only move by one rack or ball at a time';
      end if;
    end loop;
  end if;

  if p_next ->> 'status' = 'complete' and coalesce(p_prev ->> 'status', '') <> 'complete' then
    w := (p_next ->> 'winner')::int;
    if w is null or w not in (0, 1) then
      return 'a finished match needs a winner';
    end if;
    if p_next ->> 'forfeitedBy' is not null then
      if (p_event ->> 'type') is distinct from 'forfeit' then
        return 'only a forfeit can end a match early';
      end if;
      if (p_next ->> 'forfeitedBy')::int <> 1 - w then
        return 'the forfeiting player cannot be the winner';
      end if;
    elsif coalesce((p_next -> 'players' -> w ->> 'score')::int, 0)
          < coalesce((p_next -> 'players' -> w ->> 'target')::int, 1) then
      return 'the winner has not reached their race';
    end if;
  end if;

  return null;
end;
$$;

create or replace function public.rack_append_match_event(
  p_match_id         uuid,
  p_expected_version integer,
  p_event            jsonb,
  p_state            jsonb
)
returns table (version integer, live_state jsonb, conflict boolean)
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_current integer;
  v_setup   jsonb;
  v_prev    jsonb;
  v_problem text;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  if not public.rack_can_score_match(p_match_id) then
    raise exception 'not allowed to score this match' using errcode = '42501';
  end if;

  select m.version, m.setup, m.live_state into v_current, v_setup, v_prev
  from public.matches m
  where m.id = p_match_id
  for update;

  if not found then
    raise exception 'match % not found', p_match_id using errcode = 'P0002';
  end if;

  if v_current <> p_expected_version then
    return query
      select m.version, m.live_state, true
      from public.matches m
      where m.id = p_match_id;
    return;
  end if;

  v_problem := public.rack_check_transition(v_setup, v_prev, p_state, p_event);
  if v_problem is not null then
    raise exception 'rejected: %', v_problem using errcode = '22023';
  end if;

  insert into public.match_events (match_id, seq, event, actor_id)
  values (p_match_id, p_expected_version + 1, p_event, auth.uid());

  update public.matches m
     set version    = p_expected_version + 1,
         live_state = p_state,
         status     = coalesce(p_state ->> 'status', m.status),
         ended_at   = case
                        when p_state ->> 'status' = 'complete' then coalesce(m.ended_at, now())
                        else null
                      end,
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

grant execute on function public.rack_append_match_event(uuid, integer, jsonb, jsonb) to authenticated;

notify pgrst, 'reload schema';
