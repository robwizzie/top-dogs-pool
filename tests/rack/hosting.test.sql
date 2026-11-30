\set ON_ERROR_STOP on
-- Co-hosts, handing a table over, who may seat which guest, and the checks
-- the scoreboard RPC now makes on what it's sent.

insert into auth.users (id, email, raw_user_meta_data) values
  ('a1000000-0000-0000-0000-000000000001','owner@h','{"name":"Owner"}'::jsonb),
  ('a1000000-0000-0000-0000-000000000002','friend@h','{"name":"Friend"}'::jsonb),
  ('a1000000-0000-0000-0000-000000000003','rando@h','{"name":"Rando"}'::jsonb);

set role authenticated;
set request.jwt.claim.sub = 'a1000000-0000-0000-0000-000000000001';
insert into public.rooms (id, code, name, created_by)
values ('a2000000-0000-0000-0000-000000000001','HOST','Garage','a1000000-0000-0000-0000-000000000001');
insert into public.room_players (room_id, user_id)
values ('a2000000-0000-0000-0000-000000000001','a1000000-0000-0000-0000-000000000001');

set request.jwt.claim.sub = 'a1000000-0000-0000-0000-000000000002';
insert into public.room_players (room_id, user_id)
values ('a2000000-0000-0000-0000-000000000001','a1000000-0000-0000-0000-000000000002');
-- Friend enters a guest of their own and seats them.
insert into public.profiles (id, name, is_guest, guest_owner, skill_levels)
values ('a3000000-0000-0000-0000-000000000001','Dave',true,'a1000000-0000-0000-0000-000000000002','{"8-ball":4}'::jsonb);
insert into public.room_players (room_id, user_id)
values ('a2000000-0000-0000-0000-000000000001','a3000000-0000-0000-0000-000000000001');

-- --- co-hosts --------------------------------------------------------------
select 'friend is not a host yet' t,
       not public.rack_is_room_host('a2000000-0000-0000-0000-000000000001') ok;
do $$
begin
  perform public.rack_set_cohost('a2000000-0000-0000-0000-000000000001','a1000000-0000-0000-0000-000000000002',true);
  raise exception 'SHOULD NOT REACH: a non-owner named a co-host';
exception when insufficient_privilege then raise notice 'OK: only the owner names co-hosts';
end $$;

set request.jwt.claim.sub = 'a1000000-0000-0000-0000-000000000001';
do $$
begin
  perform public.rack_set_cohost('a2000000-0000-0000-0000-000000000001','a3000000-0000-0000-0000-000000000001',true);
  raise exception 'SHOULD NOT REACH: a guest became a co-host';
exception when invalid_parameter_value then raise notice 'OK: a guest cannot co-host';
end $$;
select public.rack_set_cohost('a2000000-0000-0000-0000-000000000001','a1000000-0000-0000-0000-000000000002',true);

set request.jwt.claim.sub = 'a1000000-0000-0000-0000-000000000002';
select 'co-host counts as host' t,
       public.rack_is_room_host('a2000000-0000-0000-0000-000000000001') ok;

-- The phone-died scenario: the co-host runs the tournament.
insert into public.tournaments (id, room_id, name, status)
values ('a4000000-0000-0000-0000-000000000001','a2000000-0000-0000-0000-000000000001','Cup','in_progress');
insert into public.tournament_matches (tournament_id, bracket_match_id, round, match_number, winner_id)
values ('a4000000-0000-0000-0000-000000000001','W1-1',1,1,'a1000000-0000-0000-0000-000000000002');
select 'co-host can run a tournament' t,
       exists(select 1 from public.tournament_matches where tournament_id='a4000000-0000-0000-0000-000000000001') ok;

-- But closing the table stays with the owner: RLS filters the update out.
update public.rooms set is_active = false where id = 'a2000000-0000-0000-0000-000000000001';
select 'co-host cannot close the table' t,
       (select is_active from public.rooms where id='a2000000-0000-0000-0000-000000000001') ok;

-- --- seating guests --------------------------------------------------------
-- Friend's guest gets removed; the owner's phone can seat them back.
set request.jwt.claim.sub = 'a1000000-0000-0000-0000-000000000001';
delete from public.room_players where user_id='a3000000-0000-0000-0000-000000000001';
insert into public.room_players (room_id, user_id)
values ('a2000000-0000-0000-0000-000000000001','a3000000-0000-0000-0000-000000000001');
select 'host can seat a guest a friend entered' t,
       exists(select 1 from public.room_players where user_id='a3000000-0000-0000-0000-000000000001') ok;

-- Rando owns a guest but isn't at this table: can't plant them in it.
set request.jwt.claim.sub = 'a1000000-0000-0000-0000-000000000003';
insert into public.profiles (id, name, is_guest, guest_owner)
values ('a3000000-0000-0000-0000-000000000002','Plant',true,'a1000000-0000-0000-0000-000000000003');
do $$
begin
  insert into public.room_players (room_id, user_id)
  values ('a2000000-0000-0000-0000-000000000001','a3000000-0000-0000-0000-000000000002');
  raise exception 'SHOULD NOT REACH: guest seated at a table their owner is not at';
exception when insufficient_privilege then raise notice 'OK: foreign guest refused';
end $$;

-- --- handing over ----------------------------------------------------------
set request.jwt.claim.sub = 'a1000000-0000-0000-0000-000000000001';
select public.rack_transfer_host('a2000000-0000-0000-0000-000000000001','a1000000-0000-0000-0000-000000000002');
select 'table handed over, old owner kept as co-host' t,
       (select created_by = 'a1000000-0000-0000-0000-000000000002'
               and 'a1000000-0000-0000-0000-000000000001' = any(cohost_ids)
               and not ('a1000000-0000-0000-0000-000000000002' = any(cohost_ids))
          from public.rooms where id='a2000000-0000-0000-0000-000000000001') ok;

