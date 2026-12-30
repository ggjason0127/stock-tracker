/* =====================================================================
 * 共用走勢圖：K 棒／線圖＋均線＋成交量（台股慣例：紅漲綠跌）
 * KCHART(svg, tipEl, boxEl, bars, opt)
 *   bars: [{lab, o, h, l, c, v, x?}]   x 為 0～1 的橫軸位置（盤中依時間排列時用）
 *   opt : {dp, vfmt, prev, ma:[{n, vals, color}], mode:"k"|"line", gid}
 * ===================================================================== */
(() => {
  const css = k => getComputedStyle(document.documentElement).getPropertyValue(k).trim();
  const f = (v, dp) => (v == null || !Number.isFinite(v) ? "—" : v.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp }));
  const MA_COL = ["#e0a100", "#7a5af8", "#1f8fd6"];

  function getMode() { try { return localStorage.getItem("chartMode") || "k"; } catch (e) { return "k"; } }
  function setMode(m) { try { localStorage.setItem("chartMode", m); } catch (e) {} }

  // 依收盤序列算均線，回傳與 closes 等長陣列（不足 n 天為 null）
  function maSeries(closes, n) {
    const out = new Array(closes.length).fill(null);
    let s = 0;
    for (let i = 0; i < closes.length; i++) {
      s += closes[i];
      if (i >= n) s -= closes[i - n];
      if (i >= n - 1) out[i] = s / n;
    }
    return out;
  }

  function render(svg, tip, boxEl, bars, opt = {}) {
    if (!svg || !boxEl) return;
    const n = bars.length;
    if (!n) { svg.innerHTML = ""; return; }
    const dp = opt.dp ?? 2, mode = opt.mode || getMode(), vfmt = opt.vfmt || (v => f(v, 0));
    const box = boxEl.getBoundingClientRect(), W = box.width, H = box.height, P = { l: 8, r: 66, t: opt._zoomable ? 26 : 12, b: 24 };   // 可縮放的圖：上方多留一列放均線說明與「還原縮放」，不擋 K 線
    const vs = bars.map(b => b.v), hasV = vs.some(v => v > 0), VH = hasV ? Math.round(H * 0.28) : 0, PB = H - P.b - VH - (hasV ? 10 : 0);
    const k = mode === "k";
    const hi = bars.map(b => (k ? (b.h ?? b.c) : b.c)), lo = bars.map(b => (k ? (b.l ?? b.c) : b.c));
    const mas = (opt.ma || []).filter(m => m.vals && m.vals.some(v => v != null));
    let mn = Math.min(...lo), mx = Math.max(...hi);
    mas.forEach(m => m.vals.forEach(v => { if (v != null) { mn = Math.min(mn, v); mx = Math.max(mx, v); } }));
    if (opt.prev) { mn = Math.min(mn, opt.prev); mx = Math.max(mx, opt.prev); }
    const pad = (mx - mn) * 0.06 || mx * 0.01 || 1, y0 = mn - pad, y1 = mx + pad;
    const span = W - P.l - P.r;
    const step = span / Math.max(1, n);
    const X = i => bars[i].x != null ? P.l + bars[i].x * span : P.l + step * (i + 0.5);
    const Y = v => P.t + (1 - (v - y0) / (y1 - y0)) * (PB - P.t);
    const up = css("--up"), dn = css("--down");
    const bw = Math.max(1, Math.min(14, step * 0.68));

    let grid = "";
    for (let g = 0; g <= 3; g++) {
      const v = y0 + (y1 - y0) * g / 3, y = Y(v);
      grid += `<line x1="${P.l}" x2="${W - P.r}" y1="${y}" y2="${y}" stroke="var(--line)"/><text x="${W - P.r + 6}" y="${y + 4}" font-size="11" fill="var(--muted)" font-family="var(--mono)">${f(v, dp)}</text>`;
    }
    const base = opt.prev ? `<line x1="${P.l}" x2="${W - P.r}" y1="${Y(opt.prev)}" y2="${Y(opt.prev)}" stroke="var(--muted)" stroke-dasharray="4 4"/><text x="${P.l + 2}" y="${Y(opt.prev) - 4}" font-size="10" fill="var(--muted)">昨收 ${f(opt.prev, dp)}</text>` : "";

    // 價格
    let price = "";
    const isUp = (b, i) => (k ? b.c >= (b.o ?? b.c) : b.c >= (i ? bars[i - 1].c : opt.prev ?? b.c));
    if (k) {
      price = bars.map((b, i) => {
        const o = b.o ?? b.c, h = b.h ?? Math.max(o, b.c), l = b.l ?? Math.min(o, b.c), col = b.c >= o ? up : dn, x = X(i);
        const yt = Y(Math.max(o, b.c)), yb = Y(Math.min(o, b.c));
        return `<line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${Y(h).toFixed(1)}" y2="${Y(l).toFixed(1)}" stroke="${col}" stroke-width="1"/>`
          + `<rect x="${(x - bw / 2).toFixed(1)}" y="${yt.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, yb - yt).toFixed(1)}" fill="${col}"/>`;
      }).join("");
    } else {
      const first = opt.prev ?? bars[0].c, col = bars[n - 1].c >= first ? up : dn, gid = opt.gid || "kg";
      const line = bars.map((b, i) => `${i ? "L" : "M"}${X(i).toFixed(1)},${Y(b.c).toFixed(1)}`).join("");
      price = `<defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".18"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>`
        + `<path d="${line}L${X(n - 1)},${PB}L${X(0)},${PB}Z" fill="url(#${gid})"/><path d="${line}" fill="none" stroke="${col}" stroke-width="1.7" stroke-linejoin="round"/>`;
    }
    // 跳空缺口（灰底）：今日最低 > 昨日最高（向上）或今日最高 < 昨日最低（向下）
    // 灰底從缺口前一根畫到被完全回補的那根；尚未回補的延伸到最右邊、顏色較深
    let gaps = "";
    if (opt.gaps !== false && !bars.some(b => b.x != null)) {
      const H_ = b => b.h ?? b.c, L_ = b => b.l ?? b.c;
      for (let i = 1; i < n; i++) {
        const a = bars[i - 1], b = bars[i];
        let gLo = null, gHi = null, dir = 0;
        if (L_(b) > H_(a)) { gLo = H_(a); gHi = L_(b); dir = 1; }
        else if (H_(b) < L_(a)) { gLo = H_(b); gHi = L_(a); dir = -1; }
        if (!dir) continue;
        let end = n - 1, filled = false;
        for (let j = i + 1; j < n; j++) {
          if ((dir > 0 && L_(bars[j]) <= gLo) || (dir < 0 && H_(bars[j]) >= gHi)) { end = j; filled = true; break; }
        }
        const x0 = X(i - 1) - bw / 2, x1 = filled ? X(end) + bw / 2 : W - P.r;
        const yT = Y(gHi), yB = Y(gLo);
        gaps += `<rect x="${x0.toFixed(1)}" y="${yT.toFixed(1)}" width="${Math.max(1, x1 - x0).toFixed(1)}" height="${Math.max(1, yB - yT).toFixed(1)}" fill="#8a8f98" opacity="${filled ? 0.22 : 0.4}"><title>${dir > 0 ? "向上" : "向下"}跳空 ${f(gLo, dp)}～${f(gHi, dp)}（${bars[i].lab}）${filled ? "，已於 " + bars[end].lab + " 回補" : "，尚未回補"}</title></rect>`;
      }
    }
    // 漲跌停標記（台股日線）：收盤在漲停畫 ▲停、跌停畫 ▼停
    let lims = "";
    if (opt.twLimit && !bars.some(b => b.x != null)) {
      for (let i = 1; i < n; i++) {
        const st = twLimitState(bars[i].c, bars[i - 1].c, opt.code);
        if (!st) continue;
        const x = X(i), yy = st > 0 ? Y(bars[i].h ?? bars[i].c) - 6 : Y(bars[i].l ?? bars[i].c) + 13;
        lims += `<text x="${x.toFixed(1)}" y="${yy.toFixed(1)}" font-size="10" font-weight="700" text-anchor="middle" fill="${st > 0 ? up : dn}">${st > 0 ? "▲停" : "▼停"}<title>${bars[i].lab} ${st > 0 ? "漲停" : "跌停"} ${f(bars[i].c, dp)}</title></text>`;
      }
    }
    // 均線
    const maSvg = mas.map((m, j) => {
      let d = "", pen = false;
      m.vals.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? "L" : "M"}${X(i).toFixed(1)},${Y(v).toFixed(1)}`; pen = true; });
      return `<path d="${d}" fill="none" stroke="${m.color || MA_COL[j % 3]}" stroke-width="1.2" opacity=".9"/>`;
    }).join("");
    const legend = mas.length ? `<text x="${P.l + 2}" y="${opt._zoomable ? P.t - 9 : P.t + 10}" font-size="11">${mas.map((m, j) => {
      const last = [...m.vals].reverse().find(v => v != null);
      return `<tspan fill="${m.color || MA_COL[j % 3]}">MA${m.n} ${f(last, dp)}</tspan>`;
    }).join('<tspan fill="var(--muted)">　</tspan>')}</text>` : "";
    // 成交量
    let vol = "";
    if (hasV) {
      const vmax = Math.max(...vs.filter(v => v > 0));
      vol = bars.map((b, i) => {
        if (!(b.v > 0)) return "";
        const h = Math.max(1.5, b.v / vmax * VH);
        return `<rect x="${(X(i) - bw / 2).toFixed(1)}" y="${(H - P.b - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" fill="${isUp(b, i) ? up : dn}" opacity=".8"/>`;
      }).join("") + `<line x1="${P.l}" x2="${W - P.r}" y1="${H - P.b}" y2="${H - P.b}" stroke="var(--line)"/>`
        + `<text x="${W - P.r + 6}" y="${H - P.b - VH + 10}" font-size="11" fill="var(--muted)" font-family="var(--mono)">${vfmt(vmax)}</text><text x="${P.l}" y="${H - P.b - VH + 10}" font-size="10" fill="var(--muted)">成交量</text>`;
    }
    let lastX = -1e9;
    const ticks = [0, Math.floor((n - 1) / 2), n - 1].filter((v, i, a) => a.indexOf(v) === i)
      .filter(i => { const ok = X(i) - lastX > 70; if (ok) lastX = X(i); return ok; })
      .map(i => { const x = X(i), anc = x < P.l + 40 ? "start" : x > W - P.r - 40 ? "end" : "middle";
        return `<text x="${x}" y="${H - 6}" font-size="11" fill="var(--muted)" text-anchor="${anc}">${bars[i].lab}</text>`; }).join("");

    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.innerHTML = `${grid}${base}${gaps}${vol}${price}${lims}${maSvg}${legend}${ticks}
      <line class="kx" y1="${P.t}" y2="${H - P.b}" stroke="var(--muted)" stroke-dasharray="3 3" style="display:none"/>
      <line class="ky" x1="${P.l}" x2="${W - P.r}" stroke="var(--muted)" stroke-dasharray="3 3" style="display:none"/>
      ${opt._zoomed ? `<g class="kz-reset" style="cursor:pointer"><rect x="${W - P.r - 74}" y="${P.t - 23}" width="70" height="19" rx="9.5" fill="var(--panel)" stroke="var(--line)"/><text x="${W - P.r - 39}" y="${P.t - 9.5}" font-size="11" text-anchor="middle" fill="var(--muted)">↺ 還原縮放</text></g>` : ""}`;
    const cx = svg.querySelector(".kx"), cy = svg.querySelector(".ky");
    svg.onpointermove = e => {
      const r = svg.getBoundingClientRect(), x = e.clientX - r.left;
      let i = 0, best = Infinity;
      for (let j = 0; j < n; j++) { const d = Math.abs(X(j) - x); if (d < best) { best = d; i = j; } }
      const b = bars[i], prevC = i ? bars[i - 1].c : opt.prev;
      cx.setAttribute("x1", X(i)); cx.setAttribute("x2", X(i)); cx.style.display = "";
      cy.setAttribute("y1", Y(b.c)); cy.setAttribute("y2", Y(b.c)); cy.style.display = "";
      if (tip) {
        const chg = prevC ? (b.c / prevC - 1) * 100 : null;
        tip.style.display = "block"; tip.style.left = X(i) + "px"; tip.style.top = Y(b.c) + "px"; tip.style.lineHeight = "1.5";
        tip.style.transform = X(i) < W * 0.28 ? "translate(4px,-110%)" : X(i) > W * 0.72 ? "translate(calc(-100% - 4px),-110%)" : "translate(-50%,-115%)";
        tip.innerHTML = `${b.lab}<br>${k && b.o != null ? `開 ${f(b.o, dp)}　高 ${f(b.h, dp)}　低 ${f(b.l, dp)}<br>` : ""}收 <b>${f(b.c, dp)}</b>${chg == null ? "" : `　${chg >= 0 ? "+" : ""}${f(chg, 2)}%`}${b.v > 0 ? `<br>量 ${vfmt(b.v)}` : ""}`;
      }
    };
    svg.onpointerleave = () => { if (tip) tip.style.display = "none"; cx.style.display = "none"; cy.style.display = "none"; };
  }


  /* ---------- 縮放與平移（日線） ----------
   * 滑鼠滾輪：以游標位置為中心放大縮小；按住拖曳：左右平移
   * 手機：兩指捏合縮放、單指左右拖曳平移（上下滑仍可捲動頁面）
   * 雙擊或按「↺ 還原縮放」回到完整區間 */
  const MIN_BARS = 10;
  function draw(svg, tip, boxEl, bars, opt = {}) {
    if (!svg || !boxEl) return;
    bars = (bars || []).filter(b => b && Number.isFinite(b.c));
    const n = bars.length, daily = !bars.some(b => b.x != null);
    const key = (opt.gid || "") + "|" + n + "|" + (n ? bars[0].lab : "");
    let z = svg._z;
    if (!z || z.key !== key) z = svg._z = { key, s: 0, e: n };
    z.n = n;
    svg._zActive = daily && n > MIN_BARS && opt.zoom !== false;
    svg._args = { tip, boxEl, bars, opt };
    if (!svg._zActive) { z.s = 0; z.e = n; return render(svg, tip, boxEl, bars, opt); }
    bindZoom(svg);
    const s = z.s, e = z.e, zoomed = s > 0 || e < n;
    const o2 = Object.assign({}, opt, { _zoomed: zoomed, _zoomable: true, ma: (opt.ma || []).map(m => Object.assign({}, m, { vals: (m.vals || []).slice(s, e) })) });
    render(svg, tip, boxEl, bars.slice(s, e), o2);
  }
  function redraw(svg) { const a = svg._args; if (a) draw(svg, a.tip, a.boxEl, a.bars, a.opt); }
  function setWin(svg, s, w) {
    const z = svg._z, n = z.n;
    w = Math.max(Math.min(MIN_BARS, n), Math.min(n, Math.round(w)));
    s = Math.max(0, Math.min(n - w, Math.round(s)));
    if (s === z.s && s + w === z.e) return;
    z.s = s; z.e = s + w; redraw(svg);
  }
  function frac(svg, clientX) {          // 游標在繪圖區的相對位置 0～1（扣掉左右邊界）
    const r = svg.getBoundingClientRect(), l = 8, rr = 66;
    return Math.max(0, Math.min(1, (clientX - r.left - l) / Math.max(1, r.width - l - rr)));
  }
  function zoomAt(svg, fx, factor) {
    const z = svg._z, w = z.e - z.s, nw = w * factor, c = z.s + fx * w;
    setWin(svg, c - fx * nw, nw);
  }
  function bindZoom(svg) {
    if (svg._zb) return;
    svg._zb = true;
    svg.style.touchAction = "pan-y";
    const pts = new Map();
    let drag = null, pinch = null;
    svg.addEventListener("wheel", e => {
      if (!svg._zActive) return;
      e.preventDefault();
      zoomAt(svg, frac(svg, e.clientX), e.deltaY > 0 ? 1.15 : 1 / 1.15);
    }, { passive: false });
    svg.addEventListener("pointerdown", e => {
      if (!svg._zActive) return;
      if (e.target.closest && e.target.closest(".kz-reset")) { const z = svg._z; setWin(svg, 0, z.n); return; }
      pts.set(e.pointerId, e.clientX);
      if (pts.size === 1) drag = { x: e.clientX, s: svg._z.s, w: svg._z.e - svg._z.s, moved: false };
      if (pts.size === 2) {
        const xs = [...pts.values()], z = svg._z;
        pinch = { d: Math.abs(xs[0] - xs[1]) || 1, s: z.s, w: z.e - z.s, fx: frac(svg, (xs[0] + xs[1]) / 2) };
        drag = null;
      }
    });
    svg.addEventListener("pointermove", e => {
      if (!svg._zActive || !pts.has(e.pointerId)) return;
      pts.set(e.pointerId, e.clientX);
      if (pinch && pts.size >= 2) {
        const xs = [...pts.values()], d = Math.abs(xs[0] - xs[1]) || 1, nw = pinch.w * pinch.d / d, c = pinch.s + pinch.fx * pinch.w;
        setWin(svg, c - pinch.fx * nw, nw);
      } else if (drag) {
        const r = svg.getBoundingClientRect(), per = (r.width - 74) / drag.w, dx = e.clientX - drag.x;
        if (!drag.moved && Math.abs(dx) < 4) return;
        if (!drag.moved) { drag.moved = true; try { svg.setPointerCapture(e.pointerId); } catch (_) {} }
        setWin(svg, drag.s - dx / per, drag.w);
      }
    });
    const end = e => { pts.delete(e.pointerId); if (pts.size < 2) pinch = null; if (!pts.size) drag = null; };
    svg.addEventListener("pointerup", end);
    svg.addEventListener("pointercancel", end);
    svg.addEventListener("dblclick", () => { if (svg._zActive) setWin(svg, 0, svg._z.n); });
  }

  // 「K棒／線圖」切換鈕
  function toggleHtml(id) {
    const m = getMode();
    return `<div class="seg" id="${id}"><button data-m="k" class="${m === "k" ? "on" : ""}">K棒</button><button data-m="line" class="${m === "line" ? "on" : ""}">線圖</button></div>`;
  }
  function bindToggle(id, redraw) {
    document.querySelectorAll(`#${id} button`).forEach(b => b.onclick = () => {
      setMode(b.dataset.m);
      document.querySelectorAll(`#${id} button`).forEach(x => x.classList.toggle("on", x === b));
      redraw();
    });
  }


  /* ---------- 台股漲跌停（±10%，依升降單位取整） ---------- */
  // 升降單位：股票 <10:0.01、<50:0.05、<100:0.1、<500:0.5、<1000:1、≥1000:5；ETF <50:0.01、≥50:0.05
  function twTick(p, etf) {
    if (etf) return p < 50 ? 0.01 : 0.05;
    return p < 10 ? 0.01 : p < 50 ? 0.05 : p < 100 ? 0.1 : p < 500 ? 0.5 : p < 1000 ? 1 : 5;
  }
  function twLimits(prev, etf) {
    if (!(prev > 0)) return null;
    const r2 = v => Math.round(v * 100) / 100;
    let raw = prev * 1.1, t = twTick(raw, etf), up = Math.floor(raw / t + 1e-9) * t;
    if (twTick(up, etf) !== t) { t = twTick(up, etf); up = Math.floor(raw / t + 1e-9) * t; }
    raw = prev * 0.9; t = twTick(raw, etf); let dn = Math.ceil(raw / t - 1e-9) * t;
    if (twTick(dn, etf) !== t) { t = twTick(dn, etf); dn = Math.ceil(raw / t - 1e-9) * t; }
    return { up: r2(up), dn: r2(dn) };
  }
  // 回傳 1 漲停、-1 跌停、0 都不是；有交易所給的漲跌停價（up/dn）就優先用
  function twLimitState(price, prev, code, up, dn) {
    if (!(price > 0)) return 0;
    if (!(up > 0 && dn > 0)) { const L = twLimits(prev, /^00/.test(String(code || ""))); if (!L) return 0; up = L.up; dn = L.dn; }
    if (price >= up - 1e-6) return 1;
    if (price <= dn + 1e-6) return -1;
    return 0;
  }
  const limBadge = st => (st > 0 ? '<span class="lim lim-up">漲停</span>' : st < 0 ? '<span class="lim lim-dn">跌停</span>' : "");
  window.TWLIM = { tick: twTick, limits: twLimits, state: twLimitState, badge: limBadge };

  window.KCHART = { draw, maSeries, getMode, toggleHtml, bindToggle };
})();
