begin;

alter table public.games
  add column box_user_id uuid references auth.users(id),
  add column chart_user_id uuid references auth.users(id),
  add column box_seat_revision bigint not null default 0,
  add column chart_seat_revision bigint not null default 0,
  add column initial_seats jsonb;

create function team_private.game_seat_eligible(t uuid,u uuid,seat text) returns boolean
language sql stable security definer set search_path=pg_catalog as $$
  select u is not null and seat in ('box','chart') and team_private.is_active(t,u)
    and (team_private.is_owner(t,u) or exists(select 1 from public.team_memberships
      where team_id=t and user_id=u and status='active' and web_role='manager'))
    and team_private.has_capability(t,u,case seat when 'box' then 'stats.record' else 'sessions.record' end)
    and team_private.has_capability(t,u,case seat when 'box' then 'stats.publish' else 'sessions.publish' end)
$$;
create function team_private.game_seat_name(t uuid,u uuid) returns text
language sql stable security definer set search_path=pg_catalog as $$
  select case when u is null then null else coalesce(
    (select first_name||' '||last_name from public.web_join_requests where team_id=t and user_id=u and status='approved'
      order by created_at desc,id limit 1),
    case when team_private.is_owner(t,u) then 'Team owner' else 'Manager · '||left(u::text,8) end) end
$$;
create function public.web_game_seat_candidates(p_team_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=team_private.member_actor(p_team_id);
begin
  if not team_private.is_owner(p_team_id,actor) then raise exception 'Owner required' using errcode='42501'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(c) order by c.label,c.id),'[]'::jsonb) from (
    select id,team_private.game_seat_name(p_team_id,id) as label,
      team_private.game_seat_eligible(p_team_id,id,'box') as box,team_private.game_seat_eligible(p_team_id,id,'chart') as chart from (
        select owner_auth_uuid as id from public.teams where id=p_team_id union
        select user_id from public.team_memberships where team_id=p_team_id and status='active' and web_role='manager'
      ) ids
    ) c where c.box or c.chart);
end $$;
create function public.web_game_seats(p_team_id uuid,p_game_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=team_private.member_actor(p_team_id); g public.games; owner boolean:=team_private.is_owner(p_team_id,actor);
begin
  select * into g from public.games where team_id=p_team_id and id=p_game_id and game_roster is not null;
  if not found then raise exception 'Game assignments unavailable' using errcode='42501'; end if;
  return jsonb_build_object('owner',owner,'candidates',case when owner then public.web_game_seat_candidates(p_team_id) else '[]'::jsonb end,
    'box',jsonb_build_object('user_id',g.box_user_id,'label',team_private.game_seat_name(p_team_id,g.box_user_id),
      'revision',g.box_seat_revision,'eligible',team_private.game_seat_eligible(p_team_id,actor,'box')),
    'chart',jsonb_build_object('user_id',g.chart_user_id,'label',team_private.game_seat_name(p_team_id,g.chart_user_id),
      'revision',g.chart_seat_revision,'eligible',team_private.game_seat_eligible(p_team_id,actor,'chart')));
end $$;
create function public.web_assign_game_seat(p_team_id uuid,p_game_id uuid,p_seat text,p_user_id uuid,p_expected_revision bigint) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=team_private.member_actor(p_team_id); g public.games; holder uuid; other_holder uuid; epoch bigint;
begin
  select * into g from public.games where team_id=p_team_id and id=p_game_id and game_roster is not null for update;
  if not found then raise exception 'Game assignments unavailable' using errcode='42501'; end if;
  if p_seat='box' then holder:=g.box_user_id; other_holder:=g.chart_user_id; epoch:=g.box_seat_revision;
  elsif p_seat='chart' then holder:=g.chart_user_id; other_holder:=g.box_user_id; epoch:=g.chart_seat_revision;
  else raise exception 'Choose a recording assignment' using errcode='22023'; end if;
  if not team_private.is_owner(p_team_id,actor) and (actor is distinct from p_user_id or holder is not null) then
    raise exception 'Only the owner can change an existing assignment' using errcode='42501'; end if;
  if p_user_id is not null and not team_private.game_seat_eligible(p_team_id,p_user_id,p_seat) then
    raise exception 'Eligible team manager required' using errcode='42501'; end if;
  if p_expected_revision is distinct from epoch or (p_user_id is not null and p_user_id=other_holder) then
    raise exception 'Assignments changed or the manager already has another seat' using errcode='PT409'; end if;
  if holder is distinct from p_user_id then
    if p_seat='box' then
      update public.games set box_user_id=p_user_id,box_seat_revision=epoch+1 where id=g.id;
    else
      update public.games set chart_user_id=p_user_id,chart_seat_revision=epoch+1 where id=g.id;
      -- The previous holder may still operate the separately assigned clock.
      update public.web_sessions set recorder_user_id=coalesce(p_user_id,recorder_user_id),
        assignment_revision=assignment_revision+1,updated_at=clock_timestamp() where team_id=p_team_id and game_id=g.id;
    end if;
    perform team_private.audit(p_team_id,actor,'game.seat.'||p_seat,g.id);
  end if;
  return public.web_game_seats(p_team_id,p_game_id);
end $$;

create function public.web_create_assigned_game(p_team_id uuid,p_game_id uuid,p_date date,p_opponent text,p_home_away text,
  p_game_type text,p_player_ids uuid[],p_box_user_id uuid,p_chart_user_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=team_private.statistics_actor(p_team_id); g public.games;
  initial jsonb:=jsonb_build_object('box',p_box_user_id,'chart',p_chart_user_id); existed boolean;
begin
  if (p_box_user_id is not null or p_chart_user_id is not null) and not team_private.is_owner(p_team_id,a) then
    raise exception 'Owner required to assign at creation' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_game_id::text,0));
  select exists(select 1 from public.games where id=p_game_id) into existed;
  perform public.web_create_rostered_game(p_team_id,p_game_id,p_date,p_opponent,p_home_away,p_game_type,p_player_ids);
  if existed then
    select * into strict g from public.games where team_id=p_team_id and id=p_game_id;
    if g.initial_seats is distinct from initial then raise exception 'Game setup changed' using errcode='PT409'; end if;
  else
    if p_box_user_id is not null then perform public.web_assign_game_seat(p_team_id,p_game_id,'box',p_box_user_id,0); end if;
    if p_chart_user_id is not null then perform public.web_assign_game_seat(p_team_id,p_game_id,'chart',p_chart_user_id,0); end if;
    update public.games set initial_seats=initial where id=p_game_id returning * into g;
  end if;
  return to_jsonb(g);
