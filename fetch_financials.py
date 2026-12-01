#!/usr/bin/env python3
"""
毛利率、研發費用率、營益率 → data/financials.json（網站估值模型的「毛利率與研發費用」）

台股：公開資訊觀測站 Inline XBRL 財報（mopsov t164sb01），取營業收入、營業毛利、研究發展費用、營業利益
      期間：最新一季單季、去年同季、今年累計（第四季財報只有全年）
美股：Yahoo Finance fundamentals-timeseries 季資料：最新一季、去年同季、近四季
每檔只在有新一季財報可能公布時才重抓，平常直接用快取。只用 Python 標準函式庫。
"""
import datetime as dt
import json
import pathlib
import re
import sys
import time
import urllib.parse

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from fetch_estimates import TPE, UA_WEB, Yahoo, http_get, num, ttm_quarter_end  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parent
OUT = ROOT / "data" / "financials.json"
XBRL = "https://mopsov.twse.com.tw/server-java/t164sb01?step=1&CO_ID={code}&SYEAR={y}&SSEASON={q}&REPORT_ID={r}"
TAGS = {  # 依優先順序
    "rev": ["Revenue", "OperatingRevenue", "Revenues"],
    "gp": ["GrossProfit", "GrossProfitLossFromOperationsNet", "GrossProfitLossFromOperations"],
    "rd": ["ResearchAndDevelopmentExpense"],
    "op": ["ProfitLossFromOperatingActivities", "OperatingIncomeLoss"],
}
QS = {1: ("01-01", "03-31"), 2: ("04-01", "06-30"), 3: ("07-01", "09-30"), 4: ("10-01", "12-31")}


# ---------------- 台股：Inline XBRL ----------------
def parse_ixbrl(text):
    ctx = {}
    for m in re.finditer(r"<xbrli:context\b[^>]*\bid=[\"']([^\"']+)[\"'][^>]*>(.*?)</xbrli:context>", text, re.S | re.I):
        cid, body = m.groups()
        if "segment" in body.lower() or "scenario" in body.lower():
            continue
        s = re.search(r"<xbrli:startDate>\s*([\d-]+)", body)
        e = re.search(r"<xbrli:endDate>\s*([\d-]+)", body)
        if s and e:
            ctx[cid] = (s.group(1), e.group(1))
    facts = {}
    for m in re.finditer(r"<ix:nonFraction\b([^>]*)>(.*?)</ix:nonFraction>", text, re.S | re.I):
        attrs, raw = m.groups()
        nm = re.search(r"\bname=[\"']([^\"']+)", attrs)
        cr = re.search(r"\bcontextRef=[\"']([^\"']+)", attrs)
        if not nm or not cr or cr.group(1) not in ctx:
            continue
        local = nm.group(1).split(":")[-1]
        if not any(local in v for v in TAGS.values()):
            continue
        v = num(re.sub(r"<[^>]+>", "", raw))
        if v is None:
            continue
        sc = re.search(r"\bscale=[\"'](-?\d+)", attrs)
        if sc:
            v *= 10 ** int(sc.group(1))
        if re.search(r"\bsign=[\"']-", attrs):
            v = -v
        facts.setdefault(local, {}).setdefault(ctx[cr.group(1)], v)
    return facts


def pick(facts, key, period):
    for tag in TAGS[key]:
        v = facts.get(tag, {}).get(period)
        if v is not None:
            return v
    return None


def ratios(facts, period):
    rev = pick(facts, "rev", period)
    if not rev:
        return None
    out = {"rev": rev}
    for k, name in (("gp", "gm"), ("rd", "rdr"), ("op", "om")):
        v = pick(facts, k, period)
        if v is not None:
            out[name] = round((abs(v) if k == "rd" else v) / rev, 4)
    return out


def tw_financials(code, y, q):
    for rid in ("C", "A", "B"):  # 合併、個別、個體
        try:
            raw = http_get(XBRL.format(code=code, y=y, q=q, r=rid), headers=UA_WEB, retries=1)
        except Exception:  # noqa: BLE001
            continue
        text = raw.decode("utf-8", errors="ignore")
        if "ix:nonFraction" not in text:
            text = raw.decode("cp950", errors="ignore")
        facts = parse_ixbrl(text)
        if not facts:
            continue
        qs, qe = QS[q]
        res = {"period": f"{y}Q{q}", "src": "公開資訊觀測站 XBRL" + ("（合併）" if rid == "C" else "")}
        for label, per in (("q", (f"{y}-{qs}", f"{y}-{qe}")), ("q_ly", (f"{y-1}-{qs}", f"{y-1}-{qe}")),
                           ("ytd", (f"{y}-01-01", f"{y}-{qe}")), ("ytd_ly", (f"{y-1}-01-01", f"{y-1}-{qe}"))):
            r = ratios(facts, per)
            if r:
                res[label] = r
        if "q" in res or "ytd" in res:
            return res
    return None


