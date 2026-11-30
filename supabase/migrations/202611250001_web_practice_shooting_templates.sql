-- Keep legacy hoop keys and observation signatures valid. Planned runs use the saved drill row.
begin;

create or replace function team_private.web_spot_valid_key(hoop text) returns boolean
language sql immutable set search_path=pg_catalog as $$
 select coalesce(hoop~'^Hoop [1-9][0-9]?( / Run ([2-9]|[1-9][0-9]{1,15})| / Drill [0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12} / (12|25))?$',false)
$$;

create or replace function team_private.web_guard_spot_submission(t uuid,s uuid,d jsonb) returns void
language plpgsql set search_path=pg_catalog as $$
begin
 if exists (
  select 1 from team_private.web_spot_hoop_recorders r where r.team_id=t and r.session_id=s and not exists (
   select 1 from jsonb_array_elements(d#>'{session,observations}') records(o)
   where team_private.web_spot_kind(o)=2 and o->>'note'=r.hoop and o->'values'->>'count'=case when right(r.hoop,5)=' / 25' then '8' else '5' end
    and not coalesce((o->>'withdrawn')::boolean,false)
    and not exists (select 1 from jsonb_array_elements(d#>'{session,observations}') later(x)
      where x->>'supersedes'=o->>'id')
  )
 ) then raise exception 'Finish every started shooting hoop before submitting' using errcode='PT409'; end if;
end $$;

create or replace function team_private.web_validate_spot_hoop(
 hoop text, history jsonb, additions jsonb, other_members text[]
) returns void language plpgsql set search_path=pg_catalog as $$
declare
 active jsonb; o jsonb; source jsonb; kind integer; player text; note text; target text; values_json jsonb;
 rotation text; spot text; parts text[]; count_text text; withdrawn boolean; template jsonb; reset_due boolean:=false; long_drill boolean:=right(hoop,5)=' / 25';
begin
 -- A correction targets the active end of a lineage, never an older edit or a
 -- record from another hoop/run. Whole-document validation checks roster/prefix.
 select coalesce(jsonb_object_agg(lower(h->>'id'),h),'{}') into active
 from jsonb_array_elements(history) as prior(h)
 where not coalesce((h->>'withdrawn')::boolean,false) and not exists
  (select 1 from jsonb_array_elements(history) as later(x) where lower(x->>'supersedes')=lower(h->>'id'));
 for o in select value from jsonb_array_elements(additions) loop
  kind:=team_private.web_spot_kind(o); player:=lower(o->>'playerID'); note:=o->>'note'; source:=null;
  target:=o->>'supersedes'; values_json:=o->'values';
  withdrawn:=coalesce((o->>'withdrawn')::boolean,false);
  if reset_due and (kind is distinct from 4 or withdrawn or values_json->>'count' is distinct from '0') then
   raise exception 'Reset the shooter after advancing the rotation' using errcode='22023';
  end if;
  reset_due:=false;
  if kind is null or team_private.web_spot_hoop(o) is distinct from hoop or
   o->>'id' is distinct from (o->>'id')::uuid::text or
   (o?'supersedes' and (target is null or target<>target::uuid::text)) then
   raise exception 'Invalid hoop observation identity or scope' using errcode='22023';
  end if;
  template:=o->'template';
  if template->>'id' is distinct from '92b0e320-f0e6-44c9-bd56-f9b5e27daa0'||kind or
    template->'version' is distinct from to_jsonb(case when long_drill and kind=2 then 2 else 1 end) or
    template->>'name' is distinct from (array['Spot shooting group','Spot shooting rotation','Spot shooting attempt','Spot shooting turn'])[kind] or
    template->>'kind' is distinct from (array['note','count','makes','count'])[kind] or
    template->>'definition' is distinct from (case when long_drill and kind=2 then 'Rotations 1 to 7; 8 means the group finished.' else (array[
     'A shooter assigned to a hoop for spot shooting.',
     'Rotations 1 to 4; 5 means the group finished.',
     'One observed shot, identified by hoop, rotation and named spot.',
     'Position in the hoop''s shooting order.'
    ])[kind] end) then
   raise exception 'Invalid Spot shooting template' using errcode='22023';
  end if;
  if kind=1 and exists (select 1 from jsonb_each(active) a where team_private.web_spot_kind(a.value)=2) then
   raise exception 'Keep the same group for the entire drill' using errcode='22023';
  end if;
  if target is not null then
   source:=active->target;
   if source is null or team_private.web_spot_kind(source)<>kind then
    raise exception 'Correction must target the current record at this hoop' using errcode='22023';
   end if;
   if withdrawn and (o-array['id','supersedes','withdrawn','correctedAt']) is distinct from
      (source-array['id','supersedes','withdrawn','correctedAt']) then
    raise exception 'A withdrawal must retain the original observation' using errcode='22023';
   end if;
   active:=active-target;
  elsif withdrawn then
   raise exception 'Withdrawal requires an existing observation' using errcode='22023';
  end if;
  if o?'correctedAt' and (target is null or not coalesce(isfinite((o->>'correctedAt')::timestamptz),false)) then
   raise exception 'Invalid correction time' using errcode='22023';
  end if;
  if withdrawn then
   if kind in (2,4) then raise exception 'Rotation and turn progress cannot be withdrawn' using errcode='22023'; end if;
   continue;
  end if;

  if kind=1 then
   if player is null or values_json is distinct from '{}'::jsonb or exists
      (select 1 from jsonb_each(active) r where team_private.web_spot_kind(r.value)=1 and lower(r.value->>'playerID')=player) then
    raise exception 'Invalid or repeated hoop member' using errcode='22023';
   end if;
   if player=any(other_members) then
    raise exception 'A player is already assigned to another hoop in this run' using errcode='PT409';
   end if;
  elsif kind in (2,4) then
   if kind=2 and source is not null then
    if not exists (
     select 1 from jsonb_each(active) t where team_private.web_spot_kind(t.value)=4
      and team_private.web_count(t.value->'values'->'count')=
       (select count(*) from jsonb_each(active) m where team_private.web_spot_kind(m.value)=1)
    ) then raise exception 'Every shooter must finish before the next rotation' using errcode='22023'; end if;
    reset_due:=true;
   end if;
   count_text:=values_json->>'count';
   if player is not null or count_text is null or exists
      (select 1 from jsonb_each(active) r where team_private.web_spot_kind(r.value)=kind) or
      (kind=2 and (count_text!~(case when long_drill then '^[1-8]$' else '^[1-5]$' end) or
       team_private.web_count(values_json->'count') is distinct from
       coalesce(team_private.web_count(source->'values'->'count'),0)+1)) or
      (kind=4 and (count_text!~'^(0|[1-9][0-9]{0,2})$' or
       team_private.web_count(values_json->'count')>coalesce(team_private.web_count(source->'values'->'count'),0)+1 or
       team_private.web_count(values_json->'count')>
        (select count(*) from jsonb_each(active) r where team_private.web_spot_kind(r.value)=1))) then
    raise exception 'Invalid or repeated hoop rotation/turn' using errcode='22023';
   end if;
  else
   parts:=string_to_array(note,' · '); rotation:=parts[2];spot:=parts[3];
   if player is null or not exists
      (select 1 from jsonb_each(active) r where team_private.web_spot_kind(r.value)=1 and lower(r.value->>'playerID')=player) or
      values_json->'attempts' is distinct from '"1"'::jsonb or
      (values_json->'made' is distinct from '"0"'::jsonb and values_json->'made' is distinct from '"1"'::jsonb) or
      not coalesce((rotation='1' and spot in ('Right elbow','Right short corner')) or
       (rotation='2' and spot in ('Left elbow','Right elbow')) or
       (rotation='3' and spot in ('Left short corner','Left elbow')) or
       (not long_drill and rotation='4' and spot='Top of the key') or
       (long_drill and (
        (rotation='4' and spot in ('Right corner three','Right elbow three')) or
        (rotation='5' and spot in ('Right elbow three','Top of key three')) or
        (rotation='6' and spot in ('Top of key three','Left elbow three')) or
        (rotation='7' and spot in ('Left elbow three','Left corner three'))
       )),false) or
      (cardinality(parts)<>3 and (cardinality(parts)<>4 or parts[4]<>'estimated')) then
    raise exception 'Invalid hoop attempt' using errcode='22023';
   end if;
  end if;
  active:=active||jsonb_build_object(o->>'id',o);
 end loop;
 if reset_due then raise exception 'Missing new rotation shooter' using errcode='22023'; end if;
exception when invalid_text_representation or datetime_field_overflow or invalid_datetime_format then
 raise exception 'Malformed hoop observation' using errcode='22023';
end $$;

create or replace function public.web_save_spot_hoop(
 p_team_id uuid,p_session_id uuid,p_hoop text,p_expected_count integer,p_observations jsonb,p_command_id uuid
) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
 actor uuid; access_revision bigint; s public.web_sessions; receipt public.web_session_receipts;
 document jsonb; updated jsonb; history jsonb; other_members text[]; snapshot uuid; fingerprint text; result jsonb;
 now_at timestamptz:=clock_timestamp();
begin
 -- Use the existing team lock/recheck so concurrent revocation and whole
 -- session submission serialize with the hoop save. Different hoops can
 -- append using independent counts even after the whole-session revision moves.
 select t.access_revision into access_revision from public.teams t where t.id=p_team_id for update;
 actor:=team_private.command_actor(p_team_id,access_revision);
 if not team_private.has_capability(p_team_id,actor,'sessions.record') then
  raise exception 'Session recording access required' using errcode='42501';
 end if;
 if p_session_id is null or p_command_id is null or p_expected_count is null or p_expected_count<0 or
  not team_private.web_spot_valid_key(p_hoop) or
  jsonb_typeof(p_observations) is distinct from 'array' or octet_length(p_observations::text)>2097152 then
  raise exception 'Invalid hoop save input' using errcode='22023';
 end if;
 if jsonb_array_length(p_observations)=0 then
  raise exception 'At least one new hoop observation is required' using errcode='22023';
 end if;
 fingerprint:=encode(sha256(convert_to(jsonb_build_object('action','spot_hoop_save','session',p_session_id,
   'hoop',p_hoop,'expected',p_expected_count,'observations',p_observations)::text,'UTF8')),'hex');
 if exists(select 1 from team_private.web_spot_hoop_recorders r where r.team_id=p_team_id and
  r.session_id=p_session_id and r.hoop=p_hoop and r.recorder_user_id<>actor) then
  raise exception 'Another recorder is assigned to this hoop' using errcode='42501';
 end if;
 select * into receipt from public.web_session_receipts
  where team_id=p_team_id and actor_user_id=actor and operation_id=p_command_id;
 if found then
  if receipt.action<>'spot_hoop_save' or receipt.payload_hash<>fingerprint then
   raise exception 'Operation identity reused with changed content' using errcode='PT409';
  end if;
  return team_private.web_visible_receipt(receipt.result,p_team_id);
 end if;

 select * into s from public.web_sessions where team_id=p_team_id and id=p_session_id and kind='practice' for update;
 if not found or not team_private.web_read_snapshot(p_team_id,s.id,s.current_snapshot_id) then
  raise exception 'Practice draft access required' using errcode='42501';
 end if;
 if s.status<>'draft' then raise exception 'Frozen proposal requires approved reopening' using errcode='PT409'; end if;
 select sn.document into strict document from public.web_session_snapshots sn where sn.id=s.current_snapshot_id;
 -- Planned station keys are bound to exactly one saved drill row in this practice.
 if split_part(p_hoop,' / ',2) like 'Drill %' and not exists (
  select 1 from jsonb_array_elements(document#>'{session,plan}') p
  where lower(p->>'id')=substring(split_part(p_hoop,' / ',2) from 7)
  group by lower(p->>'id')
  having count(*)=1 and bool_and(case split_part(p_hoop,' / ',3)
    when '25' then p->'template'->>'id' is not distinct from '92b0e320-f0e6-44c9-bd56-f9b5e27daa07'
    else p->'template'->>'id' is not distinct from '92b0e320-f0e6-44c9-bd56-f9b5e27daa06'
  end)
 ) then raise exception 'Shooting drill does not match the saved practice plan' using errcode='22023'; end if;
 select coalesce(jsonb_agg(o order by n),'[]') into history
  from jsonb_array_elements(document#>'{session,observations}') with ordinality as rows(o,n)
  where team_private.web_spot_hoop(o)=p_hoop;
 if p_expected_count<>jsonb_array_length(history) then
  raise exception 'Stale hoop observation count; reload this practice' using errcode='PT409';
 end if;
 updated:=jsonb_set(document,'{session,observations}',(document#>'{session,observations}')||p_observations);
 updated:=jsonb_set(updated,'{session,savedAt}',to_jsonb(to_char(now_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')));
 perform team_private.web_document(p_team_id,s.id,s.kind,updated,document);
 if exists (select (o->>'id')::uuid from jsonb_array_elements(updated#>'{session,observations}') rows(o)
  group by (o->>'id')::uuid having count(*)>1 and bool_or(team_private.web_spot_kind(o) is not null)) then
  raise exception 'Repeated hoop observation identity' using errcode='22023';
 end if;
 select coalesce(array_agg(lower(o->>'playerID')) filter(where o->>'playerID' is not null),'{}') into other_members
 from jsonb_array_elements(document#>'{session,observations}') records(o)
 where team_private.web_spot_kind(o)=1 and o->>'note'<>p_hoop
  and split_part(o->>'note',' / ',2)=split_part(p_hoop,' / ',2)
  and not coalesce((o->>'withdrawn')::boolean,false)
  and not exists (select 1 from jsonb_array_elements(document#>'{session,observations}') later(x)
   where x->>'supersedes'=o->>'id');
 perform team_private.web_validate_spot_hoop(p_hoop,history,p_observations,other_members);

 insert into team_private.web_spot_hoop_recorders(team_id,session_id,hoop,recorder_user_id)
  values(p_team_id,s.id,p_hoop,actor) on conflict do nothing;
 insert into public.web_session_snapshots(team_id,session_id,revision,author_user_id,document)
  values(p_team_id,s.id,s.revision+1,actor,updated) returning id into snapshot;
 update public.web_sessions set revision=revision+1,current_snapshot_id=snapshot,
  contributors=case when actor=any(contributors) then contributors else array_append(contributors,actor) end,
  updated_at=now_at where id=s.id returning * into s;
 result:=jsonb_build_object('session',to_jsonb(s),'document',updated,'server_time',now_at,
  'operation_id',p_command_id,'hoop',p_hoop,'count',p_expected_count+jsonb_array_length(p_observations));
 insert into public.web_session_receipts(team_id,actor_user_id,operation_id,session_id,action,payload_hash,result)
  values(p_team_id,actor,p_command_id,s.id,'spot_hoop_save',fingerprint,result);
 perform team_private.audit(p_team_id,actor,'web_session.spot_hoop_save',s.id);
 return result;
end $$;

notify pgrst,'reload schema';
commit;
