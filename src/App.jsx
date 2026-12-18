import { useEffect, useState } from "react";

// Precios públicos de Binance (sin cuenta ni clave). Par contra USDT.
const API = "https://api.binance.com/api/v3/ticker/24hr";
const REFRESH_MS = 30000;

const load = (key, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
};
const num = (n, d = 2) =>
  Number(n).toLocaleString("es-AR", { minimumFractionDigits: d, maximumFractionDigits: d });
const money = (n) => "US$ " + num(n);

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
  const res = await fetch(`${API}?symbols=${list}`);
  if (!res.ok) throw new Error("No se pudieron obtener los precios");
  const data = await res.json();
  const out = {};
  data.forEach((d) => {
    out[d.symbol.replace(/USDT$/, "")] = {
      price: parseFloat(d.lastPrice),
      change: parseFloat(d.priceChangePercent),
    };
  });
  return out;
}

async function symbolExists(symbol) {
  const res = await fetch(`${API}?symbol=${symbol}USDT`);
  return res.ok;
}

export default function App() {
  const [holdings, setHoldings] = useState(() => load("holdings", []));
  const [alerts, setAlerts] = useState(() => load("alerts", []));
  const [prices, setPrices] = useState({});
  const [updated, setUpdated] = useState(null);
  const [error, setError] = useState("");
  const [log, setLog] = useState([]);
  const [perm, setPerm] = useState(
    typeof Notification !== "undefined" ? Notification.permission : "unsupported"
  );

  const [hForm, setHForm] = useState({ symbol: "", qty: "", buy: "" });
  const [aForm, setAForm] = useState({ symbol: "", dir: "below", price: "" });

  useEffect(() => localStorage.setItem("holdings", JSON.stringify(holdings)), [holdings]);
  useEffect(() => localStorage.setItem("alerts", JSON.stringify(alerts)), [alerts]);

  const symbols = [...new Set([...holdings.map((h) => h.symbol), ...alerts.map((a) => a.symbol)])];
  const symbolsKey = symbols.join(",");

  // Consulta de precios cada 30 s
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const p = await fetchPrices(symbols);
        if (stop) return;
        setPrices(p);
        setUpdated(new Date());
        setError("");
      } catch (e) {
        if (!stop) setError(e.message + ". Reintentando…");
      }
    };
    tick();
    const id = setInterval(tick, REFRESH_MS);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [symbolsKey]);

  // Revisión de alertas cada vez que cambian los precios
  useEffect(() => {
    const fired = [];
    const next = alerts.map((a) => {
      const p = prices[a.symbol]?.price;
      if (a.done || p == null) return a;
      const hit = a.dir === "below" ? p <= a.price : p >= a.price;
      if (hit) fired.push({ ...a, now: p });
      return hit ? { ...a, done: true } : a;
    });
    if (!fired.length) return;
    setAlerts(next);
    fired.forEach((a) => {
      const msg = `${a.symbol} ${a.dir === "below" ? "bajó de" : "superó"} ${money(a.price)} (ahora ${money(a.now)})`;
      setLog((l) => [{ id: Date.now() + Math.random(), msg }, ...l]);
      if (perm === "granted") new Notification("Alerta de precio", { body: msg });
      beep();
    });
  }, [prices, alerts]);

  const addHolding = async (e) => {
    e.preventDefault();
    const symbol = hForm.symbol.trim().toUpperCase();
    const qty = parseFloat(hForm.qty);
    const buy = parseFloat(hForm.buy);
    if (!symbol || !(qty > 0)) return setError("Ingresá el símbolo y una cantidad mayor a 0.");
    if (!(await symbolExists(symbol))) return setError(`No encontré ${symbol} en Binance (par ${symbol}USDT).`);
    setError("");
    setHoldings((h) => [...h, { id: Date.now(), symbol, qty, buy: isNaN(buy) ? null : buy }]);
    setHForm({ symbol: "", qty: "", buy: "" });
  };

  const addAlert = async (e) => {
    e.preventDefault();
    const symbol = aForm.symbol.trim().toUpperCase();
    const price = parseFloat(aForm.price);
    if (!symbol || !(price > 0)) return setError("Ingresá el símbolo y un precio mayor a 0.");
    if (!(await symbolExists(symbol))) return setError(`No encontré ${symbol} en Binance (par ${symbol}USDT).`);
    setError("");
    setAlerts((a) => [...a, { id: Date.now(), symbol, dir: aForm.dir, price, done: false }]);
    setAForm({ ...aForm, price: "" });
  };

  const askPermission = async () => {
    if (typeof Notification === "undefined") return;
    setPerm(await Notification.requestPermission());
  };

  const total = holdings.reduce((s, h) => s + h.qty * (prices[h.symbol]?.price ?? 0), 0);
  const invested = holdings.reduce((s, h) => s + (h.buy ? h.qty * h.buy : 0), 0);
  const investedValue = holdings.reduce(
    (s, h) => s + (h.buy ? h.qty * (prices[h.symbol]?.price ?? 0) : 0),
    0
  );
  const pnl = investedValue - invested;

  return (
    <main>
      <header>
        <h1>Mis criptos</h1>
        <p className="muted">
          {updated ? `Actualizado ${updated.toLocaleTimeString("es-AR")}` : "Cargando precios…"} · cada 30 s
        </p>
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
          {log.map((l) => (
            <p key={l.id}>{l.msg}</p>
          ))}
          <button className="link" onClick={() => setLog([])}>Limpiar</button>
        </section>
      )}

      <section className="totals">
        <div>
          <span className="muted">Valor total</span>
          <strong>{money(total)}</strong>
        </div>
        <div>
          <span className="muted">Ganancia / pérdida</span>
          <strong className={pnl >= 0 ? "up" : "down"}>
            {invested ? `${pnl >= 0 ? "+" : ""}${money(pnl)} (${num((pnl / invested) * 100)}%)` : "—"}
          </strong>
        </div>
      </section>

      <section>
        <h2>Posiciones</h2>
        {holdings.length === 0 ? (
          <p className="muted">Todavía no cargaste nada. Agregá tu primera cripto abajo.</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Cripto</th>
                  <th>Cantidad</th>
                  <th>Compra</th>
                  <th>Precio</th>
                  <th>24 h</th>
                  <th>Valor</th>
                  <th>Resultado</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {holdings.map((h) => {
                  const p = prices[h.symbol];
                  const value = p ? h.qty * p.price : null;
                  const res = p && h.buy ? (p.price / h.buy - 1) * 100 : null;
                  return (
                    <tr key={h.id}>
                      <td><b>{h.symbol}</b></td>
                      <td>{num(h.qty, 6).replace(/,?0+$/, "")}</td>
                      <td>{h.buy ? money(h.buy) : "—"}</td>
                      <td>{p ? money(p.price) : "…"}</td>
                      <td className={p?.change >= 0 ? "up" : "down"}>{p ? `${num(p.change)}%` : "…"}</td>
                      <td>{value != null ? money(value) : "…"}</td>
                      <td className={res >= 0 ? "up" : "down"}>{res != null ? `${num(res)}%` : "—"}</td>
                      <td>
                        <button className="link" onClick={() => setHoldings((x) => x.filter((i) => i.id !== h.id))}>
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
          <input placeholder="Símbolo (BTC)" value={hForm.symbol} onChange={(e) => setHForm({ ...hForm, symbol: e.target.value })} />
          <input placeholder="Cantidad" type="number" step="any" value={hForm.qty} onChange={(e) => setHForm({ ...hForm, qty: e.target.value })} />
          <input placeholder="Precio de compra US$ (opcional)" type="number" step="any" value={hForm.buy} onChange={(e) => setHForm({ ...hForm, buy: e.target.value })} />
          <button type="submit">Agregar posición</button>
        </form>
      </section>

      <section>
        <h2>Alertas</h2>
        {alerts.length === 0 ? (
          <p className="muted">Sin alertas. Por ejemplo: BTC baja de 45.000.</p>
        ) : (
          <ul className="alerts">
            {alerts.map((a) => (
              <li key={a.id} className={a.done ? "done" : ""}>
                <span>
                  <b>{a.symbol}</b> {a.dir === "below" ? "baja de" : "sube de"} {money(a.price)}
                  {prices[a.symbol] && <span className="muted"> · ahora {money(prices[a.symbol].price)}</span>}
                </span>
                <span>
                  {a.done && (
                    <button className="link" onClick={() => setAlerts((x) => x.map((i) => (i.id === a.id ? { ...i, done: false } : i)))}>
                      Reactivar
                    </button>
                  )}
                  <button className="link" onClick={() => setAlerts((x) => x.filter((i) => i.id !== a.id))}>Borrar</button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={addAlert} className="row">
          <input placeholder="Símbolo (BTC)" value={aForm.symbol} onChange={(e) => setAForm({ ...aForm, symbol: e.target.value })} />
          <select value={aForm.dir} onChange={(e) => setAForm({ ...aForm, dir: e.target.value })}>
            <option value="below">Baja de</option>
            <option value="above">Sube de</option>
          </select>
          <input placeholder="Precio US$" type="number" step="any" value={aForm.price} onChange={(e) => setAForm({ ...aForm, price: e.target.value })} />
          <button type="submit">Crear alerta</button>
        </form>
      </section>

      <footer className="muted">
        Las alertas solo se revisan mientras esta pestaña esté abierta. Los datos se guardan en este navegador.
      </footer>
    </main>
  );
}