def latest_tw_quarter(today):
    ym = ttm_quarter_end(today)  # 例如 '2026-09'
    y, m = map(int, ym.split("-"))
    return y, {3: 1, 6: 2, 9: 3, 12: 4}[m]


def prev_q(y, q):
    return (y, q - 1) if q > 1 else (y - 1, 4)


# ---------------- 美股：Yahoo timeseries ----------------
def us_financials(yahoo, sym):
    types = ["quarterlyTotalRevenue", "quarterlyGrossProfit", "quarterlyResearchAndDevelopment", "quarterlyOperatingIncome"]
    p2 = int(time.time()); p1 = p2 - 3 * 366 * 86400
    url = (f"https://query2.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/{sym}"
           f"?symbol={sym}&type={','.join(types)}&period1={p1}&period2={p2}"
           + (f"&crumb={urllib.parse.quote(yahoo.crumb)}" if yahoo.crumb else ""))
    data = json.loads(http_get(url, headers=UA_WEB, opener=yahoo.opener))
    ser = {}
    for r in (data.get("timeseries") or {}).get("result") or []:
        t = ((r.get("meta") or {}).get("type") or [None])[0]
        for pt in r.get(t) or []:
            if pt and pt.get("reportedValue"):
                ser.setdefault(t, {})[pt["asOfDate"]] = pt["reportedValue"]["raw"]
    rev = ser.get("quarterlyTotalRevenue", {})
    ds = sorted(rev)
    if not ds:
        return None

    def r_for(dates):
        rv = sum(rev[d] for d in dates)
        if not rv:
            return None
        out = {"rev": rv}
        for t, name in (("quarterlyGrossProfit", "gm"), ("quarterlyResearchAndDevelopment", "rdr"),
                        ("quarterlyOperatingIncome", "om")):
            s = ser.get(t, {})
            if all(d in s for d in dates):
                v = sum(s[d] for d in dates)
                out[name] = round((abs(v) if name == "rdr" else v) / rv, 4)
        return out

    res = {"period": ds[-1], "src": "Yahoo Finance"}
    if r_for([ds[-1]]): res["q"] = r_for([ds[-1]])
    if len(ds) >= 5 and r_for([ds[-5]]): res["q_ly"] = r_for([ds[-5]])
    if len(ds) >= 4 and r_for(ds[-4:]): res["ttm"] = r_for(ds[-4:])
    return res if "q" in res else None


def main():
    today = dt.datetime.now(TPE).date()
    wl = json.loads((ROOT / "watchlist.json").read_text(encoding="utf-8"))["stocks"]
    db = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {"stocks": {}}
    st = db.setdefault("stocks", {})
    ly, lq = latest_tw_quarter(today)
    yahoo = None
    got = fails = 0
    for s in wl:
        c, m = s["code"], s.get("market", "TW")
        if m not in ("TW", "US"):
            continue
        cur = st.get(c, {})
        tried = cur.get("tried")
        # 已有資料的 2 天內不重抓；沒資料的（上次失敗）每次執行都重試
        recent = bool(cur.get("period")) and tried and (today - dt.date.fromisoformat(tried)).days < 2
        try:
            if m == "TW":
                if cur.get("period") == f"{ly}Q{lq}" or recent:
                    continue
                res = tw_financials(c, ly, lq)
                if not res and cur.get("period") != "%dQ%d" % prev_q(ly, lq):
                    res = tw_financials(c, *prev_q(ly, lq))  # 最新一季尚未公布或抓不到
            else:
                if recent and cur.get("period"):
                    continue
                if yahoo is None:
                    yahoo = Yahoo()
                    try:
                        yahoo.login()
                    except Exception as e:  # noqa: BLE001
                        print("⚠ Yahoo 登入失敗，略過美股財務:", e, file=sys.stderr)
                res = us_financials(yahoo, c) if yahoo and yahoo.crumb else None
            if res:
                res["tried"] = today.isoformat()
                st[c] = res; got += 1; fails = 0
                q = res.get("q") or res.get("ytd") or {}
                print(f"✓ {c:<6} {res['period']}  毛利率 {q.get('gm')}  研發 {q.get('rdr')}  營益率 {q.get('om')}")
            else:
                cur["tried"] = today.isoformat(); st[c] = cur; fails += 1
                print(f"✗ {c}: 無財報資料", file=sys.stderr)
        except Exception as e:  # noqa: BLE001
            cur["tried"] = today.isoformat(); st[c] = cur; fails += 1
            print(f"✗ {c}: {e}", file=sys.stderr)
        if m == "TW" and fails >= 3:  # 連續失敗多半是被公開資訊觀測站限流，暫停一下
            print("  連續失敗，暫停 30 秒", file=sys.stderr); time.sleep(30); fails = 0
        time.sleep(2.0 if m == "TW" else 0.3)
    db["updated"] = dt.datetime.now(TPE).strftime("%Y-%m-%d %H:%M")
    OUT.write_text(json.dumps(db, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"已寫入 {OUT}（本次更新 {got} 檔）")


if __name__ == "__main__":
    main()
