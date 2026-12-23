#!/usr/bin/env python3
"""
全市場資料（給網站的「搜尋」與「全市場」用）

  data/market_tw.json   全部上市＋上櫃股票／ETF 當日收盤、漲跌、成交量、本益比、股價淨值比、殖利率
  data/symbols.json     搜尋用代號清單：台股（上市、上櫃）＋美股（SEC 公司清單＋常用 ETF／指數）
  data/fs/<代號>.json   台股最新財報（官方 OpenAPI 綜合損益表＋資產負債表，逐季累積保留 8 季）

只用 Python 標準函式庫。
"""
import datetime as dt
import json
import pathlib
import re
import sys
import time
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent
DATA = ROOT / "data"
FSDIR = DATA / "fs"
TPE = dt.timezone(dt.timedelta(hours=8))
UA = {"User-Agent": "Mozilla/5.0 (daily-stock-tracker; ggjason0127@users.noreply.github.com)", "Accept": "application/json"}

TWSE_DAY = "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL"
TPEX_DAY = "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes"
TWSE_PE = "https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL"
TPEX_PE = "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_peratio_analysis"
SEC_TICKERS = "https://www.sec.gov/files/company_tickers_exchange.json"

# 綜合損益表 t187ap06、資產負債表 t187ap07；後綴為產業別（一般業、金控、證券、金融、保險、異業）
IND = {"ci": "一般業", "fh": "金控業", "bd": "證券期貨業", "basi": "金融業", "ins": "保險業", "mim": "異業"}
FS_SRC = [
    ("TWSE", "is", "https://openapi.twse.com.tw/v1/opendata/t187ap06_L_{}"),
    ("TWSE", "bs", "https://openapi.twse.com.tw/v1/opendata/t187ap07_L_{}"),
    ("TPEx", "is", "https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap06_O_{}"),
    ("TPEx", "bs", "https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap07_O_{}"),
]
META = {"出表日期", "年度", "季別", "公司代號", "公司名稱", "Date", "Year", "Season", "SecuritiesCompanyCode", "CompanyName"}

US_EXTRA = [
    ("^GSPC", "S&P 500 指數", "INDEX"), ("^IXIC", "Nasdaq 綜合指數", "INDEX"), ("^DJI", "道瓊工業指數", "INDEX"),
    ("^SOX", "費城半導體指數", "INDEX"), ("^VIX", "VIX 恐慌指數", "INDEX"), ("^TWII", "台灣加權指數", "INDEX"),
    ("SPY", "SPDR S&P 500 ETF", "NYSE Arca"), ("VOO", "Vanguard S&P 500 ETF", "NYSE Arca"), ("QQQ", "Invesco QQQ", "Nasdaq"),
    ("VTI", "Vanguard Total Stock Market ETF", "NYSE Arca"), ("SOXX", "iShares Semiconductor ETF", "Nasdaq"),
    ("SMH", "VanEck Semiconductor ETF", "Nasdaq"), ("DIA", "SPDR Dow Jones ETF", "NYSE Arca"), ("IWM", "iShares Russell 2000 ETF", "NYSE Arca"),
    ("TLT", "iShares 20+ Year Treasury Bond ETF", "Nasdaq"), ("CIBR", "First Trust Cybersecurity ETF", "Nasdaq"),
    ("HACK", "Amplify Cybersecurity ETF", "NYSE Arca"), ("BUG", "Global X Cybersecurity ETF", "Nasdaq"),
]


def get_json(url, retries=3, headers=UA):
    last = None
    for i in range(retries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=40) as r:
                return json.loads(r.read().decode("utf-8-sig"))
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(2 * (i + 1))
    raise RuntimeError(f"{url}: {last}")


