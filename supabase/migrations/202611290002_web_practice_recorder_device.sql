-- A signed-in account may be open on two iPads. Only the tab that owns the live
-- recorder can certify that its local queue is empty.
begin;
alter table team_private.web_spot_hoop_recorders add column recording_device uuid;

create function team_private.web_use_practice_device(t uuid,sid uuid,k text,device uuid,
  allow_new boolean,transfer_closed boolean) returns void
language plpgsql security definer set search_path=pg_catalog as $$
declare ar bigint; actor uuid; r team_private.web_spot_hoop_recorders;
begin
 select access_revision into ar from public.teams where id=t for update;
 actor:=team_private.command_actor(t,ar);
 if not team_private.has_capability(t,actor,'sessions.record') then
   raise exception 'Practice recording access required' using errcode='42501'; end if;
 if device is null or not team_private.web_spot_valid_key(k) then
   raise exception 'This recording tab needs a valid device identifier' using errcode='22023'; end if;
 select * into r from team_private.web_spot_hoop_recorders where team_id=t and session_id=sid and hoop=k for update;
 if not found then
   if not allow_new then raise exception 'Start this hoop first' using errcode='PT409'; end if;
 elsif r.recorder_user_id<>actor then
   raise exception 'Another manager is recording this hoop' using errcode='42501';
 elsif r.recording_device is null or (r.confirmed and transfer_closed) then
   update team_private.web_spot_hoop_recorders set recording_device=device
   where team_id=t and session_id=sid and hoop=k;
 elsif r.recording_device<>device and not r.confirmed then
   raise exception 'Another iPad is recording this hoop. Save and finish there first.' using errcode='PT409';
 end if;
end $$;
revoke all on function team_private.web_use_practice_device(uuid,uuid,text,uuid,boolean,boolean) from public,anon,authenticated;

