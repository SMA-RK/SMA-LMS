-- ONE-TIME: clears the OLD SMATech LMS tables (batches, tracks, attendance, …)
-- from a Supabase project so the SMALearn migrations can be applied there.
-- Keeps auth.users (people can still sign in) and remembers who was admin.
-- Deletes all old app data: batches, enrollments, submissions, materials, logs.

create table if not exists public._keep_admins as
  select id from public.profiles where role::text = 'admin' and email not like '%@example.com';

drop trigger if exists on_auth_user_created on auth.users;

do $$
declare r record;
begin
  for r in select c.relname, c.relkind from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind in ('v', 'm') loop
    execute format('drop %s if exists public.%I cascade', case r.relkind when 'v' then 'view' else 'materialized view' end, r.relname);
  end loop;
  for r in select tablename from pg_tables where schemaname = 'public' and tablename <> '_keep_admins' loop
    execute format('drop table if exists public.%I cascade', r.tablename);
  end loop;
  for r in select p.oid::regprocedure as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e') loop
    execute format('drop function if exists %s cascade', r.f);
  end loop;
  for r in select t.typname from pg_type t join pg_namespace n on n.oid = t.typnamespace
           where n.nspname = 'public' and t.typtype = 'e' loop
    execute format('drop type if exists public.%I cascade', r.typname);
  end loop;
end $$;

-- Old storage buckets from the previous app stay; SMALearn uses its own.
drop policy if exists "submissions: student uploads reserved path" on storage.objects;
