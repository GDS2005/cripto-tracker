import { createClient } from "npm:@supabase/supabase-js@2";

const json = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const number = (value: number, digits = 2) =>
  value.toLocaleString("es-AR", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });

const htmlEntities: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (character) => htmlEntities[character] ?? character);

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : "Error desconocido";

async function getAllRows<T>(
  loadPage: (from: number, to: number) => Promise<{ data: T[] | null; error: unknown }>,
) {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await loadPage(from, from + 999);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < 1000) return rows;
  }
}

async function fetchPriceBatch(
  symbols: string[],
  prices: Map<string, { price: number; change: number }>,
): Promise<number> {
  try {
    const query = encodeURIComponent(JSON.stringify(symbols.map((symbol) => `${symbol}USDT`)));
    const response = await fetch(`https://api.binance.com/api/v3/ticker/24hr?symbols=${query}`);
    if (!response.ok) {
      if (response.status === 400 && symbols.length > 1) {
        const midpoint = Math.ceil(symbols.length / 2);
        const failures = await Promise.all([
          fetchPriceBatch(symbols.slice(0, midpoint), prices),
          fetchPriceBatch(symbols.slice(midpoint), prices),
        ]);
        return failures.reduce((total, count) => total + count, 0);
      }
      console.error(`Binance responded HTTP ${response.status} for ${symbols.length} symbols.`);
      return 1;
    }
    const rows = await response.json();
    if (!Array.isArray(rows)) {
      console.error("Binance returned an invalid price response.");
      return 1;
    }
    for (const row of rows) {
      const price = Number(row.lastPrice);
      const change = Number(row.priceChangePercent);
      if (Number.isFinite(price) && price > 0 && Number.isFinite(change)) {
        prices.set(String(row.symbol).replace(/USDT$/, ""), { price, change });
      }
    }
    return 0;
  } catch (error) {
    console.error(`Binance price request failed for ${symbols.length} symbols:`, error);
    return 1;
  }
}

async function fetchPrices(symbols: string[]) {
  const prices = new Map<string, { price: number; change: number }>();
  let failures = 0;
  for (let index = 0; index < symbols.length; index += 50) {
    failures += await fetchPriceBatch(symbols.slice(index, index + 50), prices);
  }
  return { prices, failures };
}

function alertMessage(
  alert: AlertRow,
  market: { price: number; change: number },
  average: number | undefined,
) {
  if (alert.type === "change24h") {
    const hit = alert.dir === "below"
      ? market.change <= -alert.value
      : market.change >= alert.value;
    if (!hit) return null;
    return `${alert.symbol} ${alert.dir === "below" ? "cayó" : "subió"} ${number(Math.abs(market.change))}% en 24 h`;
  }

  if (alert.type === "position") {
    if (!average) return null;
    const change = (market.price / average - 1) * 100;
    const hit = alert.dir === "below" ? change <= -alert.value : change >= alert.value;
    if (!hit) return null;
    return `Tu posición en ${alert.symbol} está en ${change >= 0 ? "+" : ""}${number(change)}%`;
  }

  const hit = alert.dir === "below"
    ? market.price <= alert.value
    : market.price >= alert.value;
  if (!hit) return null;
  const threshold = `US$ ${number(alert.value)}`;
  const current = `US$ ${number(market.price)}`;
  return `${alert.symbol} ${alert.dir === "below" ? "bajó de" : "superó"} ${threshold} (ahora ${current})`;
}

type AlertRow = {
  id: string;
  user_id: string;
  symbol: string;
  type: "price" | "change24h" | "position";
  dir: "below" | "above";
  value: number;
  cooldown_minutes: number;
  last_fired_at: string | null;
};

type NotificationRow = {
  id: string;
  user_id: string;
  message: string;
  email_status: "pending" | "sending" | "sent";
  email_claimed_at: string | null;
  discord_status: "pending" | "sending" | "sent";
  discord_claimed_at: string | null;
};

