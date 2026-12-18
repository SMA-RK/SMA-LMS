-- Run AFTER the first administrator has signed in to SMALearn once with Google.
-- Replace the placeholder with that person's Google email (for example the SMATech admin mailbox).
update public.profiles set role = 'admin'
where id = (select user_id from private.contacts where lower(email) = lower('<smatech-admin-email>'));

-- Check: should return one row with role = admin.
select p.full_name, c.email, p.role
from public.profiles p join private.contacts c on c.user_id = p.id
where p.role = 'admin';
