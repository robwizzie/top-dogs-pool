\set ON_ERROR_STOP on
-- A guest's record moves to the account they sign up with.

insert into auth.users (id, email, raw_user_meta_data) values
  ('c1000000-0000-0000-0000-000000000001','owner@c','{"name":"Owner"}'::jsonb),
  ('c1000000-0000-0000-0000-000000000002','dave@c','{"name":"Dave (account)"}'::jsonb),
  ('c1000000-0000-0000-0000-000000000003','eve@c','{"name":"Eve"}'::jsonb);

set role authenticated;
set request.jwt.claim.sub = 'c1000000-0000-0000-0000-000000000001';
insert into public.profiles (id, name, is_guest, guest_owner, skill_levels)
values ('c2000000-0000-0000-0000-000000000001','Dave',true,'c1000000-0000-0000-0000-000000000001','{"8-ball":4}'::jsonb);
insert into public.rooms (id, code, name, created_by)
values ('c3000000-0000-0000-0000-000000000001','CLAM','Den','c1000000-0000-0000-0000-000000000001');
insert into public.room_players (room_id, user_id) values
  ('c3000000-0000-0000-0000-000000000001','c1000000-0000-0000-0000-000000000001'),
  ('c3000000-0000-0000-0000-000000000001','c2000000-0000-0000-0000-000000000001');

-- Guest Dave beats the owner once.
insert into public.matches (id, room_id, game_type, status, setup, live_state, version, player_ids)
values ('c4000000-0000-0000-0000-000000000001','c3000000-0000-0000-0000-000000000001','8-ball','in_progress',
  '{"game":"8-ball","isCasual":false,"players":[
     {"userId":"c1000000-0000-0000-0000-000000000001","name":"Owner","skill":5,"target":3},
     {"userId":"c2000000-0000-0000-0000-000000000001","name":"Dave","skill":4,"target":3}]}'::jsonb,
  '{"status":"in_progress","winner":null,"forfeitedBy":null,"version":0,"players":[
     {"userId":"c1000000-0000-0000-0000-000000000001","score":0,"target":3},
     {"userId":"c2000000-0000-0000-0000-000000000001","score":2,"target":3}]}'::jsonb, 0,
  array['c1000000-0000-0000-0000-000000000001','c2000000-0000-0000-0000-000000000001']::uuid[]);
select public.rack_append_match_event('c4000000-0000-0000-0000-000000000001', 0,
  '{"type":"rack_won","side":1,"kind":"normal"}'::jsonb,
  '{"status":"complete","winner":1,"forfeitedBy":null,"game":"8-ball","isCasual":false,"version":1,"players":[
     {"userId":"c1000000-0000-0000-0000-000000000001","score":0,"target":3,"innings":3,"safeties":0,"defensiveShots":0,"timeoutsUsed":0,"timeoutsRemaining":1,"breakAndRuns":0,"eightOnBreaks":0,"rackless":0,"brokeFirst":true},
     {"userId":"c2000000-0000-0000-0000-000000000001","score":3,"target":3,"innings":3,"safeties":1,"defensiveShots":0,"timeoutsUsed":0,"timeoutsRemaining":2,"breakAndRuns":1,"eightOnBreaks":0,"rackless":0,"brokeFirst":false}]}'::jsonb) as _;
select public.rack_finalize_match('c4000000-0000-0000-0000-000000000001') as _;

-- --- invites ------------------------------------------------------------
set request.jwt.claim.sub = 'c1000000-0000-0000-0000-000000000003';
do $$
begin
  perform public.rack_create_guest_invite('c2000000-0000-0000-0000-000000000001');
  raise exception 'SHOULD NOT REACH: stranger invited someone else''s guest';
exception when insufficient_privilege then raise notice 'OK: only the owner invites';
end $$;

set request.jwt.claim.sub = 'c1000000-0000-0000-0000-000000000001';
select public.rack_create_guest_invite('c2000000-0000-0000-0000-000000000001') as code \gset
select 'invite is reused, not re-minted' t,
       public.rack_create_guest_invite('c2000000-0000-0000-0000-000000000001') = :'code' ok;
select 'preview shows the guest and record' t,
       (select guest_name = 'Dave' and matches_played = 1 and status = 'open'
          from public.rack_preview_guest_invite(:'code')) ok;

-- The owner played the guest, so the owner can't claim them.
do $$
declare c text;
begin
  select code into c from public.rack_guest_invites limit 1;
  perform public.rack_claim_guest(c);
  raise exception 'SHOULD NOT REACH: opponent claimed the guest';
exception when invalid_parameter_value then raise notice 'OK: an opponent cannot claim';
end $$;

-- --- the claim ----------------------------------------------------------
set request.jwt.claim.sub = 'c1000000-0000-0000-0000-000000000002';
select public.rack_claim_guest(lower(:'code'));

select 'guest is gone' t,
       not exists(select 1 from public.profiles where id='c2000000-0000-0000-0000-000000000001') ok;
select 'match now lists the account' t,
       (select 'c1000000-0000-0000-0000-000000000002' = any(player_ids)
               and winner_id = 'c1000000-0000-0000-0000-000000000002'
               and setup::text like '%c1000000-0000-0000-0000-000000000002%'
          from public.matches where id='c4000000-0000-0000-0000-000000000001') ok;
select 'match line moved' t,
       exists(select 1 from public.match_players where user_id='c1000000-0000-0000-0000-000000000002') ok;
select 'lifetime stats moved' t,
       (select wins = 1 and matches_played = 1 and break_and_runs = 1 from public.player_stats
         where user_id='c1000000-0000-0000-0000-000000000002' and game_type='8-ball') ok;
select 'head-to-head re-keyed with the win on the right side' t,
       (select (case when player1_id='c1000000-0000-0000-0000-000000000002' then player1_wins else player2_wins end) = 1
          from public.head_to_head
         where 'c1000000-0000-0000-0000-000000000002' in (player1_id, player2_id)
           and 'c1000000-0000-0000-0000-000000000001' in (player1_id, player2_id)) ok;
select 'seat moved' t,
       exists(select 1 from public.room_players where user_id='c1000000-0000-0000-0000-000000000002') ok;
select 'skill levels carried over' t,
       (select skill_levels->>'8-ball' = '4' from public.profiles where id='c1000000-0000-0000-0000-000000000002') ok;

do $$
begin
  perform public.rack_claim_guest('NOPE1234');
  raise exception 'SHOULD NOT REACH: claimed with a bad code';
exception when invalid_parameter_value then raise notice 'OK: bad or used code refused';
end $$;

-- Leave no lifetime stats behind: rpc.test.sql counts them table-wide.
reset role;
delete from public.head_to_head
 where 'c1000000-0000-0000-0000-000000000001' in (player1_id, player2_id);
delete from public.player_stats
 where user_id in ('c1000000-0000-0000-0000-000000000001','c1000000-0000-0000-0000-000000000002');
delete from public.rooms where id = 'c3000000-0000-0000-0000-000000000001';
select 'this file leaves no stats behind' t,
       not exists(select 1 from public.player_stats
                   where user_id in ('c1000000-0000-0000-0000-000000000001','c1000000-0000-0000-0000-000000000002')) ok;
