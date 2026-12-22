import { useEffect, useRef, useState } from "react";
import {
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
} from "recharts";
import { supabase, supabaseConfigured } from "./supabase";

const API = "https://api.binance.com/api/v3";
const DOLLAR_API = "https://dolarapi.com/v1/dolares";
const REFRESH_MS = 30000;
const DOLLAR_TYPES = { blue: "Blue", bolsa: "MEP", cripto: "Cripto" };
const COLORS = ["#F0B90B", "#0ECB81", "#F6465D", "#848E9C"];

const load = (key, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
};
const num = (n, d = 2) =>
  Number(n).toLocaleString("es-AR", { minimumFractionDigits: d, maximumFractionDigits: d });
const money = (n, currency = "USD") =>
  `${currency === "ARS" ? "$ " : "US$ "}${num(n)}`;

function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    osc.frequency.value = 880;
    osc.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.4);
  } catch {}
}

async function fetchPrices(symbols) {
  if (!symbols.length) return {};
  const list = encodeURIComponent(JSON.stringify(symbols.map((s) => s + "USDT")));
  const res = await fetch(`${API}/ticker/24hr?symbols=${list}`);
  if (!res.ok) throw new Error("No se pudieron obtener los precios");
  const data = await res.json();
  return Object.fromEntries(
    data.map((item) => [
      item.symbol.replace(/USDT$/, ""),
      { price: Number(item.lastPrice), change: Number(item.priceChangePercent) },
    ])
  );
}

async function fetchHistory(symbols) {
  const entries = await Promise.all(
    symbols.map(async (symbol) => {
      const res = await fetch(`${API}/klines?symbol=${symbol}USDT&interval=1h&limit=24`);
      if (!res.ok) throw new Error(`No se pudo cargar el gráfico de ${symbol}`);
      const rows = await res.json();
      return [symbol, rows.map((row) => ({ price: Number(row[4]) }))];
    })
  );
  return Object.fromEntries(entries);
}

async function symbolExists(symbol) {
  const res = await fetch(`${API}/ticker/price?symbol=${symbol}USDT`);
  return res.ok;
}

function groupPurchases(purchases) {
  const groups = {};
  purchases.forEach((purchase) => {
    const group = groups[purchase.symbol] ?? {
      symbol: purchase.symbol,
      qty: 0,
      investedQty: 0,
      cost: 0,
    };
    group.qty += purchase.qty;
    if (purchase.buy != null) {
      group.investedQty += purchase.qty;
      group.cost += purchase.qty * purchase.buy;
    }
    groups[purchase.symbol] = group;
  });
  return Object.values(groups).map((group) => ({
    ...group,
    average: group.investedQty ? group.cost / group.investedQty : null,
  }));
}

function normalizeBackup(data) {
  if (!data || typeof data !== "object") throw new Error("El archivo no contiene un respaldo válido.");
  const rawPurchases = Array.isArray(data.purchases) ? data.purchases : data.holdings;
  if (!Array.isArray(rawPurchases) || !Array.isArray(data.alerts)) {
    throw new Error("El respaldo debe incluir compras y alertas.");
  }
  const purchases = rawPurchases.map((item) => {
    const symbol = String(item.symbol ?? "").trim().toUpperCase();
    const qty = Number(item.qty);
    const buy = item.buy == null || item.buy === "" ? null : Number(item.buy);
    if (!symbol || !Number.isFinite(qty) || qty <= 0 ||
      (buy != null && (!Number.isFinite(buy) || buy < 0))) {
      throw new Error("El respaldo contiene una compra inválida.");
    }
    return { id: item.id ?? Date.now() + Math.random(), symbol, qty, buy };
  });
  const alerts = data.alerts.map((item) => {
    const symbol = String(item.symbol ?? "").trim().toUpperCase();
    const type = item.type ?? "price";
    const value = Number(item.value ?? item.price);
    if (!symbol || !["price", "change24h", "position"].includes(type) ||
      !Number.isFinite(value) || value <= 0 || !["below", "above"].includes(item.dir)) {
      throw new Error("El respaldo contiene una alerta inválida.");
    }
    return {
      ...item,
      id: item.id ?? Date.now() + Math.random(),
      symbol,
      type,
      value,
      cooldownMinutes: Number(item.cooldownMinutes) > 0 ? Number(item.cooldownMinutes) : 60,
      done: Boolean(item.done),
    };
  });
  return {
    purchases,
    alerts,
    dollarType: DOLLAR_TYPES[data.dollarType] ? data.dollarType : "blue",
  };
}

