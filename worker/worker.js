/**
 * 股價追蹤網站的中繼站（Cloudflare Worker）
 * ------------------------------------------------------------
 * 瀏覽器不能直接連證交所 / Yahoo（CORS 會擋），這支 Worker 幫網站轉接：
 *   /ping                         健康檢查
 *   /tw/rt?ch=tse_2330,otc_6690   台股即時（證交所基本市況報導 MIS，約 5 秒更新）
 *   /us/quote?s=AAPL,MSFT         美股即時報價（Yahoo）
 *   /chart?s=2330.TW&r=1d&i=1m    走勢圖（Yahoo）
 *   /fin?s=2330&m=TW              財報：台股優先 FinMind，失敗改用 Yahoo；美股 Yahoo
 *   /fut?c=TXF,MXF&m=auto         台灣期貨即時（期交所行情資訊網；m=0 日盤、1 夜盤、auto 依時間）
 *
 * 選用設定（Cloudflare → Worker → Settings → Variables and Secrets）：
 *   FINMIND_TOKEN   FinMind 的 API token（台股多季財報，沒有也能用但次數較少）
 *   ALLOW_ORIGIN    允許的網站網址，預設 https://ggjason0127.github.io
 */

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const MEM = new Map();               // 每個 isolate 的記憶體快取
let YH = { cookie: "", crumb: "", t: 0 };

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const cors = corsHeaders(req, env);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (cors === null) return new Response("forbidden", { status: 403 });

    const p = url.searchParams;
    const path = url.pathname.replace(/\/+$/, "") || "/";
    let ttl, run;
    try {
      switch (path) {
        case "/":
        case "/ping":
          return json({ ok: true, finmind: !!env.FINMIND_TOKEN, time: new Date().toISOString() }, 200, cors);
        case "/tw/rt":
          ttl = 4; run = () => twRealtime(p.get("ch") || ""); break;
        case "/us/quote":
          ttl = 5; run = () => usQuote(p.get("s") || ""); break;
        case "/chart": {
          const r = p.get("r") || "1d";
          ttl = r === "1d" ? 30 : r === "5d" ? 120 : 1800;
          run = () => chart(p.get("s") || "", r, p.get("i") || ""); break;
        }
        case "/fut":
          ttl = 8; run = () => taifex(p.get("c") || "TXF", p.get("m") || "auto"); break;
        case "/fin":
          ttl = 6 * 3600; run = () => fin(p.get("s") || "", (p.get("m") || "").toUpperCase(), p.get("x") || "", env); break;
        default:
          return json({ error: "unknown path" }, 404, cors);
      }
      const key = path + "?" + [...p.entries()].sort().map(([k, v]) => k + "=" + v).join("&");
      const body = await cached(key, ttl, run, ctx);
      return new Response(body, {
        headers: { ...cors, "content-type": "application/json; charset=utf-8", "cache-control": `public, max-age=${ttl}` },
      });
    } catch (e) {
      return json({ error: String((e && e.message) || e) }, 502, cors);
    }
  },
};

/* ---------------- 共用 ---------------- */
function corsHeaders(req, env) {
  const origin = req.headers.get("Origin");
  const allow = (env.ALLOW_ORIGIN || "https://ggjason0127.github.io").split(",").map(s => s.trim());
  const ok = !origin || allow.includes(origin) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  if (!ok) return null;
  return {
    "Access-Control-Allow-Origin": origin || "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
  };
}
function json(obj, status, cors) {
  return new Response(JSON.stringify(obj), { status, headers: { ...cors, "content-type": "application/json; charset=utf-8" } });
}
async function cached(key, ttl, run, ctx) {
  const now = Date.now(), m = MEM.get(key);
  if (m && m.exp > now) return m.body;
  let cache = null, ckey = null;
  try { cache = caches.default; ckey = new Request("https://cache.local" + key); } catch (e) {}
  if (cache) {
    try { const hit = await cache.match(ckey); if (hit) { const b = await hit.text(); MEM.set(key, { exp: now + ttl * 1000, body: b }); return b; } } catch (e) {}
  }
  const body = JSON.stringify(await run());
  if (MEM.size > 400) MEM.delete(MEM.keys().next().value);
  MEM.set(key, { exp: now + ttl * 1000, body });
  if (cache) {
    try { ctx.waitUntil(cache.put(ckey, new Response(body, { headers: { "cache-control": `public, max-age=${ttl}` } }))); } catch (e) {}
  }
  return body;
}
const num = x => { if (x === undefined || x === null || x === "" || x === "-") return null; const n = parseFloat(String(x).replace(/,/g, "")); return Number.isFinite(n) ? n : null; };
const firstNum = s => (s ? num(String(s).split("_").find(v => v && v !== "-")) : null);

