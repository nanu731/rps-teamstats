-- The owner session check takes row locks, so PostgREST must allow them on POST.
alter function public.web_roster_link_candidates(uuid) volatile;
notify pgrst, 'reload schema';