def num(x):
    if x is None:
        return None
    s = str(x).replace(",", "").replace("+", "").strip()
    if s in ("", "-", "--", "---", "X", "N/A", "除權息", "除息", "除權"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def find(row, *keys):
    for k in keys:
        if k in row and row[k] not in (None, ""):
            return row[k]
    for k in keys:
        for rk, v in row.items():
            if k.lower() in rk.lower() and v not in (None, ""):
                return v
    return None


def roc_date(s):
    s = re.sub(r"\D", "", str(s or ""))
    if len(s) == 7:
        return f"{int(s[:3]) + 1911}-{s[3:5]}-{s[5:]}"
    if len(s) == 8:
        return f"{s[:4]}-{s[4:6]}-{s[6:]}"
    return None


CODE_RE = re.compile(r"^(\d{4}|\d{4}[A-Z]|00\d{2,4}[A-Z]?)$")


def r2(x):
    return None if x is None else round(x, 4)


# ---------------- 台股當日行情 ----------------
TWSE_RWD_DAY = ["https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?type=ALLBUT0999&response=json",
                "https://www.twse.com.tw/exchangeReport/MI_INDEX?type=ALLBUT0999&response=json",
                "https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY_ALL?response=json"]
TWSE_RWD_PE = "https://www.twse.com.tw/rwd/zh/afterTrading/BWIBBU_ALL?response=json"


def rwd_rows(url):
    """證交所網站版（rwd）JSON → 跟 OpenAPI 一樣的 list[dict]。收盤後約 14:30 就更新，OpenAPI 常晚到隔天早上。"""
    if isinstance(url, (list, tuple)):
        last = None
        for u in url:
            try:
                return rwd_rows(u)
            except Exception as e:  # noqa: BLE001
                last = e
                print(f"  rwd {u.split('/')[-1][:40]}: {e}", file=sys.stderr)
        raise RuntimeError(last)
    j = get_json(url, retries=1)
    if str(j.get("stat", "")).upper() not in ("OK", ""):
        raise RuntimeError(j.get("stat"))
    fields, data = j.get("fields"), j.get("data")
    if not fields or not data:
        for t in j.get("tables") or []:
            if t.get("fields") and "證券代號" in t["fields"] and "收盤價" in t["fields"]:
                fields, data = t["fields"], t.get("data")
                break
    if not fields or not data:
        raise RuntimeError("rwd 無資料")
    d = str(j.get("date") or "")
    roc = f"{int(d[:4]) - 1911}{d[4:6]}{d[6:8]}" if len(d) == 8 else ""
    out = []
    for r in data:
        x = dict(zip(fields, r))
        x = {k.replace("(%)", "").strip(): v for k, v in x.items()}
        sign = str(x.pop("漲跌(+/-)", "") or "")
        if "漲跌價差" in x and "-" in sign and not str(x["漲跌價差"]).strip().startswith("-"):
            x["漲跌價差"] = "-" + str(x["漲跌價差"]).strip()
        if roc:
            x["日期"] = roc
        out.append(x)
    return out


def twse_best(openapi_url, rwd_url):
    """OpenAPI 與網站版各抓一次，取資料日期較新的那份"""
    best, best_d = None, ""
    for kind, f in (("rwd", lambda: rwd_rows(rwd_url)), ("openapi", lambda: get_json(openapi_url))):
        try:
            data = f()
        except Exception as e:  # noqa: BLE001
            print(f"⚠ TWSE {kind}: {e}", file=sys.stderr)
            continue
        ds = [roc_date(find(r, "Date", "資料日期", "日期")) for r in data[:50]]
        d = max([x for x in ds if x] or [""])
        print(f"TWSE {kind}: {len(data)} 筆，日期 {d or '?'}")
        if best is None or d > best_d:
            best, best_d = data, d
    if best is None:
        raise RuntimeError("TWSE 兩個來源都失敗")
    return best


def market_tw():
    rows, dates = {}, {}
    for url, ex in ((TWSE_DAY, "TWSE"), (TPEX_DAY, "TPEx")):
        try:
            data = twse_best(TWSE_DAY, TWSE_RWD_DAY) if ex == "TWSE" else get_json(url)
        except Exception as e:  # noqa: BLE001
            print(f"⚠ {ex} 行情: {e}", file=sys.stderr)
            continue
        for r in data:
            code = str(find(r, "Code", "SecuritiesCompanyCode", "證券代號", "代號") or "").strip()
            if not CODE_RE.match(code):
                continue
            c = num(find(r, "ClosingPrice", "Close", "收盤價", "收盤"))
            chg = num(find(r, "Change", "漲跌價差", "漲跌"))
            d = roc_date(find(r, "Date", "資料日期", "日期"))
            if d:
                dates[ex] = max(dates.get(ex, d), d)
            rows[code] = {
                "n": str(find(r, "Name", "CompanyName", "證券名稱", "名稱") or "").strip(), "m": ex,
                "c": c, "chg": chg,
                "o": num(find(r, "OpeningPrice", "Open", "開盤價", "開盤")),
                "h": num(find(r, "HighestPrice", "High", "最高價", "最高")),
                "l": num(find(r, "LowestPrice", "Low", "最低價", "最低")),
                "v": num(find(r, "TradeVolume", "TradingShares", "成交股數")),
                "val": num(find(r, "TradeValue", "TransactionAmount", "成交金額")),
            }
    for url, ex in ((TWSE_PE, "TWSE"), (TPEX_PE, "TPEx")):
        try:
            for r in (twse_best(TWSE_PE, TWSE_RWD_PE) if ex == "TWSE" else get_json(url)):
                code = str(find(r, "Code", "SecuritiesCompanyCode", "證券代號", "股票代號") or "").strip()
                if code in rows:
                    rows[code]["pe"] = num(find(r, "PEratio", "PriceEarningRatio", "本益比"))
                    rows[code]["pb"] = num(find(r, "PBratio", "PriceBookRatio", "股價淨值比"))
                    rows[code]["dy"] = num(find(r, "DividendYield", "YieldRatio", "殖利率"))
        except Exception as e:  # noqa: BLE001
            print(f"⚠ {ex} 本益比: {e}", file=sys.stderr)
    out = []
    for code, x in sorted(rows.items()):
        base = (x["c"] - x["chg"]) if x["c"] is not None and x["chg"] is not None else None
        pct = round(x["chg"] / base * 100, 2) if base else None
        out.append([code, x["n"], x["m"], r2(x["c"]), r2(x["chg"]), pct, r2(x["o"]), r2(x["h"]), r2(x["l"]),
                    x["v"], x["val"], x.get("pe"), x.get("pb"), x.get("dy")])
    return out, dates


# ---------------- 台股最新財報（官方 OpenAPI） ----------------
def statements_tw():
    got = {}  # code -> period -> {"is":{}, "bs":{}, "ind":..., "n":...}
    for ex, kind, tpl in FS_SRC:
        for suf, ind in IND.items():
            url = tpl.format(suf)
            try:
                data = get_json(url, retries=2)
            except Exception as e:  # noqa: BLE001
                print(f"  · 略過 {ex} {kind} {suf}: {e}", file=sys.stderr)
                continue
            n = 0
            for r in data or []:
                code = str(find(r, "公司代號", "SecuritiesCompanyCode") or "").strip()
                y, q = num(find(r, "年度", "Year")), num(find(r, "季別", "Season"))
                if not code or not y or not q:
                    continue
                y = int(y) + (1911 if y < 1911 else 0)
                per = f"{y}Q{int(q)}"
                vals = {}
                for k, v in r.items():
                    if k in META:
                        continue
                    nv = num(v)
                    if nv is not None:
                        vals[k.strip()] = nv
                if not vals:
                    continue
                slot = got.setdefault(code, {}).setdefault(per, {"ind": ind, "n": str(find(r, "公司名稱", "CompanyName") or "")})
                slot[kind] = vals
                n += 1
            print(f"  ✓ {ex} {kind} {ind}: {n} 筆")
    FSDIR.mkdir(parents=True, exist_ok=True)
    changed = 0
    for code, pers in got.items():
        f = FSDIR / f"{code}.json"
        cur = {}
        if f.exists():
            try:
                cur = json.loads(f.read_text("utf-8"))
            except Exception:  # noqa: BLE001
                cur = {}
        q = cur.get("q", {})
        name = cur.get("name", "")
        for per, slot in pers.items():
            old = q.get(per, {})
            q[per] = {"ind": slot["ind"], "is": slot.get("is", old.get("is", {})), "bs": slot.get("bs", old.get("bs", {}))}
            name = slot.get("n") or name
        keep = dict(sorted(q.items(), reverse=True)[:8])
        new = {"code": code, "name": name, "unit": "千元（EPS 為元）", "basis": "損益表為年初至該季累計數；來源：證交所／櫃買中心 OpenAPI", "q": keep}
        if new != cur:
            f.write_text(json.dumps(new, ensure_ascii=False, separators=(",", ":")), "utf-8")
            changed += 1
    print(f"財報：{len(got)} 家有資料，更新 {changed} 個檔案")


# ---------------- 美股代號清單 ----------------
def get_text(url, headers):
    with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=40) as r:
        return r.read().decode("utf-8", "replace")


