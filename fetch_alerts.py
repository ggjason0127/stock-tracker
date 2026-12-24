"""
處置股、注意股 → data/alerts.json

來源（每類都試多個網址，取第一個抓得到的）：
  上市：證交所 OpenAPI announcement/punish、announcement/notice，或網站版 rwd
  上櫃：櫃買中心 OpenAPI，或網站版 bulletin

輸出：
{
  "updated": "2026-12-24 19:40",
  "punish": {"2049": {"name":..,"ex":"TWSE","start":"2026-12-22","end":"2027-01-06","reason":..,"measure":..}},
  "notice": {"5388": {"name":..,"ex":"TWSE","date":"2026-12-23","info":..}}
}
處置股只留「處置期間還沒結束」的；注意股只留最近一個公告日（近 3 個交易日內）。
"""
from __future__ import annotations

import datetime as dt
import json
import re
import sys
import time
import urllib.request
from pathlib import Path

DATA = Path(__file__).parent / "data"
TPE = dt.timezone(dt.timedelta(hours=8))
UA = {"User-Agent": "Mozilla/5.0 (stock-tracker; +https://github.com/ggjason0127/stock-tracker)",
      "Accept": "application/json"}

SRC = {
    ("punish", "TWSE"): [
        "https://openapi.twse.com.tw/v1/announcement/punish",
        "https://www.twse.com.tw/rwd/zh/announcement/punish?response=json",
    ],
    ("notice", "TWSE"): [
        "https://openapi.twse.com.tw/v1/announcement/notice",
        "https://www.twse.com.tw/rwd/zh/announcement/notice?response=json",
    ],
    ("punish", "TPEx"): [
        "https://www.tpex.org.tw/openapi/v1/tpex_disposal_information",
        "https://www.tpex.org.tw/www/zh-tw/bulletin/disposal?response=json",
    ],
    ("notice", "TPEx"): [
        "https://www.tpex.org.tw/openapi/v1/tpex_trading_warning_information",
        "https://www.tpex.org.tw/www/zh-tw/bulletin/attention?response=json",
    ],
}


def get_json(url, retries=2):
    last = None
    for i in range(retries):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=40) as r:
                raw = r.read().decode("utf-8-sig")
            return json.loads(raw)
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(2 + i * 3)
    raise RuntimeError(f"{url}: {last}")


def to_rows(j):
    """OpenAPI（list[dict]）或網站版（fields + data / tables）→ list[dict]"""
    if isinstance(j, list):
        return [r for r in j if isinstance(r, dict)]
    if not isinstance(j, dict):
        return []
    out = []
    blocks = []
    if j.get("fields") and j.get("data") is not None:
        blocks.append((j["fields"], j["data"]))
    for t in j.get("tables") or []:
        if isinstance(t, dict) and t.get("fields") and t.get("data") is not None:
            blocks.append((t["fields"], t["data"]))
    for fields, data in blocks:
        for r in data:
            if isinstance(r, list):
                out.append(dict(zip(fields, r)))
            elif isinstance(r, dict):
                out.append(r)
    for k in ("aaData", "data"):
        if not out and isinstance(j.get(k), list) and j[k] and isinstance(j[k][0], dict):
            out = j[k]
    return out


def find(row, *subs, exclude=()):
    """第一個 key 含有任一子字串的欄位值（不分大小寫）"""
    for s in subs:
        for k, v in row.items():
            kl = str(k).lower()
            if s.lower() in kl and not any(x.lower() in kl for x in exclude):
                return v
    return None


TAG = re.compile(r"<[^>]+>")
ROC = re.compile(r"(?<!\d)(\d{3,4})(\d{2})(\d{2})(?!\d)|(\d{2,4})\s*[/.\-年]\s*(\d{1,2})\s*[/.\-月]\s*(\d{1,2})")


def clean(v):
    return re.sub(r"\s+", " ", TAG.sub("", str(v or ""))).strip()


def dates_in(s):
    out = []
    for g in ROC.findall(clean(s)):
        y, m, d = (g[0], g[1], g[2]) if g[0] else (g[3], g[4], g[5])
        y = int(y)
        if y < 1911:
            y += 1911
        try:
            out.append(dt.date(y, int(m), int(d)))
        except ValueError:
            pass
    return out


