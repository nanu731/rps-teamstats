begin;
create function public.web_add_game_player(p_team_id uuid,p_game_id uuid,p_player_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=team_private.statistics_actor(p_team_id); g public.games; roster jsonb;
begin
  if not team_private.has_capability(p_team_id,actor,'stats.publish') then
    raise exception 'Game staff access required' using errcode='42501';
  end if;
  select * into g from public.games where team_id=p_team_id and id=p_game_id for update;
  if not found or g.game_roster is null or not exists(select 1 from jsonb_array_elements(g.game_roster) p where (p->>'id')::uuid=p_player_id) then
    raise exception 'Choose a player from this game roster' using errcode='22023';
  end if;
  if g.game_roster @> jsonb_build_array(jsonb_build_object('id',p_player_id,'available',true)) then return to_jsonb(g); end if;
  if (public.web_game_report(p_team_id,p_game_id)->>'status')='final' then
    raise exception 'This game has finished' using errcode='PT409';
  end if;
  select jsonb_agg(case when (p->>'id')::uuid=p_player_id then p||'{"available":true}'::jsonb else p end order by n) into roster
    from jsonb_array_elements(g.game_roster) with ordinality as entry(p,n);
  update public.games set game_roster=roster where id=g.id returning * into g;
  return to_jsonb(g);
end $$;
revoke all on function public.web_add_game_player(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.web_add_game_player(uuid,uuid,uuid) to authenticated;

-- The chart keeps the full snapshot for late substitutions. Only available players may record a game event.
create function team_private.check_game_chart_players() returns trigger language plpgsql set search_path=pg_catalog as $$
declare roster jsonb;
begin
  select g.game_roster into roster from public.web_sessions s join public.games g on g.id=s.game_id and g.team_id=s.team_id
    where s.id=new.session_id and s.team_id=new.team_id;
  if roster is not null and exists(select 1 from jsonb_array_elements(new.document->'session'->'changes') c
    where c->'after'->>'team'='ours' and c->'after'->>'playerID' is not null and not exists(
      select 1 from jsonb_array_elements(roster) p where (p->>'available')::boolean and (p->>'id')::uuid=(c->'after'->>'playerID')::uuid)) then
    raise exception 'Add the player to this game first' using errcode='22023';
  end if;
  return new;
end $$;
revoke all on function team_private.check_game_chart_players() from public,anon,authenticated;
create trigger check_game_chart_players before insert on public.web_session_snapshots for each row execute function team_private.check_game_chart_players();

create function team_private.check_game_box_players() returns trigger language plpgsql set search_path=pg_catalog as $$
declare roster jsonb;
begin
  if new.dataset_type<>'box_scores' then return new; end if;
  select game_roster into roster from public.games where id=new.game_id and team_id=new.team_id;
  if roster is not null and exists(select 1 from jsonb_array_elements(new.records) r where not exists(
    select 1 from jsonb_array_elements(roster) p where (p->>'available')::boolean and (p->>'id')::uuid=(r->>'playerID')::uuid)) then
    raise exception 'Add the player to this game first' using errcode='22023';
  end if;
  return new;
end $$;
revoke all on function team_private.check_game_box_players() from public,anon,authenticated;
create trigger check_game_box_players before insert or update of records on public.stat_versions for each row execute function team_private.check_game_box_players();
notify pgrst,'reload schema';
commit;
