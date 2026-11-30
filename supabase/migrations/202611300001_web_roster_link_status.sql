create or replace function public.web_roster(p_team_id uuid)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare a uuid := team_private.actor();
begin
  if a is null or not team_private.is_active(p_team_id,a) then
    raise exception 'Active membership required' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'can_edit', team_private.can_edit_web_roster(p_team_id,a),
    'players', (select coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'display_name', r.display_name, 'number', r.jersey_number,
      'version', r.version, 'first_name', p.first_name, 'last_name', p.last_name,
      'account_linked', exists (select 1 from public.team_player_accounts account
        where account.team_id = r.team_id and account.player_id = r.id),
      'photo', translate(encode(p.photo_jpeg, 'base64'), chr(10), '')
    ) order by r.display_name, r.id), '[]'::jsonb)
    from public.roster_entries r
    left join team_private.web_roster_profiles p on p.team_id = r.team_id and p.roster_id = r.id
    where r.team_id = p_team_id and r.archived_at is null)
  );
end $$;
