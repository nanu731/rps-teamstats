-- Grant activity corrections without granting the practice-wide stat recorder assignment.
begin;
create function team_private.web_is_activity_correction(doc jsonb, prior jsonb)
returns boolean language plpgsql immutable set search_path=pg_catalog as $$
declare
 old_rows jsonb:=prior#>'{session,observations}';
 new_rows jsonb:=doc#>'{session,observations}';
 fix jsonb:=new_rows->-1;
 target jsonb;
 omitted text[]:=array['id','supersedes','correctedAt','withdrawn','note'];
 withdrawn boolean;
begin
 -- web_document already validated the shape, observation identity and unchanged history prefix.
 if prior#>>'{session,kind}' is distinct from 'practice'
    or jsonb_array_length(new_rows) is distinct from jsonb_array_length(old_rows)+1
    or (doc#-'{session,observations}'#-'{session,savedAt}') is distinct from
       (prior#-'{session,observations}'#-'{session,savedAt}')
    or fix->>'supersedes' is null or fix#>>'{template,id}' is distinct from '92b0e320-f0e6-44c9-bd56-f9b5e27daa05'
    or jsonb_typeof(fix->'correctedAt') is distinct from 'string'
    or not coalesce(isfinite((fix->>'correctedAt')::timestamptz),false)
    or fix?'withdrawn' and jsonb_typeof(fix->'withdrawn') is distinct from 'boolean'
    or jsonb_typeof(fix->'note') is distinct from 'string' or length(fix->>'note') not between 1 and 100
    or btrim(fix->>'note',E' \t\r\n')<>fix->>'note' then return false; end if;
 select o into target from jsonb_array_elements(old_rows) o where o->>'id'=fix->>'supersedes';
 if target is null or (fix-omitted) is distinct from (target-omitted)
    or exists(select 1 from jsonb_array_elements(old_rows) o where o->>'supersedes'=target->>'id'
              or lower(o->>'id')=lower(fix->>'id')) then return false; end if;
 withdrawn:=coalesce((fix->>'withdrawn')::boolean,false);
 if withdrawn or coalesce((target->>'withdrawn')::boolean,false) then
   return withdrawn<>coalesce((target->>'withdrawn')::boolean,false) and fix->>'note'=target->>'note';
 end if;
 return fix->>'note'<>target->>'note';
end $$;
revoke all on function team_private.web_is_activity_correction(jsonb,jsonb) from public,anon,authenticated;

do $$
declare def text; marker text;
begin
 def:=pg_get_functiondef('public.web_session_command(uuid,uuid,text,uuid,bigint,bigint,jsonb,jsonb)'::regprocedure);
 marker:='changed_records boolean;';
 if cardinality(string_to_array(def,marker))<>2 then raise exception 'Unexpected session command declaration'; end if;
 def:=replace(def,marker,marker||' activity_fix boolean;');
 marker:='perform team_private.web_guard_spot_observations(p_document,prior);';
 if cardinality(string_to_array(def,marker))<>2 then raise exception 'Unexpected protected observation guard'; end if;
 def:=replace(def,marker,$gate$
 activity_fix:=team_private.web_permission(p_team_id,'append_shared_activity') and team_private.web_is_activity_correction(p_document,prior);
 if not activity_fix then perform team_private.web_guard_spot_observations(p_document,prior); end if;
 $gate$);
 marker:='if changed_records and(actor<>s.recorder_user_id';
 if cardinality(string_to_array(def,marker))<>2 then raise exception 'Unexpected recorder permission'; end if;
 execute replace(def,marker,'if changed_records and not activity_fix and(actor<>s.recorder_user_id');
end $$;
commit;