-- --- closed tables ---------------------------------------------------------
set request.jwt.claim.sub = 'a1000000-0000-0000-0000-000000000002';
update public.rooms set is_active = false where id = 'a2000000-0000-0000-0000-000000000001';
set request.jwt.claim.sub = 'a1000000-0000-0000-0000-000000000003';
do $$
begin
  insert into public.room_players (room_id, user_id)
  values ('a2000000-0000-0000-0000-000000000001','a1000000-0000-0000-0000-000000000003');
  raise exception 'SHOULD NOT REACH: joined a closed table';
exception when insufficient_privilege then raise notice 'OK: closed table refuses joins';
end $$;

-- --- score validation ------------------------------------------------------
reset role;
update public.rooms set is_active = true where id = 'a2000000-0000-0000-0000-000000000001';
insert into public.matches (id, room_id, game_type, status, player_ids, setup, live_state, version)
values ('a5000000-0000-0000-0000-000000000001','a2000000-0000-0000-0000-000000000001','8-ball','in_progress',
  array['a1000000-0000-0000-0000-000000000001','a1000000-0000-0000-0000-000000000003']::uuid[],
  '{"game":"8-ball","isCasual":false,"players":[
     {"userId":"a1000000-0000-0000-0000-000000000001","name":"Owner","skill":5,"target":3},
     {"userId":"a1000000-0000-0000-0000-000000000003","name":"Rando","skill":5,"target":3}]}'::jsonb,
  '{"status":"in_progress","winner":null,"forfeitedBy":null,"version":0,"players":[
     {"userId":"a1000000-0000-0000-0000-000000000001","score":0,"target":3},
     {"userId":"a1000000-0000-0000-0000-000000000003","score":0,"target":3}]}'::jsonb, 0);
set role authenticated;
set request.jwt.claim.sub = 'a1000000-0000-0000-0000-000000000003';

do $$
begin
  perform public.rack_append_match_event('a5000000-0000-0000-0000-000000000001', 0,
    '{"type":"turn_over"}'::jsonb,
    '{"status":"complete","winner":1,"forfeitedBy":null,"version":1,"players":[
       {"userId":"a1000000-0000-0000-0000-000000000001","score":0,"target":3},
       {"userId":"a1000000-0000-0000-0000-000000000003","score":1,"target":3}]}'::jsonb);
  raise exception 'SHOULD NOT REACH: declared a win short of the race';
exception when invalid_parameter_value then raise notice 'OK: early win refused';
end $$;

do $$
begin
  perform public.rack_append_match_event('a5000000-0000-0000-0000-000000000001', 0,
    '{"type":"rack_won","side":1}'::jsonb,
    '{"status":"in_progress","winner":null,"forfeitedBy":null,"version":1,"players":[
       {"userId":"a1000000-0000-0000-0000-000000000001","score":0,"target":3},
       {"userId":"a1000000-0000-0000-0000-000000000003","score":0,"target":1}]}'::jsonb);
  raise exception 'SHOULD NOT REACH: shortened own race';
exception when invalid_parameter_value then raise notice 'OK: race change refused';
end $$;

do $$
begin
  perform public.rack_append_match_event('a5000000-0000-0000-0000-000000000001', 0,
    '{"type":"rack_won","side":1}'::jsonb,
    '{"status":"in_progress","winner":null,"forfeitedBy":null,"version":1,"players":[
       {"userId":"a1000000-0000-0000-0000-000000000001","score":0,"target":3},
       {"userId":"a1000000-0000-0000-0000-000000000003","score":3,"target":3}]}'::jsonb);
  raise exception 'SHOULD NOT REACH: jumped three racks in one tap';
exception when invalid_parameter_value then raise notice 'OK: score jump refused';
end $$;

do $$
begin
  perform public.rack_append_match_event('a5000000-0000-0000-0000-000000000001', 0,
    '{"type":"turn_over"}'::jsonb,
    '{"status":"complete","winner":1,"forfeitedBy":0,"version":1,"players":[
       {"userId":"a1000000-0000-0000-0000-000000000001","score":0,"target":3},
       {"userId":"a1000000-0000-0000-0000-000000000003","score":0,"target":3}]}'::jsonb);
  raise exception 'SHOULD NOT REACH: forfeit without a forfeit event';
exception when invalid_parameter_value then raise notice 'OK: fake forfeit refused';
end $$;

select 'an honest rack is accepted' t, conflict = false and version = 1 ok
from public.rack_append_match_event('a5000000-0000-0000-0000-000000000001', 0,
  '{"type":"rack_won","side":1,"kind":"normal"}'::jsonb,
  '{"status":"in_progress","winner":null,"forfeitedBy":null,"version":1,"players":[
     {"userId":"a1000000-0000-0000-0000-000000000001","score":0,"target":3},
     {"userId":"a1000000-0000-0000-0000-000000000003","score":1,"target":3}]}'::jsonb);

select 'a real forfeit is accepted' t, conflict = false ok
from public.rack_append_match_event('a5000000-0000-0000-0000-000000000001', 1,
  '{"type":"forfeit","side":0}'::jsonb,
  '{"status":"complete","winner":1,"forfeitedBy":0,"version":2,"players":[
     {"userId":"a1000000-0000-0000-0000-000000000001","score":0,"target":3},
     {"userId":"a1000000-0000-0000-0000-000000000003","score":1,"target":3}]}'::jsonb);

reset role;
