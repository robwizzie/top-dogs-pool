\set ON_ERROR_STOP on
-- Tournaments: the writes TournamentPanel actually makes, column for column,
-- so a client payload that drifts from the schema fails here instead of at
-- the table on tournament night.

insert into auth.users (id, email, raw_user_meta_data) values
  ('dddddddd-0000-0000-0000-000000000001','host@t','{"name":"Host"}'::jsonb),
  ('dddddddd-0000-0000-0000-000000000002','guest@t','{"name":"Pat"}'::jsonb);

set role authenticated;
set request.jwt.claim.sub = 'dddddddd-0000-0000-0000-000000000001';

insert into public.rooms (id, code, name, created_by)
values ('eeeeeeee-0000-0000-0000-000000000001','TRNY','House','dddddddd-0000-0000-0000-000000000001');

-- Exactly the columns TournamentSetup.create() sends.
insert into public.tournaments
  (id, room_id, name, game_type, bracket_type, bracket, seeds, status, started_at)
values
  ('ffffffff-0000-0000-0000-000000000001','eeeeeeee-0000-0000-0000-000000000001',
   'Tuesday','8-ball','single','{"type":"single","settings":{"race":"apa"}}'::jsonb,
   '{"1":"dddddddd-0000-0000-0000-000000000001","2":"dddddddd-0000-0000-0000-000000000002"}'::jsonb,
   'in_progress', now());
select 'host can create a tournament' t,
       exists(select 1 from public.tournaments where id='ffffffff-0000-0000-0000-000000000001') ok;

insert into public.tournament_players (tournament_id, user_id, seed) values
  ('ffffffff-0000-0000-0000-000000000001','dddddddd-0000-0000-0000-000000000001',1),
  ('ffffffff-0000-0000-0000-000000000001','dddddddd-0000-0000-0000-000000000002',2);

-- "Play on the table": claim the slot before a winner exists.
insert into public.tournament_matches
  (tournament_id, bracket_match_id, round, match_number, bracket, player1_id, player2_id, status, started_at)
values ('ffffffff-0000-0000-0000-000000000001','W1-1',1,1,'winners',
        'dddddddd-0000-0000-0000-000000000001','dddddddd-0000-0000-0000-000000000002','in_progress',now())
on conflict (tournament_id, bracket_match_id) do update set status = excluded.status;

-- Recording a result is an upsert on the same slot.
insert into public.tournament_matches
  (tournament_id, bracket_match_id, round, match_number, bracket, winner_id, status, completed_at)
values ('ffffffff-0000-0000-0000-000000000001','W1-1',1,1,'winners',
        'dddddddd-0000-0000-0000-000000000002','completed',now())
on conflict (tournament_id, bracket_match_id)
  do update set winner_id = excluded.winner_id, status = excluded.status;
select 'result upsert lands on one row' t,
       (select count(*) = 1 and bool_and(winner_id = 'dddddddd-0000-0000-0000-000000000002')
          from public.tournament_matches
         where tournament_id='ffffffff-0000-0000-0000-000000000001') ok;

-- Correcting a result clears it.
delete from public.tournament_matches
 where tournament_id='ffffffff-0000-0000-0000-000000000001' and bracket_match_id in ('W1-1');
select 'host can clear a result' t,
       not exists(select 1 from public.tournament_matches
                   where tournament_id='ffffffff-0000-0000-0000-000000000001') ok;

-- Ending early.
update public.tournaments set status='complete', completed_at=now()
 where id='ffffffff-0000-0000-0000-000000000001';
select 'host can end a tournament' t,
       (select status='complete' from public.tournaments where id='ffffffff-0000-0000-0000-000000000001') ok;

-- Somebody else at the table can watch but not run it.
set request.jwt.claim.sub = 'dddddddd-0000-0000-0000-000000000002';
do $$
begin
  insert into public.tournaments (room_id, name) values ('eeeeeeee-0000-0000-0000-000000000001','Coup');
  raise exception 'SHOULD NOT REACH: non-host created a tournament';
exception when insufficient_privilege then raise notice 'OK: non-host tournament refused';
end $$;
do $$
begin
  insert into public.tournament_matches (tournament_id, bracket_match_id, round, match_number, winner_id)
  values ('ffffffff-0000-0000-0000-000000000001','W1-1',1,1,'dddddddd-0000-0000-0000-000000000002');
  raise exception 'SHOULD NOT REACH: non-host recorded a result';
exception when insufficient_privilege then raise notice 'OK: non-host result refused';
end $$;

-- --- rack_set_current_match ------------------------------------------------
-- Pat joins the table and starts a match. Before the fix, the room pointer
-- update silently matched zero rows and nobody's screen opened the match.
insert into public.room_players (room_id, user_id)
values ('eeeeeeee-0000-0000-0000-000000000001','dddddddd-0000-0000-0000-000000000002');
insert into public.matches (id, room_id, player_ids, status)
values ('abababab-0000-0000-0000-000000000001','eeeeeeee-0000-0000-0000-000000000001',
        array['dddddddd-0000-0000-0000-000000000001','dddddddd-0000-0000-0000-000000000002']::uuid[],
        'in_progress');

update public.rooms set current_match_id = 'abababab-0000-0000-0000-000000000001'
 where id = 'eeeeeeee-0000-0000-0000-000000000001';
select 'direct room update is a silent no-op for a non-host (the bug)' t,
       (select current_match_id is null from public.rooms
         where id='eeeeeeee-0000-0000-0000-000000000001') ok;

select public.rack_set_current_match('eeeeeeee-0000-0000-0000-000000000001',
                                     'abababab-0000-0000-0000-000000000001');
select 'a player at the table can put their match on it' t,
       (select current_match_id = 'abababab-0000-0000-0000-000000000001' from public.rooms
         where id='eeeeeeee-0000-0000-0000-000000000001') ok;

do $$
begin
  perform public.rack_set_current_match('eeeeeeee-0000-0000-0000-000000000001', null);
  raise exception 'SHOULD NOT REACH: non-host cleared a match in play';
exception when object_not_in_prerequisite_state then raise notice 'OK: match in play not cleared';
end $$;

-- A stranger can't touch it at all.
reset role;
insert into auth.users (id, email) values ('dddddddd-0000-0000-0000-000000000003','x@t');
set role authenticated;
set request.jwt.claim.sub = 'dddddddd-0000-0000-0000-000000000003';
do $$
begin
  perform public.rack_set_current_match('eeeeeeee-0000-0000-0000-000000000001', null);
  raise exception 'SHOULD NOT REACH: stranger moved the table';
exception when insufficient_privilege then raise notice 'OK: stranger refused';
end $$;

-- --- undo stops at a settled match -----------------------------------------
reset role;
update public.matches set status = 'complete', version = 2, finalized_at = now()
 where id = 'abababab-0000-0000-0000-000000000001';
set role authenticated;
set request.jwt.claim.sub = 'dddddddd-0000-0000-0000-000000000001';
do $$
begin
  perform * from public.rack_rewind_match('abababab-0000-0000-0000-000000000001', 1, '{}'::jsonb);
  raise exception 'SHOULD NOT REACH: rewound a finalized match';
exception when object_not_in_prerequisite_state then raise notice 'OK: finalized match not rewound';
end $$;

-- Once it's over, the player can clear it.
set request.jwt.claim.sub = 'dddddddd-0000-0000-0000-000000000002';
select public.rack_set_current_match('eeeeeeee-0000-0000-0000-000000000001', null);
select 'a finished match can be cleared by a player' t,
       (select current_match_id is null from public.rooms
         where id='eeeeeeee-0000-0000-0000-000000000001') ok;

reset role;
