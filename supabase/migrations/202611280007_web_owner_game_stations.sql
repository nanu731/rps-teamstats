begin;

create or replace function public.web_assign_game_seat(p_team_id uuid,p_game_id uuid,p_seat text,p_user_id uuid,p_expected_revision bigint) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=team_private.member_actor(p_team_id); g public.games; holder uuid; other_holder uuid; epoch bigint;
begin
  select * into g from public.games where team_id=p_team_id and id=p_game_id and game_roster is not null for update;
  if not found then raise exception 'Game assignments unavailable' using errcode='42501'; end if;
  if p_seat='box' then holder:=g.box_user_id; other_holder:=g.chart_user_id; epoch:=g.box_seat_revision;
  elsif p_seat='chart' then holder:=g.chart_user_id; other_holder:=g.box_user_id; epoch:=g.chart_seat_revision;
  else raise exception 'Choose a recording assignment' using errcode='22023'; end if;
  if not team_private.is_owner(p_team_id,actor) and (actor is distinct from p_user_id or holder is not null) then
    raise exception 'Only the owner can change an existing assignment' using errcode='42501'; end if;
  if p_user_id is not null and not team_private.game_seat_eligible(p_team_id,p_user_id,p_seat) then
    raise exception 'Eligible team manager required' using errcode='42501'; end if;
  if p_expected_revision is distinct from epoch or (p_user_id is not null and p_user_id=other_holder
    and not team_private.is_owner(p_team_id,p_user_id)) then
    raise exception 'Assignments changed or the manager already has another seat' using errcode='PT409'; end if;
  if holder is distinct from p_user_id then
    if p_seat='box' then
      update public.games set box_user_id=p_user_id,box_seat_revision=epoch+1 where id=g.id;
    else
      update public.games set chart_user_id=p_user_id,chart_seat_revision=epoch+1 where id=g.id;
      -- The previous holder may still operate the separately assigned clock.
      update public.web_sessions set recorder_user_id=coalesce(p_user_id,recorder_user_id),
        assignment_revision=assignment_revision+1,updated_at=clock_timestamp() where team_id=p_team_id and game_id=g.id;
    end if;
    perform team_private.audit(p_team_id,actor,'game.seat.'||p_seat,g.id);
  end if;
  return public.web_game_seats(p_team_id,p_game_id);
end $$;

create or replace function team_private.web_end_review(g public.games,seat text,actor uuid) returns jsonb
language plpgsql stable set search_path=pg_catalog as $$
declare sources jsonb; box jsonb; chart jsonb; source uuid; revision bigint; zero_players jsonb:='[]'; token text;
begin
 if seat is null or seat not in ('box','chart') or g.game_roster is null or
   actor is distinct from (case seat when 'box' then g.box_user_id else g.chart_user_id end) or
   not team_private.game_seat_eligible(g.team_id,actor,seat) then
   raise exception 'Current game recorder required' using errcode='42501';
 end if;
 sources:=team_private.web_game_sources(g);
 if not team_private.is_owner(g.team_id,actor) and exists(select 1 from team_private.web_game_finishes f where f.team_id=g.team_id and f.game_id=g.id
   and f.actor_id=actor and f.role<>seat and f.source_id=case seat when 'box' then (sources#>>'{chart,snapshot_id}')::uuid
     else (sources#>>'{box,version_id}')::uuid end) then
   raise exception 'Two different recorders must confirm these sources' using errcode='42501'; end if;
 if seat='box' then
   source:=(sources#>>'{box,version_id}')::uuid; revision:=g.box_seat_revision; box:=sources->'box';
   if exists(select 1 from team_private.web_game_finishes f where f.team_id=g.team_id and f.game_id=g.id
     and f.chart_snapshot_id=(sources#>>'{chart,snapshot_id}')::uuid) then chart:=sources->'chart'; end if;
   zero_players:=to_jsonb(team_private.web_zero_players(g.game_roster,box,chart));
 else
   source:=(sources#>>'{chart,snapshot_id}')::uuid; revision:=g.chart_seat_revision;
 end if;
 token:=encode(sha256(convert_to(jsonb_build_array(g.id,seat,source,revision,chart->>'snapshot_id',g.game_roster)::text,'UTF8')),'hex');
 return jsonb_build_object('source_id',source,'seat_revision',revision,'review_token',token,
   'zero_player_ids',zero_players,'game_roster',g.game_roster);
end $$;

notify pgrst,'reload schema';
commit;
