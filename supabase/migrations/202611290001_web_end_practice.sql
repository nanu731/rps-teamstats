-- Practice completion tracks station signoff separately from the last shared snapshot.
begin;

alter table public.web_sessions add column practice_ended_at timestamptz,
  add check (practice_ended_at is null or kind='practice');
alter table team_private.web_spot_hoop_recorders
  add column confirmed boolean not null default false,
  add column station_version uuid not null default gen_random_uuid();

-- Only show stations present in the snapshot the caller is allowed to read.
create function team_private.web_practice_finish_info(s public.web_sessions, doc jsonb)
returns jsonb language sql stable set search_path=pg_catalog as $$
 select jsonb_build_object('ended_at',s.practice_ended_at,'revision',s.revision,
   'pending_hoops',coalesce(jsonb_agg(r.hoop order by r.hoop) filter(where not r.confirmed),'[]'),
   'confirmed_hoops',coalesce(jsonb_agg(r.hoop order by r.hoop) filter(where r.confirmed),'[]'),
   'hoop_versions',coalesce(jsonb_object_agg(r.hoop,r.station_version)
       filter(where r.recorder_user_id=team_private.actor()),'{}'))
 from team_private.web_spot_hoop_recorders r
 where r.team_id=s.team_id and r.session_id=s.id
   and r.hoop in (select team_private.web_spot_hoop(o) from jsonb_array_elements(doc#>'{session,observations}') o)
$$;
revoke all on function team_private.web_practice_finish_info(public.web_sessions,jsonb) from public,anon,authenticated;

do $$
declare def text; marker text;
begin
 def:=pg_get_functiondef('public.web_session_state(uuid,uuid)'::regprocedure);
 marker:='return jsonb_build_object(''session'',to_jsonb(s),''document'',d,';
 if cardinality(string_to_array(def,marker))<>2 then raise exception 'Unexpected web session state'; end if;
 execute replace(def,marker,
   'return case when s.kind=''practice'' then jsonb_build_object(''practice_finish'',team_private.web_practice_finish_info(s,d)) else ''{}''::jsonb end || '||substr(marker,8));

 -- Keep saved-batch replay ahead of the guard so an unknown HTTP outcome remains recoverable.
 def:=pg_get_functiondef('public.web_save_spot_hoop(uuid,uuid,text,integer,jsonb,uuid)'::regprocedure);
 marker:='select sn.document into strict document from public.web_session_snapshots sn where sn.id=s.current_snapshot_id;';
 if cardinality(string_to_array(def,marker))<>2 then raise exception 'Unexpected station save'; end if;
 execute replace(def,marker,$guard$
 if exists(select 1 from team_private.web_spot_hoop_recorders r where r.team_id=p_team_id
   and r.session_id=s.id and r.hoop=p_hoop and r.confirmed) then
   raise exception 'Reopen this hoop before recording a correction' using errcode='PT409';
 end if;
 if s.practice_ended_at is not null and not exists(select 1 from team_private.web_spot_hoop_recorders r
   where r.team_id=p_team_id and r.session_id=s.id and r.hoop=p_hoop) then
   raise exception 'Practice has ended. Only previously started hoops can finish saving.' using errcode='PT409';
 end if;
 $guard$||marker);

 def:=pg_get_functiondef('public.web_take_over_spot_hoop(uuid,uuid,text,bigint)'::regprocedure);
 marker:='update team_private.web_spot_hoop_recorders set recorder_user_id=actor';
 if cardinality(string_to_array(def,marker))<>2 then raise exception 'Unexpected hoop handoff'; end if;
 execute replace(def,marker,marker||',confirmed=false,station_version=gen_random_uuid()');
end $$;

create function public.web_practice_finish_status(p_team_id uuid,p_session_id uuid)
returns jsonb language sql security definer set search_path=pg_catalog as $$
 select public.web_session_state(p_team_id,p_session_id)->'practice_finish'
$$;

create function public.web_end_practice(p_team_id uuid,p_session_id uuid,p_expected_revision bigint,
  p_allow_pending boolean,p_expected_pending text[] default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare s public.web_sessions; actor uuid; ar bigint; doc jsonb; info jsonb;
begin
 select access_revision into ar from public.teams where id=p_team_id for update;
 actor:=team_private.command_actor(p_team_id,ar);
 if not team_private.web_permission(p_team_id,'append_shared_activity') then
   raise exception 'Practice staff access required' using errcode='42501'; end if;
 select * into s from public.web_sessions where team_id=p_team_id and id=p_session_id and kind='practice' for update;
 if not found then raise exception 'Practice unavailable' using errcode='42501'; end if;
 select document into doc from public.web_session_snapshots where id=s.accepted_snapshot_id;
 info:=team_private.web_practice_finish_info(s,doc);
 if s.practice_ended_at is not null then return info; end if;
 if s.current_snapshot_id is distinct from s.accepted_snapshot_id or doc is null then
   raise exception 'Save the practice to the team before ending it' using errcode='PT409'; end if;
 if s.revision is distinct from p_expected_revision then
   raise exception 'The practice changed. Check the latest hoop saves.' using errcode='PT409'; end if;
 if info->'pending_hoops'<>'[]'::jsonb and (p_allow_pending is not true or
    info->'pending_hoops' is distinct from to_jsonb(array(select k from unnest(p_expected_pending) k order by k))) then
   raise exception 'A hoop still needs to confirm its shots. Check the waiting hoops.' using errcode='PT409'; end if;
 update public.web_sessions set practice_ended_at=clock_timestamp(),updated_at=clock_timestamp()
 where team_id=p_team_id and id=s.id returning * into s;
 perform team_private.audit(p_team_id,actor,'web_session.end_practice',s.id);
 return jsonb_set(info,'{ended_at}',to_jsonb(s.practice_ended_at));
end $$;

create function team_private.web_station_confirmation(t uuid,sid uuid,k text,n integer,v uuid,done boolean)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare s public.web_sessions; station team_private.web_spot_hoop_recorders; actor uuid;
 ar bigint; current_doc jsonb; shared_doc jsonb; saved_count integer; shared_count integer;
begin
 select access_revision into ar from public.teams where id=t for update;
 actor:=team_private.command_actor(t,ar);
 if not team_private.web_permission(t,'spot_hoop_shared') then
   raise exception 'Practice recording access required' using errcode='42501'; end if;
 select * into s from public.web_sessions where team_id=t and id=sid and kind='practice' for update;
 if not found then raise exception 'Practice unavailable' using errcode='42501'; end if;
 select * into station from team_private.web_spot_hoop_recorders where team_id=t and session_id=sid and hoop=k for update;
 if not found or station.recorder_user_id<>actor then
   raise exception 'Only this hoop recorder can confirm its shots' using errcode='42501'; end if;
 if v is distinct from station.station_version then
   raise exception 'This hoop changed. Open its latest saved version.' using errcode='PT409'; end if;
 select document into current_doc from public.web_session_snapshots where id=s.current_snapshot_id;
 select document into shared_doc from public.web_session_snapshots where id=s.accepted_snapshot_id;
 select count(*) into saved_count from jsonb_array_elements(current_doc#>'{session,observations}') o where team_private.web_spot_hoop(o)=k;
 select count(*) into shared_count from jsonb_array_elements(shared_doc#>'{session,observations}') o where team_private.web_spot_hoop(o)=k;
 if n is distinct from saved_count or shared_count<>saved_count or shared_count=0 then
   raise exception 'Save all hoop entries to the team and check the totals first' using errcode='PT409'; end if;
 if station.confirmed<>done then
   update team_private.web_spot_hoop_recorders set confirmed=done,
     station_version=case when done then station_version else gen_random_uuid() end
   where team_id=t and session_id=sid and hoop=k;
   perform team_private.audit(t,actor,case when done then 'web_session.confirm_hoop' else 'web_session.reopen_hoop' end,sid);
 end if;
 return team_private.web_practice_finish_info(s,shared_doc);
end $$;
revoke all on function team_private.web_station_confirmation(uuid,uuid,text,integer,uuid,boolean) from public,anon,authenticated;

create function public.web_confirm_practice_hoop(p_team_id uuid,p_session_id uuid,p_hoop text,p_expected_count integer,p_expected_version uuid)
returns jsonb language sql security definer set search_path=pg_catalog as $$
 select team_private.web_station_confirmation(p_team_id,p_session_id,p_hoop,p_expected_count,p_expected_version,true)
$$;
create function public.web_reopen_practice_hoop(p_team_id uuid,p_session_id uuid,p_hoop text,p_expected_count integer,p_expected_version uuid)
returns jsonb language sql security definer set search_path=pg_catalog as $$
 select team_private.web_station_confirmation(p_team_id,p_session_id,p_hoop,p_expected_count,p_expected_version,false)
$$;
revoke all on function public.web_end_practice(uuid,uuid,bigint,boolean,text[]),public.web_practice_finish_status(uuid,uuid),
 public.web_confirm_practice_hoop(uuid,uuid,text,integer,uuid),public.web_reopen_practice_hoop(uuid,uuid,text,integer,uuid) from public,anon,authenticated;
grant execute on function public.web_end_practice(uuid,uuid,bigint,boolean,text[]),public.web_practice_finish_status(uuid,uuid),
 public.web_confirm_practice_hoop(uuid,uuid,text,integer,uuid),public.web_reopen_practice_hoop(uuid,uuid,text,integer,uuid) to authenticated;
notify pgrst,'reload schema';
commit;