def symbols_us():
    out, seen = [], set()
    sec_ua = {"User-Agent": "stock-tracker ggjason0127@users.noreply.github.com", "Accept": "application/json"}
    try:
        js = get_json(SEC_TICKERS, headers=sec_ua)
        ix = {k: i for i, k in enumerate(js.get("fields", []))}
        for row in js.get("data", []):
            t, n, e = row[ix["ticker"]], row[ix["name"]], row[ix["exchange"]]
            if t and e and e.upper() != "OTC" and t not in seen:
                seen.add(t); out.append([t, n, e])
        print(f"SEC 清單：{len(out)}")
    except Exception as e:  # noqa: BLE001
        print(f"⚠ SEC 清單: {e}", file=sys.stderr)
    # 備援／補充：Nasdaq Trader 代號目錄（含 ETF）
    for url, exch in (("https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqlisted.txt", "Nasdaq"),
                      ("https://www.nasdaqtrader.com/dynamic/SymDir/otherlisted.txt", None)):
        try:
            lines = get_text(url, {"User-Agent": UA["User-Agent"]}).splitlines()
            head = lines[0].split("|")
            n0 = 0
            for ln in lines[1:]:
                f = dict(zip(head, ln.split("|")))
                t = (f.get("Symbol") or f.get("ACT Symbol") or "").strip()
                if not t or f.get("Test Issue") == "Y" or "File Creation" in ln or "$" in t:
                    continue
                t = t.replace(".", "-")
                if t in seen:
                    continue
                name = (f.get("Security Name") or "").split(" - ")[0].strip()
                ex = exch or {"N": "NYSE", "A": "NYSE American", "P": "NYSE Arca", "Z": "Cboe", "V": "IEX"}.get(f.get("Exchange"), "US")
                seen.add(t); out.append([t, name, ex]); n0 += 1
            print(f"Nasdaq Trader {exch or 'other'}：新增 {n0}")
        except Exception as e:  # noqa: BLE001
            print(f"⚠ Nasdaq Trader: {e}", file=sys.stderr)
    for t, n, e in US_EXTRA:
        if t not in seen:
            out.append([t, n, e])
    out.sort(key=lambda x: x[0])
    return out if len(out) > len(US_EXTRA) else None


