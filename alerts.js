/* 處置股／注意股標示：讀 data/alerts.json（每日抓股價時更新）
 * ALERT.badge(code)  → 名稱旁的小標籤 HTML（沒有就回空字串）
 * ALERT.detail(code) → 個股頁用的一行說明（處置期間、措施）
 */
(() => {
  let A = { punish: {}, notice: {} };
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const md = s => s ? s.slice(5).replace("-", "/") : "";
  const today = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  const css = document.createElement("style");
  css.textContent = `.tag.al-p{background:#7b3fe4;color:#fff;border-color:#7b3fe4}
    .tag.al-n{background:#f08c00;color:#fff;border-color:#f08c00}
    .al-line{font-size:12.5px;margin-top:4px;color:var(--muted)} .al-line b{color:#7b3fe4} .al-line b.n{color:#f08c00}`;
  document.head.appendChild(css);
  const P = c => { const p = A.punish[c]; return p && p.end >= today() ? p : null; };
  const N = c => A.notice[c] || null;
  function badge(code) {
    const p = P(code), n = N(code);
    let h = "";
    if (p) h += `<span class="tag al-p" title="處置 ${md(p.start)}～${md(p.end)}${p.measure ? "：" + esc(p.measure) : ""}">處置</span>`;
    if (n && !p) h += `<span class="tag al-n" title="注意股 ${md(n.date)}${n.info ? "：" + esc(n.info) : ""}">注意</span>`;
    return h;
  }
  function detail(code) {
    const p = P(code), n = N(code), out = [];
    if (p) out.push(`<b>處置股</b> ${md(p.start)}～${md(p.end)}${p.measure ? "：" + esc(p.measure) : ""}${p.reason ? `（${esc(p.reason)}）` : ""}`);
    if (n) out.push(`<b class="n">注意股</b> ${md(n.date)}${n.info ? "：" + esc(n.info) : ""}`);
    return out.length ? `<div class="al-line">${out.join("<br>")}</div>` : "";
  }
  const ready = fetch("data/alerts.json?t=" + Math.floor(Date.now() / 300e3), { cache: "no-store" })
    .then(r => r.ok ? r.json() : null).then(j => { if (j) A = { punish: j.punish || {}, notice: j.notice || {}, updated: j.updated }; })
    .catch(() => {});
  window.ALERT = { badge, detail, ready, data: () => A };
})();
