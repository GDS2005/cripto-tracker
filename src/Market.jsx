import { useEffect, useRef, useState } from "react";

const API = "https://api.binance.com/api/v3";
const MARKET_REFRESH_MS = 60000;
const MARKET_LIMIT = 100;
const PAGE_SIZE = 20;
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

async function fetchJson(url, errorMessage, signal) {
  const response = await fetch(url, { signal });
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

  const rows = topMarkets.map((ticker, index) => {
    const symbol = ticker.symbol.slice(0, -"USDT".length);
    return {
      rank: index + 1,
      symbol,
      name: ASSET_NAMES[symbol] ?? symbol,
      price: Number(ticker.lastPrice),
      change1h: hourlyChanges.get(ticker.symbol) ?? null,
      change24h: Number(ticker.priceChangePercent),
      change7d: null,
      volume: Number(ticker.quoteVolume),
      high: Number(ticker.highPrice),
      low: Number(ticker.lowPrice),
    };
  });

  return rows;
}

async function fetchWeeklyReferences(symbols, signal) {
  const references = new Map();
  let failures = 0;
  for (let index = 0; index < symbols.length; index += BATCH_SIZE) {
    const batch = symbols.slice(index, index + BATCH_SIZE);
    const results = await Promise.all(batch.map(async (symbol) => {
      try {
        const candles = await fetchJson(
          `${API}/klines?symbol=${symbol}USDT&interval=1h&limit=169`,
          `No se pudo obtener el historial de ${symbol}`,
          signal,
        );
        if (!Array.isArray(candles) || candles.length === 0) {
          throw new Error(`Binance devolvió un historial inválido para ${symbol}.`);
        }
        const referencePrice = Number(candles[0]?.[1]);
        if (!Number.isFinite(referencePrice) || referencePrice <= 0) {
          throw new Error(`Binance devolvió un historial inválido para ${symbol}.`);
        }
        return [symbol, referencePrice];
      } catch {
        return [symbol, null];
      }
    }));

    results.forEach(([symbol, referencePrice]) => {
      if (referencePrice == null) failures += 1;
      else references.set(symbol, referencePrice);
    });
  }
  return { references, failures };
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
  const [weeklyLoading, setWeeklyLoading] = useState(false);
  const [weeklyNotice, setWeeklyNotice] = useState("");
  const [updatedAt, setUpdatedAt] = useState(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [sort, setSort] = useState("volume-desc");
  const [page, setPage] = useState(1);
  const [selectedSymbol, setSelectedSymbol] = useState(null);
  const weeklyReferences = useRef(new Map());

  useEffect(() => {
    let active = true;
    let refreshing = false;

    const refresh = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        const result = await fetchMarketData();
        if (active) {
          const currentHour = Math.floor(Date.now() / 3600000);
          setMarkets(result.map((market) => {
            const cached = weeklyReferences.current.get(market.symbol);
            return {
              ...market,
              change7d: cached?.hourBucket === currentHour
                ? (market.price / cached.referencePrice - 1) * 100
                : null,
            };
          }));
          setUpdatedAt(new Date());
          setRefreshError("");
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

  useEffect(() => {
    if (!selectedSymbol) return undefined;
    const closeOnEscape = (event) => {
      if (event.key === "Escape") setSelectedSymbol(null);
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [selectedSymbol]);

  useEffect(() => {
    if (selectedSymbol && markets.length && !markets.some((market) => market.symbol === selectedSymbol)) {
      setSelectedSymbol(null);
    }
  }, [markets, selectedSymbol]);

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
  const totalPages = Math.max(1, Math.ceil(visibleMarkets.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageMarkets = visibleMarkets.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const visibleSymbolKey = pageMarkets.map((market) => market.symbol).join(",");

  useEffect(() => {
    if (page !== currentPage) setPage(currentPage);
  }, [page, currentPage]);

  useEffect(() => {
    if (!visibleSymbolKey || !updatedAt) {
      setWeeklyLoading(false);
      setWeeklyNotice("");
      return undefined;
    }
    const currentHour = Math.floor(Date.now() / 3600000);
    const symbols = visibleSymbolKey.split(",").filter((symbol) => {
      const cached = weeklyReferences.current.get(symbol);
      return cached?.hourBucket !== currentHour;
    });
    if (!symbols.length) {
      setWeeklyLoading(false);
      setWeeklyNotice("");
      return undefined;
    }

    let active = true;
    const controller = new AbortController();
    setWeeklyLoading(true);
    setWeeklyNotice("");
    const loadWeeklyData = async () => {
      try {
        const { references, failures } = await fetchWeeklyReferences(symbols, controller.signal);
        if (!active) return;
        references.forEach((referencePrice, symbol) => {
          weeklyReferences.current.set(symbol, { referencePrice, hourBucket: currentHour });
        });
        setMarkets((items) => items.map((market) => {
          const cached = weeklyReferences.current.get(market.symbol);
          return cached?.hourBucket === currentHour
            ? { ...market, change7d: (market.price / cached.referencePrice - 1) * 100 }
            : market;
        }));
        setWeeklyNotice(failures
          ? `No se pudo obtener la variación de 7 días para ${failures} activos de esta página.`
          : "");
      } catch (error) {
        if (active) setWeeklyNotice(`No se pudo cargar la variación de 7 días: ${error.message}`);
      } finally {
        if (active) setWeeklyLoading(false);
      }
    };
    loadWeeklyData();
    return () => {
      active = false;
      controller.abort();
    };
  }, [visibleSymbolKey, updatedAt]);

  const selectedMarket = markets.find((market) => market.symbol === selectedSymbol);
  const firstRank = visibleMarkets.length ? (currentPage - 1) * PAGE_SIZE + 1 : 0;
  const lastRank = Math.min(currentPage * PAGE_SIZE, visibleMarkets.length);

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
          onChange={(event) => {
            setFilter(event.target.value);
            setPage(1);
          }}
        >
          <option value="all">Todas</option>
          <option value="winners">Ganadoras (24 h)</option>
          <option value="losers">Perdedoras (24 h)</option>
        </select>
        <select
          aria-label="Ordenar mercado"
          value={sort}
          onChange={(event) => {
            setSort(event.target.value);
            setPage(1);
          }}
        >
          <option value="volume-desc">Mayor volumen (24 h)</option>
          <option value="change1h-desc">Mayor suba (1 h)</option>
          <option value="change1h-asc">Mayor caída (1 h)</option>
          <option value="change24h-desc">Mayor suba (24 h)</option>
          <option value="change24h-asc">Mayor caída (24 h)</option>
        </select>
      </div>

      {refreshError && <div className="banner error">{refreshError}</div>}
      {weeklyLoading && <p className="muted market-notice" role="status">Cargando variación de 7 días para esta página…</p>}
      {weeklyNotice && <p className="muted warning market-notice">{weeklyNotice}</p>}

      {loading && markets.length === 0 ? (
        <p className="muted" role="status">Cargando datos de Binance…</p>
      ) : visibleMarkets.length === 0 ? (
        <p className="muted">
          {markets.length ? "No hay criptomonedas que coincidan con la búsqueda." : "No se pudieron cargar datos del mercado."}
        </p>
      ) : (
        <>
          <div className="scroll">
            <table className="market-table">
              <thead>
                <tr>
                  <th scope="col" title="Ranking por volumen de 24 horas">#</th>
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
                {pageMarkets.map((market) => (
                  <tr key={market.symbol}>
                    <td>{market.rank}</td>
                    <td className="market-asset">
                      <button
                        className="market-asset-button"
                        aria-label={`Ver información de ${market.name} (${market.symbol})`}
                        onClick={() => setSelectedSymbol(market.symbol)}
                      >
                        <span>{market.name}</span>
                        <small>{market.symbol}</small>
                      </button>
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
          <div className="market-pagination">
            <button
              className="secondary"
              disabled={currentPage <= 1}
              onClick={() => setPage(currentPage - 1)}
            >
              Anterior
            </button>
            <span className="muted">
              {firstRank}–{lastRank} de {visibleMarkets.length} · página {currentPage} de {totalPages}
            </span>
            <button
              className="secondary"
              disabled={currentPage >= totalPages}
              onClick={() => setPage(currentPage + 1)}
            >
              Siguiente
            </button>
          </div>
        </>
      )}
      <p className="muted market-footnote">
        Volumen y precios expresados en USDT. Las variaciones se calculan con datos públicos de Binance Spot.
      </p>
      {selectedMarket && (
        <div
          className="market-modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setSelectedSymbol(null);
          }}
        >
          <section className="market-modal" role="dialog" aria-modal="true" aria-labelledby="market-modal-title">
            <div className="market-modal-heading">
              <div>
                <h2 id="market-modal-title">{selectedMarket.name}</h2>
                <p className="muted">{selectedMarket.symbol}/USDT · Ranking #{selectedMarket.rank}</p>
              </div>
              <button className="secondary" autoFocus onClick={() => setSelectedSymbol(null)}>
                Cerrar
              </button>
            </div>
            <strong className="market-modal-price">{price(selectedMarket.price)}</strong>
            <dl className="market-details">
              <div>
                <dt>Variación 1 h</dt>
                <dd className={selectedMarket.change1h == null ? "muted" : selectedMarket.change1h >= 0 ? "up" : "down"}>
                  {changeLabel(selectedMarket.change1h)}
                </dd>
              </div>
              <div>
                <dt>Variación 24 h</dt>
                <dd className={selectedMarket.change24h >= 0 ? "up" : "down"}>{changeLabel(selectedMarket.change24h)}</dd>
              </div>
              <div>
                <dt>Variación 7 d</dt>
                <dd className={selectedMarket.change7d == null ? "muted" : selectedMarket.change7d >= 0 ? "up" : "down"}>
                  {selectedMarket.change7d == null && weeklyLoading ? "Calculando…" : changeLabel(selectedMarket.change7d)}
                </dd>
              </div>
              <div><dt>Volumen 24 h</dt><dd>{`US$ ${number(selectedMarket.volume)}`}</dd></div>
              <div><dt>Máximo 24 h</dt><dd>{price(selectedMarket.high)}</dd></div>
              <div><dt>Mínimo 24 h</dt><dd>{price(selectedMarket.low)}</dd></div>
            </dl>
          </section>
        </div>
      )}
    </section>
  );
}
