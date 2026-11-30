-- A recorder-only handoff preserves the previous clock assignment, even after its holder loses eligibility.
begin;
do $$
declare
 definition text := pg_get_functiondef('public.web_session_command(uuid,uuid,text,uuid,bigint,bigint,jsonb,jsonb)'::regprocedure);
 guard text := 'not team_private.has_capability(p_team_id,clock_actor,''sessions.clock'')';
begin
 if cardinality(string_to_array(definition,guard)) <> 2 then
   raise exception 'Unexpected session assignment validator';
 end if;
 execute replace(definition,guard,'(clock_actor is distinct from s.clock_user_id and ' || guard || ')');
end $$;
commit;
