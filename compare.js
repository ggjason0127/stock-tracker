/* =====================================================================
 * 走勢比較：在自選股的走勢圖加入其他股票，以「區間報酬 %」疊在一起比較
 * 依賴 index.html 全域：$, DB, selected, range, fmt, sign, renderDetail
 *       live.js：LIVE.worker / LIVE.api / LIVE.loadSym（不在自選股的代號用中繼站抓）
 * ===================================================================== */
(() => {
  const COLORS = ["#2f6fb5", "#e0782a", "#7a5af8", "#16a3a3", "#c2417a"];
  const MAX = 4;
  const ext = {};            // 不在自選股的股票：code -> {name, bars:[{d,c}]} | {err} | {loading:true}
  let list = [];
  try { list = JSON.parse(localStorage.getItem("cmpList") || "[]"); } catch (e) {}
  if (!Array.isArray(list)) list = [];
  const save = () => { try { localStorage.setItem("cmpList", JSON.stringify(list)); } catch (e) {} };
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const f2 = v => (v == null || !Number.isFinite(v) ? "—" : (v >= 0 ? "+" : "") + v.toFixed(2) + "%");

  /* ---------- 資料 ---------- */
  function nameOf(code) {
    if (DB.stocks[code]) return DB.stocks[code].name || code;
    return (ext[code] && ext[code].name) || code;
  }
  function seriesOf(code) {
    const s = DB.stocks[code];
    if (s && s.history && s.history.length) return s.history.map(b => ({ d: b.d, c: b.c }));
    const e = ext[code];
    return e && e.bars ? e.bars : null;
  }
  async function fetchExt(code) {
    if (DB.stocks[code] || (ext[code] && (ext[code].bars || ext[code].loading))) return;
    if (!window.LIVE || !LIVE.worker()) { ext[code] = { err: "不在自選股，需要設定即時中繼站才能抓" }; return; }
    ext[code] = { loading: true };
    try {
      const S = await LIVE.loadSym();
      let sym = code, name = code;
      const tw = S.tw.get(code), us = S.us.get(code.toUpperCase());
      if (tw) { sym = code + (/OTC|TPEX/i.test(tw.ex || "") ? ".TWO" : ".TW"); name = tw.name; }
      else if (us) { sym = us.code; name = us.name; }
      else if (/^\d{4,6}[A-Z]?$/.test(code)) sym = code + ".TW";
      let j = await LIVE.api(`/chart?s=${encodeURIComponent(sym)}&r=2y&i=1d`);
      if ((!j.c || !j.c.length) && sym.endsWith(".TW") && !tw) j = await LIVE.api(`/chart?s=${encodeURIComponent(code + ".TWO")}&r=2y&i=1d`);
      const off = (j.meta && j.meta.gmt ? j.meta.gmt : 0) * 1000;
      const bars = (j.t || []).map((t, k) => ({ d: new Date(t + off).toISOString().slice(0, 10), c: j.c[k] })).filter(b => b.c != null);
      if (!bars.length) throw new Error("沒有資料");
      ext[code] = { name: name || (j.meta && j.meta.name) || code, bars };
    } catch (e) {
      ext[code] = { err: String(e.message || e) };
    }
  }

  /* ---------- 搜尋 ---------- */
  async function suggest(q) {
    q = q.trim(); if (!q) return [];
    const up = q.toUpperCase(), out = [], seen = new Set();
    const push = (code, name, tag) => { if (seen.has(code) || code === selected || list.includes(code)) return; seen.add(code); out.push({ code, name, tag }); };
    Object.entries(DB.stocks).forEach(([c, s]) => {
      if (s.hidden) return;
      if (c.toUpperCase().startsWith(up) || (s.name || "").includes(q)) push(c, s.name || c, "自選");
    });
    if (out.length < 8 && window.LIVE && LIVE.loadSym) {
      const S = await LIVE.loadSym();
      for (const m of [S.tw, S.us]) for (const [c, v] of m) {
        if (out.length >= 8) break;
        if (c.toUpperCase().startsWith(up) || (v.name || "").includes(q)) push(c, v.name || c, m === S.tw ? "台股" : "美股");
      }
    }
    return out.slice(0, 8);
  }

  /* ---------- 介面 ---------- */
  function bar() {
    let el = $("#cmpBar");
    if (!el) {
      el = document.createElement("div");
      el.id = "cmpBar"; el.className = "cmp-bar";
      $("#dprice").insertAdjacentElement("afterend", el);
    }
    return el;
  }
  function paintBar() {
    const el = bar();
    const chips = list.map((c, i) => {
      const e = ext[c], st = e && e.loading ? "（讀取中…）" : e && e.err ? `（${esc(e.err)}）` : "";
      return `<span class="cmp-chip" style="--c:${COLORS[(i + 1) % COLORS.length]}"><i></i>${esc(c)} ${esc(nameOf(c))}${st}<button data-cdel="${i}" title="移除">×</button></span>`;
    }).join("");
    el.innerHTML = `<span class="note">比較</span>${chips}
      ${list.length < MAX ? `<span class="cmp-add"><input id="cmpIn" placeholder="＋ 代號或名稱" autocomplete="off"><div id="cmpSug" class="cmp-sug"></div></span>` : ""}
      ${list.length ? `<button id="cmpClr" class="cmp-clr">清除比較</button>` : ""}`;
    el.querySelectorAll("[data-cdel]").forEach(b => b.onclick = () => { list.splice(+b.dataset.cdel, 1); save(); renderDetail(); });
    const clr = el.querySelector("#cmpClr"); if (clr) clr.onclick = () => { list = []; save(); renderDetail(); };
    const inp = el.querySelector("#cmpIn"), sug = el.querySelector("#cmpSug");
    if (!inp) return;
    let seq = 0, items = [];
    const show = async () => {
      const my = ++seq; items = await suggest(inp.value);
      if (my !== seq) return;
      sug.innerHTML = items.map((it, i) => `<div data-i="${i}"><b>${esc(it.code)}</b> ${esc(it.name)} <span class="note">${it.tag}</span></div>`).join("");
      sug.style.display = items.length ? "block" : "none";
      sug.querySelectorAll("[data-i]").forEach(d => d.onmousedown = ev => { ev.preventDefault(); add(items[+d.dataset.i].code); });
    };
    inp.oninput = show;
    inp.onkeydown = ev => {
      if (ev.key !== "Enter") return;
      const v = inp.value.trim(); if (!v) return;
      const exact = items.find(it => it.code.toUpperCase() === v.toUpperCase());
      add(exact ? exact.code : items[0] ? items[0].code : v.toUpperCase());
    };
    inp.onblur = () => setTimeout(() => { sug.style.display = "none"; }, 150);
  }
  async function add(code) {
    if (!code || code === selected || list.includes(code) || list.length >= MAX) return;
    list.push(code); save();
    renderDetail();
    if (!DB.stocks[code]) { await fetchExt(code); renderDetail(); }
  }

  /* ---------- 圖 ---------- */
  // 以主股票的日期為橫軸；每條線以區間第一天（兩邊都有價的那天）為 0%
  function draw(view) {
    const svg = $("#svg"), tip = $("#tip"), box = $("#chart");
    svg._zActive = false;      // 比較圖不使用 K 線的縮放
    const labs = view.map(b => b.d);
    const ser = [{ code: selected, name: nameOf(selected), col: COLORS[0], map: new Map(view.map(b => [b.d, b.c])), main: true }];
    list.forEach((c, i) => { if (c === selected) return; const s = seriesOf(c); if (s) ser.push({ code: c, name: nameOf(c), col: COLORS[(i + 1) % COLORS.length], map: new Map(s.map(b => [b.d, b.c])) }); });
    ser.forEach(s => {
      let base = null, lastV = null;
      s.vals = labs.map(d => {
        let v = s.map.get(d);
        if (v == null) v = lastV;            // 休市日（例如台美股假日不同）沿用前一日收盤
        if (v != null) lastV = v;
        if (v == null) return null;
        if (base == null) base = v;
        return (v / base - 1) * 100;
      });
    });
    const rect = box.getBoundingClientRect(), W = rect.width, H = rect.height, P = { l: 8, r: 66, t: 30, b: 24 };
    const all = ser.flatMap(s => s.vals.filter(v => v != null));
    let mn = Math.min(0, ...all), mx = Math.max(0, ...all);
    const pad = (mx - mn) * 0.08 || 1; mn -= pad; mx += pad;
    const n = labs.length, step = (W - P.l - P.r) / Math.max(1, n - 1);
    const X = i => P.l + step * i, Y = v => P.t + (1 - (v - mn) / (mx - mn)) * (H - P.t - P.b);
    let g = "";
    for (let k = 0; k <= 4; k++) {
      const v = mn + (mx - mn) * k / 4, y = Y(v);
      g += `<line x1="${P.l}" x2="${W - P.r}" y1="${y}" y2="${y}" stroke="var(--line)"/><text x="${W - P.r + 6}" y="${y + 4}" font-size="11" fill="var(--muted)" font-family="var(--mono)">${f2(v)}</text>`;
    }
    g += `<line x1="${P.l}" x2="${W - P.r}" y1="${Y(0)}" y2="${Y(0)}" stroke="var(--muted)" stroke-dasharray="4 4"/>`;
    const lines = ser.slice().reverse().map(s => {
      let d = "", pen = false;
      s.vals.forEach((v, i) => { if (v == null) { pen = false; return; } d += (pen ? "L" : "M") + X(i).toFixed(1) + " " + Y(v).toFixed(1); pen = true; });
      return `<path d="${d}" fill="none" stroke="${s.col}" stroke-width="${s.main ? 2.6 : 1.7}" stroke-linejoin="round"/>`;
    }).join("");
    const legend = ser.map((s, i) => {
      const lv = s.vals.filter(v => v != null).at(-1);
      return `<tspan fill="${s.col}" font-weight="${s.main ? 700 : 500}">${i ? "　" : ""}■ ${esc(s.name)} ${f2(lv)}</tspan>`;
    }).join("");
    const ticks = [0, Math.floor((n - 1) / 2), n - 1].filter((v, i, a) => a.indexOf(v) === i)
      .map((i, k, a) => `<text x="${X(i)}" y="${H - 6}" font-size="11" fill="var(--muted)" text-anchor="${k === 0 ? "start" : k === a.length - 1 ? "end" : "middle"}">${labs[i]}</text>`).join("");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.innerHTML = `${g}${lines}<text x="${P.l}" y="16" font-size="12">${legend}</text>${ticks}<line id="cmpX" y1="${P.t}" y2="${H - P.b}" stroke="var(--muted)" stroke-dasharray="3 3" style="display:none"/>`;
    const cx = svg.querySelector("#cmpX");
    svg.onpointermove = ev => {
      const r = svg.getBoundingClientRect(), i = Math.max(0, Math.min(n - 1, Math.round((ev.clientX - r.left - P.l) / step)));
      cx.setAttribute("x1", X(i)); cx.setAttribute("x2", X(i)); cx.style.display = "";
      tip.innerHTML = `<b>${labs[i]}</b><br>` + ser.map(s => `<span style="color:${s.col}">■</span> ${esc(s.name)}：${f2(s.vals[i])}`).join("<br>");
      tip.style.display = "block"; tip.style.transform = "none"; tip.style.lineHeight = "1.5";
      const tx = X(i) + 14, tw = tip.offsetWidth;
      tip.style.left = (tx + tw > W ? X(i) - tw - 14 : tx) + "px"; tip.style.top = P.t + "px";
    };
    svg.onpointerleave = () => { cx.style.display = "none"; tip.style.display = "none"; };
  }

  window.CMP = {
    active: () => list.length > 0,
    // renderDetail 每次重畫時呼叫：畫比較列；有比較對象就改畫報酬率比較圖，回傳 true
    render(view) {
      paintBar();
      list.forEach(c => { if (!DB.stocks[c] && !ext[c]) fetchExt(c).then(() => renderDetail()); });
      if (!list.length) return false;
      draw(view);
      return true;
    },
  };
})();