async function getJSON(u, opt = {}) {
  const r = await fetch(u, { ...opt, headers: { "User-Agent": UA, "Accept": "application/json,text/plain,*/*", ...(opt.headers || {}) } });
  const t = await r.text();
  if (!r.ok) throw new Error(`HTTP ${r.status} ${u.split("?")[0]}`);
  try { return JSON.parse(t); } catch (e) { throw new Error("bad json from " + u.split("?")[0]); }
}

/* ---------------- 台股即時（MIS） ---------------- */
let MIS_COOKIE = "";
export function parseMis(js) {
  return (js.msgArray || []).map(m => {
    const last = num(m.z), bid = firstNum(m.b), ask = firstNum(m.a);
    const prev = num(m.y);
    const price = last ?? bid ?? ask ?? null;
    return {
      code: m.c, ex: m.ex, name: m.n, full: m.nf,
      price, traded: last != null, prev,
      chg: price != null && prev != null ? +(price - prev).toFixed(4) : null,
      pct: price != null && prev ? +((price - prev) / prev * 100).toFixed(3) : null,
      open: num(m.o), high: num(m.h), low: num(m.l),
      vol: num(m.v),                       // 累積成交量（張；指數為成交金額百萬元）
      bid, ask, up: num(m.u), dn: num(m.w),
      t: num(m.tlong), date: m.d, time: m.t,
    };
  });
}
async function twRealtime(ch) {
  const list = ch.split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
  if (!list.length) throw new Error("ch required");
  if (list.length > 120) throw new Error("too many");
  if (!list.every(s => /^(tse|otc)_[0-9a-z]{2,7}$/.test(s))) throw new Error("bad ch");
  const out = [];
  for (let i = 0; i < list.length; i += 60) {
    const exch = list.slice(i, i + 60).map(s => s + ".tw").join("|");
    const u = `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=${encodeURIComponent(exch)}&json=1&delay=0&_=${Date.now()}`;
    const hdr = { "Referer": "https://mis.twse.com.tw/stock/index.jsp", ...(MIS_COOKIE ? { Cookie: MIS_COOKIE } : {}) };
    let js = null;
    try { js = await getJSON(u, { headers: hdr }); } catch (e) {}
    if (!js || !Array.isArray(js.msgArray)) {
      // 有時要先拿 session cookie
      const r = await fetch("https://mis.twse.com.tw/stock/index.jsp", { headers: { "User-Agent": UA } });
      MIS_COOKIE = (r.headers.get("set-cookie") || "").split(/,(?=[^;]+=)/).map(c => c.split(";")[0].trim()).filter(Boolean).join("; ");
      js = await getJSON(u, { headers: { ...hdr, Cookie: MIS_COOKIE } });
    }
    out.push(...parseMis(js));
  }
  return { src: "TWSE MIS", at: Date.now(), q: out };
}

