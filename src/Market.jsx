import { useEffect, useState } from "react";

const API = "https://api.binance.com/api/v3";
const MARKET_REFRESH_MS = 60000;
const MARKET_LIMIT = 100;
const BATCH_SIZE = 10;

const ASSET_NAMES = {
  ADA: "Cardano",
  AAVE: "Aave",
  ALGO: "Algorand",
  APT: "Aptos",
  ARB: "Arbitrum",
  ATOM: "Cosmos",
  AVAX: "Avalanche",
  AXS: "Axie Infinity",
  BCH: "Bitcoin Cash",
  BNB: "BNB",
  BONK: "Bonk",
  CAKE: "PancakeSwap",
  BTC: "Bitcoin",
  CHZ: "Chiliz",
  COMP: "Compound",
  CRO: "Cronos",
  CRV: "Curve DAO",
  DAI: "Dai",
  DASH: "Dash",
  DOGE: "Dogecoin",
  DOT: "Polkadot",
  DYDX: "dYdX",
  EGLD: "MultiversX",
  ENA: "Ethena",
  ENS: "Ethereum Name Service",
  ETC: "Ethereum Classic",
  ETH: "Ethereum",
  EOS: "EOS",
  FIL: "Filecoin",
  FLOKI: "Floki",
  FTM: "Fantom",
  GRT: "The Graph",
  HBAR: "Hedera",
  HYPE: "Hyperliquid",
  ICP: "Internet Computer",
  INJ: "Injective",
  JUP: "Jupiter",
  KAVA: "Kava",
  KSM: "Kusama",
  LDO: "Lido DAO",
  LRC: "Loopring",
  LINK: "Chainlink",
  LTC: "Litecoin",
  MANA: "Decentraland",
  MATIC: "Polygon",
  MNT: "Mantle",
  NEAR: "NEAR Protocol",
  NEO: "NEO",
  NOT: "Notcoin",
  ONDO: "Ondo",
  ORDI: "ORDI",
  OP: "Optimism",
  PAXG: "PAX Gold",
  PEPE: "Pepe",
  PENDLE: "Pendle",
  POL: "Polygon Ecosystem Token",
  QNT: "Quant",
  RENDER: "Render",
  RUNE: "THORChain",
  SAND: "The Sandbox",
  SEI: "Sei",
  SHIB: "Shiba Inu",
  SNX: "Synthetix",
  SOL: "Solana",
  STX: "Stacks",
  STRK: "Starknet",
  SUI: "Sui",
  TIA: "Celestia",
  TON: "Toncoin",
  TRX: "TRON",
  TWT: "Trust Wallet Token",
  UNI: "Uniswap",
  USDC: "USD Coin",
  USDP: "Pax Dollar",
  USDT: "Tether",
  VET: "VeChain",
  WIF: "dogwifhat",
  WLD: "Worldcoin",
  XLM: "Stellar",
  XRP: "XRP",
  ZEC: "Zcash",
  ZK: "ZKsync",
  ZRO: "LayerZero",
};

const number = (value, digits = 2) =>
  Number(value).toLocaleString("es-AR", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });

const price = (value) => value == null
  ? "—"
  : `US$ ${Number(value).toLocaleString("es-AR", { maximumSignificantDigits: 8 })}`;

const changeLabel = (value) => value == null
  ? "—"
  : `${value > 0 ? "+" : ""}${number(value)}%`;

