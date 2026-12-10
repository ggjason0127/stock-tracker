/* =====================================================================
 * 券商分點進出（資料：data/branch/<id>.json，每天由 fetch_branch.py 更新）
 * ===================================================================== */
(() => {
  let CFG = null, DATA = {}, MK = null;
  const st = { id: null, mode: "day", date: null, n: 5, unit: "lots", pick: null };
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const T = () => Math.floor(Date.now() / 6e5);

  async function loadCfg() {
    if (CFG) return CFG;
    try { CFG = await (await fetch("branches.json?t=" + T(), { cache: "no-store" })).json(); } catch (e) { CFG = []; }
    return CFG;
  }
  async function loadBranch(id) {
    if (DATA[id]) return DATA[id];
    try {
      const r = await fetch(`data/branch/${encodeURIComponent(id)}.json?t=${T()}`, { cache: "no-store" });
      DATA[id] = r.ok ? await r.json() : null;
    } catch (e) { DATA[id] = null; }
    return DATA[id];
  }
  async function loadMk() {
    if (MK) return MK;
    MK = {};
    try {
      const j = await (await fetch("data/market_tw.json?t=" + T(), { cache: "no-store" })).json();
      (j.rows || []).forEach(r => { MK[r[0]] = { c: r[3], pct: r[5] }; });
    } catch (e) {}
    return MK;
  }

  // 均價（元／股）＝ 金額（仟元）÷ 張數
  const avg = (amt, lots) => (amt && lots ? amt / lots : null);

  function aggregate(d, dates) {
    const m = {};
    dates.forEach(dt => {
      const day = d.days[dt];
      [...day.buy, ...day.sell].forEach(r => {
        const k = r.code || r.name;
        const a = m[k] || (m[k] = { code: r.code, name: r.name, buyAmt: 0, sellAmt: 0, net: 0, buyLots: 0, sellLots: 0, netLots: 0, days: 0 });
        a.buyAmt += r.buyAmt || 0; a.sellAmt += r.sellAmt || 0; a.net += r.net || 0;
        a.buyLots += r.buyLots || 0; a.sellLots += r.sellLots || 0; a.netLots += r.netLots || 0;
        a.days++;
      });
    });
    return Object.values(m);
  }

  function table(rows, side) {
    const lots = st.unit === "lots";
    const key = lots ? "netLots" : "net";
    rows = rows.filter(r => side === "buy" ? (r[key] || 0) > 0 : (r[key] || 0) < 0)
      .sort((a, b) => side === "buy" ? (b[key] || 0) - (a[key] || 0) : (a[key] || 0) - (b[key] || 0)).slice(0, 50);
    const f = v => v == null ? "—" : lots ? fmt(v, 0) : fmt(v / 10, 0);   // 仟元 → 萬元
    const body = rows.map(r => {
      const p = side === "buy" ? avg(r.buyAmt, r.buyLots) : avg(r.sellAmt, r.sellLots);
      const m = MK[r.code] || {};
      return `<tr data-k="${esc(r.code || r.name)}">
        <td><span class="code">${esc(r.code || "")}</span>${esc(r.name || "")}${st.mode === "sum" ? ` <span class="tag">${r.days} 天</span>` : ""}</td>
        <td class="num hide-sm">${f(lots ? r.buyLots : r.buyAmt)}</td><td class="num hide-sm">${f(lots ? r.sellLots : r.sellAmt)}</td>
        <td class="num ${cls(r[key])}">${sign(r[key])}${f(r[key])}</td>
        <td class="num">${p == null ? "—" : fmt(p, 2)}</td>
        <td class="num hide-sm">${m.c == null ? "—" : fmt(m.c, 2)}</td></tr>`;
    }).join("") || `<tr><td colspan="6" class="flat" style="text-align:center">無資料</td></tr>`;
    return `<div class="card"><table><thead><tr><th>${side === "buy" ? "買超" : "賣超"}股票</th>
      <th class="hide-sm">買進</th><th class="hide-sm">賣出</th><th>${side === "buy" ? "買超" : "賣超"}</th><th>${side === "buy" ? "買進均價" : "賣出均價"}</th><th class="hide-sm">最新收盤</th></tr></thead>
      <tbody>${body}</tbody></table></div>`;
  }

  function history(d, k) {
    const dates = Object.keys(d.days).sort().reverse();
    const rows = [];
    let cum = 0;
    const seq = dates.map(dt => {
      const day = d.days[dt];
      const r = [...day.buy, ...day.sell].find(x => (x.code || x.name) === k);
      return [dt, r];
    });
    seq.slice().reverse().forEach(([dt, r]) => { cum += r ? (r.netLots || 0) : 0; if (r) rows.push([dt, r, cum]); });
    rows.reverse();
    const first = rows[0] && rows[0][1];
    const name = first ? `${first.code || ""} ${first.name || ""}` : k;
    const code = first && first.code;
    return `<div class="card pad" id="bHist">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
        <h3 style="margin:0">${esc(name)}：${esc(d.name)} 進出紀錄</h3>
        <div>${code ? `<button id="bOpen">看個股（即時＋財報）</button>` : ""} <button id="bClose">關閉</button></div>
      </div>
      <div class="note" style="margin:6px 0">只列出有上榜的日子（分點排行通常只公布前 50 名）；累計為資料期間內的上榜買賣超合計。</div>
      <div class="card" style="overflow-x:auto"><table style="white-space:nowrap"><thead><tr><th>日期</th><th>買進(張)</th><th>賣出(張)</th><th>買賣超(張)</th><th>均價</th><th>累計(張)</th></tr></thead><tbody>
      ${rows.map(([dt, r, c]) => `<tr><td>${dt}</td><td class="num">${fmt(r.buyLots, 0)}</td><td class="num">${fmt(r.sellLots, 0)}</td>
        <td class="num ${cls(r.netLots)}">${sign(r.netLots)}${fmt(r.netLots, 0)}</td>
        <td class="num">${(() => { const p = (r.netLots || 0) >= 0 ? avg(r.buyAmt, r.buyLots) : avg(r.sellAmt, r.sellLots); return p == null ? "—" : fmt(p, 2); })()}</td>
        <td class="num ${cls(c)}">${sign(c)}${fmt(c, 0)}</td></tr>`).join("")}
      </tbody></table></div></div>`;
  }

  async function render() {
    const box = $("#brBody");
    box.innerHTML = `<div class="card pad note">載入分點資料…</div>`;
    await Promise.all([loadCfg(), loadMk()]);
    if (!CFG.length) { box.innerHTML = `<div class="card pad note">還沒有設定要追蹤的分點（branches.json）。</div>`; return; }
    if (!st.id) st.id = CFG[0].id;
    const d = await loadBranch(st.id);
    const cfg = CFG.find(c => c.id === st.id) || CFG[0];
    const head = `<div class="mk-bar">
        <select id="bSel">${CFG.map(c => `<option value="${esc(c.id)}" ${c.id === st.id ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select>
        <div class="seg" id="bMode"><button data-m="day" class="${st.mode === "day" ? "on" : ""}">單日</button><button data-m="sum" class="${st.mode === "sum" ? "on" : ""}">累計</button></div>
        <span id="bWhen"></span>
        <div class="seg" id="bUnit"><button data-u="lots" class="${st.unit === "lots" ? "on" : ""}">張數</button><button data-u="amt" class="${st.unit === "amt" ? "on" : ""}">金額(萬)</button></div>
      </div>`;
    if (!d || !d.days || !Object.keys(d.days).length) {
      box.innerHTML = head + `<div class="card pad note">${esc(cfg.name)} 還沒有資料。分點資料每天收盤後約 18:00 公布，網站在 20:07 與隔天 06:17 自動抓取；也可以到 GitHub Actions 手動執行。</div>`;
      bind(); return;
    }
    const dates = Object.keys(d.days).sort().reverse();
    if (!st.date || !d.days[st.date]) st.date = dates[0];
    let rows, label;
    if (st.mode === "day") {
      const day = d.days[st.date];
      rows = [...day.buy, ...day.sell].map(r => ({ ...r, days: 1 }));
      label = st.date;
    } else {
      const use = dates.slice(0, st.n);
      rows = aggregate(d, use);
      label = `${use[use.length - 1]} ～ ${use[0]}（${use.length} 個交易日）`;
    }
    box.innerHTML = head + `
      <div class="note" style="margin-bottom:8px">${esc(d.name)}｜${esc(label)}｜來源 MoneyDJ 分點明細，更新 ${esc(d.updated || "")}｜均價＝金額÷張數（估算）｜點一列看這檔在此分點的歷次進出</div>
      <div id="bHistBox"></div>
      <div class="grid2" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:12px">${table(rows, "buy")}${table(rows, "sell")}</div>`;
    $("#bWhen").innerHTML = st.mode === "day"
      ? `<select id="bDate">${dates.map(x => `<option ${x === st.date ? "selected" : ""}>${x}</option>`).join("")}</select>`
      : `<select id="bN">${[5, 10, 20, 60, 120].map(n => `<option value="${n}" ${n === st.n ? "selected" : ""}>近 ${n} 日</option>`).join("")}</select>`;
    if (st.pick) $("#bHistBox").innerHTML = history(d, st.pick);
    bind(d);
  }

  function bind(d) {
    const s = $("#bSel"); if (s) s.onchange = () => { st.id = s.value; st.date = null; st.pick = null; render(); };
    document.querySelectorAll("#bMode button").forEach(b => b.onclick = () => { st.mode = b.dataset.m; render(); });
    document.querySelectorAll("#bUnit button").forEach(b => b.onclick = () => { st.unit = b.dataset.u; render(); });
    const dt = $("#bDate"); if (dt) dt.onchange = () => { st.date = dt.value; render(); };
    const n = $("#bN"); if (n) n.onchange = () => { st.n = +n.value; render(); };
    document.querySelectorAll("#brBody tr[data-k]").forEach(tr => tr.onclick = () => {
      st.pick = tr.dataset.k;
      $("#bHistBox").innerHTML = history(d, st.pick);
      bindHist(d);
      $("#bHistBox").scrollIntoView({ behavior: "smooth", block: "start" });
    });
    bindHist(d);
  }
  function bindHist(d) {
    const c = $("#bClose"); if (c) c.onclick = () => { st.pick = null; $("#bHistBox").innerHTML = ""; };
    const o = $("#bOpen"); if (o) o.onclick = () => {
      const day = Object.values(d.days).map(x => [...x.buy, ...x.sell]).flat().find(r => (r.code || r.name) === st.pick);
      if (day && day.code && window.LIVE) LIVE.openStock(day.code);
    };
  }

  window.BRANCH = { render };
})();
