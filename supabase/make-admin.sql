-- MP Composite Crafter: make yourself the admin.
-- Run once in the SQL Editor after you've added yourself under Authentication > Users.
-- Change the email on the last line to the one you added, then press Run.
insert into public.licenses (user_id, email, full_name, is_admin, max_devices, active)
select id, lower(email), 'Steve Smith', true, 3, true
from auth.users
where lower(email) = lower('YOUR_EMAIL_HERE')
on conflict (user_id) do update set is_admin = true, active = true;

-- You should see one row here with is_admin = true. No row means the email above doesn't match.
select email, full_name, is_admin, max_devices from public.licenses where is_admin;