async function fetchJson(url, errorMessage) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${errorMessage} (HTTP ${response.status}).`);
  return response.json();
}

async function fetchMarketData() {
  const tickers = await fetchJson(
    `${API}/ticker/24hr`,
    "No se pudo obtener el mercado de Binance",
  );
  if (!Array.isArray(tickers)) throw new Error("Binance devolvió una respuesta de mercado inválida.");

  const topMarkets = tickers
    .filter((ticker) =>
      ticker.symbol?.endsWith("USDT") &&
      Number(ticker.lastPrice) > 0 &&
      Number(ticker.quoteVolume) > 0 &&
      Number.isFinite(Number(ticker.priceChangePercent))
    )
    .sort((a, b) => Number(b.quoteVolume) - Number(a.quoteVolume))
    .slice(0, MARKET_LIMIT);

  const symbols = topMarkets.map((ticker) => ticker.symbol);
  const hourlyChanges = new Map();
  for (let index = 0; index < symbols.length; index += 100) {
    const batch = symbols.slice(index, index + 100);
    const query = encodeURIComponent(JSON.stringify(batch));
    const hourly = await fetchJson(
      `${API}/ticker?windowSize=1h&symbols=${query}`,
      "No se pudo obtener la variación de 1 hora",
    );
    if (!Array.isArray(hourly)) throw new Error("Binance devolvió una respuesta horaria inválida.");
    hourly.forEach((ticker) => {
      const change = Number(ticker.priceChangePercent);
      if (Number.isFinite(change)) hourlyChanges.set(ticker.symbol, change);
    });
  }

  const weeklyChanges = new Map();
  let weeklyFailures = 0;
  for (let index = 0; index < topMarkets.length; index += BATCH_SIZE) {
    const batch = topMarkets.slice(index, index + BATCH_SIZE);
    const results = await Promise.all(batch.map(async (ticker) => {
      try {
        const candles = await fetchJson(
          `${API}/klines?symbol=${ticker.symbol}&interval=1h&limit=169`,
          `No se pudo obtener el historial de ${ticker.symbol}`,
        );
        if (!Array.isArray(candles) || candles.length === 0) {
          throw new Error(`Binance devolvió un historial inválido para ${ticker.symbol}.`);
        }
        const referencePrice = Number(candles[0]?.[1]);
        const currentPrice = Number(ticker.lastPrice);
        if (!Number.isFinite(referencePrice) || referencePrice <= 0) {
          throw new Error(`Binance devolvió un historial inválido para ${ticker.symbol}.`);
        }
        return [ticker.symbol, (currentPrice / referencePrice - 1) * 100];
      } catch {
        return [ticker.symbol, null];
      }
    }));

    results.forEach(([symbol, change]) => {
      if (change == null) weeklyFailures += 1;
      else weeklyChanges.set(symbol, change);
    });
  }

  const rows = topMarkets.map((ticker) => {
    const symbol = ticker.symbol.slice(0, -"USDT".length);
    return {
      symbol,
      name: ASSET_NAMES[symbol] ?? symbol,
      price: Number(ticker.lastPrice),
      change1h: hourlyChanges.get(ticker.symbol) ?? null,
      change24h: Number(ticker.priceChangePercent),
      change7d: weeklyChanges.get(ticker.symbol) ?? null,
      volume: Number(ticker.quoteVolume),
      high: Number(ticker.highPrice),
      low: Number(ticker.lowPrice),
    };
  });

  return { rows, weeklyFailures };
}

function sortMarkets(markets, sort) {
  const [field, direction] = sort.split("-");
  const descending = direction === "desc";
  return [...markets].sort((a, b) => {
    const first = field === "volume" ? a.volume : a[field];
    const second = field === "volume" ? b.volume : b[field];
    if (first == null) return second == null ? 0 : 1;
    if (second == null) return -1;
    const difference = Number(first) - Number(second);
    return (descending ? -difference : difference) || a.symbol.localeCompare(b.symbol);
  });
}

export default function Market() {
  const [markets, setMarkets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshError, setRefreshError] = useState("");
  const [dataNotice, setDataNotice] = useState("");
  const [updatedAt, setUpdatedAt] = useState(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [sort, setSort] = useState("volume-desc");

  useEffect(() => {
    let active = true;
    let refreshing = false;

    const refresh = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        const result = await fetchMarketData();
        if (active) {
          setMarkets(result.rows);
          setUpdatedAt(new Date());
          setRefreshError("");
          setDataNotice(result.weeklyFailures
            ? `No se pudo obtener la variación de 7 días para ${result.weeklyFailures} activos.`
            : "");
        }
      } catch (error) {
        if (active) setRefreshError(`${error.message} Se volverá a intentar automáticamente.`);
      } finally {
        refreshing = false;
        if (active) setLoading(false);
      }
    };

    refresh();
    const timer = setInterval(refresh, MARKET_REFRESH_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  const query = search.trim().toLocaleLowerCase("es");
  const filteredMarkets = markets.filter((market) => {
    const matchesSearch = !query ||
      market.name.toLocaleLowerCase("es").includes(query) ||
      market.symbol.toLocaleLowerCase("es").includes(query);
    const matchesFilter = filter === "all" ||
      (filter === "winners" && market.change24h >= 0) ||
      (filter === "losers" && market.change24h < 0);
    return matchesSearch && matchesFilter;
  });
  const visibleMarkets = sortMarkets(filteredMarkets, sort);

  return (
    <section className="market-section">
      <div className="market-heading">
        <div>
          <h2>Mercado</h2>
          <p className="muted">100 pares USDT con mayor volumen en Binance</p>
        </div>
        <p className="muted" aria-live="polite">
          {updatedAt
            ? `Actualizado ${updatedAt.toLocaleTimeString("es-AR")} · cada 60 s`
            : "Consultando Binance…"}
        </p>
      </div>

      <div className="market-controls">
        <input
          type="search"
          aria-label="Buscar criptomoneda por nombre o símbolo"
          placeholder="Buscar nombre o símbolo"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <select
          aria-label="Filtrar criptomonedas"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        >
          <option value="all">Todas</option>
          <option value="winners">Ganadoras (24 h)</option>
          <option value="losers">Perdedoras (24 h)</option>
        </select>
        <select
          aria-label="Ordenar mercado"
          value={sort}
          onChange={(event) => setSort(event.target.value)}
        >
          <option value="volume-desc">Mayor volumen (24 h)</option>
          <option value="change1h-desc">Mayor suba (1 h)</option>
          <option value="change1h-asc">Mayor caída (1 h)</option>
          <option value="change24h-desc">Mayor suba (24 h)</option>
          <option value="change24h-asc">Mayor caída (24 h)</option>
          <option value="change7d-desc">Mayor suba (7 d)</option>
          <option value="change7d-asc">Mayor caída (7 d)</option>
        </select>
      </div>

      {refreshError && <div className="banner error">{refreshError}</div>}
      {dataNotice && <p className="muted warning market-notice">{dataNotice}</p>}

      {loading && markets.length === 0 ? (
        <p className="muted" role="status">Cargando datos de Binance…</p>
      ) : visibleMarkets.length === 0 ? (
        <p className="muted">
          {markets.length ? "No hay criptomonedas que coincidan con la búsqueda." : "No se pudieron cargar datos del mercado."}
        </p>
      ) : (
        <div className="scroll">
          <table className="market-table">
            <thead>
              <tr>
                <th scope="col">Criptomoneda</th>
                <th scope="col">Precio</th>
                <th scope="col">1 h</th>
                <th scope="col">24 h</th>
                <th scope="col">7 d</th>
                <th scope="col">Volumen 24 h</th>
                <th scope="col">Máximo 24 h</th>
                <th scope="col">Mínimo 24 h</th>
              </tr>
            </thead>
            <tbody>
              {visibleMarkets.map((market) => (
                <tr key={market.symbol}>
                  <td className="market-asset">
                    <span>{market.name}</span>
                    <small>{market.symbol}</small>
                  </td>
                  <td>{price(market.price)}</td>
                  <td className={market.change1h == null ? "muted" : market.change1h >= 0 ? "up" : "down"}>
                    {changeLabel(market.change1h)}
                  </td>
                  <td className={market.change24h >= 0 ? "up" : "down"}>
                    {changeLabel(market.change24h)}
                  </td>
                  <td className={market.change7d == null ? "muted" : market.change7d >= 0 ? "up" : "down"}>
                    {changeLabel(market.change7d)}
                  </td>
                  <td>{`US$ ${number(market.volume)}`}</td>
                  <td>{price(market.high)}</td>
                  <td>{price(market.low)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted market-footnote">
        Volumen y precios expresados en USDT. Las variaciones se calculan con datos públicos de Binance Spot.
      </p>
    </section>
  );
}