def main():
    DATA.mkdir(exist_ok=True)
    now = dt.datetime.now(TPE).strftime("%Y-%m-%d %H:%M")
    tw, dates = market_tw()
    if tw:
        (DATA / "market_tw.json").write_text(json.dumps({
            "updated": now, "dates": dates,
            "cols": ["code", "name", "mkt", "close", "chg", "pct", "open", "high", "low", "vol", "value", "pe", "pb", "dy"],
            "rows": tw}, ensure_ascii=False, separators=(",", ":")), "utf-8")
        print(f"台股行情：{len(tw)} 檔 {dates}")
    sym_path = DATA / "symbols.json"
    old = {}
    if sym_path.exists():
        try:
            old = json.loads(sym_path.read_text("utf-8"))
        except Exception:  # noqa: BLE001
            old = {}
    us = symbols_us() or old.get("us") or [[t, n, e] for t, n, e in US_EXTRA]
    twl = [[r[0], r[1], r[2]] for r in tw] or old.get("tw", [])
    sym_path.write_text(json.dumps({"updated": now, "tw": twl, "us": us}, ensure_ascii=False, separators=(",", ":")), "utf-8")
    print(f"代號清單：台股 {len(twl)}、美股 {len(us)}")
    try:
        statements_tw()
    except Exception as e:  # noqa: BLE001
        print(f"⚠ 財報: {e}", file=sys.stderr)


if __name__ == "__main__":
    main()
