begin;

create or replace function team_private.game_seat_eligible(t uuid,u uuid,seat text) returns boolean
language sql stable security definer set search_path=pg_catalog as $$
  select u is not null and seat in ('box','chart') and team_private.is_active(t,u)
    and (team_private.is_owner(t,u) or exists(select 1 from public.team_memberships
      where team_id=t and user_id=u and status='active' and web_role in ('coach','manager')))
    and team_private.has_capability(t,u,case seat when 'box' then 'stats.record' else 'sessions.record' end)
    and team_private.has_capability(t,u,case seat when 'box' then 'stats.publish' else 'sessions.publish' end)
$$;

create or replace function public.web_game_seat_candidates(p_team_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=team_private.member_actor(p_team_id);
begin
  if not team_private.is_owner(p_team_id,actor) then raise exception 'Owner required' using errcode='42501'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(c) order by c.label,c.id),'[]'::jsonb) from (
    select id,team_private.game_seat_name(p_team_id,id) as label,
      team_private.game_seat_eligible(p_team_id,id,'box') as box,team_private.game_seat_eligible(p_team_id,id,'chart') as chart from (
        select owner_auth_uuid as id from public.teams where id=p_team_id union
        select user_id from public.team_memberships where team_id=p_team_id and status='active' and web_role in ('coach','manager')
      ) ids
    ) c where c.box or c.chart);
end $$;

create or replace function public.web_team_work(p_team_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare
  actor uuid := team_private.member_actor(p_team_id);
  is_owner boolean := team_private.is_owner(p_team_id,actor);
  record_session boolean := team_private.has_capability(p_team_id,actor,'sessions.record');
  run_clock boolean := team_private.has_capability(p_team_id,actor,'sessions.clock');
  review_session boolean := team_private.has_capability(p_team_id,actor,'sessions.review');
  reopen_session boolean := team_private.has_capability(p_team_id,actor,'sessions.reopen');
  review_stats boolean := team_private.has_capability(p_team_id,actor,'stats.review');
  reopen_stats boolean := team_private.has_capability(p_team_id,actor,'datasets.reopen');
begin
  return (with work as (
    select seat.kind, g.id as target, g.opponent as title, g.date, 'assigned'::text as reason,
      null::text as hoop, coalesce(s.updated_at,g.created_at) as saved_at, s.id as session
    from public.games g
    cross join lateral (values ('box',g.box_user_id),('chart',g.chart_user_id)) seat(kind,holder)
    left join public.web_sessions s on seat.kind='chart' and s.team_id=g.team_id and s.game_id=g.id and s.box_shooting
    where g.team_id=p_team_id and g.game_roster is not null and g.date>=current_date and seat.holder=actor
      and team_private.game_seat_eligible(p_team_id,actor,seat.kind)
    union all
    select 'chart',s.game_id,s.title,s.session_date,
      case when g.game_roster is null and record_session and s.recorder_user_id=actor then 'assigned' else 'clock' end,
      null,s.updated_at,s.id
    from public.web_sessions s join public.games g on g.team_id=s.team_id and g.id=s.game_id
    where s.team_id=p_team_id and s.kind='game' and s.status='draft' and s.session_date>=current_date and
      ((g.game_roster is null and record_session and s.recorder_user_id=actor) or
       (run_clock and s.clock_user_id=actor and (g.game_roster is null or g.chart_user_id is distinct from actor
        or not team_private.game_seat_eligible(p_team_id,actor,'chart'))))
    union all
    select 'practice',s.id,s.title,s.session_date,'assigned',h.hoop,s.updated_at,s.id
    from public.web_sessions s join team_private.web_spot_hoop_recorders h
      on h.team_id=s.team_id and h.session_id=s.id
    where s.team_id=p_team_id and s.status='draft' and s.session_date>=current_date and record_session
      and h.recorder_user_id=actor
    union all
    select case when s.kind='game' then 'chart' else 'practice' end,coalesce(s.game_id,s.id),s.title,s.session_date,
      case when s.edit_requested_by is not null and reopen_session and (is_owner or s.edit_requested_by<>actor)
        then 'correction' else 'review' end,null,s.updated_at,s.id
    from public.web_sessions s where s.team_id=p_team_id and
      ((s.status='submitted' and review_session) or
       (s.edit_requested_by is not null and reopen_session and (is_owner or s.edit_requested_by<>actor)))
    union all
    select 'review',g.id,g.opponent,g.date,'review',null,max(v.updated_at),null
    from public.stat_versions v join public.games g on g.team_id=v.team_id and g.id=v.game_id
    where v.team_id=p_team_id and v.status='submitted' and review_stats
    group by g.id,g.opponent,g.date
    union all
    select 'review',g.id,g.opponent,g.date,'correction',null,max(e.created_at),null
    from public.stat_edit_requests e join public.stat_versions v on v.team_id=e.team_id and v.id=e.source_version_id
    join public.games g on g.team_id=v.team_id and g.id=v.game_id
    where e.team_id=p_team_id and e.status='pending' and reopen_stats and (is_owner or e.requester_user_id<>actor)
    group by g.id,g.opponent,g.date
  )
  select coalesce(jsonb_agg(to_jsonb(w) order by (w.reason in ('assigned','clock')) desc,w.date,w.target,w.reason,w.hoop,w.session),'[]'::jsonb)
  from (select * from work order by (reason in ('assigned','clock')) desc,date,target,reason,hoop,session limit 25) w);
end $$;

notify pgrst,'reload schema';
commit;
