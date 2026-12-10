/* =====================================================================
 * 股票期貨（股期）：在個股明細裡按「股期」展開，看這檔股票的股期報價
 *   標的對照：data/stockfut.json（期交所股票期貨標的清單）
 *   報價：中繼站 /fut（Yahoo 奇摩股市，代號 W＋期交所代碼＋&/@，例如 WCDF& 台積電期近一）
 * 依賴：LIVE.worker / LIVE.api（live.js）
 * ===================================================================== */
(() => {
  let MAP = null, MAPP = null;
  const panes = new Map();       // el -> {code, spot, timer}
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nf = (v, dp = 2) => (v == null || !Number.isFinite(+v) ? "—" : (+v).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp }));
  const sg = v => (v > 0 ? "+" : "");
  const cl = v => (v > 0 ? "up" : v < 0 ? "down" : "flat");
  const isOpen = () => { try { return localStorage.getItem("sfOpen") === "1"; } catch (e) { return false; } };
  const setOpen = v => { try { localStorage.setItem("sfOpen", v ? "1" : "0"); } catch (e) {} };

  function loadMap() {
    if (!MAPP) MAPP = fetch("data/stockfut.json?t=" + Math.floor(Date.now() / 864e5), { cache: "no-store" })
      .then(r => (r.ok ? r.json() : null)).then(j => (MAP = (j && j.map) || {})).catch(() => (MAP = {}));
    return MAPP;
  }
  // 哪些代號要查：標準型近一、近二；小型近一
  function symsFor(list) {
    const out = [];
    list.forEach(it => {
      out.push({ y: "W" + it.s + "&", label: (it.mini ? "小型" : "") + "近一", mini: it.mini, night: it.night });
      if (!it.mini) out.push({ y: "W" + it.s + "@", label: "近二", mini: false, night: it.night });
    });
    return out;
  }

  async function paint(el) {
    const p = panes.get(el); if (!p) return;
    await loadMap();
    const list = MAP[p.code];
    if (!list) { el.innerHTML = ""; return; }      // 沒有股期的股票不顯示按鈕
    const open = isOpen();
    const head = `<div class="sf-head"><button class="sf-btn ${open ? "on" : ""}" data-sf>股期 ${open ? "▴" : "▾"}</button>
      ${open ? `<span class="note">期交所代碼 ${list.map(x => esc(x.s)).join("、")}${list.some(x => x.night) ? "；有夜盤" : ""}</span>` : ""}</div>`;
    if (!open) { el.innerHTML = head; bind(el); return; }
    if (!window.LIVE || !LIVE.worker()) { el.innerHTML = head + `<div class="note">股期報價需要即時中繼站。</div>`; bind(el); return; }
    const syms = symsFor(list);
    let body = p.err ? `<div class="note warn">讀取失敗：${esc(p.err)}</div>` : !p.q ? `<div class="note">讀取中…</div>` : "";
    if (p.q) {
      const q = Object.fromEntries(p.q.map(x => [x.s, x]));
      const spot = p.spot ? p.spot() : null;
      const rows = syms.map(s => {
        const x = q[s.y];
        if (!x || x.price == null) return `<tr><td>${s.label}</td><td colspan="7" class="note">沒有報價</td></tr>`;
        const basis = spot && x.price != null ? x.price - spot : null;
        const t = x.t ? new Date(x.t).toLocaleString("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Taipei" }) : "—";
        return `<tr><td><b>${s.label}</b> <span class="fut-sub">${esc((x.name || "").replace(/近[一二]$/, ""))}</span></td>
          <td class="num"><b>${nf(x.price)}</b></td>
          <td class="num ${cl(x.chg)}">${x.chg == null ? "—" : sg(x.chg) + nf(x.chg)}</td>
          <td class="num ${cl(x.chg)}">${x.pct == null ? "—" : sg(x.pct) + nf(x.pct) + "%"}</td>
          <td class="num">${nf(x.vol, 0)}</td>
          <td class="num ${cl(basis)}">${basis == null ? "—" : `${sg(basis)}${nf(basis)}<span class="fut-sub">（${sg(basis)}${nf(basis / spot * 100)}%）</span>`}</td>
          <td class="num hide-sm">${nf(x.high)} / ${nf(x.low)}</td>
          <td class="num hide-sm">${t}</td></tr>`;
      }).join("");
      body = `<div style="overflow-x:auto"><table class="mt fut-tbl"><thead><tr><th>契約</th><th>成交</th><th>漲跌</th><th>漲跌幅</th><th>量（口）</th>
        <th>對現股價差${spot ? `<span class="fut-sub">（現股 ${nf(spot)}）</span>` : ""}</th><th class="hide-sm">高 / 低</th><th class="hide-sm">時間</th></tr></thead><tbody>${rows}</tbody></table></div>
        <div class="note" style="margin-top:4px">正價差＝期貨高於現股。標準型 1 口＝2,000 股（ETF 依契約規格），小型 1 口＝100 股。每 10 秒更新；僅供參考，不構成投資建議。</div>`;
    }
    el.innerHTML = head + body;
    bind(el);
  }
  function bind(el) {
    const b = el.querySelector("[data-sf]");
    if (b) b.onclick = () => { setOpen(!isOpen()); panes.forEach((p, e) => { start(e); }); };
  }
  async function pull(el) {
    const p = panes.get(el); if (!p || !isOpen() || !el.isConnected) return;
    await loadMap();
    const list = MAP[p.code]; if (!list || !window.LIVE || !LIVE.worker()) return paint(el);
    try {
      const j = await LIVE.api(`/fut?s=${encodeURIComponent(symsFor(list).map(s => s.y).join(","))}`);
      p.q = j.q || []; p.err = "";
    } catch (e) { p.err = /unknown path/.test(e.message) ? "中繼站程式需要更新" : e.message; }
    paint(el);
  }
  function start(el) {
    const p = panes.get(el); if (!p) return;
    clearInterval(p.timer); p.timer = null;
    paint(el);
    if (!isOpen()) return;
    pull(el);
    p.timer = setInterval(() => {
      if (!el.isConnected) { clearInterval(p.timer); panes.delete(el); return; }
      if (!document.hidden) pull(el);
    }, 10000);
  }

  window.SFUT = {
    // el：放面板的容器；code：股票代號；spot：回傳現股價格的函式
    mount(el, code, spot) {
      if (!el) return;
      const old = panes.get(el);
      if (old && old.code === code) { old.spot = spot; return paint(el); }
      if (old) clearInterval(old.timer);
      panes.set(el, { code, spot, q: null, err: "", timer: null });
      start(el);
    },
  };
})();
