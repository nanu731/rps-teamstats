-- New team saves publish the exact revision in the same transaction. Old clients can still save private drafts.
begin;

create function team_private.web_save_for_team(t uuid, op uuid, action text, sid uuid, revision bigint,
 access_revision bigint, doc jsonb, args jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare
 actor uuid; current_access bigint; practice public.web_sessions; receipt public.web_session_receipts;
 fingerprint text; answer jsonb; previous_doc jsonb; saved_doc jsonb; builder jsonb; old_builder jsonb;
 current_plan public.web_practice_plan_versions;
begin
 select teams.access_revision into current_access from public.teams where id=t for update;
 actor:=team_private.command_actor(t,case when action in ('create_shared','save_shared') then access_revision else current_access end);
 if not team_private.web_permission(t,action) then raise exception 'Team save access required' using errcode='42501';end if;
 if op is null or sid is null then raise exception 'Missing operation or session' using errcode='22023';end if;
 fingerprint:=encode(sha256(convert_to(jsonb_build_array(action,sid,revision,doc,args)::text,'UTF8')),'hex');
 select * into receipt from public.web_session_receipts where team_id=t and actor_user_id=actor and operation_id=op;
 if found then
  if receipt.action<>action or receipt.payload_hash<>fingerprint then raise exception 'Save already used for different content' using errcode='PT409';end if;
  if action='spot_hoop_shared' and exists(select 1 from team_private.web_spot_hoop_recorders r
    where r.team_id=t and r.session_id=sid and r.hoop=args->>'hoop' and r.recorder_user_id<>actor) then
   raise exception 'Another recorder is assigned to this hoop' using errcode='42501';end if;
  return receipt.result;
 end if;
 if action<>'create_shared' then
  select * into practice from public.web_sessions where team_id=t and id=sid for update;
  if not found then raise exception 'Session unavailable' using errcode='42501';end if;
  select document->'session' into strict previous_doc from public.web_session_snapshots where id=practice.current_snapshot_id;
  -- This only becomes durable if the original command's recorder, revision, and payload checks succeed.
  if practice.status<>'draft' or practice.edit_requested_by is not null then
   update public.web_sessions set status='draft',base_accepted_snapshot_id=accepted_snapshot_id,
    edit_requested_by=null,edit_source_id=null where id=sid;
  end if;
 end if;
 case action
 when 'create_shared','save_shared' then
  answer:=public.web_session_command(t,op,case action when 'create_shared' then 'create' else 'save' end,
    sid,revision,access_revision,doc,args);
 when 'spot_hoop_shared' then answer:=public.web_save_spot_hoop(t,sid,args->>'hoop',revision::integer,doc,op);
 when 'append_shared_activity' then answer:=public.web_append_practice_activity(t,sid,op,args->>'name');
 when 'add_shared_player' then answer:=public.web_add_practice_player(t,sid,(args->>'player')::uuid,revision,op);
 else raise exception 'Invalid team save' using errcode='22023';end case;

 select * into strict practice from public.web_sessions where id=sid and team_id=t;
 insert into public.web_session_publications(team_id,session_id,snapshot_id,accepted_by)
 values(t,sid,practice.current_snapshot_id,actor);
 update public.web_sessions set base_accepted_snapshot_id=accepted_snapshot_id,accepted_snapshot_id=current_snapshot_id where id=sid;
 if practice.kind='practice' and action in ('create_shared','save_shared') and team_private.has_capability(t,actor,'plans.manage') then
  saved_doc:=answer#>'{document,session}';
  select * into current_plan from public.web_practice_plan_versions where id=practice.shared_plan_id;
  select builder_plan.builder into old_builder from public.web_practice_plan_versions builder_plan
    where builder_plan.team_id=t and builder_plan.practice_id=sid and builder_plan.kind='builder' order by builder_plan.revision desc limit 1;
  builder:=jsonb_build_object('title',saved_doc->'title','date',saved_doc->'date','plan',saved_doc->'plan','protocol',saved_doc->'protocol','spots',saved_doc->'spots');
  if jsonb_array_length(saved_doc->'plan')=0 then
   if current_plan.kind='builder' then update public.web_sessions set shared_plan_id=null where id=sid;end if;
  elsif (practice.shared_plan_id is null or old_builder is distinct from builder) and
    (current_plan.kind is distinct from 'pdf' or exists(select 1 from jsonb_each(builder) b where b.value is distinct from previous_doc->b.key)) then
   perform public.web_plan_share(t,sid,gen_random_uuid(),practice.revision,null);
  end if;
 end if;
 if answer?'session' then
  select jsonb_set(answer,'{session}',to_jsonb(s)) into answer from public.web_sessions s where s.id=sid;
 end if;
 -- The existing write owns the operation ID; upgrade its receipt before this transaction commits.
 update public.web_session_receipts set action=web_save_for_team.action,payload_hash=fingerprint,result=answer
  where team_id=t and actor_user_id=actor and operation_id=op;
 perform team_private.audit(t,actor,'web_session.'||action,sid);
 return answer;
end $$;
revoke all on function team_private.web_save_for_team(uuid,uuid,text,uuid,bigint,bigint,jsonb,jsonb) from public,anon,authenticated;

create function public.web_save_shared_spot_hoop(p_team_id uuid,p_session_id uuid,p_hoop text,p_expected_count integer,p_observations jsonb,p_command_id uuid)
returns jsonb language sql security definer set search_path=pg_catalog as $$
 select team_private.web_save_for_team(p_team_id,p_command_id,'spot_hoop_shared',p_session_id,p_expected_count,null,p_observations,jsonb_build_object('hoop',p_hoop))
$$;
create function public.web_append_shared_practice_activity(p_team_id uuid,p_session_id uuid,p_command_id uuid,p_name text)
returns jsonb language sql security definer set search_path=pg_catalog as $$
 select team_private.web_save_for_team(p_team_id,p_command_id,'append_shared_activity',p_session_id,null,null,null,jsonb_build_object('name',btrim(p_name,E' \t\r\n')))
$$;
create function public.web_add_shared_practice_player(p_team_id uuid,p_session_id uuid,p_player_id uuid,p_expected_revision bigint,p_operation_id uuid)
returns jsonb language sql security definer set search_path=pg_catalog as $$
 select team_private.web_save_for_team(p_team_id,p_operation_id,'add_shared_player',p_session_id,p_expected_revision,null,null,jsonb_build_object('player',p_player_id))
$$;
revoke all on function public.web_save_shared_spot_hoop(uuid,uuid,text,integer,jsonb,uuid),public.web_append_shared_practice_activity(uuid,uuid,uuid,text),
 public.web_add_shared_practice_player(uuid,uuid,uuid,bigint,uuid) from public,anon,authenticated;
grant execute on function public.web_save_shared_spot_hoop(uuid,uuid,text,integer,jsonb,uuid),public.web_append_shared_practice_activity(uuid,uuid,uuid,text),
 public.web_add_shared_practice_player(uuid,uuid,uuid,bigint,uuid) to authenticated;

-- Keep private-draft clients on their original contract; fail on unexpected command definitions.
do $$
declare definition text; marker text;
begin
 definition:=pg_get_functiondef('team_private.web_permission(uuid,text)'::regprocedure);
 marker:='when p_action in (''create'',''assign'',''add_player'')';
 if cardinality(string_to_array(definition,marker))<>2 then raise exception 'Unexpected session permissions';end if;
 execute replace(definition,marker,$perm$
 when p_action in ('create_shared','append_shared_activity','add_shared_player') then team_private.has_capability(p_team,team_private.actor(),'sessions.publish') and team_private.has_capability(p_team,team_private.actor(),'sessions.manage')
 when p_action='spot_hoop_shared' then team_private.has_capability(p_team,team_private.actor(),'sessions.publish') and team_private.has_capability(p_team,team_private.actor(),'sessions.record')
 when p_action='save_shared' then team_private.has_capability(p_team,team_private.actor(),'sessions.publish') and (team_private.has_capability(p_team,team_private.actor(),'sessions.manage') or team_private.has_capability(p_team,team_private.actor(),'sessions.record'))
 $perm$||marker);
 definition:=pg_get_functiondef('public.web_session_command(uuid,uuid,text,uuid,bigint,bigint,jsonb,jsonb)'::regprocedure);
 marker:='actor:=team_private.command_actor(p_team_id,p_expected_access_revision);';
 if cardinality(string_to_array(definition,marker))<>2 then raise exception 'Unexpected session command';end if;
 execute replace(definition,marker,$dispatch$
 if p_action in ('create_shared','save_shared') then
  return team_private.web_save_for_team(p_team_id,p_operation_id,p_action,p_session_id,p_expected_revision,p_expected_access_revision,p_document,p_argument);
 end if;
 $dispatch$||marker);
 definition:=pg_get_functiondef('public.web_session_state(uuid,uuid)'::regprocedure);
 marker:='if team_private.web_read_snapshot(p_team_id,s.id,s.current_snapshot_id) then';
 if cardinality(string_to_array(definition,marker))<>2 then raise exception 'Unexpected session state';end if;
 execute replace(definition,marker,$scope$
 if s.current_snapshot_id=s.accepted_snapshot_id and not (team_private.web_permission(p_team_id,'save') or team_private.web_permission(p_team_id,'review') or team_private.web_permission(p_team_id,'reopen')) then
  snapshot:=s.accepted_snapshot_id;scope:='accepted';
 els$scope$||marker);
 definition:=pg_get_functiondef('team_private.web_document(uuid,uuid,text,jsonb,jsonb)'::regprocedure);
 marker:='((previous->''session''->''plan'') is distinct from s->''plan'' or(previous->''session''->''spots'') is distinct from s->''spots'' or(previous->''session''->''protocol'') is distinct from s->''protocol'')';
 if cardinality(string_to_array(definition,marker))<>2 then raise exception 'Unexpected used-plan guard';end if;
 execute replace(definition,marker,$guard$(
   previous#>'{session,spots}' is distinct from s->'spots'
   or (p_kind<>'practice' and (previous#>'{session,plan}' is distinct from s->'plan' or previous#>'{session,protocol}' is distinct from s->'protocol'))
   or (p_kind='practice' and previous#>'{session,plan}' is distinct from s->'plan' and exists (
    select 1 from team_private.web_spot_hoop_recorders hoop
    where hoop.team_id=p_team and hoop.session_id=p_session and split_part(hoop.hoop,' / ',2) like 'Drill %'
    and not exists (select 1 from jsonb_array_elements(s->'plan') row_data
      where lower(row_data->>'id')=substring(split_part(hoop.hoop,' / ',2) from 7)
      group by lower(row_data->>'id') having count(*)=1 and bool_and(exists(
       select 1 from jsonb_array_elements(previous#>'{session,plan}') original
       where original->'id'=row_data->'id' and original->'template'=row_data->'template')))
   ))
  )$guard$);
 definition:=pg_get_functiondef('public.web_take_over_spot_hoop(uuid,uuid,text,bigint)'::regprocedure);
 marker:='if s.status<>''draft'' or s.revision<>p_expected_revision then';
 if cardinality(string_to_array(definition,marker))<>2 then raise exception 'Unexpected takeover fence';end if;
 execute replace(definition,marker,'if (s.status<>''draft'' and not team_private.web_permission(p_team_id,''spot_hoop_shared'')) or s.revision is distinct from p_expected_revision then');
end $$;
notify pgrst,'reload schema';
commit;