function purchaseFromRow(row) {
  return { id: row.id, symbol: row.symbol, qty: Number(row.qty), buy: row.buy == null ? null : Number(row.buy) };
}

function alertFromRow(row) {
  return {
    id: row.id,
    symbol: row.symbol,
    type: row.type,
    dir: row.dir,
    value: Number(row.value),
    cooldownMinutes: row.cooldown_minutes,
    lastFiredAt: row.last_fired_at ? Date.parse(row.last_fired_at) : null,
    done: row.done,
  };
}

async function fetchUserPortfolio(userId) {
  const [purchaseResult, alertResult] = await Promise.all([
    supabase.from("purchases").select("id,symbol,qty,buy").eq("user_id", userId).order("created_at"),
    supabase.from("alerts").select("id,symbol,type,dir,value,cooldown_minutes,last_fired_at,done").eq("user_id", userId).order("created_at"),
  ]);
  if (purchaseResult.error) throw purchaseResult.error;
  if (alertResult.error) throw alertResult.error;
  return {
    purchases: purchaseResult.data.map(purchaseFromRow),
    alerts: alertResult.data.map(alertFromRow),
  };
}

async function replaceUserPortfolio(userId, purchases, alerts) {
  const { error } = await supabase.rpc("replace_portfolio", {
    p_purchases: purchases.map(({ symbol, qty, buy }) => ({ symbol, qty, buy })),
    p_alerts: alerts.map((alert) => ({
      symbol: alert.symbol,
      type: alert.type,
      dir: alert.dir,
      value: alert.value,
      cooldownMinutes: alert.cooldownMinutes,
      lastFiredAt: alert.lastFiredAt,
      done: alert.done,
    })),
  });
  if (error) throw error;
  return fetchUserPortfolio(userId);
}

