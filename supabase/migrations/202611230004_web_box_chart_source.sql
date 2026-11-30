-- One explicitly linked shooting source per game. Historical charts remain independent.
begin;

alter table public.web_sessions
 add column box_shooting boolean not null default false,
 add constraint web_box_shooting_game_only check (not box_shooting or kind='game');
create unique index web_box_shooting_game_source
 on public.web_sessions(team_id,game_id) where box_shooting;

do $$
declare
 definition text;
 allowed text:='perform team_private.web_keys(s,array[''id'',''kind'',''title'',''date'',''venue'',''season'',''players'',''spots'',''protocol'',''plan'',''shooting'',''ft'',''observations'',''changes'',''savedAt'']);';
 insert_marker text:='insert into public.web_sessions(id,team_id,kind,game_id,author_user_id,title,session_date,recorder_user_id,clock_user_id,contributors)';
 values_marker text:='actor,actor,array[actor]) returning * into s;';
 check_marker text:='if game is not null and not exists(select 1 from public.games where team_id=p_team_id and id=game) then raise exception ''Wrong game scope'' using errcode=''42501'';end if;';
 chart_marker text:='s.accepted_snapshot_id as snapshot_id,x.document->''session''->''players'' as players,';
begin
 definition:=pg_get_functiondef('team_private.web_document(uuid,uuid,text,jsonb,jsonb)'::regprocedure);
 if cardinality(string_to_array(definition,allowed))<>2 then raise exception 'Unexpected web session validator'; end if;
 execute replace(definition,allowed,replace(allowed,'''savedAt''','''savedAt'',''courtBox''')||$guard$
   if s?'courtBox' and (p_kind<>'game' or s->'courtBox' is distinct from 'true'::jsonb) then
    raise exception 'Invalid box score source' using errcode='22023';
   end if;
   if previous is not null and s->'courtBox' is distinct from previous#>'{session,courtBox}' then
    raise exception 'The chart source cannot be changed on an existing session' using errcode='PT409';
   end if;
 $guard$);

 definition:=pg_get_functiondef('public.web_session_command(uuid,uuid,text,uuid,bigint,bigint,jsonb,jsonb)'::regprocedure);
 if cardinality(string_to_array(definition,insert_marker))<>2 or cardinality(string_to_array(definition,values_marker))<>2 or
    cardinality(string_to_array(definition,check_marker))<>2 then raise exception 'Unexpected web session creation'; end if;
 definition:=replace(definition,check_marker,check_marker||$guard$
   if p_document#>'{session,courtBox}'='true'::jsonb and exists(
    select 1 from public.web_sessions where team_id=p_team_id and game_id=game and box_shooting
   ) then raise exception 'A box score shooting chart already exists for this game' using errcode='PT409'; end if;
 $guard$);
 definition:=replace(definition,insert_marker,replace(insert_marker,'contributors)','contributors,box_shooting)'));
 execute replace(definition,values_marker,$value$actor,actor,array[actor],coalesce(p_document#>'{session,courtBox}'='true'::jsonb,false)) returning * into s;$value$);

 definition:=pg_get_functiondef('public.web_results(uuid,uuid,uuid)'::regprocedure);
 if cardinality(string_to_array(definition,chart_marker))<>2 then raise exception 'Unexpected published chart projection'; end if;
 execute replace(definition,chart_marker,chart_marker||'s.box_shooting,');
end $$;

notify pgrst,'reload schema';
commit;