def zh_num(s):
    """'二'→2、'二十'→20、'二十五'→25；阿拉伯數字原樣"""
    if s.isdigit():
        return s
    d = dict(zip("一二三四五六七八九", range(1, 10)))
    if "十" in s:
        a, _, b = s.partition("十")
        return str((d.get(a, 1) if a else 1) * 10 + d.get(b, 0))
    return str(d.get(s, s))


def norm_code(v):
    m = re.match(r"\s*([0-9A-Z]{4,6})", clean(v))
    return m.group(1) if m else None


def parse_punish(rows, ex, today):
    out = {}
    for r in rows:
        code = norm_code(find(r, "code", "代號", exclude=("name",)))
        if not code:
            continue
        period = find(r, "period", "期間", "起迄", "處置起")
        ds = dates_in(period) if period else []
        if len(ds) < 2:
            continue
        start, end = min(ds), max(ds)
        if end < today:
            continue
        full = " ".join(clean(v) for v in r.values())
        tips = []
        lvl = re.search(r"第[一二三四五六七八九十\d]+次處置", full)
        if lvl:
            tips.append(lvl.group(0))
        mm = re.search(r"每\s*([一二三四五六七八九十廿\d]+)\s*分鐘", full)
        if mm:
            tips.append(f"每{zh_num(mm.group(1))}分鐘撮合")
        if "預收" in full:
            tips.append("需預收款券")
        out[code] = {
            "summary": "、".join(dict.fromkeys(tips)),
            "name": clean(find(r, "name", "名稱")),
            "ex": ex,
            "start": start.isoformat(), "end": end.isoformat(),
            "reason": clean(find(r, "reason", "原因", "條件"))[:120],
            "measure": clean(find(r, "condition", "measure", "措施", "內容", "處置方式"))[:160],
            "detail": clean(find(r, "detail", "說明"))[:200],
        }
    return out


def parse_notice(rows, ex, today):
    out = {}
    for r in rows:
        code = norm_code(find(r, "code", "代號", exclude=("name",)))
        if not code:
            continue
        ds = dates_in(find(r, "date", "日期") or "")
        d = max(ds) if ds else today
        info = clean(find(r, "trading", "info", "注意交易資訊", "累計", "內容", "原因"))[:160]
        prev = out.get(code)
        if prev and prev["date"] >= d.isoformat():
            continue
        out[code] = {"name": clean(find(r, "name", "名稱")), "ex": ex, "date": d.isoformat(), "info": info}
    if out:  # 只留最近一個公告日（且不早於 5 天前）
        last = max(v["date"] for v in out.values())
        floor = (today - dt.timedelta(days=5)).isoformat()
        out = {k: v for k, v in out.items() if v["date"] == last and v["date"] >= floor}
    return out


def main():
    DATA.mkdir(exist_ok=True)
    now = dt.datetime.now(TPE)
    today = now.date()
    path = DATA / "alerts.json"
    old = {}
    if path.exists():
        try:
            old = json.loads(path.read_text("utf-8"))
        except Exception:  # noqa: BLE001
            old = {}
    res = {"punish": {}, "notice": {}}
    ok = {}
    for (kind, ex), urls in SRC.items():
        for u in urls:
            try:
                rows = to_rows(get_json(u))
            except Exception as e:  # noqa: BLE001
                print(f"  ⚠ {kind}/{ex} {u}: {e}", file=sys.stderr)
                continue
            print(f"  {kind}/{ex}: {len(rows)} 列 ← {u}")
            for r in rows[:2]:
                print("    例:", json.dumps({k: str(v)[:60] for k, v in r.items()}, ensure_ascii=False))
            parsed = (parse_punish if kind == "punish" else parse_notice)(rows, ex, today)
            # 0 筆可能是「今天真的沒有」也可能是來源還沒更新 → 先試下一個來源，都沒有才算 0
            ok[(kind, ex)] = True
            if parsed:
                res[kind].update(parsed)
                break
    # 某個來源整個失敗時，沿用上次的資料（處置股仍要在期間內）
    for (kind, ex) in SRC:
        if ok.get((kind, ex)):
            continue
        for c, v in (old.get(kind) or {}).items():
            if v.get("ex") != ex:
                continue
            if kind == "punish" and v.get("end", "") < today.isoformat():
                continue
            res[kind].setdefault(c, v)
    path.write_text(json.dumps({"updated": now.strftime("%Y-%m-%d %H:%M"), **res},
                               ensure_ascii=False, separators=(",", ":")), "utf-8")
    print(f"處置股 {len(res['punish'])} 檔、注意股 {len(res['notice'])} 檔")


if __name__ == "__main__":
    main()
