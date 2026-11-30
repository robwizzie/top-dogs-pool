-- ===========================================================================
-- Rack Up — a guest can claim their record
-- ===========================================================================
-- Guests exist so nobody has to sign up to play. But once Dave has a few
-- weeks of results as a guest, signing up shouldn't start him from zero.
--
-- Flow: whoever entered the guest makes an invite (`rack_create_guest_invite`)
-- and sends the link. Dave signs up, opens it, and `rack_claim_guest` folds
-- the guest into his new account: every match line, lifetime stat, head-to-
-- head, seat and bracket slot moves across, then the guest row is deleted.
--
-- One case is refused rather than guessed at: the account and the guest have
-- played each other. Merging would leave a match with the same person on both
-- sides. That's a wrong-person claim in practice, and the error says so.
--
-- Safe to run more than once.
-- ===========================================================================

create table if not exists public.rack_guest_invites (
  code        text primary key,
  guest_id    uuid not null references public.profiles (id) on delete cascade,
  created_by  uuid not null references auth.users (id) on delete cascade,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default now() + interval '7 days',
  claimed_by  uuid references public.profiles (id) on delete set null,
  claimed_at  timestamptz
);

create index if not exists rack_guest_invites_guest_idx on public.rack_guest_invites (guest_id);

alter table public.rack_guest_invites enable row level security;
-- Tables created after the base schema don't inherit its blanket grant.
grant select on public.rack_guest_invites to authenticated;

-- Only the person who made an invite can list it. Looking one up by code, and
-- claiming it, go through the definer functions below.
drop policy if exists rack_guest_invites_owner on public.rack_guest_invites;
create policy rack_guest_invites_owner on public.rack_guest_invites
  for select to authenticated using (created_by = auth.uid());

-- ---------------------------------------------------------------------------

