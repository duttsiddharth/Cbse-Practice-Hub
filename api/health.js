// api/health.js
// Open https://<your-site>/api/health in a browser to diagnose payment setup.
// Reports which env vars are present and whether the API can actually WRITE to
// the purchases table (the exact thing that was silently failing).
// Safe: it writes a probe row then deletes it, and never reveals secret values.

import { createClient } from "@supabase/supabase-js";

export default async function handler(req, res) {
  const out = {
    ok: false,
    checkedAt: new Date().toISOString(),
    env: {},
    supabase: {},
    razorpay: {},
    hint: "",
  };

  // 1) Env-var presence (booleans only — never expose the values)
  const url = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  out.env.SUPABASE_URL = !!url;
  out.env.SUPABASE_SERVICE_ROLE_KEY = !!serviceKey;
  out.env.RAZORPAY_KEY_ID = !!process.env.RAZORPAY_KEY_ID;
  out.env.RAZORPAY_KEY_SECRET = !!process.env.RAZORPAY_KEY_SECRET;

  // Which Supabase project (ref only, not the key) — helps catch "wrong project".
  try { out.supabase.projectRef = url ? new URL(url).host.split(".")[0] : null; } catch { out.supabase.projectRef = null; }

  // Detect anon-key-pasted-as-service-role (common mistake): decode JWT role claim.
  if (serviceKey) {
    try {
      const payload = JSON.parse(Buffer.from(serviceKey.split(".")[1], "base64").toString("utf8"));
      out.supabase.keyRole = payload.role || "unknown";
      out.supabase.keyRoleIsServiceRole = payload.role === "service_role";
    } catch {
      out.supabase.keyRole = "unparseable";
      out.supabase.keyRoleIsServiceRole = false;
    }
  }

  if (!url || !serviceKey) {
    out.hint = "Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in Vercel. Add them and redeploy.";
    return res.status(200).json(out);
  }
  if (out.supabase.keyRoleIsServiceRole === false) {
    out.hint = "SUPABASE_SERVICE_ROLE_KEY is present but is NOT the service_role key " +
               `(role="${out.supabase.keyRole}"). You likely pasted the anon key. Use the service_role secret and redeploy.`;
    return res.status(200).json(out);
  }

  // 2) Can we actually WRITE to purchases? (the real test)
  const supa = createClient(url, serviceKey, { auth: { persistSession: false } });
  const probeId = `health_probe_${Date.now()}`;
  try {
    const { error: insErr } = await supa.from("purchases").insert({
      razorpay_order_id: probeId,
      customer_email: "healthcheck@local",
      scope: "all",
      plan_key: "all",
      kind: "year",
      amount: 0,
      status: "created",
    });
    if (insErr) {
      out.supabase.canWritePurchases = false;
      out.supabase.writeError = insErr.message;
      out.hint = "Connected, but the insert into 'purchases' was rejected. If this mentions RLS, " +
                 "the key isn't really service_role. Otherwise check the table columns.";
      return res.status(200).json(out);
    }
    out.supabase.canWritePurchases = true;
    // clean up the probe row
    await supa.from("purchases").delete().eq("razorpay_order_id", probeId);
  } catch (e) {
    out.supabase.canWritePurchases = false;
    out.supabase.writeError = e?.message || String(e);
    out.hint = "Could not reach Supabase. Check SUPABASE_URL points at the right project.";
    return res.status(200).json(out);
  }

  out.razorpay.configured = out.env.RAZORPAY_KEY_ID && out.env.RAZORPAY_KEY_SECRET;
  out.ok = out.env.SUPABASE_URL && out.env.SUPABASE_SERVICE_ROLE_KEY &&
           out.supabase.canWritePurchases && out.razorpay.configured;
  out.hint = out.ok
    ? "All green. Payments should work end-to-end now."
    : "Supabase writes work; check the Razorpay env vars flagged above.";
  return res.status(200).json(out);
}
