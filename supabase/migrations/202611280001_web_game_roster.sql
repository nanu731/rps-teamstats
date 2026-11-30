begin;

-- Null identifies games created before game-day participation was tracked.
alter table public.games add column game_roster jsonb
  check (game_roster is null or jsonb_typeof(game_roster) = 'array');

create function public.web_create_rostered_game(
  p_team_id uuid, p_game_id uuid, p_date date, p_opponent text, p_home_away text,
  p_game_type text, p_player_ids uuid[]
) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  actor uuid := team_private.statistics_actor(p_team_id);
  existing public.games;
  snapshot jsonb;
  selected uuid[];
begin
  select array_agg(distinct id order by id) into selected from unnest(p_player_ids) as ids(id);
  if coalesce(cardinality(selected),0) = 0 or cardinality(selected) <> cardinality(p_player_ids)
     or array_position(selected,null) is not null then
    raise exception 'Select at least one eligible player without duplicates' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_game_id::text,0));
  select * into existing from public.games where id=p_game_id for update;
  if found then
    if existing.team_id<>p_team_id or existing.created_by<>actor then
      raise exception 'Game unavailable' using errcode='42501';
    end if;
    if existing.game_roster is null or existing.date is distinct from p_date or
       existing.opponent is distinct from btrim(p_opponent) or existing.home_away is distinct from p_home_away or
       existing.game_type is distinct from p_game_type or selected is distinct from
       (select array_agg((p->>'id')::uuid order by (p->>'id')::uuid)
        from jsonb_array_elements(existing.game_roster) p where (p->>'selectedAtCreation')::boolean) then
      raise exception 'Game setup changed. Reopen the saved game.' using errcode='PT409';
    end if;
    return to_jsonb(existing);
  end if;
  select jsonb_agg(jsonb_build_object('id',id,'version',version,'name',display_name,'number',jersey_number,
    'available',id=any(selected),'selectedAtCreation',id=any(selected)) order by display_name,id) into snapshot
    from public.roster_entries where team_id=p_team_id and archived_at is null;
  if (select count(*) from jsonb_array_elements(snapshot) p where (p->>'available')::boolean) <> cardinality(selected) then
    raise exception 'The roster changed. Check the players and try again.' using errcode='22023';
  end if;
  perform public.stats_create_game(p_team_id,p_game_id,p_date,p_opponent,p_home_away,p_game_type);
  update public.games set game_roster=snapshot where team_id=p_team_id and id=p_game_id returning * into existing;
  return to_jsonb(existing);
end $$;

revoke all on function public.web_create_rostered_game(uuid,uuid,date,text,text,text,uuid[]) from public,anon,authenticated;
grant execute on function public.web_create_rostered_game(uuid,uuid,date,text,text,text,uuid[]) to authenticated;

do $$
declare definition text:=pg_get_functiondef('public.web_results(uuid,uuid,uuid)'::regprocedure);
  marker text:='g.date,g.opponent,g.home_away,g.game_type from public.games';
begin
  if cardinality(string_to_array(definition,marker))<>2 then raise exception 'Unexpected game result projection'; end if;
  execute replace(definition,marker,'g.date,g.opponent,g.home_away,g.game_type,g.game_roster from public.games');
end $$;
notify pgrst,'reload schema';
commit;