export default function App() {
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(!supabaseConfigured);
  const [authMode, setAuthMode] = useState("signin");
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authMessage, setAuthMessage] = useState("");
  const [cloudLoading, setCloudLoading] = useState(false);
  const [purchases, setPurchases] = useState([]);
  const [alerts, setAlerts] = useState([]);
  const [prices, setPrices] = useState({});
  const [history, setHistory] = useState({});
  const [updated, setUpdated] = useState(null);
  const [error, setError] = useState("");
  const [priceError, setPriceError] = useState("");
  const [dollarError, setDollarError] = useState("");
  const [dollarType, setDollarType] = useState(() => load("dollarType", "blue"));
  const [dollarRate, setDollarRate] = useState(null);
  const [dollarUpdated, setDollarUpdated] = useState(null);
  const [log, setLog] = useState([]);
  const [perm, setPerm] = useState(
    typeof Notification !== "undefined" ? Notification.permission : "unsupported"
  );
  const fileInput = useRef(null);

  const [hForm, setHForm] = useState({ symbol: "", qty: "", buy: "" });
  const [aForm, setAForm] = useState({
    symbol: "",
    type: "price",
    dir: "below",
    value: "",
    cooldownMinutes: "60",
  });

  useEffect(() => {
    if (!supabaseConfigured) return undefined;
    let active = true;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (active) setUser(session?.user ?? null);
    });
    supabase.auth.getSession().then(({ data, error: sessionError }) => {
      if (!active) return;
      if (sessionError) setError(`No se pudo recuperar la sesión: ${sessionError.message}`);
      setUser(data.session?.user ?? null);
      setAuthReady(true);
    });
    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!user) {
      setPurchases([]);
      setAlerts([]);
      setPrices({});
      setHistory({});
      setLog([]);
      setError("");
      setCloudLoading(false);
      return undefined;
    }
    let stop = false;
    setCloudLoading(true);
    const loadPortfolio = async () => {
      try {
        let portfolio = await fetchUserPortfolio(user.id);
        const oldPurchases = load("holdings", []);
        const oldAlerts = load("alerts", []);
        if (!portfolio.purchases.length && !portfolio.alerts.length &&
          (oldPurchases.length || oldAlerts.length)) {
          const legacy = normalizeBackup({
            holdings: oldPurchases,
            alerts: oldAlerts,
            dollarType: load("dollarType", "blue"),
          });
          portfolio = await replaceUserPortfolio(user.id, legacy.purchases, legacy.alerts);
          localStorage.removeItem("holdings");
          localStorage.removeItem("alerts");
        }
        const { data: settings, error: settingsError } = await supabase
          .from("user_settings")
          .select("dollar_type")
          .eq("user_id", user.id)
          .maybeSingle();
        if (settingsError) throw settingsError;
        let nextDollarType;
        if (settings) {
          nextDollarType = settings.dollar_type;
        } else {
          nextDollarType = load("dollarType", "blue");
          const { error: saveSettingsError } = await supabase
            .from("user_settings")
            .upsert({ user_id: user.id, dollar_type: nextDollarType });
          if (saveSettingsError) throw saveSettingsError;
        }
        if (!stop) {
          setPurchases(portfolio.purchases);
          setAlerts(portfolio.alerts);
          setDollarType(nextDollarType);
          setError("");
        }
      } catch (e) {
        if (!stop) setError(`No se pudieron cargar tus datos de Supabase: ${e.message}`);
      } finally {
        if (!stop) setCloudLoading(false);
      }
    };
    loadPortfolio();
    return () => { stop = true; };
  }, [user?.id]);

  const positions = groupPurchases(purchases);
  const symbols = [...new Set([...positions.map((p) => p.symbol), ...alerts.map((a) => a.symbol)])];
  const symbolsKey = symbols.join(",");

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const result = await fetchPrices(symbols);
        if (stop) return;
        setPrices(result);
        setUpdated(new Date());
        setPriceError("");
      } catch (e) {
        if (!stop) setPriceError(`${e.message}. Reintentando…`);
      }
    };
    tick();
    const id = setInterval(tick, REFRESH_MS);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [symbolsKey]);

  useEffect(() => {
    let stop = false;
    if (!positions.length) {
      setHistory({});
      return () => { stop = true; };
    }
    fetchHistory(positions.map((p) => p.symbol))
      .then((result) => {
        if (!stop) setHistory(result);
      })
      .catch((e) => {
        if (!stop) setPriceError(`${e.message}.`);
      });
    return () => { stop = true; };
  }, [positions.map((p) => p.symbol).join(",")]);

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const res = await fetch(`${DOLLAR_API}/${dollarType}`);
        if (!res.ok) throw new Error("No se pudo obtener la cotización del dólar.");
        const data = await res.json();
        if (!(Number(data.venta) > 0)) throw new Error("La API devolvió una cotización inválida.");
        if (!stop) {
          setDollarRate(Number(data.venta));
          setDollarUpdated(new Date());
          setDollarError("");
        }
      } catch (e) {
        if (!stop) setDollarError(e.message);
      }
    };
    tick();
    const id = setInterval(tick, 300000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [dollarType]);

  useEffect(() => {
    const now = Date.now();
    const fired = [];
    const next = alerts.map((alert) => {
      if (alert.done) return alert;
      const price = prices[alert.symbol]?.price;
      if (price == null) return alert;
      let hit = false;
      if (alert.type === "change24h") {
        const change = prices[alert.symbol]?.change;
        hit = change != null && (alert.dir === "below"
          ? change <= -alert.value
          : change >= alert.value);
      } else if (alert.type === "position") {
        const position = positions.find((item) => item.symbol === alert.symbol);
        const change = position?.average ? (price / position.average - 1) * 100 : null;
        hit = change != null && (alert.dir === "below"
          ? change <= -alert.value
          : change >= alert.value);
      } else {
        hit = alert.dir === "below" ? price <= alert.value : price >= alert.value;
      }
      const cooldown = (Number(alert.cooldownMinutes) || 60) * 60000;
      if (!hit || (alert.lastFiredAt && now - alert.lastFiredAt < cooldown)) return alert;
      fired.push({ ...alert, now: price, change: prices[alert.symbol]?.change });
      return { ...alert, lastFiredAt: now };
    });
    if (!fired.length) return;
    setAlerts(next);
    fired.forEach((alert) => {
      supabase
        .from("alerts")
        .update({ last_fired_at: new Date(now).toISOString() })
        .eq("id", alert.id)
        .eq("user_id", user.id)
        .then(({ error: updateError }) => {
          if (updateError) setError(`No se pudo guardar el tiempo de espera de la alerta: ${updateError.message}`);
        });
      let msg;
      if (alert.type === "change24h") {
        msg = `${alert.symbol} ${alert.dir === "below" ? "cayó" : "subió"} ${num(Math.abs(alert.change))}% en 24 h`;
      } else if (alert.type === "position") {
        const position = positions.find((item) => item.symbol === alert.symbol);
        const change = position?.average ? (alert.now / position.average - 1) * 100 : 0;
        msg = `Tu posición en ${alert.symbol} está en ${change >= 0 ? "+" : ""}${num(change)}%`;
      } else {
        msg = `${alert.symbol} ${alert.dir === "below" ? "bajó de" : "superó"} ${money(alert.value)} (ahora ${money(alert.now)})`;
      }
      setLog((items) => [{ id: Date.now() + Math.random(), msg }, ...items]);
      if (perm === "granted") new Notification("Alerta de precio", { body: msg });
      beep();
    });
  }, [prices, alerts, positions, perm, user?.id]);

  const addHolding = async (e) => {
    e.preventDefault();
    const symbol = hForm.symbol.trim().toUpperCase();
    const qty = Number(hForm.qty);
    const buy = hForm.buy === "" ? null : Number(hForm.buy);
    if (!symbol || !(qty > 0) || !Number.isFinite(qty) ||
      (buy != null && (!(buy > 0) || !Number.isFinite(buy)))) {
      setError("Ingresá un símbolo, una cantidad mayor a 0 y un precio válido.");
      return;
    }
    try {
      if (!(await symbolExists(symbol))) {
        setError(`No encontré ${symbol} en Binance (par ${symbol}USDT).`);
        return;
      }
      const { data, error: insertError } = await supabase
        .from("purchases")
        .insert({ user_id: user.id, symbol, qty, buy })
        .select("id,symbol,qty,buy")
        .single();
      if (insertError) throw insertError;
      setError("");
      setPurchases((items) => [...items, purchaseFromRow(data)]);
      setHForm({ symbol: "", qty: "", buy: "" });
    } catch (e) {
      setError(`No se pudo agregar la compra de ${symbol}: ${e.message}`);
    }
  };

  const addAlert = async (e) => {
    e.preventDefault();
    const symbol = aForm.symbol.trim().toUpperCase();
    const value = Number(aForm.value);
    const cooldownMinutes = Number(aForm.cooldownMinutes);
    if (!symbol || !(value > 0) || !Number.isFinite(value) ||
      !(cooldownMinutes >= 1) || !Number.isFinite(cooldownMinutes)) {
      setError("Ingresá un símbolo, un valor mayor a 0 y una espera mínima de 1 minuto.");
      return;
    }
    if (aForm.type === "position" && !positions.some((p) => p.symbol === symbol)) {
      setError(`Agregá primero una compra de ${symbol} para crear una alerta de posición.`);
      return;
    }
    try {
      if (!(await symbolExists(symbol))) {
        setError(`No encontré ${symbol} en Binance (par ${symbol}USDT).`);
        return;
      }
      const { data, error: insertError } = await supabase
        .from("alerts")
        .insert({
          user_id: user.id,
          symbol,
          type: aForm.type,
          dir: aForm.dir,
          value,
          cooldown_minutes: cooldownMinutes,
        })
        .select("id,symbol,type,dir,value,cooldown_minutes,last_fired_at,done")
        .single();
      if (insertError) throw insertError;
      setError("");
      setAlerts((items) => [...items, alertFromRow(data)]);
      setAForm({ ...aForm, value: "" });
    } catch (e) {
      setError(`No se pudo crear la alerta de ${symbol}: ${e.message}`);
    }
  };

  const askPermission = async () => {
    if (typeof Notification !== "undefined") setPerm(await Notification.requestPermission());
  };

  const handleAuthSubmit = async (e) => {
    e.preventDefault();
    setAuthBusy(true);
    setAuthMessage("");
    setError("");
    try {
      const result = authMode === "signup"
        ? await supabase.auth.signUp({
          email: authEmail.trim(),
          password: authPassword,
          options: { emailRedirectTo: window.location.origin },
        })
        : await supabase.auth.signInWithPassword({
          email: authEmail.trim(),
          password: authPassword,
        });
      if (result.error) throw result.error;
      if (authMode === "signup" && !result.data.session) {
        setAuthMessage("Revisá tu email y confirmá la cuenta para poder iniciar sesión.");
      }
    } catch (e) {
      setError(`No se pudo ${authMode === "signup" ? "crear la cuenta" : "iniciar sesión"}: ${e.message}`);
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    const { error: signOutError } = await supabase.auth.signOut();
    if (signOutError) setError(`No se pudo cerrar la sesión: ${signOutError.message}`);
  };

  const changeDollarType = async (value) => {
    const { error: settingsError } = await supabase
      .from("user_settings")
      .upsert({ user_id: user.id, dollar_type: value, updated_at: new Date().toISOString() });
    if (settingsError) {
      setError(`No se pudo guardar la preferencia del dólar: ${settingsError.message}`);
      return;
    }
    localStorage.setItem("dollarType", JSON.stringify(value));
    setDollarType(value);
  };

  const removePosition = async (symbol) => {
    const { error: deleteError } = await supabase
      .from("purchases")
      .delete()
      .eq("user_id", user.id)
      .eq("symbol", symbol);
    if (deleteError) {
      setError(`No se pudo quitar ${symbol}: ${deleteError.message}`);
      return;
    }
    setPurchases((items) => items.filter((item) => item.symbol !== symbol));
  };

  const removeAlert = async (id) => {
    const { error: deleteError } = await supabase
      .from("alerts")
      .delete()
      .eq("user_id", user.id)
      .eq("id", id);
    if (deleteError) {
      setError(`No se pudo borrar la alerta: ${deleteError.message}`);
      return;
    }
    setAlerts((items) => items.filter((item) => item.id !== id));
  };

  const reactivateAlert = async (id) => {
    const { error: updateError } = await supabase
      .from("alerts")
      .update({ done: false, last_fired_at: null })
      .eq("user_id", user.id)
      .eq("id", id);
    if (updateError) {
      setError(`No se pudo reactivar la alerta: ${updateError.message}`);
      return;
    }
    setAlerts((items) => items.map((item) =>
      item.id === id ? { ...item, done: false, lastFiredAt: null } : item
    ));
  };

  const exportBackup = () => {
    const backup = {
      version: 1,
      exportedAt: new Date().toISOString(),
      purchases,
      alerts,
      dollarType,
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "mi-portafolio-cripto.json";
    link.click();
    URL.revokeObjectURL(url);
  };

  const importBackup = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const backup = normalizeBackup(JSON.parse(await file.text()));
      const portfolio = await replaceUserPortfolio(user.id, backup.purchases, backup.alerts);
      setPurchases(portfolio.purchases);
      setAlerts(portfolio.alerts);
      const { error: settingsError } = await supabase
        .from("user_settings")
        .upsert({ user_id: user.id, dollar_type: backup.dollarType, updated_at: new Date().toISOString() });
      if (settingsError) {
        throw new Error(`Portafolio importado, pero no se pudo guardar la preferencia del dólar: ${settingsError.message}`);
      }
      setDollarType(backup.dollarType);
      localStorage.setItem("dollarType", JSON.stringify(backup.dollarType));
      setError("");
    } catch (e) {
      setError(e instanceof SyntaxError ? "El archivo no contiene JSON válido." : e.message);
    } finally {
      e.target.value = "";
    }
  };

  const total = positions.reduce((sum, p) => sum + p.qty * (prices[p.symbol]?.price ?? 0), 0);
  const invested = positions.reduce((sum, p) => sum + p.cost, 0);
  const investedValue = positions.reduce(
    (sum, p) => sum + p.investedQty * (prices[p.symbol]?.price ?? 0),
    0
  );
  const pnl = investedValue - invested;
  const distribution = positions
    .map((position) => ({ name: position.symbol, value: position.qty * (prices[position.symbol]?.price ?? 0) }))
    .filter((item) => item.value > 0);

  if (!supabaseConfigured) {
    return (
      <main>
        <h1>Mis criptos</h1>
        <div className="banner error">
          Configurá VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY en el archivo .env para conectar Supabase.
        </div>
      </main>
    );
  }

  if (!authReady) {
    return <main><h1>Mis criptos</h1><p className="muted">Comprobando sesión…</p></main>;
  }

  if (!user) {
    return (
      <main>
        <header>
          <h1>Mis criptos</h1>
          <p className="muted">Ingresá o creá una cuenta para guardar tu portafolio en la nube.</p>
        </header>
        <section className="auth-card">
          <h2>{authMode === "signup" ? "Crear cuenta" : "Iniciar sesión"}</h2>
          <form onSubmit={handleAuthSubmit} className="auth-form">
            <input
              type="email"
              autoComplete="email"
              placeholder="Email"
              aria-label="Email"
              required
              value={authEmail}
              onChange={(e) => setAuthEmail(e.target.value)}
            />
            <input
              type="password"
              autoComplete={authMode === "signup" ? "new-password" : "current-password"}
              placeholder="Contraseña"
              aria-label="Contraseña"
              minLength="6"
              required
              value={authPassword}
              onChange={(e) => setAuthPassword(e.target.value)}
            />
            <button type="submit" disabled={authBusy}>
              {authBusy ? "Procesando…" : authMode === "signup" ? "Crear cuenta" : "Iniciar sesión"}
            </button>
          </form>
          {authMessage && <p className="muted">{authMessage}</p>}
          {error && <div className="banner error">{error}</div>}
          <button
            className="link"
            onClick={() => {
              setAuthMode(authMode === "signup" ? "signin" : "signup");
              setError("");
              setAuthMessage("");
            }}
          >
            {authMode === "signup" ? "Ya tengo una cuenta" : "Crear una cuenta"}
          </button>
        </section>
      </main>
    );
  }

  if (cloudLoading) {
    return <main><h1>Mis criptos</h1><p className="muted">Cargando tu portafolio seguro…</p></main>;
  }

  return (
    <main>
      <header>
        <h1>Mis criptos</h1>
        <p className="muted">
          {updated ? `Actualizado ${updated.toLocaleTimeString("es-AR")}` : "Cargando precios…"} · cada 30 s
        </p>
        <div className="toolbar">
          <span className="muted">{user.email}</span>
          <button className="secondary" onClick={handleSignOut}>Cerrar sesión</button>
          <label className="dollar-picker">
            Dólar
            <select value={dollarType} onChange={(e) => changeDollarType(e.target.value)}>
              {Object.entries(DOLLAR_TYPES).map(([key, label]) => (
                <option key={key} value={key}>{label}</option>
              ))}
            </select>
          </label>
          <span className="muted">
            {dollarRate ? `${money(dollarRate, "ARS")} por US$ · ${dollarUpdated?.toLocaleTimeString("es-AR")}` : "Cargando dólar…"}
          </span>
          <button className="secondary" onClick={exportBackup}>Exportar JSON</button>
          <button className="secondary" onClick={() => fileInput.current?.click()}>Importar JSON</button>
          <input ref={fileInput} className="file-input" type="file" accept="application/json,.json" onChange={importBackup} />
        </div>
        {dollarError && <p className="muted warning">{dollarError}</p>}
      </header>

      {perm !== "granted" && perm !== "unsupported" && (
        <div className="banner">
          Para recibir avisos del navegador, activá las notificaciones.
          <button onClick={askPermission}>Activar notificaciones</button>
        </div>
      )}
      {error && <div className="banner error">{error}</div>}
      {priceError && <div className="banner error">{priceError}</div>}

      {log.length > 0 && (
        <section className="fired">
          <h2>Alertas disparadas</h2>
          {log.map((item) => <p key={item.id}>{item.msg}</p>)}
          <button className="link" onClick={() => setLog([])}>Limpiar</button>
        </section>
      )}

      <section className="totals">
        <div>
          <span className="muted">Valor total</span>
          <strong>{money(total)}</strong>
          <span className="muted">{dollarRate ? money(total * dollarRate, "ARS") : "Cotización ARS no disponible"}</span>
        </div>
        <div>
          <span className="muted">Ganancia / pérdida</span>
          <strong className={pnl >= 0 ? "up" : "down"}>
            {invested ? `${pnl >= 0 ? "+" : ""}${money(pnl)} (${num((pnl / invested) * 100)}%)` : "—"}
          </strong>
          <span className="muted">{dollarRate && invested ? money(pnl * dollarRate, "ARS") : " "}</span>
        </div>
      </section>

      <section>
        <h2>Posiciones</h2>
        {positions.length === 0 ? (
          <p className="muted">Todavía no cargaste nada. Agregá tu primera compra abajo.</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Cripto</th><th>Cantidad</th><th>Compras</th><th>Promedio</th>
                  <th>Precio</th><th>24 h</th><th>Valor</th><th>Valor ARS</th><th>Resultado</th><th>Gráfico</th><th></th>
                </tr>
              </thead>
              <tbody>
                {positions.map((position) => {
                  const p = prices[position.symbol];
                  const value = p ? position.qty * p.price : null;
                  const pnlPercent = p && position.average ? (p.price / position.average - 1) * 100 : null;
                  const lots = purchases.filter((purchase) => purchase.symbol === position.symbol);
                  return (
                    <tr key={position.symbol}>
                      <td><b>{position.symbol}</b></td>
                      <td>{num(position.qty, 6).replace(/,?0+$/, "")}</td>
                      <td>{lots.length}</td>
                      <td>{position.average ? money(position.average) : "—"}</td>
                      <td>{p ? money(p.price) : "…"}</td>
                      <td className={p?.change >= 0 ? "up" : "down"}>{p ? `${num(p.change)}%` : "…"}</td>
                      <td>{value != null ? money(value) : "…"}</td>
                      <td>{value != null && dollarRate ? money(value * dollarRate, "ARS") : "…"}</td>
                      <td className={pnlPercent >= 0 ? "up" : "down"}>{pnlPercent != null ? `${num(pnlPercent)}%` : "—"}</td>
                      <td className="spark-cell">
                        {history[position.symbol]?.length > 0 && (
                          <ResponsiveContainer width={100} height={34}>
                            <LineChart data={history[position.symbol]}>
                              <Line type="monotone" dataKey="price" stroke={p?.change >= 0 ? "var(--up)" : "var(--down)"} dot={false} strokeWidth={2} />
                            </LineChart>
                          </ResponsiveContainer>
                        )}
                      </td>
                      <td>
                        <button className="link" onClick={() => removePosition(position.symbol)}>
                          Quitar
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <form onSubmit={addHolding} className="row">
          <input placeholder="Símbolo (BTC)" aria-label="Símbolo de la compra" value={hForm.symbol} onChange={(e) => setHForm({ ...hForm, symbol: e.target.value })} />
          <input placeholder="Cantidad" aria-label="Cantidad de la compra" type="number" step="any" value={hForm.qty} onChange={(e) => setHForm({ ...hForm, qty: e.target.value })} />
          <input placeholder="Precio de compra US$ (opcional)" aria-label="Precio de compra en dólares" type="number" step="any" value={hForm.buy} onChange={(e) => setHForm({ ...hForm, buy: e.target.value })} />
          <button type="submit">Registrar compra</button>
        </form>
      </section>

      <section>
        <h2>Distribución del portafolio</h2>
        {distribution.length ? (
          <div className="portfolio-chart">
            <ResponsiveContainer width="100%" height={240}>
              <PieChart>
                <Pie data={distribution} dataKey="value" nameKey="name" innerRadius={62} outerRadius={94} paddingAngle={3}>
                  {distribution.map((item, index) => <Cell key={item.name} fill={COLORS[index % COLORS.length]} />)}
                </Pie>
                <Tooltip formatter={(value) => money(value)} />
              </PieChart>
            </ResponsiveContainer>
            <ul className="legend">
              {distribution.map((item, index) => (
                <li key={item.name}><i style={{ backgroundColor: COLORS[index % COLORS.length] }} />{item.name}<span>{total ? num(item.value / total * 100) : "0,00"}%</span></li>
              ))}
            </ul>
          </div>
        ) : <p className="muted">El gráfico aparecerá cuando haya posiciones con precio disponible.</p>}
      </section>

      <section>
        <h2>Alertas</h2>
        {alerts.length === 0 ? (
          <p className="muted">Sin alertas. Podés elegir precio, variación en 24 h o rendimiento de una posición.</p>
        ) : (
          <ul className="alerts">
            {alerts.map((alert) => {
              const label = alert.type === "change24h"
                ? `variación 24 h ${alert.dir === "below" ? "menor a -" : "mayor a "}${num(alert.value)}%`
                : alert.type === "position"
                  ? `posición ${alert.dir === "below" ? "pierde más de -" : "gana más de "}${num(alert.value)}%`
                  : `${alert.dir === "below" ? "baja de" : "sube de"} ${money(alert.value)}`;
              return (
                <li key={alert.id} className={alert.done ? "done" : ""}>
                  <span>
                    <b>{alert.symbol}</b> {label}
                    <span className="muted"> · repetir cada {alert.cooldownMinutes} min</span>
                    {prices[alert.symbol] && <span className="muted"> · ahora {money(prices[alert.symbol].price)}</span>}
                  </span>
                  <span>
                    {alert.done && (
                      <button className="link" onClick={() => reactivateAlert(alert.id)}>
                        Reactivar
                      </button>
                    )}
                    <button className="link" onClick={() => removeAlert(alert.id)}>Borrar</button>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        <form onSubmit={addAlert} className="row">
          <input placeholder="Símbolo (BTC)" aria-label="Símbolo de la alerta" value={aForm.symbol} onChange={(e) => setAForm({ ...aForm, symbol: e.target.value })} />
          <select aria-label="Tipo de alerta" value={aForm.type} onChange={(e) => setAForm({ ...aForm, type: e.target.value })}>
            <option value="price">Precio</option>
            <option value="change24h">Variación 24 h</option>
            <option value="position">Ganancia / pérdida de posición</option>
          </select>
          <select aria-label="Dirección de la alerta" value={aForm.dir} onChange={(e) => setAForm({ ...aForm, dir: e.target.value })}>
            <option value="below">{aForm.type === "change24h" ? "Cae más de" : aForm.type === "position" ? "Pérdida mayor a" : "Baja de"}</option>
            <option value="above">{aForm.type === "change24h" ? "Sube más de" : aForm.type === "position" ? "Ganancia mayor a" : "Sube de"}</option>
          </select>
          <input placeholder={aForm.type === "price" ? "Precio US$" : "Porcentaje (%)"} aria-label="Valor de la alerta" type="number" min="0" step="any" value={aForm.value} onChange={(e) => setAForm({ ...aForm, value: e.target.value })} />
          <input placeholder="Espera (min)" aria-label="Tiempo de espera en minutos" type="number" min="1" step="1" value={aForm.cooldownMinutes} onChange={(e) => setAForm({ ...aForm, cooldownMinutes: e.target.value })} />
          <button type="submit">Crear alerta</button>
        </form>
      </section>

      <footer className="muted">
        Las alertas solo se revisan mientras esta pestaña esté abierta. Las compras y alertas se guardan en este navegador; descargá un JSON para tener una copia de respaldo.
      </footer>
    </main>
  );
}