create function public.web_claim_practice_device(p_team_id uuid,p_session_id uuid,p_hoop text,p_device_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
begin
 perform team_private.web_use_practice_device(p_team_id,p_session_id,p_hoop,p_device_id,false,false);
 return public.web_practice_finish_status(p_team_id,p_session_id);
end $$;

create function public.web_save_practice_station(p_team_id uuid,p_session_id uuid,p_hoop text,p_expected_count integer,
 p_observations jsonb,p_command_id uuid,p_device_id uuid,p_share boolean)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare answer jsonb; prior_device text:=current_setting('teamstats.recording_device',true);
begin
 if p_share is null then raise exception 'Choose a save destination' using errcode='22023'; end if;
 perform team_private.web_use_practice_device(p_team_id,p_session_id,p_hoop,p_device_id,true,false);
 perform set_config('teamstats.recording_device',p_device_id::text,true);
 if p_share then
  answer:=public.web_save_shared_spot_hoop(p_team_id,p_session_id,p_hoop,p_expected_count,p_observations,p_command_id);
 else
  answer:=public.web_save_spot_hoop(p_team_id,p_session_id,p_hoop,p_expected_count,p_observations,p_command_id);
 end if;
 perform set_config('teamstats.recording_device',coalesce(prior_device,''),true);
 -- The first setup and its device reservation must commit together.
 update team_private.web_spot_hoop_recorders set recording_device=p_device_id
 where team_id=p_team_id and session_id=p_session_id and hoop=p_hoop and recording_device is null;
 return answer;
end $$;

create function public.web_confirm_practice_hoop(p_team_id uuid,p_session_id uuid,p_hoop text,p_expected_count integer,
 p_expected_version uuid,p_device_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
begin
 perform team_private.web_use_practice_device(p_team_id,p_session_id,p_hoop,p_device_id,false,false);
 return team_private.web_station_confirmation(p_team_id,p_session_id,p_hoop,p_expected_count,p_expected_version,true);
end $$;
create function public.web_reopen_practice_hoop(p_team_id uuid,p_session_id uuid,p_hoop text,p_expected_count integer,
 p_expected_version uuid,p_device_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
begin
 perform team_private.web_use_practice_device(p_team_id,p_session_id,p_hoop,p_device_id,false,true);
 return team_private.web_station_confirmation(p_team_id,p_session_id,p_hoop,p_expected_count,p_expected_version,false);
end $$;
revoke all on function public.web_confirm_practice_hoop(uuid,uuid,text,integer,uuid),public.web_reopen_practice_hoop(uuid,uuid,text,integer,uuid)
 from public,anon,authenticated;
revoke all on function public.web_confirm_practice_hoop(uuid,uuid,text,integer,uuid,uuid),
public.web_reopen_practice_hoop(uuid,uuid,text,integer,uuid,uuid),public.web_claim_practice_device(uuid,uuid,text,uuid),
public.web_save_practice_station(uuid,uuid,text,integer,jsonb,uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.web_confirm_practice_hoop(uuid,uuid,text,integer,uuid,uuid),
public.web_reopen_practice_hoop(uuid,uuid,text,integer,uuid,uuid),public.web_claim_practice_device(uuid,uuid,text,uuid),
public.web_save_practice_station(uuid,uuid,text,integer,jsonb,uuid,uuid,boolean) to authenticated;

do $$
declare def text; marker text; proc regprocedure; guard text:=$guard$
 if practice.practice_ended_at is not null then
   raise exception 'Practice has ended. Open its report.' using errcode='PT409'; end if;
 $guard$;
begin
 def:=pg_get_functiondef('team_private.web_practice_finish_info(public.web_sessions,jsonb)'::regprocedure);
 marker:='''hoop_versions'',coalesce';
 if cardinality(string_to_array(def,marker))<>2 then raise exception 'Unexpected practice finish data'; end if;
 execute replace(def,marker,$legacy$'legacy_hoops',coalesce(jsonb_agg(r.hoop order by r.hoop)
   filter(where r.recording_device is null and r.recorder_user_id=team_private.actor() and not r.confirmed),'[]'),$legacy$||marker);

 def:=pg_get_functiondef('public.web_save_spot_hoop(uuid,uuid,text,integer,jsonb,uuid)'::regprocedure);
 marker:='select sn.document into strict document from public.web_session_snapshots sn where sn.id=s.current_snapshot_id;';
 if cardinality(string_to_array(def,marker))<>2 then raise exception 'Unexpected hoop save'; end if;
 execute replace(def,marker,$binding$
 if exists(select 1 from team_private.web_spot_hoop_recorders r where r.team_id=p_team_id and r.session_id=s.id
    and r.hoop=p_hoop and r.recording_device is not null
    and r.recording_device::text is distinct from current_setting('teamstats.recording_device',true)) then
  raise exception 'Another iPad is recording this hoop. Save and finish there first.' using errcode='PT409'; end if;
 $binding$||marker);

 def:=pg_get_functiondef('public.web_take_over_spot_hoop(uuid,uuid,text,bigint)'::regprocedure);
 marker:='update team_private.web_spot_hoop_recorders set recorder_user_id=actor';
 if cardinality(string_to_array(def,marker))<>2 then raise exception 'Unexpected station handoff'; end if;
 execute replace(def,marker,$handoff$
 if exists(select 1 from team_private.web_spot_hoop_recorders r where r.team_id=p_team_id and r.session_id=s.id
   and r.hoop=p_hoop and not r.confirmed and (r.recording_device is not null or s.practice_ended_at is not null)) then
   raise exception 'The previous recorder must save and finish on their iPad before handing over.' using errcode='PT409';
 end if;
 $handoff$||marker||',recording_device=null');

 -- A stale whole-session form must not replace an ended practice. Each guard
 -- runs after the command's existing successful receipt-replay path.
 def:=pg_get_functiondef('public.web_session_command(uuid,uuid,text,uuid,bigint,bigint,jsonb,jsonb)'::regprocedure);
 marker:='select document into prior from public.web_session_snapshots where id=s.current_snapshot_id;';
 if cardinality(string_to_array(def,marker))<>2 then raise exception 'Unexpected session command'; end if;
 execute replace(def,marker,replace(guard,'practice.practice_ended_at','s.practice_ended_at')||marker);
 foreach proc in array array['public.web_append_practice_activity(uuid,uuid,uuid,text)'::regprocedure,
   'public.web_add_practice_player(uuid,uuid,uuid,bigint,uuid)'::regprocedure] loop
   def:=pg_get_functiondef(proc);
   marker:='select document into strict prior from public.web_session_snapshots';
   if cardinality(string_to_array(def,marker))<>2 then raise exception 'Unexpected practice change'; end if;
   execute replace(def,marker,guard||marker);
 end loop;
end $$;
notify pgrst,'reload schema';
commit;
