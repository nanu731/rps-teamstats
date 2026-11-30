begin;

-- A confirmation pins a saved source. Corrections create new source identities and leave the prior confirmations intact.
create table team_private.web_game_finishes (
  team_id uuid not null, game_id uuid not null, role text not null check(role in ('box','chart')),
  box_version_id uuid references public.stat_versions(id),
  chart_snapshot_id uuid references public.web_session_snapshots(id),
  source_id uuid generated always as (coalesce(box_version_id,chart_snapshot_id)) stored,
  actor_id uuid not null references auth.users(id), actor_name text,
  confirmed_at timestamptz not null default clock_timestamp(),
  participation jsonb not null, game_roster jsonb not null,
  confirmation_id bigint generated always as identity, review_token text not null,
  primary key(game_id,role,confirmation_id),
  foreign key(team_id,game_id) references public.games(team_id,id),
  check((role='box')=(box_version_id is not null) and (role='chart')=(chart_snapshot_id is not null))
);
revoke all on team_private.web_game_finishes from public,anon,authenticated;

create function team_private.web_game_sources(g public.games) returns jsonb
language sql stable set search_path=pg_catalog as $$
 select jsonb_build_object(
  'box',(select jsonb_build_object('version_id',v.id,'records',v.records)
    from public.stat_datasets d join public.stat_versions v
      on v.id=d.published_version_id and v.dataset_id=d.id and v.team_id=d.team_id and v.game_id=d.game_id
    where d.team_id=g.team_id and d.game_id=g.id and d.dataset_type='box_scores' and v.status='published'),
  'chart',(select jsonb_build_object('snapshot_id',s.accepted_snapshot_id,'id',s.id,'title',x.document#>>'{session,title}',
    'players',x.document#>'{session,players}','events',(select coalesce(jsonb_agg(event order by n),'[]') from (
      select distinct on (c->>'eventID') c->'after' event,n from jsonb_array_elements(x.document#>'{session,changes}')
      with ordinality h(c,n) order by c->>'eventID',n desc) latest where event<>'null'))
    from public.web_sessions s join public.web_session_snapshots x
      on x.id=s.accepted_snapshot_id and x.team_id=s.team_id and x.session_id=s.id
    where s.team_id=g.team_id and s.game_id=g.id and s.kind='game' and s.box_shooting))
$$;

create function team_private.web_recorded_players(box jsonb, chart jsonb) returns text[]
language sql immutable set search_path=pg_catalog as $$
 select coalesce(array_agg(distinct player order by player),'{}') from (
   select lower(r->>'playerID') player from jsonb_array_elements(box->'records') r
   where exists(select 1 from jsonb_each_text(r->'values') stat where nullif(stat.value,'')::numeric>0)
   union
   select lower(e->>'playerID') from jsonb_array_elements(chart->'events') e
   where e->>'team'='ours' and (e->>'kind'='event' or
     (e->>'kind' in ('shot','freeThrow') and jsonb_typeof(e->'made')='boolean'))
 ) played where player is not null
$$;

create function team_private.web_zero_players(roster jsonb, box jsonb, chart jsonb) returns text[]
language sql immutable set search_path=pg_catalog as $$
 select coalesce(array_agg(lower(p->>'id') order by lower(p->>'id')),'{}')
 from jsonb_array_elements(roster) p where (p->>'available')::boolean
   and not (lower(p->>'id')=any(team_private.web_recorded_players(box,chart)))
$$;

create function team_private.web_game_report_data(g public.games) returns jsonb
language plpgsql stable set search_path=pg_catalog as $$
declare
 sources jsonb; f team_private.web_game_finishes; box jsonb; chart jsonb;
 choices jsonb:='{}'; zero_decisions jsonb:='{}'; roster jsonb:=g.game_roster; started boolean;
