begin;
alter table public.stat_versions add column opponent_box jsonb;

-- Keep the opponent's team line on the same immutable version as our player rows.
create function team_private.game_opponent_box_guard() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare field text; value jsonb; prefix text;
begin
 if tg_op='UPDATE' then
   if new.opponent_box is distinct from old.opponent_box then
     raise exception 'Save a new version to correct opponent shooting' using errcode='42501'; end if;
   return new;
 end if;
 if new.opponent_box is null and new.base_published_version_id is not null then
   select v.opponent_box into new.opponent_box from public.stat_versions v where v.id=new.base_published_version_id
     and v.dataset_id=new.dataset_id and v.game_id=new.game_id and v.team_id=new.team_id;
 end if;
 if new.opponent_box is null then return new; end if;
 if new.dataset_type<>'box_scores' or not exists(select 1 from public.games where team_id=new.team_id and id=new.game_id and game_roster is not null) then
   raise exception 'Opponent shooting belongs to a rostered game box score' using errcode='22023'; end if;
 if jsonb_typeof(new.opponent_box)<>'object' or octet_length(new.opponent_box::text)>512 then
   raise exception 'Invalid opponent shooting line' using errcode='22023'; end if;
 for field,value in select * from jsonb_each(new.opponent_box) loop
   if field not in ('twosMade','twosAttempts','threesMade','threesAttempts','freeThrowsMade','freeThrowsAttempts')
     or jsonb_typeof(value)<>'number' or not team_private.valid_count(value) then
     raise exception 'Invalid opponent shooting count' using errcode='22023'; end if;
   if value::text::numeric>9007199254740991 then raise exception 'Opponent count exceeds display limit' using errcode='22023'; end if;
 end loop;
 foreach prefix in array array['twos','threes','freeThrows'] loop
   if (new.opponent_box->>(prefix||'Made'))::numeric > (new.opponent_box->>(prefix||'Attempts'))::numeric then
     raise exception 'Opponent makes exceed attempts' using errcode='22023'; end if;
 end loop;
 new.opponent_box:=nullif(new.opponent_box,'{}'::jsonb);
 return new;
end $$;
create trigger game_opponent_box_guard before insert or update of opponent_box on public.stat_versions
 for each row execute function team_private.game_opponent_box_guard();
revoke all on function team_private.game_opponent_box_guard() from public,anon,authenticated;

do $$
declare body text; fields text:='records,covered_roster,base_published_version_id)';
 data text:='item->''records'',item->''covered_roster'',base)';
 report text:='''records'',v.records)'; published text:='v.dataset_type,v.records,v.covered_roster';
begin
 body:=pg_get_functiondef('public.web_save_game_stats(uuid,uuid,jsonb)'::regprocedure);
 if cardinality(string_to_array(body,fields))<>2 or cardinality(string_to_array(body,data))<>2 then
   raise exception 'Unexpected box save contract'; end if;
 body:=replace(body,fields,'records,covered_roster,base_published_version_id,opponent_box)');
 -- Absent means retain the source. Explicit null means clear the line on this new version.
 execute replace(body,data,$value$item->'records',item->'covered_roster',base,
   case when item ? 'opponent_box' then coalesce(nullif(item->'opponent_box','null'::jsonb),'{}'::jsonb)
     else source.opponent_box end)$value$);
 body:=pg_get_functiondef('team_private.web_game_sources(public.games)'::regprocedure);
 if cardinality(string_to_array(body,report))<>2 then raise exception 'Unexpected finished box projection'; end if;
 execute replace(body,report,'''records'',v.records,''opponent_box'',v.opponent_box)');
 body:=pg_get_functiondef('public.web_results(uuid,uuid,uuid)'::regprocedure);
 if cardinality(string_to_array(body,published))<>2 then raise exception 'Unexpected saved box projection'; end if;
 execute replace(body,published,published||',v.opponent_box');
end $$;
notify pgrst,'reload schema';
commit;
