# Composite Crafter accounts: setup at your computer

This turns on sign-in for MP Composite Crafter. After it's live, the composite data only opens for people you invite, with their password plus a code from an authenticator app, on up to 2 devices each (you set the number per person).

Do steps 1 to 7 first. None of them change the live site. Step 8 (merging) is the switch.

You'll need: your Supabase login, a domain you control for sending email (parpoint.app works, its DNS is at name.com), the seed file `mpcc-composites-rev3.sql` (attached in our chat, not in the repo), and an authenticator app on your phone (Google Authenticator, Microsoft Authenticator or 1Password).

## 1. Create the Supabase project (about 5 minutes)

1. At supabase.com, open your organization and press **New project**.
2. Name it `mp-composite-crafter`, pick region **East US**, and save the database password somewhere safe (you won't need it day to day).
3. In a paid organization this adds about $10 a month. On the free plan it costs nothing but pauses after a week with no use, so paid is the right choice once you're selling licenses.

## 2. Build the database

1. In the new project, open **SQL Editor**, press **New query**.
2. Paste all of `supabase/setup.sql` from this branch and press **Run**. "Success. No rows returned" is right.
3. New query again, paste all of `mpcc-composites-rev3.sql` and press **Run**. The last line should show **274**.

Both files are safe to run again if something goes wrong.

## 3. Lock down sign-ups and set the web address

In **Authentication**:

1. **Sign In / Providers**: turn **off** "Allow new users to sign up". Leave Email turned on. Only people you invite can get in.
2. **URL Configuration**: Site URL `https://stevehtg.github.io/MPCC/`, and add a Redirect URL `https://stevehtg.github.io/MPCC/**`
3. **Multi-Factor**: make sure **TOTP (App Authenticator)** is enabled. It usually is by default.

## 4. Set up the free email sender (Resend)

Supabase's built-in email only sends to your own team, so invites need a sender.

1. Make a free account at resend.com (3,000 emails a month free).
2. **Domains > Add domain**, enter `parpoint.app` (or a subdomain like `mail.parpoint.app`), and add the DNS records it shows at name.com. Wait for it to say Verified.
3. **API Keys > Create API key** (Sending access). Copy it; you'll paste it twice.
4. Back in Supabase, **Authentication > Emails > SMTP Settings**, turn on custom SMTP:
   - Sender email: `crafter@parpoint.app` (any address on the verified domain)
   - Sender name: `MP Composite Crafter`
   - Host `smtp.resend.com`, Port `465`, Username `resend`, Password: the API key
5. Optional: **Authentication > Emails > Templates > Invite user**, change the subject to "Your MP Composite Crafter license" and the text to say who it's from.

## 5. Add the admin function (sends invites and new-device alerts)

1. **Edge Functions > Deploy a new function > Via Editor**. Name it exactly `mpcc-admin`.
2. Replace the sample code with all of `supabase/functions/mpcc-admin/index.ts` and press **Deploy**.
3. **Edge Functions > Secrets**, add:
   - `RESEND_API_KEY`: the Resend API key
   - `ALERT_FROM`: `MP Composite Crafter <crafter@parpoint.app>`
   - `ADMIN_ALERT_EMAIL`: your email, if you want a copy of every new-device alert (optional)
   - `SUPPORT_CONTACT`: who buyers should contact, if not "Steve Smith at 407-232-4493" (optional)
   - `APP_URL`: only if the app ever moves off `https://stevehtg.github.io/MPCC/`

## 6. Make yourself the admin

1. **Authentication > Users > Add user > Create new user**. Enter your email and a strong password, tick **Auto Confirm User**.
2. SQL Editor, paste `supabase/make-admin.sql`, put your email where it says `YOUR_EMAIL_HERE`, press **Run**. You should see one row with `is_admin` true.

## 7. Connect the app

**Project Settings > API Keys** has the publishable key (starts `sb_publishable_`), and the **Connect** button at the top shows the Project URL (`https://xxxx.supabase.co`). Both are safe to be public.

Send me those two and I'll put them in the branch, or paste them yourself into `MPCC_CONFIG` near the bottom of `index.html` in place of `PASTE_SUPABASE_PROJECT_URL` and `PASTE_SUPABASE_PUBLISHABLE_KEY`.

Optional check before going live: download the branch as a ZIP from GitHub, open `index.html` in Chrome, and sign in with step 6's email and password. It will show a QR code: scan it with your authenticator app and type the 6-digit code. You should see all 274 composites.

## 8. Go live

1. Merge the pull request. GitHub Pages updates the live link in a minute or two.
2. Open https://stevehtg.github.io/MPCC/, sign in, and scan the QR code with your authenticator app (skip if you did the check in step 7).
3. **Account > Manage licenses**, under "Add a licensed user": email, name, company, end date (blank for no end), devices (2 by default). They get an email, set a password, and set up their own authenticator.

From the moment it's merged, anyone using the link sees a sign-in screen instead of data until you invite them.

## Day to day, in Manage licenses

- **Turn off**: blocks someone right away and signs out their devices. Turn on to let them back in (they sign in again).
- **Devices**: see where they're signed in, sign one out. A flag shows if someone has 4 or more device changes in 30 days, which usually means a shared login.
- **Reset authenticator**: for a lost phone. They set it up again at their next sign-in.
- **Resend invite**: if they lost the email.
- If you lose your own phone, run this in the SQL Editor with your email, then sign in and set it up again: `delete from auth.mfa_factors where user_id = (select id from auth.users where email = 'YOUR_EMAIL');`

## Updating composite data later

Run a new seed file in the SQL Editor (same format as `mpcc-composites-rev3.sql`). Users get the new data the next time they open the app online. Nothing in the repo needs to change.
