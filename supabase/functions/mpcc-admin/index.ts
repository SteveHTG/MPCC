// MP Composite Crafter: admin and alert function (Supabase Edge Function "mpcc-admin")
//
// Actions (POST JSON, signed-in user's token in the Authorization header):
//   { action: "invite", email, full_name, company?, expires_at?, max_devices?, notes? }   admin only
//   { action: "reset-mfa", user_id }                                                     admin only
//   { action: "device-alert" }                                                           any licensed user
//
// Secrets to set in Supabase (Edge Functions > Secrets):
//   APP_URL             https://stevehtg.github.io/MPCC/
//   RESEND_API_KEY      Resend API key (for new-device alert emails)
//   ALERT_FROM          e.g. MP Composite Crafter <crafter@your-domain>
//   ADMIN_ALERT_EMAIL   optional: your address, to get a copy of every new-device alert
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.

import { createClient } from "npm:@supabase/supabase-js@2.119.2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

function claimsOf(token: string): Record<string, unknown> {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(part + "===".slice((part.length + 3) % 4)));
  } catch {
    return {};
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function sendMail(to: string[], subject: string, text: string) {
  const key = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("ALERT_FROM");
  if (!key || !from || to.length === 0) return { sent: false, reason: "email not set up" };
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to, subject, text }),
  });
  return { sent: r.ok, status: r.status };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const url = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const appUrl = Deno.env.get("APP_URL") ?? "https://stevehtg.github.io/MPCC/";

  const authHeader = req.headers.get("Authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "");
  if (!token) return json({ error: "Not signed in" }, 401);

  // Who is calling? (verifies the token with Supabase Auth)
  const asUser = createClient(url, anonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userErr } = await asUser.auth.getUser(token);
  if (userErr || !userData?.user) return json({ error: "Not signed in" }, 401);
  const caller = userData.user;
  const claims = claimsOf(token);
  const mfaOk = claims.aal === "aal2";

  const admin = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return json({ error: "Bad request" }, 400);
  }

  const { data: callerLic } = await admin
    .from("licenses").select("*").eq("user_id", caller.id).maybeSingle();

  // ── New-device alert ───────────────────────────────────────────────────
  if (body.action === "device-alert") {
    if (!mfaOk || !callerLic || !callerLic.active) return json({ error: "Not allowed" }, 403);
    // Only alert for a device that really did just sign in (checked on the server).
    const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const { data: dev } = await admin
      .from("devices").select("label, last_seen, first_seen, session_id")
      .eq("user_id", caller.id).eq("revoked", false)
      .eq("session_id", String(claims.session_id ?? ""))
      .gte("last_seen", since).maybeSingle();
    if (!dev) return json({ sent: false, reason: "no recent new device" });

    const when = new Date(dev.last_seen).toLocaleString("en-US", {
      timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short",
    });
    const name = callerLic.full_name || callerLic.email;
    const text =
      `Hi ${name},\n\n` +
      `Your MP Composite Crafter license was just signed in on ${dev.label || "a new device"} (${when} Eastern).\n\n` +
      `Each license works on up to ${callerLic.max_devices} devices at a time. ` +
      `If this wasn't you, contact ${Deno.env.get("SUPPORT_CONTACT") ?? "Steve Smith at 407-232-4493"} right away.\n`;
    const to = [callerLic.email];
    const copy = Deno.env.get("ADMIN_ALERT_EMAIL");
    const result = await sendMail(to, "New sign-in on your MP Composite Crafter license", text);
    if (copy && copy.toLowerCase() !== callerLic.email.toLowerCase()) {
      await sendMail([copy], `New device: ${name}`, text);
    }
    return json(result);
  }

  // Everything below is for the admin only.
  if (!mfaOk || !callerLic || !callerLic.active || !callerLic.is_admin) {
    return json({ error: "Admin only" }, 403);
  }

  // ── Invite or update a licensed user ─────────────────────────────────────
  if (body.action === "invite") {
    const email = String(body.email ?? "").trim().toLowerCase();
    if (!EMAIL_RE.test(email)) return json({ error: "Enter a valid email address" }, 400);
    const fullName = String(body.full_name ?? "").trim().slice(0, 120) || null;
    const company = String(body.company ?? "").trim().slice(0, 120) || null;
    const notes = String(body.notes ?? "").trim().slice(0, 500) || null;
    const maxDevices = Math.min(10, Math.max(1, Number(body.max_devices ?? 2) || 2));
    let expiresAt: string | null = null;
    if (body.expires_at) {
      const d = new Date(String(body.expires_at));
      if (isNaN(d.getTime())) return json({ error: "End date isn't a valid date" }, 400);
      expiresAt = d.toISOString();
    }

    const { data: existing } = await admin
      .from("licenses").select("user_id").eq("email", email).maybeSingle();

    let userId = existing?.user_id as string | undefined;
    let invited = false;

    if (userId) {
      // Already has an account. Re-send the invite only if they never accepted it.
      const { data: u } = await admin.auth.admin.getUserById(userId);
      if (u?.user && !u.user.email_confirmed_at && !u.user.last_sign_in_at) {
        const { error } = await admin.auth.admin.inviteUserByEmail(email, {
          redirectTo: appUrl, data: { full_name: fullName },
        });
        if (error) return json({ error: `Invite failed: ${error.message}` }, 400);
        invited = true;
      }
    } else {
      const { data, error } = await admin.auth.admin.inviteUserByEmail(email, {
        redirectTo: appUrl, data: { full_name: fullName },
      });
      if (error) {
        // An account may already exist without a license row (for example made by hand).
        let found: string | undefined;
        for (let page = 1; page <= 20 && !found; page++) {
          const { data: list } = await admin.auth.admin.listUsers({ page, perPage: 200 });
          found = list?.users.find((x) => (x.email ?? "").toLowerCase() === email)?.id;
          if (!list || list.users.length < 200) break;
        }
        if (!found) return json({ error: `Invite failed: ${error.message}` }, 400);
        userId = found;
      } else {
        userId = data.user.id;
        invited = true;
      }
    }

    const { error: upErr } = await admin.from("licenses").upsert({
      user_id: userId, email, full_name: fullName, company, notes,
      expires_at: expiresAt, max_devices: maxDevices, active: true,
    }, { onConflict: "user_id" });
    if (upErr) return json({ error: `Saving the license failed: ${upErr.message}` }, 400);

    return json({ ok: true, invited, user_id: userId });
  }

  // ── Reset someone's authenticator (lost phone) ────────────────────────────
  if (body.action === "reset-mfa") {
    const userId = String(body.user_id ?? "");
    if (!/^[0-9a-f-]{36}$/i.test(userId)) return json({ error: "Bad user" }, 400);
    if (userId === caller.id) return json({ error: "Reset your own authenticator from the Supabase dashboard" }, 400);
    const { data, error } = await admin.auth.admin.mfa.listFactors({ userId });
    if (error) return json({ error: error.message }, 400);
    for (const f of data?.factors ?? []) {
      const { error: delErr } = await admin.auth.admin.mfa.deleteFactor({ id: f.id, userId });
      if (delErr) return json({ error: delErr.message }, 400);
    }
    await admin.from("devices")
      .update({ revoked: true, revoked_at: new Date().toISOString(), revoked_by: "admin" })
      .eq("user_id", userId).eq("revoked", false);
    return json({ ok: true, removed: data?.factors?.length ?? 0 });
  }

  return json({ error: "Unknown action" }, 400);
});
