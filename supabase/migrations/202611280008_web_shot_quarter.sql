-- Save the quarter with the recorder's versioned chart. Older charts retain their clock readings.
begin;
do $migration$
declare
 definition text := pg_get_functiondef('team_private.web_document(uuid,uuid,text,jsonb,jsonb)'::regprocedure);
 allowed text := '''savedAt'',''courtBox'']);';
 numeric_clock text := 'jsonb_typeof(e->''clock'') is distinct from ''number''';
begin
 if cardinality(string_to_array(definition,allowed)) <> 2 or
    cardinality(string_to_array(definition,numeric_clock)) <> 2 then
   raise exception 'Unexpected shot chart validator';
 end if;
 definition := replace(definition,allowed,'''savedAt'',''courtBox'',''quarter'']);'||$guard$
 if s?'quarter' and (p_kind <> 'game' or coalesce(s->>'quarter','') not in
     ('Quarter 1','Quarter 2','Quarter 3','Quarter 4','Overtime')) then
   raise exception 'Invalid shot chart quarter' using errcode='22023';
 end if;
 if previous->'session'?'quarter' and not (s?'quarter') then
   raise exception 'Reload the chart before saving' using errcode='PT409';
 end if;
 $guard$);
 execute replace(definition,numeric_clock,'jsonb_typeof(e->''clock'') not in (''null'',''number'')');
end $migration$;
commit;
