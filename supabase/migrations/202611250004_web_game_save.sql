-- Each explicit staff Save replaces the player-facing sheet atomically and keeps the prior version.
begin;
create function public.web_save_game_stats(p_team_id uuid, p_game_id uuid, p_items jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  actor uuid := team_private.statistics_actor(p_team_id);
  item jsonb; source public.stat_versions; saved public.stat_versions; base uuid;
  saved_items jsonb := '[]'; seen uuid[] := '{}';
begin
  if not team_private.has_capability(p_team_id,actor,'stats.publish') then
    raise exception 'Saving stats for the team requires publishing access' using errcode='42501';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 4
    or octet_length(p_items::text)>4194304 then raise exception 'Invalid stat sheets' using errcode='22023'; end if;
  for item in select value from jsonb_array_elements(p_items) loop
    source := team_private.lock_stat(p_team_id,(item->>'version_id')::uuid,(item->>'expected_revision')::bigint);
    if source.game_id is distinct from p_game_id or source.status='superseded' or
      (source.author_user_id<>actor and source.status<>'published' and not
        (source.status='submitted' and team_private.has_capability(p_team_id,actor,'stats.review'))) then
      raise exception 'Stat sheet access denied' using errcode='42501';
    end if;
    if source.dataset_id=any(seen) or item->>'result_id' is null then
      raise exception 'Each stat sheet requires a unique save' using errcode='22023';
    end if;
    seen:=array_append(seen,source.dataset_id);
    select published_version_id into base from public.stat_datasets where id=source.dataset_id for update;
    if base is distinct from (case when source.status='published' then source.id else source.base_published_version_id end) then
      raise exception 'Team results changed. Reload the stat sheet.' using errcode='PT409';
    end if;
    perform team_private.validate_stats(p_team_id,p_game_id,source.dataset_type,item->'records',item->'covered_roster',true);
    insert into public.stat_versions(id,team_id,game_id,dataset_id,dataset_type,author_user_id,status,records,covered_roster,base_published_version_id)
      values((item->>'result_id')::uuid,p_team_id,p_game_id,source.dataset_id,source.dataset_type,actor,'completed',item->'records',item->'covered_roster',base)
      returning * into saved;
    if source.status='draft' then
      update public.stat_versions set status='superseded',revision=revision+1,updated_at=now() where id=source.id;
    end if;
    saved:=team_private.accept_stat(saved,actor);
    saved_items:=saved_items||jsonb_build_array(to_jsonb(saved));
  end loop;
  return saved_items;
end $$;
revoke all on function public.web_save_game_stats(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.web_save_game_stats(uuid,uuid,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
