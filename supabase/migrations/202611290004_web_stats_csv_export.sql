-- CSV is a coach/owner action, independent of managers' statistics-entry rights.
-- Source preparation only; this migration does not activate hosted services.
begin;
create function team_private.can_export_web_stats(t uuid,a uuid) returns boolean
language sql stable security definer set search_path=pg_catalog as $$
 select team_private.is_active(t,a) and (team_private.is_owner(t,a) or exists(
  select 1 from public.team_memberships where team_id=t and user_id=a and web_role='coach'
 ))
$$;
revoke all on function team_private.can_export_web_stats(uuid,uuid) from public,anon,authenticated;

create function public.web_stats_export_access(p_team_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=team_private.member_actor(p_team_id);
begin
 return jsonb_build_object('allowed',team_private.can_export_web_stats(p_team_id,a));
end $$;

-- Re-read accepted results at export time; cached UI roles/results never authorize a download.
create function public.web_stats_export(p_team_id uuid,p_season_id uuid default null,
 p_game_id uuid default null,p_player_id uuid default null) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare
 a uuid:=team_private.member_actor(p_team_id);result jsonb;part jsonb;g uuid;roster jsonb;
begin
 if not team_private.can_export_web_stats(p_team_id,a) then
  raise exception 'Only the owner and active coaches can export statistics' using errcode='42501';
 end if;
 if p_season_id is not null and p_game_id is not null then
  raise exception 'Choose one season or game' using errcode='22023';
 end if;
 if p_player_id is not null and not exists(select 1 from public.roster_entries
   where team_id=p_team_id and id=p_player_id) then
  raise exception 'Player export scope unavailable' using errcode='42501';
 end if;
 if p_season_id is not null or p_game_id is not null then
  result:=public.web_results(p_team_id,p_season_id,p_game_id);
 else
  result:='{"games":[],"versions":[],"charts":[]}'::jsonb;
  for g in select id from public.games where team_id=p_team_id order by date,id loop
   part:=public.web_results(p_team_id,p_game_id=>g);
   result:=jsonb_build_object('games',(result->'games')||(part->'games'),
    'versions',(result->'versions')||(part->'versions'),'charts',(result->'charts')||(part->'charts'));
   if octet_length(result::text)>4194304 then
    raise exception 'Export too large; choose one season or game' using errcode='22023';
   end if;
  end loop;
 end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',display_name,'number',jersey_number,'version',version)
  order by id),'[]'::jsonb) into roster from public.roster_entries where team_id=p_team_id;
 result:=jsonb_build_object('results',result,'roster',roster,'player_id',p_player_id);
 if octet_length(result::text)>4194304 then
  raise exception 'Export too large; choose one season or game' using errcode='22023';
 end if;
 return result;
end $$;
revoke all on function public.web_stats_export_access(uuid),public.web_stats_export(uuid,uuid,uuid,uuid) from public,anon;
grant execute on function public.web_stats_export_access(uuid),public.web_stats_export(uuid,uuid,uuid,uuid) to authenticated;
notify pgrst,'reload schema';
commit;
