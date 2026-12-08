#!/usr/bin/env python3
"""
券商分點進出（MoneyDJ 分點明細）每日抓取

設定：branches.json  [{"id":"9B2n","broker":"9B00","name":"台新西松"}]
輸出：data/branch/<id>.json
  {"id","name","updated","days":{"2026-12-07":{"buy":[...],"sell":[...]}}}
  每列：{"code","name","buyAmt","sellAmt","net"（仟元）,"buyLots","sellLots","netLots"（張）}
同時保留最新一次的原始網頁 data/branch/_raw_<id>_<c>.html 方便除錯。
"""
import datetime as dt
import html as htmlmod
import json
import pathlib
import re
import sys
import time
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent
OUT = ROOT / "data" / "branch"
TPE = dt.timezone(dt.timedelta(hours=8))
KEEP_DAYS = 250
HOSTS = ["https://concords.moneydj.com", "https://fubon-ebrokerdj.fbs.com.tw", "https://jsjustweb.jihsun.com.tw"]
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
      "Accept-Language": "zh-TW,zh;q=0.9"}


def hexid(s):
    return "".join(f"{ord(ch):04x}" for ch in s)


def fetch(broker, bid, c, d=1):
    last = None
    for host in HOSTS:
        url = f"{host}/z/zg/zgb/zgb0.djhtm?a={broker}&b={hexid(bid)}&c={c}&d={d}"
        for i in range(2):
            try:
                with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=40) as r:
                    raw = r.read()
                for enc in ("cp950", "big5", "utf-8"):
                    try:
                        txt = raw.decode(enc)
                        break
                    except UnicodeDecodeError:
                        txt = None
                if txt is None:
                    txt = raw.decode("cp950", "replace")
                if "差額" in txt or "買超" in txt:
                    return txt, url
                last = RuntimeError("頁面沒有分點表格")
            except Exception as e:  # noqa: BLE001
                last = e
            time.sleep(2 + 2 * i)
    raise RuntimeError(f"{broker}/{bid} c={c}: {last}")


def num(s):
    s = re.sub(r"<[^>]+>", "", s or "")
    s = htmlmod.unescape(s).replace(",", "").replace("\xa0", "").strip()
    if not re.fullmatch(r"-?\d+(\.\d+)?", s):
        return None
    return float(s)


def stock_of(cell):
    m = re.search(r"GenLink2stk\(\s*'(?:AS)?([0-9A-Za-z]+)'\s*,\s*'([^']*)'", cell)
    if m:
        return m.group(1).upper(), m.group(2).strip()
    m = re.search(r"(?:a=|stk=|stkid=|StockID=)([0-9]{4,6}[A-Z]?)", cell)
    text = htmlmod.unescape(re.sub(r"<[^>]+>", "", cell)).replace("\xa0", " ").strip()
    if m:
        return m.group(1), re.sub(r"^" + m.group(1), "", text).strip()
    m = re.match(r"^([0-9]{4,6}[A-Z]?)\s*(.*)$", text)
    if m:
        return m.group(1), m.group(2).strip()
    return None, text


def parse(txt):
    """回傳 (日期, 買超列表, 賣超列表)；每列 (code, name, buy, sell, net)"""
    dm = re.search(r"資料日期[：:]\s*(\d{4})/?(\d{2})/?(\d{2})", txt)
    date = f"{dm.group(1)}-{dm.group(2)}-{dm.group(3)}" if dm else None
    buy, sell = [], []
    section = "buy"
    pos = 0
    for m in re.finditer(r"<tr[^>]*>(.*?)</tr>", txt, re.S | re.I):
        seg = txt[pos:m.start()]
        pos = m.end()
        if "賣超" in seg and "買超" not in seg:
            section = "sell"
        body = m.group(1)
        cells = re.findall(r"<td[^>]*>(.*?)</td>", body, re.S | re.I)
        if not cells:
            continue
        if re.search(r">\s*賣超\s*<", body) and not re.search(r">\s*買超\s*<", body):
            section = "sell"
        chunks, k = [], 0
        while k < len(cells):
            code, name = stock_of(cells[k])
            nums = [num(x) for x in cells[k + 1:k + 4]]
            if (code or name) and len(nums) == 3 and all(v is not None for v in nums) and not re.search(r"買進|賣出|差額|名稱", name or ""):
                chunks.append((code, name, *nums))
                k += 4
            else:
                k += 1
        if len(chunks) >= 2:
            buy.append(chunks[0]); sell.append(chunks[1])
        elif len(chunks) == 1:
            ch = chunks[0]
            (sell if (section == "sell" or ch[4] < 0) else buy).append(ch)
    return date, buy, sell


def merge(amt, lots):
    """金額表＋張數表合併成一列一檔"""
    out = {}
    for src, key in ((amt, "Amt"), (lots, "Lots")):
        for code, name, b, s, n in src:
            k = code or name
            r = out.setdefault(k, {"code": code, "name": name})
            r["buy" + key], r["sell" + key] = b, s
            r["net" if key == "Amt" else "netLots"] = n
    return out


def run_branch(cfg):
    bid, broker, name = cfg["id"], cfg["broker"], cfg.get("name", cfg["id"])
    OUT.mkdir(parents=True, exist_ok=True)
    res = {}
    for c in ("B", "E"):           # B = 金額（仟元）、E = 張數
        txt, url = fetch(broker, bid, c)
        (OUT / f"_raw_{bid}_{c}.html").write_text(txt, "utf-8")
        res[c] = parse(txt)
        print(f"  {name} c={c}: 日期 {res[c][0]}，買超 {len(res[c][1])} 檔、賣超 {len(res[c][2])} 檔")
    date = res["B"][0] or res["E"][0] or dt.datetime.now(TPE).strftime("%Y-%m-%d")
    rows = merge(res["B"][1] + res["B"][2], res["E"][1] + res["E"][2])
    if not rows:
        raise RuntimeError("解析不到任何股票，請看 _raw 檔")
    lst = list(rows.values())
    buy = sorted([r for r in lst if (r.get("net") or r.get("netLots") or 0) > 0], key=lambda r: -(r.get("net") or 0))
    sell = sorted([r for r in lst if (r.get("net") or r.get("netLots") or 0) < 0], key=lambda r: (r.get("net") or 0))
    f = OUT / f"{bid}.json"
    cur = json.loads(f.read_text("utf-8")) if f.exists() else {}
    days = cur.get("days", {})
    days[date] = {"buy": buy, "sell": sell}
    days = dict(sorted(days.items(), reverse=True)[:KEEP_DAYS])
    f.write_text(json.dumps({"id": bid, "broker": broker, "name": name, "unit": "金額：仟元；張數：張",
                             "updated": dt.datetime.now(TPE).strftime("%Y-%m-%d %H:%M"), "days": days},
                            ensure_ascii=False, separators=(",", ":")), "utf-8")
    print(f"✓ {name} {date}：買超 {len(buy)}、賣超 {len(sell)}")


def main():
    cfgs = json.loads((ROOT / "branches.json").read_text("utf-8"))
    bad = 0
    for cfg in cfgs:
        try:
            run_branch(cfg)
        except Exception as e:  # noqa: BLE001
            bad += 1
            print(f"⚠ {cfg.get('name')}: {e}", file=sys.stderr)
        time.sleep(2)
    if bad == len(cfgs):
        sys.exit(1)


if __name__ == "__main__":
    main()
