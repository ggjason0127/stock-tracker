/* =====================================================================
 * 期貨報價分頁
 *   台灣期貨：期交所行情資訊網（經中繼站 /fut），日盤／夜盤自動切換
 *   國際期貨：Yahoo（經中繼站 /us/quote，ES=F 等代號）
 * 依賴：$、view（index.html）、LIVE.worker / LIVE.api（live.js）
 * ===================================================================== */
(() => {
  const TW = [
    { cid: "TXF", name: "臺指期", months: 2 },
    { cid: "MXF", name: "小型臺指", months: 1 },
    { cid: "TMF", name: "微型臺指", months: 1 },
    { cid: "EXF", name: "電子期", months: 1 },
    { cid: "FXF", name: "金融期", months: 1 },
  ];
  const INTL = [
    ["ES=F", "小 S&P 500", "美股指數"], ["NQ=F", "小那斯達克 100", "美股指數"], ["YM=F", "小道瓊", "美股指數"], ["RTY=F", "小羅素 2000", "美股指數"],
    ["NIY=F", "日經 225（日圓）", "亞洲指數"],
    ["CL=F", "WTI 原油", "商品"], ["GC=F", "黃金", "商品"], ["SI=F", "白銀", "商品"], ["HG=F", "銅", "商品"],
    ["ZN=F", "10 年美債", "利率"], ["DX-Y.NYB", "美元指數", "匯率"], ["BTC=F", "比特幣（CME）", "加密"],
  ];
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nf = (v, dp = 2) => (v == null || !Number.isFinite(+v) ? "—" : (+v).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp }));
  const sg = v => (v > 0 ? "+" : "");
  const cl = v => (v > 0 ? "up" : v < 0 ? "down" : "flat");
  let st = { tw: null, intl: null, twErr: "", intlErr: "", sess: "auto", at: 0 }, timer = null, busy = false;

  // 「臺指期126」→ 2026/12 合約
  function monthLabel(x) {
    const m = String(x.name || "").match(/(\d{2})(\d)$/) || String(x.en || "").match(/(\d{2})(\d)$/);
    return m ? `${+m[1]}月（${2020 + +m[2]}）` : (x.en || x.id || "");
  }
  function hhmmss(t) { return t && t.length >= 4 ? t.slice(0, 2) + ":" + t.slice(2, 4) + (t.length >= 6 ? ":" + t.slice(4, 6) : "") : "—"; }

  async function pull() {
    if (busy || !window.LIVE || !LIVE.worker()) return;
    busy = true;
    const m = st.sess === "auto" ? "auto" : st.sess;
    await Promise.all([
      LIVE.api(`/fut?c=${TW.map(x => x.cid).join(",")}&m=${m}`).then(j => { st.tw = j; st.twErr = ""; })
        .catch(e => { st.twErr = /unknown path/.test(e.message) ? "OLD_WORKER" : e.message; }),
      LIVE.api(`/us/quote?s=${encodeURIComponent(INTL.map(x => x[0]).join(","))}`).then(j => { st.intl = j; st.intlErr = ""; })
        .catch(e => { st.intlErr = e.message; }),
    ]);
    st.at = Date.now(); busy = false;
    if (view === "fut") paint();
  }

  function twTable() {
    if (st.twErr === "OLD_WORKER") return `<div class="note warn">台灣期貨需要更新中繼站程式：把 repo 裡最新的 <code>worker/worker.js</code> 貼到 Cloudflare Worker 的編輯器，按 Deploy（步驟同 SETUP-LIVE.md）。國際期貨不受影響。</div>`;
    if (st.twErr) return `<div class="note warn">台灣期貨讀取失敗：${esc(st.twErr)}</div>`;
    if (!st.tw) return `<div class="note">讀取中…</div>`;
    const byCid = Object.fromEntries((st.tw.list || []).map(x => [x.cid, x]));
    let spot = null, rows = "";
    TW.forEach(t => {
      const r = byCid[t.cid] || { rows: [] };
      if (!spot) spot = r.rows.find(x => x.spot && x.price != null) || r.rows.find(x => x.spot) || null;
      const cons = r.rows.filter(x => !x.spot).slice(0, t.months);
      if (!cons.length) { rows += `<tr><td>${t.name}</td><td colspan="9" class="note">${esc(r.error || "沒有報價")}</td></tr>`; return; }
      cons.forEach((x, k) => {
        const basis = t.cid === "TXF" && spot && spot.price != null && x.price != null && st.tw.session === "day" ? x.price - spot.price : null;
        rows += `<tr><td>${k ? "" : `<b>${t.name}</b>`} <span class="fut-sub">${esc(monthLabel(x))}</span></td>
          <td class="num"><b>${nf(x.price, 0)}</b></td>
          <td class="num ${cl(x.chg)}">${x.chg == null ? "—" : sg(x.chg) + nf(x.chg, 0)}</td>
          <td class="num ${cl(x.chg)}">${x.pct == null ? "—" : sg(x.pct) + nf(x.pct, 2) + "%"}</td>
          <td class="num hide-sm">${nf(x.open, 0)}</td><td class="num hide-sm">${nf(x.high, 0)}</td><td class="num hide-sm">${nf(x.low, 0)}</td>
          <td class="num">${nf(x.vol, 0)}</td>
          <td class="num hide-sm">${basis == null ? "—" : `<span class="${cl(basis)}">${sg(basis)}${nf(basis, 0)}</span>`}</td>
          <td class="num hide-sm">${hhmmss(x.time)}</td></tr>`;
      });
    });
    const sp = !spot ? "" : spot.price != null ? `加權指數 ${nf(spot.price, 2)} <span class="${cl(spot.chg)}">${spot.chg == null ? "" : sg(spot.chg) + nf(spot.chg, 2)}</span>`
      : spot.ref != null ? `加權指數收盤 ${nf(spot.ref, 2)}` : "";
    return `<div class="note" style="margin-bottom:6px">${st.tw.session === "day" ? "日盤" : "夜盤"}　${sp}</div>
      <div style="overflow-x:auto"><table class="mt fut-tbl"><thead><tr><th>商品</th><th>成交</th><th>漲跌</th><th>漲跌幅</th>
      <th class="hide-sm">開</th><th class="hide-sm">高</th><th class="hide-sm">低</th><th>量（口）</th><th class="hide-sm">期現價差</th><th class="hide-sm">時間</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
  }

  function intlTable() {
    if (st.intlErr) return `<div class="note warn">國際期貨讀取失敗：${esc(st.intlErr)}</div>`;
    if (!st.intl) return `<div class="note">讀取中…</div>`;
    const q = Object.fromEntries((st.intl.q || []).map(x => [x.s, x]));
    let grp = "", rows = "";
    INTL.forEach(([s, name, g]) => {
      const x = q[s] || {};
      const dp = x.price != null && Math.abs(x.price) < 20 ? 3 : 2;
      const t = x.t ? new Date(x.t).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Taipei" }) : "—";
      rows += `${g !== grp ? `<tr><td colspan="7" class="fut-sub" style="padding-top:10px">${g}</td></tr>` : ""}
        <tr><td><b>${name}</b> <span class="fut-sub">${esc(s)}</span></td>
        <td class="num"><b>${nf(x.price, dp)}</b></td>
        <td class="num ${cl(x.chg)}">${x.chg == null ? "—" : sg(x.chg) + nf(x.chg, dp)}</td>
        <td class="num ${cl(x.pct)}">${x.pct == null ? "—" : sg(x.pct) + nf(x.pct, 2) + "%"}</td>
        <td class="num hide-sm">${nf(x.high, dp)}</td><td class="num hide-sm">${nf(x.low, dp)}</td>
        <td class="num hide-sm">${t}</td></tr>`;
      grp = g;
    });
    return `<div style="overflow-x:auto"><table class="mt fut-tbl"><thead><tr><th>商品</th><th>價格</th><th>漲跌</th><th>漲跌幅</th>
      <th class="hide-sm">高</th><th class="hide-sm">低</th><th class="hide-sm">時間（台北）</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  function paint() {
    const box = $("#fBody"); if (!box) return;
    if (!window.LIVE || !LIVE.worker()) {
      box.innerHTML = `<div class="card pad note">期貨報價需要即時中繼站。到「個股」分頁下方設定 Cloudflare Worker 網址後即可使用。</div>`;
      return;
    }
    const seg = ["auto", "0", "1"].map(v => `<button data-fs="${v}" class="${st.sess === v ? "on" : ""}">${{ auto: "自動", "0": "日盤", "1": "夜盤" }[v]}</button>`).join("");
    const at = st.at ? new Date(st.at).toLocaleTimeString("zh-TW", { hour12: false }) : "—";
    box.innerHTML = `<div class="card pad"><div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
        <h3 style="margin:0">台灣期貨 <small class="note">期交所</small></h3><div class="seg">${seg}</div></div>
        <div style="margin-top:10px">${twTable()}</div></div>
      <div class="card pad"><h3 style="margin:0 0 6px">國際期貨與指標 <small class="note">Yahoo，可能延遲 10～15 分鐘</small></h3>${intlTable()}</div>
      <div class="note">每 5 秒更新（上次 ${at}）。期現價差＝臺指期近月－加權指數，只在日盤顯示；夜盤時現貨已收盤。台股紅漲綠跌。報價僅供參考，不構成投資建議。</div>`;
    box.querySelectorAll("[data-fs]").forEach(b => b.onclick = () => { st.sess = b.dataset.fs; st.tw = null; paint(); pull(); });
  }

  function onView(v) {
    clearInterval(timer); timer = null;
    if (v !== "fut") return;
    paint(); pull();
    let n = 0;
    timer = setInterval(() => {
      // 中繼站網址（config.json）可能比使用者點分頁晚載入：載到後立刻重畫
      if (!st.at && window.LIVE && LIVE.worker()) { paint(); pull(); return; }
      if (++n % 5 === 0 && !document.hidden) pull();
    }, 1000);
  }
  window.FUT = { onView };
})();