create or replace function public.rack_create_guest_invite(p_guest_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_code text;
  v_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  i int;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not exists (
    select 1 from public.profiles where id = p_guest_id and is_guest and guest_owner = auth.uid()
  ) then
    raise exception 'only whoever added this guest can invite them' using errcode = '42501';
  end if;

  -- Reuse a live invite rather than minting a new code on every tap.
  select code into v_code from public.rack_guest_invites
   where guest_id = p_guest_id and claimed_at is null and expires_at > now()
   order by created_at desc limit 1;
  if v_code is not null then
    return v_code;
  end if;

  loop
    v_code := '';
    for i in 1..8 loop
      v_code := v_code || substr(v_alphabet, 1 + floor(random() * length(v_alphabet))::int, 1);
    end loop;
    exit when not exists (select 1 from public.rack_guest_invites where code = v_code);
  end loop;

  insert into public.rack_guest_invites (code, guest_id, created_by)
  values (v_code, p_guest_id, auth.uid());
  return v_code;
end;
$$;

grant execute on function public.rack_create_guest_invite(uuid) to authenticated;

-- What the claim page shows before anyone commits: whose record, how much of
-- it, and whether the link still works.
create or replace function public.rack_preview_guest_invite(p_code text)
returns table (guest_name text, invited_by text, matches_played bigint, status text)
language sql
stable
security definer
set search_path = public
as $$
  select g.name,
         o.name,
         (select count(*) from public.match_players mp where mp.user_id = g.id),
         case
           when i.claimed_at is not null then 'claimed'
           when i.expires_at <= now() then 'expired'
           else 'open'
         end
  from public.rack_guest_invites i
  join public.profiles g on g.id = i.guest_id
  left join public.profiles o on o.id = i.created_by
  where i.code = upper(p_code);
$$;

grant execute on function public.rack_preview_guest_invite(text) to anon, authenticated;

-- ---------------------------------------------------------------------------

create or replace function public.rack_claim_guest(p_code text)
returns void
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_user  uuid := auth.uid();
  v_guest uuid;
  v_g     text;
  v_u     text;
  r       record;
  v_lo    uuid;
  v_hi    uuid;
begin
  if v_user is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if not exists (select 1 from public.profiles where id = v_user and not is_guest) then
    raise exception 'set up your profile first' using errcode = '22023';
  end if;

  select guest_id into v_guest
  from public.rack_guest_invites
  where code = upper(p_code) and claimed_at is null and expires_at > now()
  for update;
  if v_guest is null then
    raise exception 'this invite has expired or already been used' using errcode = '22023';
  end if;
  if not exists (select 1 from public.profiles where id = v_guest and is_guest) then
    raise exception 'that guest no longer exists' using errcode = '22023';
  end if;

  -- The one thing we won't merge: the two have played each other.
  if exists (
    select 1 from public.match_players a
    join public.match_players b on b.match_id = a.match_id
    where a.user_id = v_guest and b.user_id = v_user
  ) or exists (
    select 1 from public.matches m
    where v_guest = any(m.player_ids) and v_user = any(m.player_ids)
  ) then
    raise exception 'this account has played against that guest, so it can''t be the same person'
      using errcode = '22023';
  end if;

  v_g := v_guest::text;
  v_u := v_user::text;

  -- Matches: the participant list, the winner, and the names baked into the
  -- setup and snapshot (they carry the user id as text).
  update public.matches
     set player_ids = array_replace(player_ids, v_guest, v_user),
         winner_id  = case when winner_id = v_guest then v_user else winner_id end,
         setup      = replace(setup::text, v_g, v_u)::jsonb,
         live_state = replace(live_state::text, v_g, v_u)::jsonb
   where v_guest = any(player_ids);

  update public.match_players set user_id = v_user where user_id = v_guest;

  -- Lifetime stats: add into an existing row per game, or move the row.
  for r in select * from public.player_stats where user_id = v_guest loop
    if exists (select 1 from public.player_stats where user_id = v_user and game_type = r.game_type) then
      update public.player_stats s
         set matches_played  = s.matches_played + r.matches_played,
             wins            = s.wins + r.wins,
             losses          = s.losses + r.losses,
             break_and_runs  = s.break_and_runs + r.break_and_runs,
             eight_on_breaks = s.eight_on_breaks + r.eight_on_breaks,
             total_innings   = s.total_innings + r.total_innings,
             total_safeties  = s.total_safeties + r.total_safeties,
             longest_streak  = greatest(s.longest_streak, r.longest_streak),
             skill_level     = coalesce(s.skill_level, r.skill_level)
       where s.user_id = v_user and s.game_type = r.game_type;
      delete from public.player_stats where id = r.id;
    else
      update public.player_stats set user_id = v_user where id = r.id;
    end if;
  end loop;

  -- Head-to-head rows are keyed (lower id, higher id); re-key each one.
  for r in
    select * from public.head_to_head where player1_id = v_guest or player2_id = v_guest
  loop
    declare
      v_other uuid := case when r.player1_id = v_guest then r.player2_id else r.player1_id end;
      v_guest_wins int := case when r.player1_id = v_guest then r.player1_wins else r.player2_wins end;
      v_other_wins int := case when r.player1_id = v_guest then r.player2_wins else r.player1_wins end;
    begin
      delete from public.head_to_head where id = r.id;
      v_lo := least(v_user, v_other);
      v_hi := greatest(v_user, v_other);
      insert into public.head_to_head (player1_id, player2_id, player1_wins, player2_wins, last_match_date)
      values (
        v_lo, v_hi,
        case when v_lo = v_user then v_guest_wins else v_other_wins end,
        case when v_lo = v_user then v_other_wins else v_guest_wins end,
        r.last_match_date
      )
      on conflict (player1_id, player2_id) do update
        set player1_wins    = head_to_head.player1_wins + excluded.player1_wins,
            player2_wins    = head_to_head.player2_wins + excluded.player2_wins,
            last_match_date = greatest(head_to_head.last_match_date, excluded.last_match_date);
    end;
  end loop;

  -- Seats and brackets. Where the account is already present, the guest's
  -- duplicate row simply goes when the guest is deleted.
  update public.room_players rp set user_id = v_user
   where rp.user_id = v_guest
     and not exists (select 1 from public.room_players x where x.room_id = rp.room_id and x.user_id = v_user);
  update public.tournament_players tp set user_id = v_user
   where tp.user_id = v_guest
     and not exists (select 1 from public.tournament_players x where x.tournament_id = tp.tournament_id and x.user_id = v_user);
  update public.tournament_matches set player1_id = v_user where player1_id = v_guest;
  update public.tournament_matches set player2_id = v_user where player2_id = v_guest;
  update public.tournament_matches set winner_id  = v_user where winner_id  = v_guest;
  update public.tournaments
     set winner_id = case when winner_id = v_guest then v_user else winner_id end,
         seeds     = replace(seeds::text, v_g, v_u)::jsonb
   where winner_id = v_guest or seeds::text like '%' || v_g || '%';
  update public.practice_session_players psp set user_id = v_user
   where psp.user_id = v_guest
     and not exists (select 1 from public.practice_session_players x where x.session_id = psp.session_id and x.user_id = v_user);
  update public.practice_stats ps set user_id = v_user
   where ps.user_id = v_guest
     and not exists (select 1 from public.practice_stats x where x.user_id = v_user and x.drill_type = ps.drill_type);

  -- Bring the skill levels along if the new account hasn't set any.
  update public.profiles u
     set skill_levels = case when u.skill_levels = '{}'::jsonb then g.skill_levels else u.skill_levels end,
         skill_level  = coalesce(u.skill_level, g.skill_level)
    from public.profiles g
   where u.id = v_user and g.id = v_guest;

  update public.rack_guest_invites
     set claimed_by = v_user, claimed_at = now()
   where code = upper(p_code);

  delete from public.profiles where id = v_guest;
end;
$$;

comment on function public.rack_claim_guest(text) is
  'Folds a guest into the signed-in account: matches, stats, head-to-head, seats and brackets move across, then the guest is deleted.';

grant execute on function public.rack_claim_guest(text) to authenticated;

notify pgrst, 'reload schema';