end $$;

-- All writable old box-score entry points either lock this version or insert/update a version.
-- Only direct team Save carries the new seat revision. Published history stays immutable.
create function team_private.game_box_write(t uuid,gid uuid,epoch bigint,require_epoch boolean) returns void
language plpgsql security definer set search_path=pg_catalog as $$
declare g public.games; actor uuid:=team_private.actor();
begin
  select * into g from public.games where team_id=t and id=gid and game_roster is not null for update;
  if not found then return; end if;
  if g.box_user_id is distinct from actor or not team_private.game_seat_eligible(t,actor,'box') then
    raise exception 'Current box-score manager required' using errcode='42501'; end if;
  if require_epoch and epoch is distinct from g.box_seat_revision then raise exception 'Reload the current box-score assignment' using errcode='PT409'; end if;
end $$;
create function team_private.game_box_version_guard() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
  if new.dataset_type='box_scores' then perform team_private.game_box_write(new.team_id,new.game_id,null,false); end if;
  return new;
end $$;
create trigger game_box_version_guard before insert or update on public.stat_versions
  for each row execute function team_private.game_box_version_guard();

do $$
declare d text; guarded text; marker text:='select * into v from public.stat_versions where team_id=p_team and id=p_id for update;';
  original regprocedure:='team_private.lock_stat(uuid,uuid,bigint)'::regprocedure;
  save_marker text:='source := team_private.lock_stat(p_team_id,(item->>''version_id'')::uuid,(item->>''expected_revision'')::bigint);';
