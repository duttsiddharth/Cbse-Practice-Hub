// api/order/create.js
// POST { planKey: "class"|"all"|"lifetime", cls: number|null,
//        customer: { name, email, contact } }
// -> { order_id, key_id, amount, currency, scope }
//
// The server picks the amount from CATALOG — never trust an amount from the
// client. Creates a Razorpay order and a "created" row in Supabase.

import { razorpay, RAZORPAY_KEY_ID, CATALOG } from "../_lib/razorpay.js";
import { supabaseAdmin, normaliseScope } from "../_lib/supabaseAdmin.js";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const { planKey, cls, customer } = req.body || {};
    const product = CATALOG[planKey];
    if (!product) return res.status(400).json({ error: "Invalid plan" });

    const scope = product.scope === "class" ? normaliseScope(cls) : "all";
    if (!scope) return res.status(400).json({ error: "Invalid class scope" });

    const email = (customer?.email || "").trim().toLowerCase();
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return res.status(400).json({ error: "A valid email is required" });
    }

    // 1) Upsert the customer — and CHECK the result.
    const { error: custErr } = await supabaseAdmin
      .from("customers")
      .upsert(
        { email, name: customer?.name || null, contact: customer?.contact || null },
        { onConflict: "email" }
      );
    if (custErr) {
      console.error("[order/create] customers upsert failed:", custErr);
      return res.status(500).json({ error: "Database not reachable (customers). Check Supabase setup." });
    }

    // 2) Create the Razorpay order.
    const order = await razorpay.orders.create({
      amount: product.amount,
      currency: "INR",
      receipt: `cbse_${Date.now()}`,
      notes: { planKey, scope, kind: product.kind, email, product: "CBSE Practice Hub" },
    });

    // 3) Store the order row — and CHECK the result. If this fails we must NOT
    //    let the customer pay, or they'd be charged with no way to grant access.
    const { error: purErr } = await supabaseAdmin.from("purchases").upsert(
      {
        razorpay_order_id: order.id,
        customer_email: email,
        scope,
        plan_key: planKey,
        kind: product.kind,
        amount: product.amount,
        status: "created",
        raw: order,
      },
      { onConflict: "razorpay_order_id" }
    );
    if (purErr) {
      console.error("[order/create] purchases upsert failed:", purErr);
      // Surface the real reason so it's debuggable instead of a later "Order not found".
      return res.status(500).json({
        error: "Could not save the order. Check that the 'purchases' table exists and " +
               "SUPABASE_SERVICE_ROLE_KEY is set in Vercel.",
        detail: purErr.message || String(purErr),
      });
    }

    return res.status(200).json({
      order_id: order.id,
      key_id: RAZORPAY_KEY_ID,
      amount: product.amount,
      currency: "INR",
      scope,
    });
  } catch (err) {
    console.error("[order/create]", err);
    return res.status(500).json({ error: "Could not create order", detail: err?.message });
  }
}