/* ---------------- Yahoo ---------------- */
async function yahooAuth(force) {
  if (!force && YH.crumb && Date.now() - YH.t < 3 * 3600e3) return YH;
  const r = await fetch("https://fc.yahoo.com/", { headers: { "User-Agent": UA }, redirect: "manual" });
  let cookies = [];
  try { cookies = r.headers.getSetCookie ? r.headers.getSetCookie() : []; } catch (e) {}
  if (!cookies.length && r.headers.getAll) { try { cookies = r.headers.getAll("Set-Cookie"); } catch (e) {} }
  if (!cookies.length) { const sc = r.headers.get("set-cookie"); if (sc) cookies = sc.split(/,(?=[^;]+=)/); }
  const cookie = cookies.map(c => c.split(";")[0].trim()).filter(Boolean).join("; ");
  const c = await fetch("https://query2.finance.yahoo.com/v1/test/getcrumb", { headers: { "User-Agent": UA, Cookie: cookie } });
  const crumb = (await c.text()).trim();
  if (!c.ok || !crumb || crumb.length > 40 || /[<{\s]/.test(crumb)) throw new Error("yahoo crumb failed");
  YH = { cookie, crumb, t: Date.now() };
  return YH;
}
async function yahooJSON(u, auth = true) {
  if (!auth) return getJSON(u);
  for (let k = 0; k < 2; k++) {
    const a = await yahooAuth(k > 0);
    const sep = u.includes("?") ? "&" : "?";
    try { return await getJSON(u + sep + "crumb=" + encodeURIComponent(a.crumb), { headers: { Cookie: a.cookie } }); }
    catch (e) { if (k) throw e; }
  }
}
const SYM_RE = /^[A-Za-z0-9.\-^=]{1,16}$/;

export function shapeYQuote(q) {
  return {
    s: q.symbol, name: q.shortName || q.longName || q.symbol, cur: q.currency,
    price: q.regularMarketPrice ?? null, prev: q.regularMarketPreviousClose ?? null,
    chg: q.regularMarketChange ?? null, pct: q.regularMarketChangePercent ?? null,
    open: q.regularMarketOpen ?? null, high: q.regularMarketDayHigh ?? null, low: q.regularMarketDayLow ?? null,
    vol: q.regularMarketVolume ?? null, t: q.regularMarketTime ? q.regularMarketTime * 1000 : null,
    state: q.marketState || null,
    pre: q.preMarketPrice ?? null, preChg: q.preMarketChangePercent ?? null,
    post: q.postMarketPrice ?? null, postChg: q.postMarketChangePercent ?? null,
    mcap: q.marketCap ?? null, pe: q.trailingPE ?? null, fpe: q.forwardPE ?? null,
    eps: q.epsTrailingTwelveMonths ?? null, h52: q.fiftyTwoWeekHigh ?? null, l52: q.fiftyTwoWeekLow ?? null,
    exch: q.fullExchangeName || q.exchange || null,
  };
}
async function usQuote(s) {
  const syms = s.split(",").map(x => x.trim()).filter(Boolean);
  if (!syms.length || syms.length > 60 || !syms.every(x => SYM_RE.test(x))) throw new Error("bad symbols");
  try {
    const js = await yahooJSON(`https://query2.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(syms.join(","))}`);
    const res = (js.quoteResponse && js.quoteResponse.result) || [];
    if (res.length) return { src: "Yahoo", at: Date.now(), q: res.map(shapeYQuote) };
  } catch (e) {}
  // 備援：逐檔用 chart API（不需要 crumb）
  const q = await Promise.all(syms.map(async sym => {
    try {
      const js = await getJSON(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=1d&interval=5m`);
      const m = js.chart.result[0].meta, prev = m.chartPreviousClose ?? m.previousClose ?? null, price = m.regularMarketPrice ?? null;
      return { s: sym, name: m.shortName || m.longName || sym, cur: m.currency, price, prev,
        chg: price != null && prev != null ? price - prev : null, pct: price != null && prev ? (price - prev) / prev * 100 : null,
        high: m.regularMarketDayHigh ?? null, low: m.regularMarketDayLow ?? null, vol: m.regularMarketVolume ?? null,
        t: m.regularMarketTime ? m.regularMarketTime * 1000 : null, h52: m.fiftyTwoWeekHigh ?? null, l52: m.fiftyTwoWeekLow ?? null,
        exch: m.fullExchangeName || m.exchangeName || null };
    } catch (e) { return { s: sym, error: String(e.message || e) }; }
  }));
  return { src: "Yahoo chart", at: Date.now(), q };
}

const RANGES = ["1d", "5d", "1mo", "3mo", "6mo", "ytd", "1y", "2y", "5y", "10y", "max"];
const INTS = ["1m", "2m", "5m", "15m", "30m", "60m", "90m", "1d", "1wk", "1mo"];
async function chart(s, r, i) {
  if (!SYM_RE.test(s) || !RANGES.includes(r)) throw new Error("bad params");
  if (!i) i = r === "1d" ? "1m" : r === "5d" ? "15m" : ["1mo", "3mo", "6mo", "ytd", "1y"].includes(r) ? "1d" : "1wk";
  if (!INTS.includes(i)) throw new Error("bad interval");
  const js = await getJSON(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(s)}?range=${r}&interval=${i}&includePrePost=false`);
  const res = js.chart && js.chart.result && js.chart.result[0];
  if (!res) throw new Error((js.chart && js.chart.error && js.chart.error.description) || "no data");
  const m = res.meta, q = (res.indicators && res.indicators.quote && res.indicators.quote[0]) || {};
  const t = res.timestamp || [];
  const keep = t.map((_, k) => q.close && q.close[k] != null);
  const pick = a => (a || []).filter((_, k) => keep[k]).map(v => (v == null ? null : +(+v).toFixed(4)));
  return {
    s, r, i,
    meta: { cur: m.currency, price: m.regularMarketPrice ?? null, prev: m.chartPreviousClose ?? m.previousClose ?? null,
      gmt: m.gmtoffset, tz: m.exchangeTimezoneName, name: m.shortName || m.longName || s,
      tp: m.currentTradingPeriod && m.currentTradingPeriod.regular ? [m.currentTradingPeriod.regular.start * 1000, m.currentTradingPeriod.regular.end * 1000] : null },
    t: t.filter((_, k) => keep[k]).map(x => x * 1000), o: pick(q.open), h: pick(q.high), l: pick(q.low), c: pick(q.close), v: pick(q.volume),
  };
}

/* ---------------- 台灣期貨（期交所 MIS） ---------------- */
// 台北時間 08:30～14:59 看日盤，其餘看夜盤（15:00～隔日 05:00；週末顯示最後一盤）
function taifexSession() {
  const d = new Date(Date.now() + 8 * 3600e3), hm = d.getUTCHours() * 100 + d.getUTCMinutes();
  return hm >= 830 && hm < 1500 ? "0" : "1";
}
export function shapeTaifex(it) {
  const id = it.SymbolID || "";
  return {
    id, name: it.DispCName || id, en: it.DispEName || "", spot: /-[SP]$/.test(id),
    price: num(it.CLastPrice), ref: num(it.CRefPrice), chg: num(it.CDiff), pct: num(it.CDiffRate),
    open: num(it.COpenPrice), high: num(it.CHighPrice), low: num(it.CLowPrice), vol: num(it.CTotalVolume),
    bid: num(it.CBidPrice1), ask: num(it.CAskPrice1), oi: num(it.OpenInterest),
    date: it.CDate || "", time: it.CTime || "",
  };
}
let TFX_COOKIE = "";
async function taifexCookie(force) {
  if (TFX_COOKIE && !force) return TFX_COOKIE;
  try {
    const r = await fetch("https://mis.taifex.com.tw/futures/", { headers: { "User-Agent": UA, "Accept": "text/html,application/xhtml+xml", "Accept-Language": "zh-TW,zh;q=0.9" } });
    const sc = r.headers.get("set-cookie") || "";
    TFX_COOKIE = sc.split(/,(?=\s*[A-Za-z0-9_\-]+=)/).map(x => x.split(";")[0].trim()).filter(Boolean).join("; ");
  } catch (e) {}
  return TFX_COOKIE;
}
async function taifexOne(cid, mt, retry) {
  const body = { MarketType: mt, SymbolType: "F", KindID: "1", CID: cid, ExpireMonth: "", RowSize: "全部", PageNo: "", SortColumn: "", AscDesc: "A" };
  const ck = await taifexCookie(retry);
  const r = await fetch("https://mis.taifex.com.tw/futures/api/getQuoteList", {
    method: "POST", body: JSON.stringify(body),
    headers: { "User-Agent": UA, "Content-Type": "application/json;charset=UTF-8", "Accept": "application/json, text/plain, */*",
      "Accept-Language": "zh-TW,zh;q=0.9", "Origin": "https://mis.taifex.com.tw", "Referer": "https://mis.taifex.com.tw/futures/", ...(ck ? { "Cookie": ck } : {}) },
  });
  if (!r.ok) {
    if (!retry && (r.status === 429 || r.status === 403)) { await new Promise(res => setTimeout(res, 400)); return taifexOne(cid, mt, true); }
    throw new Error("期交所 HTTP " + r.status);
  }
  const js = JSON.parse(await r.text());
  return ((js.RtData && js.RtData.QuoteList) || []).map(shapeTaifex);
}
async function taifex(c, m) {
  const cids = c.split(",").map(x => x.trim().toUpperCase()).filter(Boolean);
  if (!cids.length || cids.length > 12 || !cids.every(x => /^[A-Z0-9]{2,4}$/.test(x))) throw new Error("bad contract ids");
  const mt = m === "0" || m === "1" ? m : taifexSession();
  const out = [];
  for (const cid of cids) {           // 依序查，避免同時打太多次被期交所限流
    try { out.push({ cid, rows: await taifexOne(cid, mt, false) }); }
    catch (e) { out.push({ cid, error: String(e.message || e), rows: [] }); }
  }
  return { src: "TAIFEX", session: mt === "0" ? "day" : "night", at: Date.now(), list: out };
}

/* ---------------- 財報 ---------------- */
async function fin(s, m, x, env) {
  if (!SYM_RE.test(s)) throw new Error("bad symbol");
  if (m === "TW") {
    const code = s.replace(/\.(TW|TWO)$/i, "");
    let fm = null, err = "";
    try { fm = await finmind(code, env); } catch (e) { err = String(e.message || e); }
    if (fm && (fm.is.rows.length || fm.bs.rows.length)) return fm;
    const ysym = code + (x === "TPEx" || x === "otc" ? ".TWO" : ".TW");
    const y = await yahooFin(ysym);
    y.note = "FinMind 無資料或未設定（" + (err || "空") + "），改用 Yahoo";
    return y;
  }
  return yahooFin(s);
}

export function shapeFinMind(arr, dropPer) {
  const per = new Set(), rows = new Map();
  for (const d of arr || []) {
    if (dropPer && /_per$/.test(d.type)) continue;
    per.add(d.date);
    if (!rows.has(d.type)) rows.set(d.type, { k: d.type, label: d.origin_name || d.type, by: {} });
    rows.get(d.type).by[d.date] = d.value;
  }
  const periods = [...per].sort().reverse().slice(0, 12);
  return { periods, rows: [...rows.values()].map(r => ({ k: r.k, label: r.label, v: periods.map(p => r.by[p] ?? null) })) };
}
async function finmind(code, env) {
  const start = new Date(Date.now() - 3.3 * 365 * 864e5).toISOString().slice(0, 10);
  const hdr = env.FINMIND_TOKEN ? { Authorization: "Bearer " + env.FINMIND_TOKEN } : {};
  const ds = ["TaiwanStockFinancialStatements", "TaiwanStockBalanceSheet", "TaiwanStockCashFlowsStatement", "TaiwanStockMonthRevenue"];
  const [is, bs, cf, rv] = await Promise.all(ds.map(d =>
    getJSON(`https://api.finmindtrade.com/api/v4/data?dataset=${d}&data_id=${encodeURIComponent(code)}&start_date=${start}`, { headers: hdr })
      .then(j => { if (j.status && j.status !== 200) throw new Error(j.msg || "FinMind " + j.status); return j.data || []; })
  ));
  return {
    src: "FinMind", freq: "q", cur: "TWD", unit: 1,
    is: shapeFinMind(is), bs: shapeFinMind(bs, true), cf: shapeFinMind(cf),
    rev: (rv || []).slice(-36).map(r => ({ ym: `${r.revenue_year}-${String(r.revenue_month).padStart(2, "0")}`, v: r.revenue })),
    cfNote: "台灣財報的現金流量表為年初至該季累計數",
  };
}

const YF = {
  is: [["TotalRevenue", "營業收入"], ["CostOfRevenue", "營業成本"], ["GrossProfit", "營業毛利"], ["ResearchAndDevelopment", "研發費用"],
    ["SellingGeneralAndAdministration", "銷管費用"], ["OperatingExpense", "營業費用"], ["OperatingIncome", "營業利益"],
    ["OtherIncomeExpense", "其他收入(支出)"], ["PretaxIncome", "稅前淨利"], ["TaxProvision", "所得稅"], ["NetIncome", "稅後淨利"],
    ["NetIncomeCommonStockholders", "歸屬普通股淨利"], ["EBITDA", "EBITDA"], ["BasicEPS", "基本 EPS"], ["DilutedEPS", "稀釋 EPS"],
    ["DilutedAverageShares", "稀釋加權股數"]],
  bs: [["TotalAssets", "資產總計"], ["CurrentAssets", "流動資產"], ["CashAndCashEquivalents", "現金及約當現金"],
    ["CashCashEquivalentsAndShortTermInvestments", "現金及短期投資"], ["AccountsReceivable", "應收帳款"], ["Inventory", "存貨"],
    ["NetPPE", "不動產廠房設備淨額"], ["Goodwill", "商譽"], ["TotalLiabilitiesNetMinorityInterest", "負債總計"],
    ["CurrentLiabilities", "流動負債"], ["AccountsPayable", "應付帳款"], ["TotalDebt", "總借款"], ["LongTermDebt", "長期借款"],
    ["StockholdersEquity", "股東權益"], ["RetainedEarnings", "保留盈餘"], ["WorkingCapital", "營運資金"], ["OrdinarySharesNumber", "流通在外股數"]],
  cf: [["OperatingCashFlow", "營業活動現金流"], ["CapitalExpenditure", "資本支出"], ["FreeCashFlow", "自由現金流"],
    ["InvestingCashFlow", "投資活動現金流"], ["FinancingCashFlow", "籌資活動現金流"], ["RepurchaseOfCapitalStock", "庫藏股買回"],
    ["CashDividendsPaid", "發放現金股利"], ["StockBasedCompensation", "股票酬勞"], ["DepreciationAndAmortization", "折舊及攤銷"],
    ["EndCashPosition", "期末現金"]],
};
export function shapeYahooFin(js) {
  const res = (js.timeseries && js.timeseries.result) || [];
  const map = {};
  let cur = null;
  for (const r of res) {
    const name = r.meta && r.meta.type && r.meta.type[0];
    if (!name || !r[name]) continue;
    map[name] = {};
    for (const p of r[name]) if (p && p.reportedValue) { map[name][p.asOfDate] = p.reportedValue.raw; cur = cur || p.currencyCode; }
  }
  const build = (pre, sect) => {
    const per = new Set();
    for (const [k] of YF[sect]) Object.keys(map[pre + k] || {}).forEach(d => per.add(d));
    const periods = [...per].sort().reverse().slice(0, pre === "quarterly" ? 8 : 5);
    const rows = YF[sect].filter(([k]) => map[pre + k]).map(([k, label]) => ({ k, label, v: periods.map(p => map[pre + k][p] ?? null) }));
    return { periods, rows };
  };
  const out = { src: "Yahoo", cur };
  for (const f of ["quarterly", "annual"]) out[f === "quarterly" ? "q" : "a"] = { is: build(f, "is"), bs: build(f, "bs"), cf: build(f, "cf") };
  return out;
}
async function yahooFin(sym) {
  const types = [];
  for (const sect of ["is", "bs", "cf"]) for (const [k] of YF[sect]) types.push("quarterly" + k, "annual" + k);
  const p2 = Math.floor(Date.now() / 1000), p1 = p2 - 6 * 365 * 86400;
  const u = `https://query2.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(sym)}?symbol=${encodeURIComponent(sym)}&type=${types.join(",")}&period1=${p1}&period2=${p2}`;
  let js;
  try { js = await yahooJSON(u); } catch (e) { js = await yahooJSON(u, false); }
  const y = shapeYahooFin(js);
  return { src: "Yahoo", freq: "q+a", cur: y.cur, unit: 1, is: y.q.is, bs: y.q.bs, cf: y.q.cf, annual: y.a };
}
