/* =====================================================================
 * 在網站上直接加入／移出自選股
 *
 * 1. 加入後立刻顯示：用中繼站（Cloudflare Worker /chart）抓 2 年日 K，
 *    先放在這台裝置（localStorage "wlLocal"）。
 * 2. 有設定 GitHub 權杖時，同時改寫 repo 的 watchlist.json：
 *    每日抓股價（daily.yml）會因為 watchlist.json 被推送而自動執行，
 *    補齊官方股價、EPS、財報，之後所有裝置都看得到。
 *    權杖只存在這台裝置的瀏覽器，不會上傳到 repo。
 *
 * 依賴 index.html 的全域：$, DB, render, buildGroups, buildModelSelect,
 *   toast, selected, view；live.js 的 LIVE.loadSym
 * ===================================================================== */
(() => {
  const REPO = "ggjason0127/stock-tracker", FILE = "watchlist.json", BRANCH = "main";
  const LS = "wlLocal", LS_TOK = "ghToken";
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /* ---------------- 本機狀態 ---------------- */
  // add: {code: {code,name,market,exchange,groups,at,synced}}；del: {code: at}；groups: [{id,name}]
  let LOC = { add: {}, del: {}, groups: [] };
  try { const j = JSON.parse(localStorage.getItem(LS) || "null"); if (j) LOC = Object.assign(LOC, j); } catch (e) {}
  const saveLoc = () => { try { localStorage.setItem(LS, JSON.stringify(LOC)); } catch (e) {} };
  const token = () => { try { return (localStorage.getItem(LS_TOK) || "").trim(); } catch (e) { return ""; } };
  let WLFILE = null;          // 上次讀到的 watchlist.json（網站上的版本）

  /* ---------------- 中繼站 ---------------- */
  let WORKER = null;
  async function worker() {
    if (WORKER != null) return WORKER;
    let w = "";
    try { w = localStorage.getItem("workerUrl") || ""; } catch (e) {}
    if (!w) try { const r = await fetch("config.json?t=" + Date.now(), { cache: "no-store" }); if (r.ok) w = (await r.json()).worker || ""; } catch (e) {}
    return (WORKER = w.trim().replace(/\/+$/, ""));
  }
  async function bars(it) {
    const w = await worker();
    if (!w) throw new Error("沒有設定即時中繼站");
    const tries = it.market === "TW" ? (it.exchange === "TPEx" ? [".TWO", ".TW"] : [".TW", ".TWO"]).map(x => it.code + x) : [it.code];
    for (const s of tries) {
      const r = await fetch(`${w}/chart?s=${encodeURIComponent(s)}&r=2y&i=1d`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.error || !j.c || !j.c.length) continue;
      const off = (j.meta && j.meta.gmt ? j.meta.gmt : 0) * 1000, out = [];
      j.t.forEach((t, k) => {
        const c = j.c[k]; if (c == null) return;
        const d = new Date(t + off).toISOString().slice(0, 10), prev = out.length ? out[out.length - 1].c : null;
        const b = { d, o: j.o[k] ?? c, h: j.h[k] ?? c, l: j.l[k] ?? c, c, chg: prev == null ? 0 : +(c - prev).toFixed(4), v: j.v[k] ?? 0 };
        if (out.length && out[out.length - 1].d === d) out[out.length - 1] = b; else out.push(b);
      });
      if (out.length) return { bars: out, exchange: it.market === "TW" ? (s.endsWith(".TWO") ? "TPEx" : "TWSE") : it.exchange };
    }
    throw new Error("抓不到這檔的股價");
  }

  /* ---------------- GitHub ---------------- */
  const b64dec = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, "")), c => c.charCodeAt(0)));
  const b64enc = s => { const u = new TextEncoder().encode(s); let b = ""; for (let i = 0; i < u.length; i += 0x8000) b += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(b); };
  async function gh(method, path, body) {
    const r = await fetch(`https://api.github.com/repos/${REPO}${path}`, {
      method, cache: "no-store",
      headers: { Authorization: "Bearer " + token(), Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const e = new Error(r.status === 401 ? "權杖無效或已過期" : r.status === 403 || r.status === 404 ? "權杖沒有這個 repo 的寫入權限" : r.status === 409 ? "CONFLICT" : (j.message || "HTTP " + r.status));
      e.status = r.status; throw e;
    }
    return j;
  }
  /** 讀 watchlist.json → mutate(wl) → 寫回（sha 衝突時重試） */
  async function commit(mutate, msg) {
    for (let k = 0; k < 3; k++) {
      const f = await gh("GET", `/contents/${FILE}?ref=${BRANCH}&t=${Date.now()}`);
      const wl = JSON.parse(b64dec(f.content));
      if (mutate(wl) === false) { WLFILE = wl; return wl; }
      try {
        await gh("PUT", `/contents/${FILE}`, { message: msg, branch: BRANCH, sha: f.sha, content: b64enc(JSON.stringify(wl, null, 2) + "\n") });
        WLFILE = wl; return wl;
      } catch (e) { if (e.status !== 409 && e.status !== 422) throw e; }
    }
    throw new Error("watchlist.json 同時被修改，請再試一次");
  }
  async function syncPending() {
    if (!token()) return;
    const adds = Object.values(LOC.add).filter(x => !x.synced), dels = Object.keys(LOC.del).filter(c => LOC.del[c] !== "synced");
    if (!adds.length && !dels.length) return;
    const names = [...adds.map(x => "+" + x.code), ...dels.map(c => "-" + c)].join(" ");
    await commit(wl => {
      wl.groups = wl.groups || []; wl.stocks = wl.stocks || [];
      LOC.groups.forEach(g => { if (!wl.groups.some(x => x.id === g.id)) wl.groups.push({ id: g.id, name: g.name }); });
      adds.forEach(it => {
        const ex = wl.stocks.find(s => s.code === it.code);
        if (ex) ex.groups = [...new Set([...(ex.groups || []), ...it.groups])];
        else wl.stocks.push({ code: it.code, name: it.name, market: it.market === "TW" ? "TW" : "US", groups: it.groups });
      });
      wl.stocks = wl.stocks.filter(s => !dels.includes(s.code));
    }, `watchlist: ${names}（網站操作）`);
    adds.forEach(it => { it.synced = true; });
    dels.forEach(c => { LOC.del[c] = "synced"; });
    saveLoc();
  }

  /* ---------------- 套用到 DB ---------------- */
  const inFile = (wl, c) => !!(wl && (wl.stocks || []).some(s => s.code === c));
  async function apply() {
    if (typeof DB === "undefined" || !DB) return;
    try { const r = await fetch("watchlist.json?t=" + Date.now(), { cache: "no-store" }); if (r.ok) WLFILE = await r.json(); } catch (e) {}
    DB.groups = DB.groups || [];
    LOC.groups.forEach(g => { if (!DB.groups.some(x => x.id === g.id)) DB.groups.push({ id: g.id, name: g.name }); });
    // 已同步完成（網站版 watchlist 有、每日抓股價也抓到了）就不再需要本機資料
    Object.values(LOC.add).forEach(it => {
      const st = DB.stocks[it.code];
      if (it.synced && inFile(WLFILE, it.code) && st && !st.hidden && !st.local && st.history && st.history.length > 20) delete LOC.add[it.code];
    });
    Object.keys(LOC.del).forEach(c => { if (LOC.del[c] === "synced" && !inFile(WLFILE, c)) delete LOC.del[c]; });
    LOC.groups = LOC.groups.filter(g => !(WLFILE && (WLFILE.groups || []).some(x => x.id === g.id)));
    saveLoc();
    Object.keys(LOC.del).forEach(c => { if (DB.stocks[c]) DB.stocks[c].hidden = true; });
    const todo = [];
    let ord = 900;
    Object.values(LOC.add).forEach(it => {
      const st = DB.stocks[it.code];
      if (st && !st.hidden && st.history && st.history.length > 20) {   // 已在自選股：只補分類
        st.groups = [...new Set([...(st.groups || []), ...it.groups])];
        return;
      }
      DB.stocks[it.code] = Object.assign(st || {}, { name: it.name, market: it.market, exchange: it.exchange, groups: it.groups,
        order: ord++, hidden: false, local: true, history: (st && st.history) || [] });
      todo.push(it);
    });
    if (todo.length) {   // 背景抓股價，抓完再重畫，不擋住第一次畫面
      Promise.all(todo.map(async it => {
        try { const r = await bars(it); DB.stocks[it.code].history = r.bars; DB.stocks[it.code].exchange = r.exchange; }
        catch (e) { DB.stocks[it.code].loadErr = String(e.message || e); }
      })).then(refresh);
    }
    syncPending().catch(e => toast("同步到 GitHub 失敗：" + e.message));
  }
  function refresh() {
    try { buildGroups(); } catch (e) {}
    try { buildDates(); } catch (e) {}
    try { render(); } catch (e) {}
    try { buildModelSelect(); } catch (e) {}
  }

  /* ---------------- 動作 ---------------- */
  async function add(it, groups) {
    if (!groups.length) {   // 沒選分類 → 放進「未分類」
      const U = { id: "uncat", name: "未分類" };
      if (!DB.groups.some(g => g.id === U.id)) { DB.groups.push(U); if (!LOC.groups.some(g => g.id === U.id)) LOC.groups.push(U); }
      groups = [U.id];
    }
    const st = DB.stocks[it.code];
    LOC.add[it.code] = { code: it.code, name: it.name, market: it.market, exchange: it.exchange, groups, at: Date.now(), synced: false };
    delete LOC.del[it.code];
    saveLoc();
    if (st && !st.hidden && !st.local && st.history && st.history.length > 20) {
      st.groups = [...new Set([...(st.groups || []), ...groups])];
    } else {
      const r = await bars(it);
      DB.stocks[it.code] = Object.assign(st || {}, { name: it.name, market: it.market, exchange: r.exchange, groups,
        order: 900 + Object.keys(LOC.add).length, hidden: false, local: true, history: r.bars });
      LOC.add[it.code].exchange = r.exchange; saveLoc();
    }
    refresh();
    if (token()) {
      await syncPending();
      return "已加入，並寫入 GitHub；每日抓股價會自動執行，約 3～5 分鐘後補齊 EPS 與財報";
    }
    return "已加入（只存在這台裝置）";
  }
  async function remove(code) {
    const it = LOC.add[code];
    if (it && !it.synced && !inFile(WLFILE, code)) {
      delete LOC.add[code]; delete DB.stocks[code]; saveLoc();
      if (typeof selected !== "undefined" && selected === code) { const f = stocks()[0]; selected = f ? f.code : null; }
      refresh(); return "已移除";
    }
    delete LOC.add[code];
    LOC.del[code] = Date.now(); saveLoc();
    if (DB.stocks[code]) DB.stocks[code].hidden = true;
    if (typeof selected !== "undefined" && selected === code) { const f = stocks()[0]; selected = f ? f.code : null; }
    refresh();
    if (token()) { await syncPending(); return "已移出，並寫入 GitHub"; }
    return "已移出（只在這台裝置隱藏；設定 GitHub 權杖才會同步）";
  }

  /* ---------------- 搜尋 ---------------- */
  async function suggest(q) {
    q = q.trim(); if (!q || !window.LIVE || !LIVE.loadSym) return [];
    const S = await LIVE.loadSym(), up = q.toUpperCase(), out = [];
    const score = (c, n) => c.toUpperCase() === up ? 0 : c.toUpperCase().startsWith(up) ? 1 : (n || "").startsWith(q) ? 2 : 3;
    for (const [m, mk] of [[S.tw, "TW"], [S.us, "US"]]) for (const [c, v] of m) {
      if (c.startsWith("^")) continue;
      if (c.toUpperCase().startsWith(up) || (v.name || "").toUpperCase().includes(up))
        out.push({ code: c, name: v.name || c, market: mk, exchange: mk === "TW" ? (/OTC|TPEX/i.test(v.ex || "") ? "TPEx" : "TWSE") : (v.ex || "US"), s: score(c, v.name) });
    }
    return out.sort((a, b) => a.s - b.s || a.code.length - b.code.length).slice(0, 10);
  }
  async function resolve(code) {
    const S = await LIVE.loadSym(), tw = S.tw.get(code), us = S.us.get(code.toUpperCase());
    if (tw) return { code, name: tw.name || code, market: "TW", exchange: /OTC|TPEX/i.test(tw.ex || "") ? "TPEx" : "TWSE" };
    if (us) return { code: us.code, name: us.name || us.code, market: "US", exchange: us.ex || "US" };
    return /^\d{4,6}[A-Z]?$/.test(code) ? { code, name: code, market: "TW", exchange: "TWSE" } : { code: code.toUpperCase(), name: code.toUpperCase(), market: "US", exchange: "US" };
  }

  /* ---------------- 介面 ---------------- */
  const css = document.createElement("style");
  css.textContent = `
  .wl-mask{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:60;display:flex;align-items:flex-start;justify-content:center;padding:6vh 12px;overflow:auto}
  .wl-box{background:var(--panel);color:var(--ink);border:1px solid var(--line);border-radius:12px;max-width:460px;width:100%;padding:16px;box-shadow:0 10px 30px rgba(0,0,0,.25)}
  .wl-box h3{margin:0 0 10px;font-size:17px}
  .wl-box input[type=text],.wl-box input[type=search],.wl-box input[type=password]{width:100%;box-sizing:border-box;font:inherit;font-size:15px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--ink)}
  .wl-sug{border:1px solid var(--line);border-radius:8px;margin-top:4px;max-height:240px;overflow:auto}
  .wl-sug div{padding:7px 10px;cursor:pointer;border-bottom:1px solid var(--line)} .wl-sug div:last-child{border-bottom:0}
  .wl-sug div:hover,.wl-sug div.on{background:var(--bg)}
  .wl-pick{margin:8px 0 4px;font-size:15px}
  .wl-grps{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}
  .wl-grps label{border:1px solid var(--line);border-radius:999px;padding:4px 10px;font-size:14px;cursor:pointer;user-select:none}
  .wl-grps label.on{background:var(--ink);color:var(--bg);border-color:var(--ink)}
  .wl-grps input{display:none}
  .wl-row{display:flex;gap:8px;justify-content:flex-end;margin-top:12px;flex-wrap:wrap}
  .wl-row .pri{background:var(--ink);color:var(--bg);border-color:var(--ink)}
  .wl-msg{font-size:13px;margin-top:8px;color:var(--muted)} .wl-msg.err{color:#d23}
  .wl-sync{font-size:13px;color:var(--muted);margin-top:12px;border-top:1px solid var(--line);padding-top:10px}
  .wl-sync a{cursor:pointer;text-decoration:underline}
  #grp .wl-addbtn{border-style:dashed}
  .tag.local{background:#f5a623;color:#fff}`;
  document.head.appendChild(css);

  function modal(html) {
    close();
    const m = document.createElement("div");
    m.className = "wl-mask"; m.id = "wlMask";
    m.innerHTML = `<div class="wl-box">${html}</div>`;
    m.addEventListener("mousedown", e => { if (e.target === m) close(); });
    document.body.appendChild(m);
    return m.firstChild;
  }
  function close() { const m = document.getElementById("wlMask"); if (m) m.remove(); }
  const syncHtml = () => token()
    ? `✅ 已設定 GitHub 權杖：會寫入 watchlist.json，所有裝置同步。<a data-tok>更換</a>`
    : `目前只存在這台裝置。<a data-tok>設定 GitHub 權杖</a>，就能同步到所有裝置並納入每日抓 EPS、財報。`;

  function openAdd(preset) {
    let pick = preset || null, items = [], hi = -1;
    const newIds = [];
    const box = modal(`
      <h3>＋ 加入自選股</h3>
      <div id="wlSearchWrap" style="${pick ? "display:none" : ""}">
        <input id="wlQ" type="search" placeholder="代號或名稱（7861、貝爾威勒、NVDA）" autocomplete="off" enterkeyhint="search">
        <div class="wl-sug" id="wlSug" style="display:none"></div>
      </div>
      <div class="wl-pick" id="wlPick"></div>
      <div class="note">分類（可複選，不選就放在「未分類」）</div>
      <div class="wl-grps" id="wlGrps"></div>
      <div style="display:flex;gap:6px"><input type="text" id="wlNewG" placeholder="新增分類，例如：電機機械"><button id="wlNewGBtn">新增</button></div>
      <div class="wl-msg" id="wlMsg"></div>
      <div class="wl-row"><button id="wlCancel">取消</button><button id="wlQuick" title="不選分類，放進「未分類」">直接加入</button><button id="wlOk" class="pri">加入</button></div>
      <div class="wl-sync" id="wlSync">${syncHtml()}</div>`);
    const $b = s => box.querySelector(s);
    const groups = () => [...(DB.groups || [])];
    const chosen = new Set();
    if (typeof group !== "undefined" && group !== "ALL") chosen.add(group);
    const paintGroups = () => {
      $b("#wlGrps").innerHTML = groups().map(g => `<label class="${chosen.has(g.id) ? "on" : ""}"><input type="checkbox" value="${esc(g.id)}" ${chosen.has(g.id) ? "checked" : ""}>${esc(g.name)}</label>`).join("");
      $b("#wlGrps").querySelectorAll("input").forEach(i => i.onchange = () => { i.checked ? chosen.add(i.value) : chosen.delete(i.value); paintGroups(); });
    };
    const paintPick = () => {
      if (!pick) { $b("#wlPick").innerHTML = ""; return; }
      const st = DB.stocks[pick.code], already = st && !st.hidden && st.history && st.history.length;
      if (already) (st.groups || []).forEach(g => chosen.add(g));
      $b("#wlPick").innerHTML = `<b>${esc(pick.code)}</b> ${esc(pick.name)} <span class="note">${pick.market === "TW" ? (pick.exchange === "TPEx" ? "上櫃" : "上市") : "美股"}</span>${already ? ' <span class="tag">已在自選股，可加分類</span>' : ""}
        ${preset ? "" : ' <a style="cursor:pointer;text-decoration:underline;font-size:13px" id="wlRe">換一檔</a>'}`;
      const re = $b("#wlRe"); if (re) re.onclick = () => { pick = null; $b("#wlSearchWrap").style.display = ""; paintPick(); $b("#wlQ").focus(); };
      paintGroups();
    };
    const choose = it => { pick = it; $b("#wlSearchWrap").style.display = "none"; $b("#wlSug").style.display = "none"; paintPick(); };
    paintGroups(); paintPick();
    const q = $b("#wlQ");
    let seq = 0;
    const show = async () => {
      const my = ++seq; items = await suggest(q.value); hi = items.length ? 0 : -1;
      if (my !== seq) return;
      const sug = $b("#wlSug");
      sug.innerHTML = items.map((it, i) => `<div data-i="${i}" class="${i === hi ? "on" : ""}"><b>${esc(it.code)}</b> ${esc(it.name)} <span class="note">${it.market === "TW" ? (it.exchange === "TPEx" ? "上櫃" : "上市") : "美股"}${DB.stocks[it.code] && !DB.stocks[it.code].hidden ? "・自選" : ""}</span></div>`).join("");
      sug.style.display = items.length ? "block" : "none";
      sug.querySelectorAll("[data-i]").forEach(d => d.onmousedown = ev => { ev.preventDefault(); choose(items[+d.dataset.i]); });
    };
    q.oninput = show;
    q.onkeydown = async ev => {
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") { ev.preventDefault(); if (!items.length) return; hi = (hi + (ev.key === "ArrowDown" ? 1 : items.length - 1)) % items.length; $b("#wlSug").querySelectorAll("[data-i]").forEach((d, i) => d.classList.toggle("on", i === hi)); return; }
      if (ev.key !== "Enter") return;
      const v = q.value.trim(); if (!v) return;
      choose(items[hi] || items.find(x => x.code.toUpperCase() === v.toUpperCase()) || await resolve(v));
    };
    if (!pick) setTimeout(() => q.focus(), 30);
    $b("#wlNewGBtn").onclick = () => {
      const name = $b("#wlNewG").value.trim(); if (!name) return;
      let g = groups().find(x => x.name === name);
      if (!g) {
        g = { id: "g" + Date.now().toString(36), name };
        DB.groups.push(g); LOC.groups.push(g); newIds.push(g.id); saveLoc();
      }
      chosen.add(g.id); $b("#wlNewG").value = ""; paintGroups();
    };
    $b("#wlNewG").onkeydown = ev => { if (ev.key === "Enter") $b("#wlNewGBtn").click(); };
    $b("#wlCancel").onclick = () => {
      // 取消時，剛新增但沒用到的分類一併移除
      newIds.forEach(id => { if (!Object.values(DB.stocks).some(s => !s.hidden && (s.groups || []).includes(id))) {
        DB.groups = DB.groups.filter(g => g.id !== id); LOC.groups = LOC.groups.filter(g => g.id !== id); } });
      saveLoc(); close();
    };
    $b("#wlSync").querySelector("[data-tok]").onclick = () => openToken(() => openAdd(pick));
    const go = async groupsToUse => {
      const msg = $b("#wlMsg");
      if (!pick) { msg.className = "wl-msg err"; msg.textContent = "請先選股票"; return; }
      $b("#wlOk").disabled = $b("#wlQuick").disabled = true; msg.className = "wl-msg"; msg.textContent = "加入中…";
      try {
        const t = await add(pick, groupsToUse);
        close(); toast(t);
        if (typeof select === "function" && view === "prices") try { select(pick.code); } catch (e) {}
        if (view === "stock" && window.LIVE) try { LIVE.openStock(pick.code); } catch (e) {}
      } catch (e) { msg.className = "wl-msg err"; msg.textContent = e.message || String(e); $b("#wlOk").disabled = $b("#wlQuick").disabled = false; }
    };
    $b("#wlOk").onclick = () => go([...chosen]);
    $b("#wlQuick").onclick = () => go([]);
  }

  /** 一鍵加入（不選分類 → 未分類），給個股頁的按鈕用 */
  async function quickAdd(it) {
    try {
      const t = await add(it, []);
      toast(t + "（放在「未分類」，之後可再選分類）");
      if (view === "stock" && window.LIVE) try { LIVE.openStock(it.code); } catch (e) {}
    } catch (e) { toast("加入失敗：" + (e.message || e)); }
  }

  function openRemove(code) {
    const st = DB.stocks[code]; if (!st) return;
    const box = modal(`
      <h3>移出自選股</h3>
      <div>確定把 <b>${esc(code)} ${esc(st.name || "")}</b> 移出自選股？</div>
      <div class="note" style="margin-top:6px">只會從清單移除，已抓的歷史股價會保留，之後再加回來不必重抓。</div>
      <div class="wl-msg" id="wlMsg"></div>
      <div class="wl-row"><button id="wlCancel">取消</button><button id="wlOk" class="pri">移出</button></div>
      <div class="wl-sync">${syncHtml()}</div>`);
    box.querySelector("#wlCancel").onclick = close;
    box.querySelector("[data-tok]").onclick = () => openToken(() => openRemove(code));
    box.querySelector("#wlOk").onclick = async () => {
      const msg = box.querySelector("#wlMsg"); box.querySelector("#wlOk").disabled = true; msg.textContent = "處理中…";
      try {
        const t = await remove(code); close(); toast(t);
        if (view === "stock" && window.LIVE) try { LIVE.openStock(code); } catch (e) {}
      } catch (e) { msg.className = "wl-msg err"; msg.textContent = e.message || String(e); box.querySelector("#wlOk").disabled = false; }
    };
  }

  function openToken(back) {
    const box = modal(`
      <h3>同步設定：GitHub 權杖</h3>
      <div class="note" style="line-height:1.6">
        權杖讓網站能改 repo 裡的 <code>watchlist.json</code>，並觸發「每日抓股價」補資料。只存在這台裝置的瀏覽器。<br>
        建立方式：GitHub → Settings → Developer settings → Fine-grained tokens → Generate new token<br>
        ・Repository access：Only select repositories → <b>stock-tracker</b><br>
        ・Permissions → Repository → <b>Contents：Read and write</b>（其他不用開）
      </div>
      <input type="password" id="wlTok" placeholder="github_pat_…" autocomplete="off" style="margin-top:10px">
      <div class="wl-msg" id="wlMsg"></div>
      <div class="wl-row">${token() ? '<button id="wlDel">清除權杖</button>' : ""}<button id="wlCancel">返回</button><button id="wlOk" class="pri">儲存並測試</button></div>`);
    const $b = s => box.querySelector(s);
    $b("#wlCancel").onclick = () => back ? back() : close();
    const del = $b("#wlDel"); if (del) del.onclick = () => { try { localStorage.removeItem(LS_TOK); } catch (e) {} toast("已清除權杖"); back ? back() : close(); };
    $b("#wlOk").onclick = async () => {
      const v = $b("#wlTok").value.trim(), msg = $b("#wlMsg");
      if (!v) { msg.className = "wl-msg err"; msg.textContent = "請貼上權杖"; return; }
      const old = token();
      try { localStorage.setItem(LS_TOK, v); } catch (e) {}
      msg.className = "wl-msg"; msg.textContent = "測試中…";
      try {
        const r = await gh("GET", "");
        if (!r.permissions || !r.permissions.push) throw new Error("權杖沒有寫入權限，請把 Contents 設成 Read and write");
        msg.textContent = "✅ 可以寫入 " + REPO;
        await syncPending().catch(e => { throw new Error("權杖可用，但同步本機變更失敗：" + e.message); });
        toast("GitHub 權杖已設定，本機加入的股票已同步");
        back ? back() : close();
      } catch (e) {
        try { old ? localStorage.setItem(LS_TOK, old) : localStorage.removeItem(LS_TOK); } catch (x) {}
        msg.className = "wl-msg err"; msg.textContent = e.message || String(e);
      }
    };
  }

  const isWatched = code => { const s = typeof DB !== "undefined" && DB && DB.stocks[code]; return !!(s && !s.hidden && s.market !== "IDX" && s.history && s.history.length); };
  const isLocal = code => !!(LOC.add[code] && !LOC.add[code].synced);

  window.WL = { apply, openAdd, quickAdd, openRemove, openToken, isWatched, isLocal, resolve, refresh };
  // 萬一股價資料比這支程式先載完，就自己補套用一次
  if (typeof DB !== "undefined" && DB && DB.stocks && Object.keys(DB.stocks).length) apply().then(refresh);
})();
