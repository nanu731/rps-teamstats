begin;

-- The membership check locks the team and session, so PostgREST must allow a read-write transaction.
-- Assignment pickers see only eligible accounts and approved display names.
create function public.web_session_staff(p_team_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid := team_private.member_actor(p_team_id);
begin
  if not team_private.has_capability(p_team_id,actor,'sessions.manage') then
    raise exception 'Session management required' using errcode='42501';
  end if;
  return (select coalesce(jsonb_agg(to_jsonb(staff) order by staff.label,staff.id),'[]'::jsonb)
    from (
      select u.id, coalesce(case when u.id=t.owner_auth_uuid then 'Team owner' end,
        r.first_name||' '||r.last_name,'Verified staff · '||left(u.id::text,8)) as label,
        team_private.has_capability(p_team_id,u.id,'sessions.record') as record,
        team_private.has_capability(p_team_id,u.id,'sessions.clock') as clock
      from public.teams t
      join lateral (select t.owner_auth_uuid as id union select m.user_id from public.team_memberships m
        where m.team_id=t.id and m.status='active') u on true
      left join lateral (select j.first_name,j.last_name from public.web_join_requests j
        where j.team_id=t.id and j.user_id=u.id and j.status='approved' order by j.created_at desc,j.id limit 1) r on true
      where t.id=p_team_id and team_private.is_active(t.id,u.id)
        and (team_private.has_capability(t.id,u.id,'sessions.record') or team_private.has_capability(t.id,u.id,'sessions.clock'))
      order by label,u.id limit 200
    ) staff);
end $$;

create function public.web_team_work(p_team_id uuid) returns jsonb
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
    select 'chart'::text as kind, s.game_id as target, s.title, s.session_date as date,
      case when record_session and s.recorder_user_id=actor then 'assigned' else 'clock' end as reason,
      null::text as hoop, s.updated_at as saved_at, s.id as session
    from public.web_sessions s where s.team_id=p_team_id and s.kind='game'
      and s.status='draft' and s.session_date>=current_date and
      ((record_session and s.recorder_user_id=actor) or (run_clock and s.clock_user_id=actor))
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

revoke all on function public.web_session_staff(uuid),public.web_team_work(uuid) from public,anon,authenticated;
grant execute on function public.web_session_staff(uuid),public.web_team_work(uuid) to authenticated;
notify pgrst,'reload schema';
commit;
