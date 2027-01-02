/* =====================================================================
 * 即時報價、全市場搜尋、個股頁（走勢圖＋財報）、全市場列表
 * 依賴 index.html 內的全域：$, DB, fmt, cls, sign, toast, view, switchView,
 *   stocks, select, openModel, betaOf, selected
 * 即時資料需要 Cloudflare Worker（worker/worker.js）；沒設定時退回盤後資料。
 * ===================================================================== */
(() => {
  const CFG = { worker: "" };
  let SYM = null, SYMP = null, MKT = null, MKTP = null, MKTMAP = {};
  const QT = {};                          // 即時報價（key = 代號）
  let cur = null, svRange = "1d", svChart = null, finState = { tab: "is", freq: "q", all: false, data: null, src: "" };
  let mk = { q: "", seg: "ALL", sort: "pct", dir: -1, page: 0, live: false };
  const last = { table: {}, sv: 0, svChart: 0, mk: 0 }, errUntil = { v: 0 };
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /* ---------------- 設定與 API ---------------- */
  const W = () => {
    let w = "";
    try { w = localStorage.getItem("workerUrl") || ""; } catch (e) {}
    return (w || CFG.worker || "").trim().replace(/\/+$/, "");
  };
  let CFGP = null;
  function loadCfg() {   // 開頁就先讀中繼站設定，不必等 2MB 的股價資料（期貨、比較等功能會先用到）
    if (!CFGP) CFGP = fetch("config.json?t=" + Date.now(), { cache: "no-store" })
      .then(r => (r.ok ? r.json() : {})).then(j => Object.assign(CFG, j)).catch(() => {});
    return CFGP;
  }
  loadCfg();
  async function api(path) {
    const w = W();
    if (!w) throw new Error("NO_WORKER");
    const r = await fetch(w + path);
    let j = null;
    try { j = await r.json(); } catch (e) { throw new Error("中繼站回應格式錯誤"); }
    if (!r.ok || j.error) throw new Error(j.error || ("HTTP " + r.status));
    return j;
  }
  async function loadSym() {
    if (SYM) return SYM;
    if (!SYMP) SYMP = fetch("data/symbols.json?t=" + Math.floor(Date.now() / 36e5), { cache: "no-store" })
      .then(r => r.ok ? r.json() : null).catch(() => null)
      .then(j => {
        SYM = { tw: new Map(), us: new Map() };
        (j && j.tw || []).forEach(([c, n, m]) => SYM.tw.set(c, { code: c, name: n, ex: m }));
        (j && j.us || []).forEach(([c, n, e]) => SYM.us.set(c, { code: c, name: n, ex: e }));
        // 自選股一定找得到
        Object.entries((DB && DB.stocks) || {}).forEach(([c, s]) => {
          if (s.market === "TW" && !SYM.tw.has(c)) SYM.tw.set(c, { code: c, name: s.name, ex: s.exchange || "TWSE" });
          if (s.market !== "TW" && !SYM.us.has(c)) SYM.us.set(c, { code: c, name: s.name, ex: s.market === "IDX" ? "INDEX" : (s.exchange || "US") });
        });
        return SYM;
      });
    return SYMP;
  }
  async function loadMkt() {
    if (MKT) return MKT;
    if (!MKTP) MKTP = fetch("data/market_tw.json?t=" + Math.floor(Date.now() / 6e5), { cache: "no-store" })
      .then(r => r.ok ? r.json() : null).catch(() => null)
      .then(j => {
        MKT = j || { rows: [], cols: [] };
        MKTMAP = {};
        MKT.rows.forEach(r => { MKTMAP[r[0]] = { code: r[0], name: r[1], ex: r[2], c: r[3], chg: r[4], pct: r[5], o: r[6], h: r[7], l: r[8], v: r[9], val: r[10], pe: r[11], pb: r[12], dy: r[13] }; });
        return MKT;
      });
    return MKTP;
  }

  /* ---------------- 代號 → 市場資訊 ---------------- */
  function info(code) {
    const db = DB && DB.stocks && DB.stocks[code];
    if (db && !db.hidden) {
      if (db.market === "TW") return mkInfo(code, db.name, "TW", db.exchange === "TPEx" ? "TPEx" : (SYM && SYM.tw.get(code) || {}).ex || db.exchange || "TWSE", true);
      if (db.market === "IDX") return mkInfo(code, db.name, "IDX", "INDEX", true);
      return mkInfo(code, db.name, "US", db.exchange || "US", true);
    }
    if (SYM && SYM.tw.has(code)) { const s = SYM.tw.get(code); return mkInfo(code, s.name, "TW", s.ex, false); }
    if (SYM && SYM.us.has(code)) { const s = SYM.us.get(code); return mkInfo(code, s.name, s.ex === "INDEX" ? "IDX" : "US", s.ex, false); }
    if (/^\d{4,6}[A-Z]?$/.test(code)) return mkInfo(code, code, "TW", "TWSE", false);
    return mkInfo(code, code, code.startsWith("^") ? "IDX" : "US", "US", false);
  }
  function mkInfo(code, name, mkt, ex, inDB) {
    const ysym = mkt === "TW" ? code + (ex === "TPEx" ? ".TWO" : ".TW") : code;
    const ch = mkt === "TW" ? (ex === "TPEx" ? "otc_" : "tse_") + code.toLowerCase() : code === "^TWII" ? "tse_t00" : null;
    return { code, name: name || code, mkt, ex, ysym, ch, inDB, live: mkt === "TW" || code === "^TWII" ? "TW" : "US" };
  }

  /* ---------------- 交易時間 ---------------- */
  function clock(tz) {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false })
      .formatToParts(new Date()).map(x => [x.type, x.value]));
    return { wd: p.weekday, m: (+p.hour % 24) * 60 + (+p.minute) };
  }
  function isOpen(m) {
    const c = clock(m === "TW" ? "Asia/Taipei" : "America/New_York");
    if (c.wd === "Sat" || c.wd === "Sun") return false;
    return m === "TW" ? c.m >= 8 * 60 + 58 && c.m <= 13 * 60 + 36 : c.m >= 9 * 60 + 28 && c.m <= 16 * 60 + 3;
  }

  /* ---------------- 抓即時報價 ---------------- */
  async function fetchTW(chs) {
    const out = [];
    for (let i = 0; i < chs.length; i += 100) {
      const j = await api("/tw/rt?ch=" + chs.slice(i, i + 100).join(","));
      (j.q || []).forEach(q => {
        const code = q.code === "t00" ? "^TWII" : q.code;
        QT[code] = { price: q.price, prev: q.prev, chg: q.chg, pct: q.pct, o: q.open, h: q.high, l: q.low, v: q.vol, t: q.t, date: q.date, traded: q.traded, up: q.up, dn: q.dn, src: "TW", at: Date.now() };
        out.push(code);
      });
    }
    return out;
  }
  async function fetchUS(syms) {
    for (let i = 0; i < syms.length; i += 50) {
      const j = await api("/us/quote?s=" + encodeURIComponent(syms.slice(i, i + 50).join(",")));
      (j.q || []).forEach(q => {
        if (q.error || q.price == null) return;
        QT[q.s] = { price: q.price, prev: q.prev, chg: q.chg, pct: q.pct, o: q.open, h: q.high, l: q.low, v: q.vol, t: q.t, state: q.state,
          pre: q.pre, preChg: q.preChg, post: q.post, postChg: q.postChg, mcap: q.mcap, pe: q.pe, fpe: q.fpe, eps: q.eps, h52: q.h52, l52: q.l52, name: q.name, exch: q.exch, src: "US", at: Date.now() };
      });
    }
  }
  const tstr = t => t ? new Date(t).toLocaleTimeString("zh-TW", { hour12: false }) : "";

  /* ---------------- 自選股表格即時 ---------------- */
  function applyTable() {
    const dateSel = document.querySelector("#date");
    if (dateSel && dateSel.value) return;               // 看歷史日期時不覆蓋
    document.querySelectorAll("#rows tr[data-c]").forEach(tr => {
      const code = tr.dataset.c, q = QT[code];
      if (!q || q.price == null) return;
      const px = tr.querySelector(".c-px"), ch = tr.querySelector(".c-chg"), pc = tr.querySelector(".c-pct"), v = tr.querySelector(".c-v");
      if (!px) return;
      const old = parseFloat((px.textContent || "").replace(/[^\d.\-]/g, ""));
      px.innerHTML = `<span class="live-dot" title="即時 ${tstr(q.t)}"></span>${fmt(q.price, 2)}${q.src === "TW" && window.TWLIM ? TWLIM.badge(TWLIM.state(q.price, q.prev, code, q.up, q.dn)) : ""}`;
      const c = cls(q.chg);
      if (ch) { ch.className = `num hide-sm c-chg ${c}`; ch.textContent = q.chg == null ? "—" : sign(q.chg) + fmt(q.chg, 2); }
      if (pc) { pc.className = `num c-pct ${c}`; pc.textContent = q.pct == null ? "—" : sign(q.pct) + fmt(q.pct, 2) + "%"; }
      if (v && q.v != null) v.textContent = q.src === "TW" ? fmt(q.v, 0) + " 張" : (q.v >= 1e6 ? fmt(q.v / 1e6, 1) + "M" : fmt(q.v, 0));
      if (Number.isFinite(old) && Math.abs(old - q.price) > 1e-9) { tr.classList.remove("flash-up", "flash-down"); void tr.offsetWidth; tr.classList.add(q.price > old ? "flash-up" : "flash-down"); }
    });
    document.querySelectorAll("#rows tr.mh td").forEach(td => {
      const isTW = td.textContent.startsWith("台股"), m = isTW ? "TW" : "US";
      const t = last.table[m];
      if (!t || td.querySelector(".lv")) return;
      td.insertAdjacentHTML("beforeend", ` <span class="lv">· <span class="live-dot ${isOpen(m) ? "" : "off"}"></span>${isOpen(m) ? "即時" : "最新"} ${tstr(t)}</span>`);
    });
  }
  async function pollTable(force) {
    if (!W() || view !== "prices") return;
    const list = stocks();
    const now = Date.now();
    const jobs = [];
    const tw = list.filter(s => s.market === "TW").map(s => info(s.code).ch);
    const us = list.filter(s => s.market === "US").map(s => s.code);
    if (tw.length && (force || (isOpen("TW") ? now - (last.table.TW || 0) > 4500 : now - (last.table.TW || 0) > 300e3)))
      jobs.push(fetchTW(tw).then(() => { last.table.TW = Date.now(); }));
    if (us.length && (force || (isOpen("US") ? now - (last.table.US || 0) > 4500 : now - (last.table.US || 0) > 300e3)))
      jobs.push(fetchUS(us).then(() => { last.table.US = Date.now(); }));
    if (!jobs.length) return;
    await Promise.all(jobs);
    document.querySelectorAll("#rows tr.mh .lv").forEach(x => x.remove());
    const ch = patchToday();
    if (ch.added) { render(); return; }          // 補上新的一天：整個表格與走勢圖重畫
    applyTable();
    const busy = document.activeElement && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName);
    if (ch.codes.includes(selected) && !busy && typeof renderDetail === "function") renderDetail();
  }

  /* ---------------- 用即時報價補上「今天」這根 K 棒 ----------------
   * GitHub Actions 的排程常延遲好幾個小時；台股 13:30 收盤（美股收盤）後，
   * 先用中繼站的即時報價把今天的開高低收量接到歷史資料後面，等正式資料進來再被取代。 */
  const nyDate = t => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));
  let patchedTW = null;
  function patchToday() {
    const out = { codes: [], added: false };
    if (typeof DB === "undefined" || !DB || !DB.stocks) return out;
    for (const [code, q] of Object.entries(QT)) {
      const st = DB.stocks[code];
      if (!st || !st.history || !st.history.length || q.price == null) continue;
      if (q.src === "TW" && !q.traded) continue;
      const d = q.src === "TW" ? (q.date && q.date.length === 8 ? `${q.date.slice(0, 4)}-${q.date.slice(4, 6)}-${q.date.slice(6, 8)}` : null) : (q.t ? nyDate(q.t) : null);
      if (!d) continue;
      const h = st.history, last = h[h.length - 1];
      // 正式資料已有這天就不動；但若那筆是盤中抓的（資料時間早於報價時間），用最新報價蓋過
      const dbT = Date.parse(String(DB.updated || "").replace(" ", "T") + ":00+08:00");
      if (d < last.d || (d === last.d && !last.live && !(q.t > dbT + 60e3))) continue;
      const bar = { d, o: q.o ?? q.price, h: q.h ?? q.price, l: q.l ?? q.price, c: q.price,
        chg: q.prev != null ? +(q.price - q.prev).toFixed(4) : null,
        v: q.v != null ? (q.src === "TW" ? q.v * 1000 : q.v) : null, live: 1 };
      if (d === last.d) {
        if (last.c === bar.c && last.h === bar.h && last.l === bar.l && last.v === bar.v) continue;
        h[h.length - 1] = bar;
      } else { h.push(bar); out.added = true; }
      if (q.src === "TW") patchedTW = d;
      out.codes.push(code);
    }
    if (out.codes.length && patchedTW) {
      const el = document.querySelector("#updated");
      if (el) {
        const base = el.textContent.split("　·　")[0];
        el.textContent = base + `　·　${patchedTW.slice(5).replace("-", "/")} ${isOpen("TW") ? "盤中價格由即時報價更新" : "收盤價已由即時報價補上"}`;
      }
    }
    return out;
  }

  /* ---------------- 搜尋 ---------------- */
  let qSel = 0, qList = [];
  function score(it, q, ql) {
    const c = it.code.toUpperCase(), n = (it.name || "").toLowerCase();
    if (c === q) return 0;
    if (c.startsWith(q)) return 1 + c.length / 100;
    if (n.startsWith(ql)) return 2;
    if (n.includes(ql)) return 3 + n.indexOf(ql) / 100;
    return 99;
  }
  async function doSearch() {
    const raw = $("#q").value.trim();
    const box = $("#qres");
    if (!raw) { box.style.display = "none"; return; }
    await Promise.all([loadSym(), loadMkt()]);
    const q = raw.toUpperCase(), ql = raw.toLowerCase();
    const res = [];
    const push = (it, mkt) => { const s = score(it, q, ql); if (s < 99) res.push({ ...it, mkt, s: s + (DB && DB.stocks[it.code] ? -0.5 : 0) + (mkt === "US" ? 0.2 : 0) }); };
    SYM.tw.forEach(it => push(it, "TW"));
    if (!/^\d+$/.test(q)) SYM.us.forEach(it => push(it, it.ex === "INDEX" ? "IDX" : "US"));
    res.sort((a, b) => a.s - b.s || a.code.length - b.code.length);
    qList = res.slice(0, 15); qSel = 0;
    box.innerHTML = qList.map((it, i) => {
      const m = MKTMAP[it.code];
      const px = m && m.c != null ? `<span class="px">${fmt(m.c, 2)} <span class="${cls(m.chg)}">${m.pct == null ? "" : sign(m.pct) + fmt(m.pct, 2) + "%"}</span></span>` : "";
      const star = DB && DB.stocks[it.code] ? `<span class="tag">自選</span>` : "";
      return `<div data-i="${i}" class="${i === 0 ? "on" : ""}"><span class="code">${esc(it.code)}</span><span class="nm">${esc(it.name)}${star}</span><span class="tag">${esc(it.mkt === "TW" ? (it.ex === "TPEx" ? "上櫃" : "上市") : it.ex)}</span>${px}</div>`;
    }).join("") || `<div class="flat">找不到「${esc(raw)}」</div>`;
    box.style.display = "block";
    box.querySelectorAll("[data-i]").forEach(d => d.onmousedown = e => { e.preventDefault(); pick(+d.dataset.i); });
  }
  function pick(i) {
    const it = qList[i];
    if (!it) return;
    $("#qres").style.display = "none";
    $("#q").value = "";
    $("#q").blur();
    openStock(it.code);
  }
  function bindSearch() {
    const inp = $("#q");
    let t = null;
    inp.addEventListener("input", () => { clearTimeout(t); t = setTimeout(doSearch, 120); });
    inp.addEventListener("focus", () => { loadSym(); loadMkt(); if (inp.value) doSearch(); });
    inp.addEventListener("blur", () => setTimeout(() => { $("#qres").style.display = "none"; }, 150));
    inp.addEventListener("keydown", e => {
      const box = $("#qres"), items = box.querySelectorAll("[data-i]");
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault(); if (!items.length) return;
        qSel = (qSel + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        items.forEach((d, k) => d.classList.toggle("on", k === qSel));
        items[qSel].scrollIntoView({ block: "nearest" });
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (qList.length) pick(qSel);
        else { const v = inp.value.trim().toUpperCase(); if (v) { inp.value = ""; openStock(v); } }
      } else if (e.key === "Escape") { box.style.display = "none"; inp.blur(); }
    });
  }

  /* ---------------- 個股頁 ---------------- */
  async function openStock(code) {
    await Promise.all([loadSym(), loadMkt()]);
    cur = info(code);
    if (!W() && svRange === "1d") svRange = "6mo";
    finState = { tab: "is", freq: "q", all: false, data: null, src: "" };
    svChart = null;
    try { history.replaceState(null, "", "#s-" + encodeURIComponent(code)); } catch (e) {}
    switchView("stock");
    renderStock();
    window.scrollTo({ top: 0, behavior: "smooth" });
    refreshQuote(true);
    loadChart();
    loadFin();
  }

  function renderStock() {
    const c = cur;
    if (!c) return;
    const isTW = c.mkt === "TW";
    const ranges = [["1d", "1日"], ["5d", "5日"], ["1mo", "1月"], ["6mo", "6月"], ["1y", "1年"], ["5y", "5年"]];
    $("#sBody").innerHTML = `
      <div class="card pad">
        <div class="sv-head">
          <div>
            <div><span class="dname">${esc(c.name)}</span> <span class="code">${esc(c.code)} · ${esc(isTW ? (c.ex === "TPEx" ? "上櫃" : "上市") : c.ex)}</span>${c.inDB ? '<span class="tag">自選</span>' : ""}${window.ALERT ? ALERT.badge(c.code) : ""}${window.ALERT ? ALERT.detail(c.code) : ""}</div>
            <div class="sv-price" id="svPx">—</div>
            <div id="svChg" class="num"></div>
            <div class="sv-meta" id="svMeta"></div>
          </div>
          <div class="controls">
            ${c.inDB && c.mkt !== "IDX" ? `<button id="svModel">估值模型</button><button id="svHist">自選股歷史</button>` : ""}
            ${window.WL && c.mkt !== "IDX" ? (c.inDB ? `<button id="svWL">移出自選股</button>` : `<button id="svWL" style="background:var(--ink);color:var(--bg);border-color:var(--ink)" title="直接加入（放在「未分類」）">＋ 加入自選股</button><button id="svWLg" title="加入並選分類">選分類加入…</button>`) : ""}
          </div>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:12px"><div class="seg" id="svRange">${ranges.map(([r, l]) => `<button data-r="${r}" class="${r === svRange ? "on" : ""}">${l}</button>`).join("")}</div>${KCHART.toggleHtml("svMode")}</div>
        <div class="chart" id="svChartBox" style="margin-top:8px"><svg id="svSvg"></svg><div class="tip" id="svTip"></div></div>
        <div id="svChartMsg" class="note"></div>
        <div class="stats" id="svStats"></div>
        <div id="svSfut" class="sf-wrap"></div>
      </div>
      ${c.mkt === "IDX" ? "" : `<div class="card pad" id="svFin">
        <h3>財務報表 <small id="svFinSrc"></small></h3>
        <div class="mk-bar">
          <div class="seg" id="svFinTab">
            <button data-t="is" class="on">損益表</button><button data-t="bs">資產負債表</button><button data-t="cf">現金流量表</button>${isTW ? '<button data-t="rev">月營收</button>' : ""}
          </div>
          <div class="seg" id="svFreq" style="display:none"><button data-f="q" class="on">季</button><button data-f="a">年</button></div>
          <label class="note"><input type="checkbox" id="svAll"> 顯示全部科目</label>
        </div>
        <div id="svFinBody" class="note">載入中…</div>
      </div>`}
      ${setupHtml()}`;
    const wlb = $("#svWL");
    const wlIt = { code: c.code, name: c.name, market: isTW ? "TW" : "US", exchange: isTW ? (c.ex === "TPEx" ? "TPEx" : "TWSE") : (c.ex || "US") };
    if (wlb) wlb.onclick = () => { if (c.inDB) return WL.openRemove(c.code); wlb.disabled = true; wlb.textContent = "加入中…"; WL.quickAdd(wlIt); };
    const wlg = $("#svWLg"); if (wlg) wlg.onclick = () => WL.openAdd(wlIt);
    document.querySelectorAll("#svRange button").forEach(b => b.onclick = () => {
      svRange = b.dataset.r;
      document.querySelectorAll("#svRange button").forEach(x => x.classList.toggle("on", x === b));
      loadChart();
    });
    KCHART.bindToggle("svMode", drawSv);
    const m = $("#svModel"); if (m) m.onclick = () => openModel(c.code);
    const h = $("#svHist"); if (h) h.onclick = () => { switchView("prices"); select(c.code); };
    document.querySelectorAll("#svFinTab button").forEach(b => b.onclick = () => {
      finState.tab = b.dataset.t;
      document.querySelectorAll("#svFinTab button").forEach(x => x.classList.toggle("on", x === b));
      renderFin();
    });
    document.querySelectorAll("#svFreq button").forEach(b => b.onclick = () => {
      finState.freq = b.dataset.f;
      document.querySelectorAll("#svFreq button").forEach(x => x.classList.toggle("on", x === b));
      renderFin();
    });
    const all = $("#svAll"); if (all) all.onchange = () => { finState.all = all.checked; renderFin(); };
    bindSetup();
    paintQuote();
    if (isTW && window.SFUT) SFUT.mount($("#svSfut"), c.code, () => (QT[c.code] && QT[c.code].price) || (MKTMAP[c.code] && MKTMAP[c.code].c) || (DB.stocks[c.code] && (DB.stocks[c.code].history || []).at(-1)?.c) || null);
  }

  function fallbackQuote() {
    const c = cur;
    if (c.mkt === "TW" && MKTMAP[c.code]) {
      const m = MKTMAP[c.code];
      return { price: m.c, chg: m.chg, pct: m.pct, o: m.o, h: m.h, l: m.l, v: m.v != null ? m.v / 1000 : null, src: "EOD", eod: (MKT.dates || {})[m.ex] };
    }
    const db = DB && DB.stocks[c.code];
    if (db && db.history && db.history.length) {
      const b = db.history[db.history.length - 1], p = db.history[db.history.length - 2];
      const chg = b.chg ?? (p ? b.c - p.c : null), base = chg != null ? b.c - chg : null;
      return { price: b.c, chg, pct: base ? chg / base * 100 : null, o: b.o, h: b.h, l: b.l, v: b.v != null && c.mkt === "TW" ? b.v / 1000 : b.v, src: "EOD", eod: b.d };
    }
    return null;
  }
  function paintQuote() {
    if (!cur || !$("#svPx")) return;
    const c = cur, q = QT[c.code] || fallbackQuote(), m = MKTMAP[c.code] || {};
    if (!q || q.price == null) { $("#svPx").textContent = "—"; $("#svMeta").innerHTML = W() ? "讀取報價中…" : "尚未設定即時中繼站，且盤後資料沒有這檔。"; paintStats(null); return; }
    $("#svPx").textContent = fmt(q.price, 2);
    const limSt = c.mkt === "TW" && window.TWLIM ? TWLIM.state(q.price, q.prev != null ? q.prev : q.chg != null ? q.price - q.chg : null, c.code, q.up, q.dn) : 0;
    $("#svChg").innerHTML = `<span class="${cls(q.chg)}">${q.chg == null ? "" : sign(q.chg) + fmt(q.chg, 2)} ${q.pct == null ? "" : "(" + sign(q.pct) + fmt(q.pct, 2) + "%)"}</span>${limSt ? TWLIM.badge(limSt) : ""}`;
    let meta;
    if (q.src === "EOD") meta = `<span class="live-dot off"></span>盤後收盤 ${esc(q.eod || "")}${W() ? "" : "（設定中繼站後可看即時）"}`;
    else {
      const open = isOpen(c.live);
      meta = `<span class="live-dot ${open ? "" : "off"}"></span>${open ? "即時" : "最新"} ${tstr(q.t)}${q.src === "TW" && !q.traded ? "（最近一筆未成交，顯示委買價）" : ""}`;
      if (q.src === "US" && q.state && q.state !== "REGULAR") {
        if (q.pre != null && /PRE/.test(q.state)) meta += ` · 盤前 ${fmt(q.pre, 2)} <span class="${cls(q.preChg)}">${sign(q.preChg)}${fmt(q.preChg, 2)}%</span>`;
        if (q.post != null && /POST|CLOSED/.test(q.state)) meta += ` · 盤後 ${fmt(q.post, 2)} <span class="${cls(q.postChg)}">${sign(q.postChg)}${fmt(q.postChg, 2)}%</span>`;
      }
    }
    $("#svMeta").innerHTML = meta;
    paintStats(q, m);
  }
  function paintStats(q, m = {}) {
    const box = $("#svStats");
    if (!box) return;
    const c = cur, items = [];
    if (q) {
      items.push(["開盤", fmt(q.o, 2)], ["最高", fmt(q.h, 2)], ["最低", fmt(q.l, 2)]);
      if (c.mkt === "TW") items.push(["成交量", q.v == null ? "—" : fmt(q.v, 0) + " 張"]);
      else items.push(["成交量", q.v == null ? "—" : (q.v >= 1e6 ? fmt(q.v / 1e6, 2) + "M" : fmt(q.v, 0))]);
      if (q.up) items.push(["漲停／跌停", `${fmt(q.up, 2)} / ${fmt(q.dn, 2)}`]);
    }
    if (c.mkt === "TW") {
      items.push(["本益比", m.pe ? fmt(m.pe, 2) : "—"], ["股價淨值比", m.pb ? fmt(m.pb, 2) : "—"], ["殖利率", m.dy ? fmt(m.dy, 2) + "%" : "—"]);
      if (m.val) items.push(["成交值", fmt(m.val / 1e8, 2) + " 億"]);
    } else if (q) {
      if (q.mcap) items.push(["市值", q.mcap >= 1e12 ? fmt(q.mcap / 1e12, 2) + " 兆" : fmt(q.mcap / 1e9, 1) + "B"]);
      if (q.pe) items.push(["本益比", fmt(q.pe, 1)]);
      if (q.fpe) items.push(["預估本益比", fmt(q.fpe, 1)]);
      if (q.eps) items.push(["EPS（近四季）", fmt(q.eps, 2)]);
      if (q.h52) items.push(["52 週高／低", `${fmt(q.h52, 2)} / ${fmt(q.l52, 2)}`]);
    }
    if (c.inDB && c.mkt !== "IDX") { const b = betaOf(c.code); if (b) items.push(["Beta（1 年）", fmt(b.beta, 2)]); }
    box.innerHTML = items.map(([k, v]) => `<div class="stat"><div class="k">${k}</div><div class="v">${v}</div></div>`).join("");
  }
  async function refreshQuote(force) {
    if (!cur) return;
    const c = cur;
    if (!W()) { paintQuote(); return; }
    try {
      if (c.ch) await fetchTW([c.ch]); else await fetchUS([c.ysym]);
      last.sv = Date.now();
    } catch (e) {
      if (force && $("#svMeta")) $("#svMeta").innerHTML = `<span class="warn">即時報價讀取失敗：${esc(e.message)}</span>`;
      if (force) { paintStats(fallbackQuote(), MKTMAP[c.code] || {}); }
      errUntil.v = Date.now() + 30e3;
      return;
    }
    if (cur === c) {
      paintQuote();
      if (svChart && svRange !== "1d" && svRange !== "5d") drawSv();   // 日 K 用最新報價補今天
    }
  }

  /* ---------- 走勢圖 ---------- */
  async function loadChart() {
    if (!cur) return;
    const c = cur, r = svRange, msg = $("#svChartMsg");
    if (msg) msg.textContent = "";
    if (W()) {
      try {
        let j = await api(`/chart?s=${encodeURIComponent(c.ysym)}&r=${r}${r === "1d" ? "&i=5m" : r === "5d" ? "&i=30m" : ""}`);  // 1日用 5 分 K、5日用 30 分 K，K 棒才看得清楚
        if (cur !== c || svRange !== r) return;
        let note = "";
        // 還沒開盤（或剛換日）時 1 日資料幾乎是空的 → 改顯示最近一個完整交易日
        if (r === "1d" && (!j.c || j.c.length < 5) && !isOpen(c.live)) {
          const k = await api(`/chart?s=${encodeURIComponent(c.ysym)}&r=5d&i=5m`);
          if (cur !== c || svRange !== r) return;
          const d = lastSession(k, c.live);
          if (d) { j = d; note = `尚未開盤，顯示前一交易日（${d.day}）的走勢`; }
        } else if (r === "1d" && j.t && j.t.length && j.meta && j.meta.tp && j.t[j.t.length - 1] < j.meta.tp[0]) {
          // 美股盤前常見：Yahoo 給的是上一個交易日的資料，但交易時段（tp）已經是今天 → 點全擠在最左邊
          const d = lastSession(j, c.live);
          if (d) { j = d; note = `今日尚未開盤，顯示前一交易日（${d.day}）的走勢`; }
        }
        svChart = j; last.svChart = Date.now();
        if (msg) msg.textContent = note;
        drawSv();
        return;
      } catch (e) {
        if (msg) msg.innerHTML = `<span class="warn">走勢圖讀取失敗：${esc(e.message)}</span>`;
      }
    }
    // 備援：自選股用盤後歷史
    const db = DB && DB.stocks[c.code];
    if (db && db.history && db.history.length && r !== "1d" && r !== "5d") {
      const n = { "1mo": 22, "6mo": 132, "1y": 252, "5y": 99999 }[r] || 66;
      const h = db.history.slice(-n);
      svChart = { meta: { prev: null, gmt: 0 }, r, t: h.map(b => Date.parse(b.d)), o: h.map(b => b.o), h: h.map(b => b.h), l: h.map(b => b.l), c: h.map(b => b.c), v: h.map(b => b.v), daily: true };
      drawSv();
      if (msg && !W()) msg.textContent = "目前是盤後歷史資料；設定中繼站後可看即時與當日走勢。";
    } else {
      svChart = null;
      const svg = $("#svSvg"); if (svg) svg.innerHTML = "";
      if (msg && !W()) msg.innerHTML = "走勢圖需要設定即時中繼站（見下方設定）。";
    }
  }
  // 從 5 日資料中取出最後一個有足夠筆數的交易日，組成 1 日圖
  function lastSession(k, mkt) {
    if (!k || !k.t || !k.t.length) return null;
    const gmt = (k.meta && k.meta.gmt) || 0, key = t => new Date(t + gmt * 1000).toISOString().slice(0, 10);
    const days = {};
    k.t.forEach((t, i) => { const d = key(t); (days[d] = days[d] || []).push(i); });
    const d = Object.keys(days).sort().reverse().find(x => days[x].length >= 5);
    if (!d) return null;
    const idx = days[d], pick = a => (a ? idx.map(i => a[i]) : null);
    const [y, m, dd] = d.split("-").map(Number);
    const at = (h, mi) => Date.UTC(y, m - 1, dd, h, mi) - gmt * 1000;
    const tp = mkt === "TW" ? [at(9, 0), at(13, 30)] : [at(9, 30), at(16, 0)];
    const prevIdx = idx[0] - 1;
    const prev = prevIdx >= 0 ? k.c[prevIdx] : (k.meta && k.meta.prev);
    return { s: k.s, r: "1d", i: k.i, day: d, meta: { ...k.meta, prev, tp }, t: pick(k.t), o: pick(k.o), h: pick(k.h), l: pick(k.l), c: pick(k.c), v: pick(k.v) };
  }

  // 日 K：Yahoo／盤後歷史常常還沒有今天（或最新交易日）那根 → 用即時報價補上或蓋過最後一根
  function withLiveBar(ch, gmt) {
    const c = cur; if (!c) return ch;
    const q = c.mkt === "TW" ? QT[c.code] : QT[c.ysym];
    if (!q || q.price == null || (q.src === "TW" && !q.traded)) return ch;
    const d = q.src === "TW" ? (q.date && q.date.length === 8 ? `${q.date.slice(0, 4)}-${q.date.slice(4, 6)}-${q.date.slice(6, 8)}` : null) : (q.t ? nyDate(q.t) : null);
    if (!d) return ch;
    const key = t => new Date(t + (ch.daily ? 0 : gmt * 1000)).toISOString().slice(0, 10);
    const n = ch.t.length, lastD = n ? key(ch.t[n - 1]) : "";
    if (d < lastD) return ch;
    const bar = { o: q.o ?? q.price, h: q.h ?? q.price, l: q.l ?? q.price, c: q.price, v: q.v != null ? (q.src === "TW" ? q.v * 1000 : q.v) : null };
    const cp = { ...ch, t: ch.t.slice(), o: (ch.o || ch.c).slice(), h: (ch.h || ch.c).slice(), l: (ch.l || ch.c).slice(), c: ch.c.slice(), v: (ch.v || ch.c.map(() => null)).slice() };
    if (d === lastD) {
      const i = n - 1;
      cp.o[i] = cp.o[i] ?? bar.o; cp.h[i] = Math.max(cp.h[i] ?? bar.h, bar.h); cp.l[i] = Math.min(cp.l[i] ?? bar.l, bar.l); cp.c[i] = bar.c;
      if (bar.v != null && !(cp.v[i] > bar.v)) cp.v[i] = bar.v;
    } else {
      cp.t.push(Date.parse(d) + (ch.daily ? 0 : 3600e3));
      cp.o.push(bar.o); cp.h.push(bar.h); cp.l.push(bar.l); cp.c.push(bar.c); cp.v.push(bar.v);
    }
    return cp;
  }

  function drawSv() {
    const svg = $("#svSvg"), boxEl = $("#svChartBox");
    if (!svg || !boxEl || !svChart || !svChart.c || !svChart.c.length) { if (svg) svg.innerHTML = ""; return; }
    let ch = svChart;
    const intraday = ch.r === "1d" && !ch.daily, gmt = (ch.meta && ch.meta.gmt) || 0;
    if (!(intraday || ch.r === "5d")) ch = withLiveBar(ch, gmt);
    const tp = intraday && ch.meta.tp ? ch.meta.tp : null;
    const lab = t => intraday || ch.r === "5d" ? new Date(t + gmt * 1000).toISOString().slice(ch.r === "5d" ? 5 : 11, 16).replace("T", " ") : new Date(t).toISOString().slice(0, 10);
    const isTW = cur && cur.mkt === "TW";
    const vfmt = v => isTW ? fmt(v / 1000, 0) + " 張" : (v >= 1e6 ? fmt(v / 1e6, 1) + "M" : fmt(v, 0));
    const bars = ch.c.map((c, i) => ({
      lab: lab(ch.t[i]), c, o: ch.o ? ch.o[i] : null, h: ch.h ? ch.h[i] : null, l: ch.l ? ch.l[i] : null, v: ch.v ? ch.v[i] : null,
      x: tp ? Math.max(0, Math.min(1, (ch.t[i] - tp[0]) / (tp[1] - tp[0]))) : null,
    }));
    const daily = !(intraday || ch.r === "5d");
    const ma = daily ? [5, 20, 60].map(n => ({ n, vals: KCHART.maSeries(ch.c, n) })).filter(m => ch.c.length >= m.n) : [];
    KCHART.draw(svg, $("#svTip"), boxEl, bars, { dp: 2, vfmt, prev: intraday ? ch.meta && ch.meta.prev : null, ma, gid: "g2", twLimit: isTW && daily, code: cur && cur.code });
  }

  /* ---------- 財報 ---------- */
  async function loadFin() {
    if (!cur || cur.mkt === "IDX") return;
    const c = cur;
    let data = null, err = "";
    if (W()) {
      try { data = await api(`/fin?s=${encodeURIComponent(c.mkt === "TW" ? c.code : c.ysym)}&m=${c.mkt}&x=${c.ex}`); }
      catch (e) { err = e.message; }
    }
    if (!data && c.mkt === "TW") data = await localFs(c.code);
    if (cur !== c) return;
    finState.data = data;
    finState.err = err;
    renderFin();
  }
  async function localFs(code) {
    try {
      const r = await fetch(`data/fs/${encodeURIComponent(code)}.json?t=${Math.floor(Date.now() / 36e5)}`, { cache: "no-store" });
      if (!r.ok) return null;
      const j = await r.json();
      const pers = Object.keys(j.q || {}).sort().reverse();
      const build = k => {
        const labels = [];
        pers.forEach(p => Object.keys((j.q[p] || {})[k] || {}).forEach(l => { if (!labels.includes(l)) labels.push(l); }));
        return { periods: pers, rows: labels.map(l => ({ k: l, label: l, v: pers.map(p => { const v = ((j.q[p] || {})[k] || {})[l]; return v == null ? null : /每股/.test(l) ? v : v * 1000; }) })) };
      };
      return { src: "證交所／櫃買中心 OpenAPI（官方最新幾季）", local: true, cur: "TWD", is: build("is"), bs: build("bs"), cf: { periods: [], rows: [] },
        note: "損益表為年初至該季累計數；設定中繼站後可看更多季與現金流量表。" };
    } catch (e) { return null; }
  }
  const KEY = /營業收入|營收|營業毛利|毛利|營業利益|本期淨利|稅後淨利|淨利歸屬|每股盈餘|EPS|資產總計|資產總額|負債總計|負債總額|權益總計|權益總額|股東權益|流動資產|流動負債|現金及約當現金|存貨|應收帳款|營業活動|投資活動|籌資活動|自由現金流|資本支出|取得不動產|折舊|Revenue|GrossProfit|OperatingIncome|NetIncome|IncomeAfterTaxes|TotalAssets|Liabilities|Equity|CashFlowsFromOperating|EPS/;
  function periodLabel(p, mkt) {
    const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(p);
    if (m && mkt === "TW") return `${m[1]}Q${Math.ceil(+m[2] / 3)}`;
    if (m) return `${m[1]}/${m[2]}`;
    return p;
  }
  function finRows(sec, tab) {
    let rows = sec.rows.slice();
    if (tab === "is") {
      const find = re => rows.find(r => re.test(r.k) || re.test(r.label));
      const rev = find(/^(Revenue|TotalRevenue)$|^營業收入/), gp = find(/^GrossProfit$|^營業毛利/), op = find(/^OperatingIncome$|^營業利益/),
        ni = find(/^(NetIncome|IncomeAfterTaxes)$|^本期淨利|^稅後淨利/);
      const ratio = (a, label) => a && rev ? { k: "_r_" + label, label, ratio: true, v: sec.periods.map((_, i) => (a.v[i] != null && rev.v[i]) ? a.v[i] / rev.v[i] * 100 : null) } : null;
      rows = rows.concat([ratio(gp, "毛利率 %"), ratio(op, "營業利益率 %"), ratio(ni, "淨利率 %")].filter(Boolean));
    }
    if (!finState.all) {
      const k = rows.filter(r => r.ratio || KEY.test(r.k) || KEY.test(r.label));
      if (k.length >= 3) rows = k;
    }
    return rows;
  }
  function renderFin() {
    const body = $("#svFinBody");
    if (!body || !cur) return;
    const d = finState.data, c = cur, tab = finState.tab;
    $("#svFreq").style.display = d && d.annual ? "" : "none";
    if (!d) {
      body.innerHTML = W() ? `<span class="warn">財報讀取失敗：${esc(finState.err || "沒有資料")}</span>` :
        (c.mkt === "TW" ? "這檔還沒有官方財報資料（全市場財報每天晚上更新）；設定中繼站後可直接查詢多季財報。" : "美股財報需要設定即時中繼站（見下方設定）。");
      $("#svFinSrc").textContent = "";
      return;
    }
    $("#svFinSrc").textContent = "來源：" + (d.src || "") + (d.note ? "（" + d.note + "）" : "");
    if (tab === "rev") {
      const rv = d.rev || [];
      if (!rv.length) { body.textContent = "沒有月營收資料（需要 FinMind）。"; return; }
      const by = Object.fromEntries(rv.map(r => [r.ym, r.v]));
      const ymAdd = (ym, k) => { let [y, m] = ym.split("-").map(Number); m += k; while (m <= 0) { m += 12; y--; } while (m > 12) { m -= 12; y++; } return `${y}-${String(m).padStart(2, "0")}`; };
      const list = rv.slice(-13).reverse();
      body.innerHTML = `<div class="fin-t"><table><thead><tr><th>月份</th><th>營收（億元）</th><th>月增</th><th>年增</th></tr></thead><tbody>${list.map(r => {
        const p = by[ymAdd(r.ym, -1)], ly = by[ymAdd(r.ym, -12)];
        const mom = p ? (r.v / p - 1) * 100 : null, yoy = ly ? (r.v / ly - 1) * 100 : null;
        return `<tr><td>${r.ym}</td><td class="num">${fmt(r.v / 1e8, 2)}</td><td class="num ${cls(mom)}">${mom == null ? "—" : sign(mom) + fmt(mom, 1) + "%"}</td><td class="num ${cls(yoy)}">${yoy == null ? "—" : sign(yoy) + fmt(yoy, 1) + "%"}</td></tr>`;
      }).join("")}</tbody></table></div>`;
      return;
    }
    const sec = (finState.freq === "a" && d.annual ? d.annual : d)[tab];
    if (!sec || !sec.rows || !sec.rows.length) {
      body.innerHTML = tab === "cf" && d.local ? "官方 OpenAPI 沒有提供現金流量表；設定中繼站（FinMind）後可查看。" : "沒有資料。";
      return;
    }
    const isTW = c.mkt === "TW", scale = isTW ? 1e8 : 1e6, unit = isTW ? "億元" : `百萬 ${d.cur || "USD"}`;
    const rows = finRows(sec, tab);
    const cell = (r, v) => {
      if (v == null) return "—";
      if (r.ratio) return fmt(v, 1) + "%";
      if (/EPS|每股/.test(r.k + r.label)) return fmt(v, 2);
      if (/Shares|股數/.test(r.k + r.label)) return fmt(v / 1e6, 1) + "M";
      return fmt(v / scale, isTW ? 2 : 0);
    };
    body.innerHTML = `<div class="note" style="margin-bottom:6px">單位：${unit}（每股盈餘為元／美元；比率為 %）${tab === "cf" && isTW && !d.local ? "；台股現金流量表為年初至該季累計" : ""}${d.local && tab === "is" ? "；年初至該季累計" : ""}</div>
      <div class="fin-t"><table><thead><tr><th>科目</th>${sec.periods.map(p => `<th>${periodLabel(p, c.mkt)}</th>`).join("")}</tr></thead><tbody>
      ${rows.map(r => `<tr class="${r.ratio ? "ratio" : KEY.test(r.k) || KEY.test(r.label) ? "key" : ""}"><td>${esc(r.label)}</td>${r.v.map(v => `<td class="num">${cell(r, v)}</td>`).join("")}</tr>`).join("")}
      </tbody></table></div>`;
  }

  /* ---------------- 中繼站設定 ---------------- */
  function setupHtml() {
    const w = W();
    return `<div class="card pad note" id="svSetup">
      <h3>即時資料中繼站 <small>${w ? '<span class="live-dot"></span>已設定' : '<span class="live-dot off"></span>未設定'}</small></h3>
      <div>即時報價、走勢圖、美股財報與台股多季財報，需要一個免費的 Cloudflare Worker 中繼站。網址設定一次會記在這台裝置；要讓所有裝置都能用，請把網址寫進 repo 的 <code>config.json</code>。</div>
      <div class="mk-bar" style="margin-top:8px">
        <input id="wUrl" placeholder="https://xxxx.workers.dev" value="${esc(w)}" style="flex:1;min-width:220px">
        <button id="wSave">儲存並測試</button>${w ? '<button id="wClear">清除本機設定</button>' : ""}
      </div><div id="wMsg"></div></div>`;
  }
  function bindSetup() {
    const s = $("#wSave"); if (!s) return;
    s.onclick = async () => {
      const v = $("#wUrl").value.trim().replace(/\/+$/, "");
      if (v && !/^https:\/\//.test(v)) { $("#wMsg").innerHTML = '<span class="warn">網址要以 https:// 開頭</span>'; return; }
      try { localStorage.setItem("workerUrl", v); } catch (e) {}
      if (!v) { $("#wMsg").textContent = "已清除。"; return; }
      try {
        const j = await api("/ping");
        $("#wMsg").innerHTML = `✅ 連線成功${j.finmind ? "（已設定 FinMind token）" : "（未設定 FinMind token，台股財報次數較少）"}`;
        toast("中繼站已設定");
        if (cur) { refreshQuote(true); loadChart(); loadFin(); }
      } catch (e) { $("#wMsg").innerHTML = `<span class="warn">連線失敗：${esc(e.message)}</span>`; }
    };
    const c = $("#wClear"); if (c) c.onclick = () => { try { localStorage.removeItem("workerUrl"); } catch (e) {} toast("已清除本機設定"); if (cur) renderStock(); else renderMarket(); };
  }

  /* ---------------- 全市場 ---------------- */
  async function renderMarket() {
    const box = $("#kBody");
    box.innerHTML = `<div class="card pad note">載入全市場資料…</div>`;
    await loadMkt();
    if (!MKT.rows.length) { box.innerHTML = `<div class="card pad note">還沒有全市場資料。請到 GitHub Actions 手動執行一次「每日抓股價」。</div>${setupHtml()}`; bindSetup(); return; }
    const segs = [["ALL", "全部"], ["TWSE", "上市"], ["TPEx", "上櫃"], ["ETF", "ETF"]];
    const sorts = [["pct", "漲跌幅"], ["val", "成交值"], ["pe", "本益比"], ["dy", "殖利率"], ["code", "代號"]];
    box.innerHTML = `
      <div class="mk-bar">
        <input id="mkQ" placeholder="篩選代號或名稱" value="${esc(mk.q)}">
        <div class="seg" id="mkSeg">${segs.map(([k, l]) => `<button data-s="${k}" class="${mk.seg === k ? "on" : ""}">${l}</button>`).join("")}</div>
        <select id="mkSort">${sorts.map(([k, l]) => `<option value="${k}" ${mk.sort === k ? "selected" : ""}>依${l}</option>`).join("")}</select>
        <button id="mkDir">${mk.dir < 0 ? "高→低" : "低→高"}</button>
        <label class="note"><input type="checkbox" id="mkLive" ${mk.live ? "checked" : ""} ${W() ? "" : "disabled"}> 本頁即時更新</label>
      </div>
      <div class="note" style="margin-bottom:8px">盤後資料：上市 ${esc((MKT.dates || {}).TWSE || "—")}、上櫃 ${esc((MKT.dates || {}).TPEx || "—")}（更新 ${esc(MKT.updated || "")}）。點一列看即時股價與財報。</div>
      <div class="card"><table><thead><tr><th>股票</th><th>收盤</th><th>漲跌幅</th><th class="hide-sm">成交值(億)</th><th class="hide-sm">本益比</th><th class="hide-sm">殖利率</th></tr></thead><tbody id="mkRows"></tbody></table>
      <div class="pager" id="mkPager"></div></div>
      ${W() ? "" : setupHtml()}`;
    let t = null;
    $("#mkQ").oninput = () => { clearTimeout(t); t = setTimeout(() => { mk.q = $("#mkQ").value.trim(); mk.page = 0; paintMarket(); }, 150); };
    document.querySelectorAll("#mkSeg button").forEach(b => b.onclick = () => { mk.seg = b.dataset.s; mk.page = 0; document.querySelectorAll("#mkSeg button").forEach(x => x.classList.toggle("on", x === b)); paintMarket(); });
    $("#mkSort").onchange = () => { mk.sort = $("#mkSort").value; mk.dir = mk.sort === "code" || mk.sort === "pe" ? 1 : -1; $("#mkDir").textContent = mk.dir < 0 ? "高→低" : "低→高"; mk.page = 0; paintMarket(); };
    $("#mkDir").onclick = () => { mk.dir = -mk.dir; $("#mkDir").textContent = mk.dir < 0 ? "高→低" : "低→高"; paintMarket(); };
    $("#mkLive").onchange = () => { mk.live = $("#mkLive").checked; if (mk.live) pollMarket(true); };
    bindSetup();
    paintMarket();
  }
  function mkList() {
    const ql = mk.q.toLowerCase();
    let list = Object.values(MKTMAP).filter(r => r.c != null);
    if (mk.seg === "ETF") list = list.filter(r => r.code.startsWith("00"));
    else if (mk.seg !== "ALL") list = list.filter(r => r.ex === mk.seg && !r.code.startsWith("00"));
    if (ql) list = list.filter(r => r.code.toLowerCase().startsWith(ql) || (r.name || "").toLowerCase().includes(ql));
    const k = mk.sort;
    list.sort((a, b) => {
      if (k === "code") return mk.dir * a.code.localeCompare(b.code);
      const x = k === "pe" ? (a.pe || null) : a[k], y = k === "pe" ? (b.pe || null) : b[k];
      if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1;
      return mk.dir * (x - y);
    });
    return list;
  }
  function paintMarket() {
    const list = mkList(), per = 50, pages = Math.max(1, Math.ceil(list.length / per));
    mk.page = Math.min(mk.page, pages - 1);
    const page = list.slice(mk.page * per, mk.page * per + per);
    mk.pageCodes = page.map(r => r.code);
    $("#mkRows").innerHTML = page.map(r => {
      const q = mk.live ? QT[r.code] : null;
      const px = q && q.price != null ? q.price : r.c, pct = q && q.pct != null ? q.pct : r.pct;
      const prev = q && q.prev != null ? q.prev : r.chg != null ? r.c - r.chg : null;
      const lim = window.TWLIM ? TWLIM.badge(TWLIM.state(px, prev, r.code, q && q.up, q && q.dn)) : "";
      return `<tr data-c="${esc(r.code)}"><td><span class="code">${esc(r.code)}</span>${esc(r.name)}${window.ALERT ? ALERT.badge(r.code) : ""}${DB && DB.stocks[r.code] ? '<span class="tag">自選</span>' : ""}</td>
        <td class="num">${q ? '<span class="live-dot"></span>' : ""}${fmt(px, 2)}${lim}</td><td class="num ${cls(pct)}">${pct == null ? "—" : sign(pct) + fmt(pct, 2) + "%"}</td>
        <td class="num hide-sm">${r.val == null ? "—" : fmt(r.val / 1e8, 2)}</td><td class="num hide-sm">${r.pe ? fmt(r.pe, 1) : "—"}</td><td class="num hide-sm">${r.dy ? fmt(r.dy, 2) + "%" : "—"}</td></tr>`;
    }).join("") || `<tr><td colspan="6" class="flat" style="text-align:center">沒有符合的股票</td></tr>`;
    document.querySelectorAll("#mkRows tr[data-c]").forEach(tr => tr.onclick = () => openStock(tr.dataset.c));
    $("#mkPager").innerHTML = `<button id="mkPrev" ${mk.page ? "" : "disabled"}>上一頁</button><span class="note">${mk.page + 1} / ${pages}（共 ${list.length} 檔）</span><button id="mkNext" ${mk.page < pages - 1 ? "" : "disabled"}>下一頁</button>`;
    $("#mkPrev").onclick = () => { mk.page--; paintMarket(); if (mk.live) pollMarket(true); };
    $("#mkNext").onclick = () => { mk.page++; paintMarket(); if (mk.live) pollMarket(true); };
  }
  async function pollMarket(force) {
    if (!mk.live || !W() || view !== "market" || !mk.pageCodes || !mk.pageCodes.length) return;
    if (!force && (!isOpen("TW") || Date.now() - last.mk < 5000)) return;
    last.mk = Date.now();
    await fetchTW(mk.pageCodes.map(c => (MKTMAP[c].ex === "TPEx" ? "otc_" : "tse_") + c.toLowerCase()));
    paintMarket();
  }

  /* ---------------- 主迴圈 ---------------- */
  async function tick() {
    if (document.hidden || Date.now() < errUntil.v) return;
    try {
      if (view === "prices") await pollTable(false);
      else if (view === "stock" && cur && W()) {
        const open = isOpen(cur.live), now = Date.now();
        if (now - last.sv > (open ? 4500 : 120e3)) await refreshQuote(false);
        if (open && svRange === "1d" && now - last.svChart > 60e3) await loadChart();
      } else if (view === "market") await pollMarket(false);
    } catch (e) {
      errUntil.v = Date.now() + 30e3;
    }
  }

  function onView(v) {
    if (v === "market") renderMarket();
    if (v === "stock" && !cur) $("#sBody").innerHTML = `<div class="card pad note">在上方搜尋框輸入代號或名稱，就能看任何台股、美股的即時股價、走勢圖與財報。</div>${setupHtml()}`, bindSetup();
    if (v === "prices") pollTable(true).catch(() => {});
  }

  async function init(hash) {
    await loadCfg();
    bindSearch();
    const ts = $("#toStock"); if (ts) ts.onclick = () => selected && openStock(selected);
    if (hash && hash.startsWith("s-")) openStock(decodeURIComponent(hash.slice(2)));
    pollTable(true).catch(() => {});
    setInterval(tick, 1000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) tick(); });
    addEventListener("resize", () => { if (view === "stock") drawSv(); });
    const up = $("#updated");
    if (up && !W()) up.insertAdjacentHTML("beforeend", ' · <a href="#" id="setupLink">開啟即時報價</a>');
    const sl = $("#setupLink"); if (sl) sl.onclick = e => { e.preventDefault(); switchView("stock"); const s = $("#svSetup"); if (s) s.scrollIntoView({ behavior: "smooth" }); };
  }

  window.LIVE = { init, onView, applyTable, openStock, isOpen, worker: W, api, loadSym };
})();