const isClaimAvailable = (
  status: "pending" | "sending" | "sent",
  claimedAt: string | null,
  staleBefore: number,
) => status === "pending" ||
  (status === "sending" && claimedAt != null && Date.parse(claimedAt) < staleBefore);

Deno.serve(async (request) => {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const cronSecret = Deno.env.get("CRON_SECRET");
  if (!cronSecret || request.headers.get("Authorization") !== `Bearer ${cronSecret}`) {
    return json({ error: "Unauthorized" }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const resendApiKey = Deno.env.get("RESEND_API_KEY");
  const resendFromEmail = Deno.env.get("RESEND_FROM_EMAIL");
  const discordWebhookUrl = Deno.env.get("DISCORD_WEBHOOK_URL");

  if (!supabaseUrl || !serviceRoleKey || !resendApiKey || !resendFromEmail || !discordWebhookUrl) {
    console.error("Required Supabase, Resend, or Discord function secrets are missing.");
    return json({ error: "Notification service is not configured" }, 500);
  }

  let discordWebhook: URL;
  try {
    discordWebhook = new URL(discordWebhookUrl);
  } catch {
    return json({ error: "Discord webhook URL is invalid" }, 500);
  }
  if (
    discordWebhook.protocol !== "https:" ||
    !["discord.com", "discordapp.com"].includes(discordWebhook.hostname) ||
    !discordWebhook.pathname.startsWith("/api/webhooks/")
  ) {
    return json({ error: "Discord webhook URL is invalid" }, 500);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  try {
    const now = new Date();
    const activeAlerts = await getAllRows<AlertRow>((from, to) =>
      supabase
        .from("alerts")
        .select("id,user_id,symbol,type,dir,value,cooldown_minutes,last_fired_at")
        .eq("done", false)
        .order("id")
        .range(from, to)
    );
    const dueAlerts = activeAlerts.filter((alert) =>
      !alert.last_fired_at ||
      now.getTime() - Date.parse(alert.last_fired_at) >= alert.cooldown_minutes * 60_000
    );
    const symbols = [...new Set(dueAlerts.map((alert) => alert.symbol))];
    const { prices, failures: priceFailures } = symbols.length
      ? await fetchPrices(symbols)
      : { prices: new Map<string, { price: number; change: number }>(), failures: 0 };

    const positionUsers = [...new Set(
      dueAlerts.filter((alert) => alert.type === "position").map((alert) => alert.user_id),
    )];
    const averages = new Map<string, Map<string, number>>();
    await Promise.all(positionUsers.map(async (userId) => {
      const purchases = await getAllRows<{ symbol: string; qty: number; buy: number | null }>(
        (from, to) => supabase
          .from("purchases")
          .select("symbol,qty,buy")
          .eq("user_id", userId)
          .not("buy", "is", null)
          .order("symbol")
          .order("id")
          .range(from, to),
      );
      const totals = new Map<string, { qty: number; cost: number }>();
      for (const purchase of purchases) {
        const total = totals.get(purchase.symbol) ?? { qty: 0, cost: 0 };
        total.qty += Number(purchase.qty);
        total.cost += Number(purchase.qty) * Number(purchase.buy);
        totals.set(purchase.symbol, total);
      }
      averages.set(
        userId,
        new Map([...totals].map(([symbol, total]) => [symbol, total.cost / total.qty])),
      );
    }));

    let triggered = 0;
    for (const alert of dueAlerts) {
      const market = prices.get(alert.symbol);
      if (!market) continue;
      const average = averages.get(alert.user_id)?.get(alert.symbol);
      const message = alertMessage(alert, market, average);
      if (!message) continue;
      const { data, error } = await supabase.rpc("enqueue_alert_notification", {
        p_alert_id: alert.id,
        p_message: message,
        p_triggered_at: now.toISOString(),
      });
      if (error) throw error;
      if (data) triggered += 1;
    }

    const notifications = await getAllRows<NotificationRow>((from, to) =>
      supabase
        .from("alert_notifications")
        .select("id,user_id,message,email_status,email_claimed_at,discord_status,discord_claimed_at")
        .or("email_status.neq.sent,discord_status.neq.sent")
        .order("id")
        .range(from, to)
    );
    const staleBefore = Date.now() - 5 * 60_000;
    const userEmails = new Map<string, string>();
    let pendingDeliveries = 0;

    for (const notification of notifications) {
      if (isClaimAvailable(notification.email_status, notification.email_claimed_at, staleBefore)) {
        const claimedAt = new Date().toISOString();
        const { data: claim, error: claimError } = await supabase
          .from("alert_notifications")
          .update({
            email_status: "sending",
            email_claimed_at: claimedAt,
            email_error: null,
          })
          .eq("id", notification.id)
          .or(`email_status.eq.pending,and(email_status.eq.sending,email_claimed_at.lt.${new Date(staleBefore).toISOString()})`)
          .select("id")
          .maybeSingle();
        if (claimError) throw claimError;
        if (claim) {
          try {
            let email = userEmails.get(notification.user_id);
            if (!email) {
              const { data, error } = await supabase.auth.admin.getUserById(notification.user_id);
              if (error) throw error;
              email = data.user.email;
              if (!email) throw new Error("La cuenta no tiene una dirección de correo.");
              userEmails.set(notification.user_id, email);
            }
            const response = await fetch("https://api.resend.com/emails", {
              method: "POST",
              headers: {
                Authorization: `Bearer ${resendApiKey}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                from: resendFromEmail,
                to: [email],
                subject: "Alerta de precio - Cripto Tracker",
                text: notification.message,
                html: `<p>${escapeHtml(notification.message)}</p>`,
              }),
            });
            if (!response.ok) throw new Error(`Resend respondió HTTP ${response.status}.`);
            const { error } = await supabase
              .from("alert_notifications")
              .update({ email_status: "sent", email_claimed_at: null, email_error: null })
              .eq("id", notification.id);
            if (error) throw error;
          } catch (error) {
            pendingDeliveries += 1;
            console.error(`Email delivery failed for notification ${notification.id}:`, error);
            const { error: updateError } = await supabase
              .from("alert_notifications")
              .update({
                email_status: "pending",
                email_claimed_at: null,
                email_error: errorMessage(error),
              })
              .eq("id", notification.id);
            if (updateError) throw updateError;
          }
        }
      }

      if (isClaimAvailable(notification.discord_status, notification.discord_claimed_at, staleBefore)) {
        const { data: claim, error: claimError } = await supabase
          .from("alert_notifications")
          .update({
            discord_status: "sending",
            discord_claimed_at: new Date().toISOString(),
            discord_error: null,
          })
          .eq("id", notification.id)
          .or(`discord_status.eq.pending,and(discord_status.eq.sending,discord_claimed_at.lt.${new Date(staleBefore).toISOString()})`)
          .select("id")
          .maybeSingle();
        if (claimError) throw claimError;
        if (claim) {
          try {
            const response = await fetch(discordWebhook, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ content: notification.message }),
            });
            if (!response.ok) throw new Error(`Discord respondió HTTP ${response.status}.`);
            const { error } = await supabase
              .from("alert_notifications")
              .update({ discord_status: "sent", discord_claimed_at: null, discord_error: null })
              .eq("id", notification.id);
            if (error) throw error;
          } catch (error) {
            pendingDeliveries += 1;
            console.error(`Discord delivery failed for notification ${notification.id}:`, error);
            const { error: updateError } = await supabase
              .from("alert_notifications")
              .update({
                discord_status: "pending",
                discord_claimed_at: null,
                discord_error: errorMessage(error),
              })
              .eq("id", notification.id);
            if (updateError) throw updateError;
          }
        }
      }
    }

    return json({
      ok: true,
      triggered,
      pending_deliveries: pendingDeliveries,
      price_failures: priceFailures,
    });
  } catch (error) {
    console.error("Alert processing failed:", error);
    return json({ error: "Alert processing failed" }, 500);
  }
});