begin
  d:=pg_get_functiondef(original);
  if cardinality(string_to_array(d,marker))<>2 then raise exception 'Unexpected statistic lock'; end if;
  guarded:=replace(d,marker,marker||$guard$
    if v.dataset_type='box_scores' then perform team_private.game_box_write(p_team,g,seat_revision,true); end if;
  $guard$);
  execute replace(guarded,'p_expected bigint)','p_expected bigint, seat_revision bigint)');
  execute 'create or replace function team_private.lock_stat(p_team uuid,p_id uuid,p_expected bigint) returns public.stat_versions
    language sql security definer set search_path=pg_catalog as ''select team_private.lock_stat(p_team,p_id,p_expected,null)''';
  d:=pg_get_functiondef('public.web_save_game_stats(uuid,uuid,jsonb)'::regprocedure);
  if cardinality(string_to_array(d,save_marker))<>2 then raise exception 'Unexpected game save'; end if;
  execute replace(d,save_marker,replace(save_marker,'::bigint);','::bigint,(item->>''seat_revision'')::bigint);'));
end $$;

-- Gate chart commands before receipt lookup and before the shared-save dispatcher.
create function team_private.game_chart_guard(t uuid,sid uuid,action text,args jsonb,doc jsonb) returns void
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid; g public.games; gid uuid;
begin
  if action in ('create','create_shared') then gid:=(args->>'game_id')::uuid;
  else select game_id into gid from public.web_sessions where team_id=t and id=sid; end if;
  if gid is null then return; end if;
  -- All team mutations take the team lock before the game lock.
  actor:=team_private.member_actor(t);
  select * into g from public.games where team_id=t and id=gid and game_roster is not null for update;
  if not found or action like 'clock_%' then return; end if;
  if action='assign' then
    if g.chart_user_id is null or (args->>'recorder_user_id')::uuid is distinct from g.chart_user_id then
      raise exception 'Change the shot recorder in game assignments' using errcode='42501'; end if;
    return;
  end if;
  if actor is distinct from g.chart_user_id or not team_private.game_seat_eligible(t,actor,'chart') then
    raise exception 'Current shot-chart manager required' using errcode='42501'; end if;
  if action in ('create','create_shared') then
    if (args->>'seat_revision')::bigint is distinct from g.chart_seat_revision then raise exception 'Reload the shot-chart assignment' using errcode='PT409'; end if;
    if doc#>'{session,courtBox}' is distinct from 'true'::jsonb then raise exception 'Use the game shot chart' using errcode='22023'; end if;
  end if;
end $$;
do $$
declare d text:=pg_get_functiondef('public.web_session_command(uuid,uuid,text,uuid,bigint,bigint,jsonb,jsonb)'::regprocedure);
  dispatch text:='if p_action in (''create_shared'',''save_shared'') then'; allowed text:='web_keys(p_argument,array[''game_id''])';
begin
  if cardinality(string_to_array(d,dispatch))<>2 or cardinality(string_to_array(d,allowed))<>2 then raise exception 'Unexpected chart command'; end if;
  d:=replace(d,dispatch,'perform team_private.game_chart_guard(p_team_id,p_session_id,p_action,p_argument,p_document);'||chr(10)||dispatch);
  execute replace(d,allowed,'web_keys(p_argument,array[''game_id'',''seat_revision''])');
end $$;
-- Native capture migrations are optional on the web-only baseline.
create function team_private.game_native_chart_guard() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
  if exists(select 1 from public.games where team_id=new.team_id and id=new.game_id and game_roster is not null) then
    raise exception 'Use the assigned game shot chart' using errcode='42501'; end if;
  return new;
end $$;
do $$ begin
  if to_regclass('team_private.shot_sessions') is not null then
    execute 'create trigger game_native_chart_guard before insert or update on team_private.shot_sessions
      for each row execute function team_private.game_native_chart_guard()';
  end if;
end $$;

revoke all on function team_private.game_seat_eligible(uuid,uuid,text),team_private.game_seat_name(uuid,uuid),
  team_private.game_box_write(uuid,uuid,bigint,boolean),team_private.game_box_version_guard(),
  team_private.lock_stat(uuid,uuid,bigint,bigint),team_private.game_chart_guard(uuid,uuid,text,jsonb,jsonb),
  team_private.game_native_chart_guard() from public,anon,authenticated;
revoke all on function public.web_game_seat_candidates(uuid),public.web_game_seats(uuid,uuid),
  public.web_assign_game_seat(uuid,uuid,text,uuid,bigint),public.web_create_assigned_game(uuid,uuid,date,text,text,text,uuid[],uuid,uuid) from public,anon,authenticated;
grant execute on function public.web_game_seat_candidates(uuid),public.web_game_seats(uuid,uuid),
  public.web_assign_game_seat(uuid,uuid,text,uuid,bigint),public.web_create_assigned_game(uuid,uuid,date,text,text,text,uuid[],uuid,uuid) to authenticated;
notify pgrst,'reload schema';
commit;
