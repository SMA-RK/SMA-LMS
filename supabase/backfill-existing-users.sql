-- ONE-TIME, after the SMALearn migrations on a project that already had users:
-- give every existing sign-in a profile (as a student) and restore the admins.
insert into public.profiles (id, full_name, onboarded_at)
select u.id, coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', split_part(u.email, '@', 1)), null
from auth.users u where not exists (select 1 from public.profiles p where p.id = u.id);
insert into private.contacts (user_id, email)
select u.id, lower(u.email) from auth.users u where not exists (select 1 from private.contacts c where c.user_id = u.id)
on conflict do nothing;
update public.profiles set role = 'admin' where id in (select id from public._keep_admins);
drop table public._keep_admins;
-- Old demo accounts from the previous app (demo.*@example.com) aren't needed.
delete from auth.users where email like 'demo.%@example.com';
