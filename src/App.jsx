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

export default function App() {
  const [purchases, setPurchases] = useState(() => load("holdings", []));
  const [alerts, setAlerts] = useState(() => load("alerts", []));
  const [prices, setPrices] = useState({});
  const [history, setHistory] = useState({});
  const [updated, setUpdated] = useState(null);
  const [error, setError] = useState("");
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

  useEffect(() => localStorage.setItem("holdings", JSON.stringify(purchases)), [purchases]);
  useEffect(() => localStorage.setItem("alerts", JSON.stringify(alerts)), [alerts]);
  useEffect(() => localStorage.setItem("dollarType", JSON.stringify(dollarType)), [dollarType]);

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
        setError("");
      } catch (e) {
        if (!stop) setError(`${e.message}. Reintentando…`);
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
        if (!stop) setError(`${e.message}.`);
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
  }, [prices, alerts, positions, perm]);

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
      setError("");
      setPurchases((items) => [...items, { id: Date.now(), symbol, qty, buy }]);
      setHForm({ symbol: "", qty: "", buy: "" });
    } catch (e) {
      setError(`No se pudo validar ${symbol}: ${e.message}`);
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
      setError("");
      setAlerts((items) => [...items, {
        id: Date.now(),
        symbol,
        type: aForm.type,
        dir: aForm.dir,
        value,
        cooldownMinutes,
        done: false,
        lastFiredAt: null,
      }]);
      setAForm({ ...aForm, value: "" });
    } catch (e) {
      setError(`No se pudo validar ${symbol}: ${e.message}`);
    }
  };

  const askPermission = async () => {
    if (typeof Notification !== "undefined") setPerm(await Notification.requestPermission());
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
      setPurchases(backup.purchases);
      setAlerts(backup.alerts);
      setDollarType(backup.dollarType);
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

  return (
    <main>
      <header>
        <h1>Mis criptos</h1>
        <p className="muted">
          {updated ? `Actualizado ${updated.toLocaleTimeString("es-AR")}` : "Cargando precios…"} · cada 30 s
        </p>
        <div className="toolbar">
          <label className="dollar-picker">
            Dólar
            <select value={dollarType} onChange={(e) => setDollarType(e.target.value)}>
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
                        <button className="link" onClick={() => setPurchases((items) => items.filter((item) => item.symbol !== position.symbol))}>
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
                      <button className="link" onClick={() => setAlerts((items) => items.map((item) => item.id === alert.id ? { ...item, done: false, lastFiredAt: null } : item))}>
                        Reactivar
                      </button>
                    )}
                    <button className="link" onClick={() => setAlerts((items) => items.filter((item) => item.id !== alert.id))}>Borrar</button>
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
