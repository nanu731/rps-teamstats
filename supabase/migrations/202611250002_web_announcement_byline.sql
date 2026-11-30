begin;

create or replace function public.web_announcements(p_team_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare
  actor uuid := team_private.member_actor(p_team_id);
  staff boolean := team_private.can_post_announcement(p_team_id,actor);
  owner boolean := team_private.is_owner(p_team_id,actor);
begin
  return jsonb_build_object('can_post',staff,'posts',(
    select coalesce(jsonb_agg(to_jsonb(p) order by p.pinned desc,p.posted_at desc,p.id desc),'[]'::jsonb)
    from (
      select a.id,a.title,a.message,a.posted_at,a.revision,a.pinned,a.remind_on,
        r.first_name || ' ' || r.last_name as author_name,
        (staff and (owner or a.author_id=actor)) as can_edit
      from team_private.web_announcements a
      left join public.web_join_requests r
        on r.team_id=a.team_id and r.user_id=a.author_id and r.status='approved'
      where a.team_id=p_team_id and a.withdrawn_at is null
      order by a.pinned desc,a.posted_at desc,a.id desc limit 20
    ) p
  ));
end $$;

commit;
