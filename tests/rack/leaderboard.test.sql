\set ON_ERROR_STOP on
-- rack_leaderboard: windows, patches by the scoreboard's rules, titles.
-- Runs as the superuser to set up settled matches directly, then cleans up.

insert into auth.users (id, email, raw_user_meta_data) values
  ('e1000000-0000-0000-0000-000000000001','a@l','{"name":"Ace"}'::jsonb),
  ('e1000000-0000-0000-0000-000000000002','b@l','{"name":"Bo"}'::jsonb);
insert into public.rooms (id, code, name, created_by)
values ('e2000000-0000-0000-0000-000000000001','LEAD','Lb','e1000000-0000-0000-0000-000000000001');

-- m1: 8-ball, Ace sweeps Bo 3-0 with a break & run (last month).
-- m2: 8-ball, Ace beats Bo 3-1, Bo's race 4 → hill is 3, so 1 < 3: mini-sweep (this month).
-- m3: 8-ball, Bo wins by Ace's forfeit on 0-0 → no sweep for Bo (this month).
-- m4: casual, ignored.
insert into public.matches (id, room_id, game_type, status, is_casual, player_ids, winner_id, ended_at, finalized_at, live_state) values
 ('e3000000-0000-0000-0000-000000000001','e2000000-0000-0000-0000-000000000001','8-ball','complete',false,
   array['e1000000-0000-0000-0000-000000000001','e1000000-0000-0000-0000-000000000002']::uuid[],
   'e1000000-0000-0000-0000-000000000001', now() - interval '40 days', now(), '{"forfeitedBy":null}'),
 ('e3000000-0000-0000-0000-000000000002','e2000000-0000-0000-0000-000000000001','8-ball','complete',false,
   array['e1000000-0000-0000-0000-000000000001','e1000000-0000-0000-0000-000000000002']::uuid[],
   'e1000000-0000-0000-0000-000000000001', now() - interval '1 day', now(), '{"forfeitedBy":null}'),
 ('e3000000-0000-0000-0000-000000000003','e2000000-0000-0000-0000-000000000001','8-ball','complete',false,
   array['e1000000-0000-0000-0000-000000000001','e1000000-0000-0000-0000-000000000002']::uuid[],
   'e1000000-0000-0000-0000-000000000002', now() - interval '1 day', now(), '{"forfeitedBy":0}'),
 ('e3000000-0000-0000-0000-000000000004','e2000000-0000-0000-0000-000000000001','8-ball','complete',true,
   array['e1000000-0000-0000-0000-000000000001','e1000000-0000-0000-0000-000000000002']::uuid[],
   'e1000000-0000-0000-0000-000000000001', now() - interval '1 day', now(), '{"forfeitedBy":null}');
insert into public.match_players (match_id, user_id, score, race_to, break_and_runs) values
 ('e3000000-0000-0000-0000-000000000001','e1000000-0000-0000-0000-000000000001',3,3,1),
 ('e3000000-0000-0000-0000-000000000001','e1000000-0000-0000-0000-000000000002',0,4,0),
 ('e3000000-0000-0000-0000-000000000002','e1000000-0000-0000-0000-000000000001',3,3,0),
 ('e3000000-0000-0000-0000-000000000002','e1000000-0000-0000-0000-000000000002',1,4,0),
 ('e3000000-0000-0000-0000-000000000003','e1000000-0000-0000-0000-000000000001',0,3,0),
 ('e3000000-0000-0000-0000-000000000003','e1000000-0000-0000-0000-000000000002',0,4,0),
 ('e3000000-0000-0000-0000-000000000004','e1000000-0000-0000-0000-000000000001',3,3,0),
 ('e3000000-0000-0000-0000-000000000004','e1000000-0000-0000-0000-000000000002',0,4,0);
insert into public.tournaments (room_id, name, game_type, status, winner_id, completed_at)
values ('e2000000-0000-0000-0000-000000000001','Cup','8-ball','complete','e1000000-0000-0000-0000-000000000002', now() - interval '1 day');

set role anon;
select 'all time: Ace 2-1 with a sweep, a mini-sweep and a B&R' t,
       (select played = 3 and wins = 2 and losses = 1 and sweeps = 1 and mini_sweeps = 1 and break_and_runs = 1
          from public.rack_leaderboard() where user_id = 'e1000000-0000-0000-0000-000000000001') ok;
select 'a forfeit win is not a sweep; titles counted' t,
       (select wins = 1 and sweeps = 0 and titles = 1
          from public.rack_leaderboard() where user_id = 'e1000000-0000-0000-0000-000000000002') ok;
select 'the window drops last month' t,
       (select played = 2 and sweeps = 0 and mini_sweeps = 1
          from public.rack_leaderboard(now() - interval '7 days', null, null, null)
         where user_id = 'e1000000-0000-0000-0000-000000000001') ok;
select 'filter to one player' t,
       (select count(*) = 1 from public.rack_leaderboard(null, null, '8-ball', 'e1000000-0000-0000-0000-000000000002')) ok;
select '9-ball filter excludes 8-ball matches' t,
       (select coalesce(sum(played), 0) = 0 from public.rack_leaderboard(null, null, '9-ball', null)) ok;

reset role;
delete from public.rooms where id = 'e2000000-0000-0000-0000-000000000001';
delete from auth.users where id in ('e1000000-0000-0000-0000-000000000001','e1000000-0000-0000-0000-000000000002');
