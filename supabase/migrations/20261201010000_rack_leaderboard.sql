-- ===========================================================================
-- Rack Up — leaderboard over any window, and per-player patch counts
-- ===========================================================================
-- `player_stats` is a lifetime running total, so it can't answer "who's
-- winning this season". This reads the settled match lines instead, bounded
-- by when each match ended, and derives patches with the same rules the
-- scoreboard uses (lib/rack/rules/match.ts → earnedPatches):
--
--   · sweep       — won, opponent finished on 0
--   · mini-sweep  — won, opponent never reached the hill
--                   (race−1 racks in 8-ball, race−10 points in 9-ball)
--   · neither counts when the match ended by forfeit
--
-- Casual matches and anything not yet settled into the record books are
-- left out, exactly like lifetime stats. Read-only; safe to run more than once.
-- ===========================================================================

create or replace function public.rack_leaderboard(
  p_from timestamptz default null,
  p_to   timestamptz default null,
  p_game text        default null,
  p_user uuid        default null
)
returns table (
  user_id         uuid,
  name            text,
  avatar_url      text,
  is_guest        boolean,
  played          bigint,
  wins            bigint,
  losses          bigint,
  sweeps          bigint,
  mini_sweeps     bigint,
  break_and_runs  bigint,
  eight_on_breaks bigint,
  nine_on_snaps   bigint,
  titles          bigint
)
language sql
stable
security definer
set search_path = public
as $$
  with lines as (
    select me.user_id,
           m.game_type,
           m.winner_id,
           (m.live_state ->> 'forfeitedBy') is not null as forfeited,
           me.break_and_runs,
           me.eight_on_breaks,
           opp.score   as opp_score,
           opp.race_to as opp_race
    from public.match_players me
    join public.matches m on m.id = me.match_id
    join public.match_players opp on opp.match_id = me.match_id and opp.user_id <> me.user_id
    where m.status = 'complete'
      and not coalesce(m.is_casual, false)
      and m.finalized_at is not null
      and (p_from is null or m.ended_at >= p_from)
      and (p_to   is null or m.ended_at <  p_to)
      and (p_game is null or m.game_type = p_game)
      and (p_user is null or me.user_id = p_user)
  ),
  agg as (
    select l.user_id,
           count(*)                                                     as played,
           count(*) filter (where l.winner_id = l.user_id)              as wins,
           count(*) filter (where l.winner_id is not null
                              and l.winner_id <> l.user_id)             as losses,
           count(*) filter (where l.winner_id = l.user_id and not l.forfeited
                              and l.opp_score = 0)                      as sweeps,
           count(*) filter (where l.winner_id = l.user_id and not l.forfeited
                              and l.opp_score > 0
                              and l.opp_score < case when l.game_type = '9-ball'
                                                     then greatest(0, l.opp_race - 10)
                                                     else greatest(0, l.opp_race - 1) end)
                                                                        as mini_sweeps,
           coalesce(sum(l.break_and_runs), 0)                           as break_and_runs,
           -- The scoreboard keeps one "on the break" counter; which patch it
           -- is depends on the game.
           coalesce(sum(l.eight_on_breaks) filter (where l.game_type = '8-ball'), 0) as eight_on_breaks,
           coalesce(sum(l.eight_on_breaks) filter (where l.game_type = '9-ball'), 0) as nine_on_snaps
    from lines l
    group by l.user_id
  ),
  titles as (
    select t.winner_id as user_id, count(*) as titles
    from public.tournaments t
    where t.status = 'complete'
      and t.winner_id is not null
      and (p_from is null or t.completed_at >= p_from)
      and (p_to   is null or t.completed_at <  p_to)
      and (p_game is null or t.game_type = p_game)
      and (p_user is null or t.winner_id = p_user)
    group by t.winner_id
  )
  select p.id, p.name, p.avatar_url, p.is_guest,
         coalesce(a.played, 0), coalesce(a.wins, 0), coalesce(a.losses, 0),
         coalesce(a.sweeps, 0), coalesce(a.mini_sweeps, 0),
         coalesce(a.break_and_runs, 0)::bigint, coalesce(a.eight_on_breaks, 0)::bigint,
         coalesce(a.nine_on_snaps, 0)::bigint,
         coalesce(t.titles, 0)
  from public.profiles p
  left join agg a on a.user_id = p.id
  left join titles t on t.user_id = p.id
  where a.user_id is not null or t.user_id is not null
  order by coalesce(a.wins, 0) desc, coalesce(t.titles, 0) desc, coalesce(a.played, 0) asc, p.name;
$$;

comment on function public.rack_leaderboard(timestamptz, timestamptz, text, uuid) is
  'Wins, losses, patches and tournament titles per player for matches ended in [p_from, p_to). Casual and unsettled matches excluded.';

grant execute on function public.rack_leaderboard(timestamptz, timestamptz, text, uuid) to anon, authenticated;

notify pgrst, 'reload schema';