begin
 if g.game_roster is null then return null; end if;
 select exists(select 1 from team_private.web_game_finishes where team_id=g.team_id and game_id=g.id) into started;
 if started then
   sources:=team_private.web_game_sources(g);
   select * into f from team_private.web_game_finishes where team_id=g.team_id and game_id=g.id
     and role='chart' and chart_snapshot_id=(sources#>>'{chart,snapshot_id}')::uuid order by confirmation_id desc limit 1;
   if found then
     chart:=sources->'chart'||jsonb_build_object('actor_id',f.actor_id,'actor_name',f.actor_name,'confirmed_at',f.confirmed_at);
     roster:=f.game_roster;
   end if;
   select * into f from team_private.web_game_finishes where team_id=g.team_id and game_id=g.id
     and role='box' and box_version_id=(sources#>>'{box,version_id}')::uuid order by confirmation_id desc limit 1;
   -- The latest signoff covers this roster only while every zero-event player has an explicit decision.
   if found and f.game_roster=g.game_roster and
     f.participation ?& team_private.web_zero_players(g.game_roster,sources->'box',chart) then
     box:=sources->'box'||jsonb_build_object('actor_id',f.actor_id,'actor_name',f.actor_name,'confirmed_at',f.confirmed_at);
     roster:=f.game_roster;
     zero_decisions:=f.participation;
     choices:=zero_decisions;
   end if;
 end if;
 choices:=choices||coalesce((select jsonb_object_agg(player,'played'::text)
   from unnest(team_private.web_recorded_players(box,chart)) player),'{}');
 return jsonb_build_object('started',started,'status',case when box is not null and chart is not null then 'final'
   when box is not null or chart is not null then 'partial' else 'open' end,
   'game_roster',roster,'box',box,'chart',chart,'zero_decisions',zero_decisions,'participation',choices);
end $$;

create function public.web_game_report(p_team_id uuid,p_game_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=team_private.member_actor(p_team_id); g public.games;
begin
 select * into g from public.games where team_id=p_team_id and id=p_game_id and game_roster is not null;
 if not found then raise exception 'Rostered game unavailable' using errcode='42501'; end if;
 return team_private.web_game_report_data(g);
end $$;

create function team_private.web_end_review(g public.games,seat text,actor uuid) returns jsonb
language plpgsql stable set search_path=pg_catalog as $$
declare sources jsonb; box jsonb; chart jsonb; source uuid; revision bigint; zero_players jsonb:='[]'; token text;
begin
 if seat is null or seat not in ('box','chart') or g.game_roster is null or
   actor is distinct from (case seat when 'box' then g.box_user_id else g.chart_user_id end) or
   not team_private.game_seat_eligible(g.team_id,actor,seat) then
   raise exception 'Current game recorder required' using errcode='42501';
 end if;
 sources:=team_private.web_game_sources(g);
 if exists(select 1 from team_private.web_game_finishes f where f.team_id=g.team_id and f.game_id=g.id
   and f.actor_id=actor and f.role<>seat and f.source_id=case seat when 'box' then (sources#>>'{chart,snapshot_id}')::uuid
     else (sources#>>'{box,version_id}')::uuid end) then
   raise exception 'Two different recorders must confirm these sources' using errcode='42501'; end if;
 if seat='box' then
   source:=(sources#>>'{box,version_id}')::uuid; revision:=g.box_seat_revision; box:=sources->'box';
   if exists(select 1 from team_private.web_game_finishes f where f.team_id=g.team_id and f.game_id=g.id
     and f.chart_snapshot_id=(sources#>>'{chart,snapshot_id}')::uuid) then chart:=sources->'chart'; end if;
   zero_players:=to_jsonb(team_private.web_zero_players(g.game_roster,box,chart));
 else
   source:=(sources#>>'{chart,snapshot_id}')::uuid; revision:=g.chart_seat_revision;
 end if;
 token:=encode(sha256(convert_to(jsonb_build_array(g.id,seat,source,revision,chart->>'snapshot_id',g.game_roster)::text,'UTF8')),'hex');
 return jsonb_build_object('source_id',source,'seat_revision',revision,'review_token',token,
   'zero_player_ids',zero_players,'game_roster',g.game_roster);
end $$;

create function public.web_game_end_review(p_team_id uuid,p_game_id uuid,p_role text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=team_private.member_actor(p_team_id); g public.games;
begin
 select * into g from public.games where team_id=p_team_id and id=p_game_id for update;
 if not found then raise exception 'Game unavailable' using errcode='42501'; end if;
 return team_private.web_end_review(g,p_role,actor);
end $$;

create function public.web_end_game(p_team_id uuid,p_game_id uuid,p_role text,p_expected_source uuid,
 p_expected_seat_revision bigint,p_expected_review_token text,p_participation jsonb default '{}') returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=team_private.member_actor(p_team_id); g public.games; review jsonb;
 prior team_private.web_game_finishes; current_report jsonb; decisions jsonb; byline text;
begin
 select * into g from public.games where team_id=p_team_id and id=p_game_id for update;
 if not found then raise exception 'Game unavailable' using errcode='42501'; end if;
 review:=team_private.web_end_review(g,p_role,actor);
 if p_expected_source is null or p_expected_source is distinct from (review->>'source_id')::uuid or
   p_expected_seat_revision is distinct from (review->>'seat_revision')::bigint then
   raise exception 'Save your entries and review the current game before ending it' using errcode='PT409';
 end if;
 if jsonb_typeof(p_participation) is distinct from 'object' or octet_length(p_participation::text)>65536 then
   raise exception 'Invalid participation decisions' using errcode='22023'; end if;
 current_report:=team_private.web_game_report_data(g);
 if (current_report->p_role) <> 'null'::jsonb then
   select * into strict prior from team_private.web_game_finishes where team_id=p_team_id and game_id=p_game_id
     and role=p_role and source_id=p_expected_source order by confirmation_id desc limit 1;
   if prior.review_token is distinct from p_expected_review_token or prior.actor_id<>actor or prior.participation<>p_participation then
     raise exception 'This source was already confirmed with different details' using errcode='PT409'; end if;
   return current_report;
 end if;
 if p_expected_review_token is distinct from review->>'review_token' then
   raise exception 'The game changed. Review the current players and saved entries.' using errcode='PT409'; end if;
 select coalesce(jsonb_agg(k order by k),'[]') into decisions from jsonb_object_keys(p_participation) k;
 if decisions<>review->'zero_player_ids' or exists(select 1 from jsonb_each(p_participation) v
   where v.value not in ('"played"'::jsonb,'"dnp"'::jsonb)) then
   raise exception 'Choose played or DNP for each eligible player without a recorded event' using errcode='22023'; end if;
 select r.first_name||' '||r.last_name into byline from public.web_join_requests r
   where r.team_id=p_team_id and r.user_id=actor and r.status='approved';
 insert into team_private.web_game_finishes(team_id,game_id,role,box_version_id,chart_snapshot_id,actor_id,actor_name,participation,game_roster,review_token)
 values(p_team_id,p_game_id,p_role,case when p_role='box' then p_expected_source end,
   case when p_role='chart' then p_expected_source end,actor,byline,p_participation,g.game_roster,p_expected_review_token);
 perform team_private.audit(p_team_id,actor,'web_game.ended_'||p_role,p_game_id,p_expected_source::text);
 return team_private.web_game_report_data(g);
end $$;

revoke all on function team_private.web_game_sources(public.games),team_private.web_recorded_players(jsonb,jsonb),
 team_private.web_zero_players(jsonb,jsonb,jsonb),team_private.web_game_report_data(public.games),team_private.web_end_review(public.games,text,uuid),
 public.web_game_report(uuid,uuid),public.web_game_end_review(uuid,uuid,text),
 public.web_end_game(uuid,uuid,text,uuid,bigint,text,jsonb) from public,anon,authenticated;
grant execute on function public.web_game_report(uuid,uuid), public.web_game_end_review(uuid,uuid,text),
 public.web_end_game(uuid,uuid,text,uuid,bigint,text,jsonb) to authenticated;

-- Before the first finish, keep normal team-save visibility. After that, expose only confirmed sources.
do $$
declare body text:=pg_get_functiondef('public.web_results(uuid,uuid,uuid)'::regprocedure);
 game_marker text:='g.game_roster from public.games'; box_marker text:='and v.status=''published''';
 chart_marker text:='where s.team_id=p_team_id and s.kind=''game''';
begin
 if cardinality(string_to_array(body,game_marker))<>2 or cardinality(string_to_array(body,box_marker))<>2
     or cardinality(string_to_array(body,chart_marker))<>2 then raise exception 'Unexpected results projection'; end if;
 body:=replace(body,game_marker,'g.game_roster,team_private.web_game_report_data(g) as finish_report from public.games');
 body:=replace(body,box_marker,box_marker||' and (d.dataset_type<>''box_scores'' or not coalesce((g.finish_report->>''started'')::boolean,false) or v.id=(g.finish_report#>>''{box,version_id}'')::uuid)');
 execute replace(body,chart_marker,chart_marker||' and (not coalesce((g.finish_report->>''started'')::boolean,false) or s.accepted_snapshot_id=(g.finish_report#>>''{chart,snapshot_id}'')::uuid)');
end $$;
notify pgrst,'reload schema';
commit;
