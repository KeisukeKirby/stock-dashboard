"""Central CL・Siam Discovery の最新の在庫を計算し、public/consign.json の 2 店の数を置き換える。

  最新の在庫 = 最後に把握している在庫 + Office からの発送 (Zort の Transfer) − その後の販売 (販売表)

  python3 scripts/store_latest.py \
      --consign "Stock VFF Consignment.xlsx"      (Central Chidlom (Department) シートの Balance = 販売を入れた最後の月の月末の在庫)
      --siam Siam_Discover_Stock_30-10-26.xlsx --siam-date 2026-10-30   (Siam Discovery の在庫表とその日付)
      --sales "Sales Record_Coollabo Shop 2026.xlsx"   ("BFT Central CL"・"BFT Siam Dis" シートの半月ごとの販売)
      --transfers transfers.json                  (/api/zort-sales?transfers=1&from=... の結果)
      [--names zort.json]                         (/api/zort の結果。新しい品番の商品名に使う)
      [--siam-count data/store_counts/siam_discovery_YYYYMMDD.json]
                                                  (店舗の在庫表 + その後の毎日の売上報告。下の「店舗の在庫表」)
      [--cl-sales data/store_sales/central_cl_YYYYMM.json]
                                                  (販売表の月末より後の Central CL の売上報告。品番ごとの販売を引く)
      [--xlsx 計算の内訳.xlsx]

  決まり:
    - 発送・販売とも 最後に把握している在庫の日付 の翌日以降 のものを使う
      (Siam の 10/30 の在庫表には 10/30 の発送 SD-202610001 が入っている。12/10 の店舗の在庫表と照らして確認)
    - 販売表の品名は品番に読み替える (VFF の靴: scripts/sales_rate.py の SkuMatcher、靴以外: scripts/dept_sales.py)
    - 同じ商品で品番が 2 つあるもの (例: V-Soul Black の VFF0008(BK,W38) と VFF0008(BK26,W38)) は、
      販売を在庫の多いほうから引く
    - 店舗の在庫表 (--siam-count) があるとき、Siam Discovery は
        数えた品番 = 在庫表の数 − 在庫表の日以降の販売 (sales の date >= 在庫表の date) + 在庫表の日以降の発送
        数えていない品番 (在庫表の写真にないページ) = 上の計算 (販売表の月末まで) − 売上報告の販売すべて
    - 先に scripts/consign.py で consign.json を作ってから実行する (consign.py は 2 店の数をこの計算の前の数に戻す)
"""
import collections
import datetime
import json
import re
import sys
from pathlib import Path

import openpyxl

sys.path.insert(0, str(Path(__file__).resolve().parent))
import dept_sales  # noqa: E402
from sales_rate import SkuMatcher, is_shoe_text  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
CONSIGN = ROOT / "public" / "consign.json"
CL, SD = "Central CL (Department)", "Siam Discovery"
CODE = re.compile(r"^[A-Z]{2,4}\d{2,4}\(.+\)$")
N = lambda s: re.sub(r"[^A-Z0-9]", "", str(s).upper())


def arg(args, k, default=None):
    return args[args.index(k) + 1] if k in args else default


def fix_code(c):
    c = str(c or "").strip()
    return c + ")" if c.count("(") > c.count(")") else c


def read_names(args):
    out = {}
    if arg(args, "--names"):
        out.update(json.loads(Path(arg(args, "--names")).read_text(encoding="utf-8")).get("names", {}))
    for k, v in json.loads(CONSIGN.read_text(encoding="utf-8")).get("names", {}).items():
        out.setdefault(k, v)
    for it in json.loads((ROOT / "public" / "stock.json").read_text(encoding="utf-8"))["items"]:
        if it.get("code"):
            out.setdefault(it["code"], f"VFF {it['model']}({it['size']}, {it['color']})")
    return out


def shoe_key(name):
    m = re.match(r"^(.*?)\(\s*([MWU]?\d+)\s*,\s*(.+)\)\s*$", str(name or ""))
    # "V-Soul 26" (新しい品番 BK26) と "V-Soul" は同じ商品
    return (N(re.sub(r"\s+26$", "", m.group(1).replace("VFF ", "").strip())), m.group(2), N(m.group(3))) if m else None


def matcher(names):
    known = {c: (m.group(1).strip(), m.group(3).strip()) for c, n in names.items()
             if c.startswith("VFF") and (m := re.match(r"^(.*?)\(\s*([MWU]?\d+)\s*,\s*(.+)\)\s*$", n))}
    # 同じ商品の品番が 2 つあるときは古い品番を先に (販売を引くときに在庫の多いほうへ振り替える)
    return SkuMatcher(dict(sorted(known.items(), key=lambda kv: ("BK26" in kv[0], kv[0]))))


def to_sku(m, item, kind):
    item = re.sub(r"\bV-TRAN\b", "V-TRAIN", item.strip())
    item = re.sub(r"\bTOTAL BK\b", "TOTAL BLACK", item, flags=re.I)
    if not is_shoe_text(item):
        return dept_sales.to_code(item)[0]
    if kind == "siam":
        hit = m.siam(item)
    else:
        it = re.sub(r"^VFF\s+", "", item)
        it = re.sub(r"\(\s*([MWU]?\d+)\s+(?=[A-Z])", r"(\1, ", it)  # "V-SOUL(W37 SILVER)" → "V-SOUL(W37, SILVER)"
        hit = m.central("", it) or m.siam(item)
    if not hit:
        mm = re.match(r"^(.*?)\(\s*([MWU]?\d+)\s*,\s*(.+)\)\s*$", re.sub(r"^VFF\s+", "", item))
        if mm:  # 色が略号の書き方 "GROUNDSPLAY LS(W38, IV/DL)"
            hit = m.siam(f"{mm.group(1)} ({mm.group(3)},{mm.group(2)})")
    return hit


def read_sales(path, sheet):
    """販売表 (半月ごとのブロック: 日付・品名・数量 …) → [(日付, 品名, 数量)]。返品はマイナスの数量"""
    rows = list(openpyxl.load_workbook(path, data_only=True)[sheet].iter_rows(values_only=True))
    out = []
    for c, title in enumerate(rows[0]):
        m = re.search(r"(\d+)-(\d+)/(\d+)/(\d{4})", str(title or ""))
        if not m:
            continue
        y, mo, day = int(m.group(4)), int(m.group(3)), int(m.group(1))
        for r in rows[5:]:
            dv, item, q = r[c], r[c + 1], r[c + 2]
            if isinstance(dv, datetime.datetime):  # 日と月が入れ替わって日付になっているマスがある (2026-01-10 = 10/01)
                day = dv.day if dv.month == mo else dv.month
            elif isinstance(dv, str) and re.match(r"^\d{1,2}/\d{1,2}$", dv.strip()):
                day = int(dv.strip().split("/")[0])
            if not isinstance(item, str) or not item.strip() or re.match(r"^(grand\s*)?total$", item.strip(), re.I):
                continue
            if not isinstance(q, (int, float)) or isinstance(q, bool) or not q:
                continue
            out.append((datetime.date(y, mo, day), item.strip(), float(q)))
    return out


def read_consign_cl(path):
    """Central Chidlom (Department) シート → (品番ごとの Balance, 販売を入れた最後の月の月末)"""
    ws = openpyxl.load_workbook(path, data_only=True)["Central Chidlom (Department)"]
    rows = list(ws.iter_rows(values_only=True))
    h2, h3 = rows[1], rows[2]
    low = [str(v or "").strip().lower() for v in h2]
    bal, sale0 = low.index("balance"), low.index("sale")
    bal_by, last = collections.Counter(), None
    for r in rows[3:]:
        code = str(r[0] or "").strip()
        if not CODE.match(code):
            continue
        if isinstance(r[bal], (int, float)):
            bal_by[code] += r[bal]
        for i in range(sale0, bal):
            hd = h3[i]
            if isinstance(r[i], (int, float)) and r[i]:
                if isinstance(hd, datetime.datetime):
                    ym = (hd.year, hd.month)
                elif re.match(r"^\d{2}/\d{2}$", str(hd or "")):
                    ym = (2000 + int(str(hd)[3:]), int(str(hd)[:2]))
                else:
                    continue
                last = max(last or ym, ym)
    y, mo = last
    end = datetime.date(y + (mo == 12), mo % 12 + 1, 1) - datetime.timedelta(days=1)
    return bal_by, end


def read_siam(path):
    ws = openpyxl.load_workbook(path, read_only=True, data_only=True).worksheets[0]
    out = collections.Counter()
    for r in ws.iter_rows(values_only=True):
        vals = [v for v in r if v is not None]
        if len(vals) >= 3 and CODE.match(str(vals[0]).strip()) and isinstance(vals[2], (int, float)):
            out[str(vals[0]).strip()] += vals[2]
    return out


def read_transfers(path):
    j = json.loads(Path(path).read_text(encoding="utf-8"))
    docs = []
    for acc in j.get("accounts", []):
        for d in acc.get("docs", []):
            if str(d.get("status") or "Success").lower() != "success":  # Pending (まだ届いていない) の発送は足さない
                continue
            docs.append({"account": acc["account"], "number": d["number"], "date": datetime.date.fromisoformat(d["date"]),
                         "from": d["from"], "to": d["to"], "items": [(fix_code(i["sku"]), i["qty"]) for i in d["items"]]})
    return docs


STORE_WH = {CL: re.compile(r"central ?cl|chidlom", re.I), SD: re.compile(r"siam", re.I)}


def compute(store, base, base_date, docs, sales, m, names):
    stock = collections.Counter({k: v for k, v in base.items() if v})
    eq = collections.defaultdict(set)  # 同じ商品の品番
    for c, n in names.items():
        k = shoe_key(n)
        if k and c.startswith("VFF"):
            eq[k].add(c)
    alts = lambda c: sorted(eq.get(shoe_key(names.get(c, "")), set()) | {c})
    rows = collections.defaultdict(lambda: {"base": 0, "in": 0, "out": 0, "sold": 0, "adj": 0})
    for c, v in stock.items():
        rows[c]["base"] = v
    used_docs, lines, unmatched = [], [], []
    for d in sorted(docs, key=lambda d: d["date"]):
        if d["date"] <= base_date:
            continue
        sign = 1 if STORE_WH[store].search(d["to"]) else -1 if STORE_WH[store].search(d["from"]) else 0
        if not sign:
            continue
        used_docs.append(d)
        for c, q in d["items"]:
            stock[c] += sign * q
            rows[c]["in" if sign > 0 else "out"] += q
    for date, item, q in sorted(sales):
        if date <= base_date:
            continue
        c = to_sku(m, item, "siam" if store == SD else "central")
        if not c:
            unmatched.append((date, item, q))
            continue
        cands = alts(c)
        if q > 0:
            pick = max(cands, key=lambda x: (stock[x], x == c))
            if stock[pick] <= 0:
                pick = c
        else:  # 返品: その商品の在庫がある品番に戻す
            pick = c if c in stock else max(cands, key=lambda x: (x in stock, stock[x]))
        stock[pick] -= q
        rows[pick]["sold"] += q
        lines.append((date, item, q, pick))
    # 同じ商品の 2 つの品番で、片方がマイナス・片方がプラスなら相殺する (例: BK26 が -1、BK が +1)
    for c in list(stock):
        for o in alts(c):
            if o != c and stock[c] < 0 < stock[o]:
                q = min(-stock[c], stock[o])
                stock[c] += q
                stock[o] -= q
                rows[c]["adj"] = rows[c].get("adj", 0) + q
                rows[o]["adj"] = rows[o].get("adj", 0) - q
    return stock, rows, used_docs, lines, unmatched


def apply_count(stock, path, docs, names):
    """店舗の在庫表 (data/store_counts/siam_discovery_*.json。data/counts は convert.py の棚卸なので別の場所) で Siam Discovery の数を置き換える"""
    j = json.loads(Path(path).read_text(encoding="utf-8"))
    cdate = datetime.date.fromisoformat(j["date"])
    counted = collections.Counter(j["counted"])
    after = collections.Counter()   # 在庫表の日以降の販売
    every = collections.Counter()   # 売上報告の販売すべて
    for x in j["sales"]:
        every[x["sku"]] += x["qty"]
        if datetime.date.fromisoformat(x["date"]) >= cdate:
            after[x["sku"]] += x["qty"]
    moved = collections.Counter()
    for d in docs:
        if d["date"] >= cdate and STORE_WH[SD].search(d["to"]):
            for c, q in d["items"]:
                moved[c] += q
    new, rows = collections.Counter(), []
    for c in sorted(set(stock) | set(counted) | set(moved), key=lambda c: (c[:3] != "VFF", c)):
        if c in counted:
            v = counted[c] - after[c] + moved[c]
            rows.append([c, names.get(c, ""), stock[c] - (every[c] - after[c]), counted[c], after[c] or None, moved[c] or None, v, "在庫表"])
        else:
            v = stock[c] - every[c] + moved[c]
            if not (stock[c] or v):
                continue
            rows.append([c, names.get(c, ""), stock[c] - (every[c] - after[c]), None, after[c] or None, moved[c] or None, v, "計算 (在庫表にない)"])
        new[c] = v
    return new, rows, j


def apply_sales(stock, path, names):
    """売上報告 (data/store_sales/*.json) の販売を引く。同じ商品の 2 つの品番は在庫の多いほうから"""
    j = json.loads(Path(path).read_text(encoding="utf-8"))
    eq = collections.defaultdict(set)
    for c, n in names.items():
        k = shoe_key(n)
        if k and c.startswith("VFF"):
            eq[k].add(c)
    lines = []
    for x in j["sales"]:
        c, q = x["sku"], x["qty"]
        cands = sorted(eq.get(shoe_key(names.get(c, "")), set()) | {c})
        pick = max(cands, key=lambda y: (stock[y], y == c))
        if stock[pick] <= 0:
            pick = c
        stock[pick] -= q
        lines.append((datetime.date.fromisoformat(x["date"]), x["text"], q, pick))
    return stock, lines, j


def write_xlsx(path, results, names, info):
    from openpyxl.styles import Alignment, Font, PatternFill
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Summary"
    ws.append(["店舗", "最後に把握している在庫", "日付", "+ 発送", "− 販売", "= 最新の在庫", "販売の期間", "発送伝票"])
    for store, (stock, rows, docs, lines, un) in results.items():
        i = info[store]
        ws.append([store, sum(r["base"] for r in rows.values()), str(i["base_date"]),
                   sum(r["in"] - r["out"] for r in rows.values()), sum(r["sold"] for r in rows.values()),
                   sum(v for v in stock.values()), f"{i['base_date'] + datetime.timedelta(days=1)} 〜 {i['sales_to']}",
                   ", ".join(f"{d['number']} ({d['date']})" for d in docs)])
    for store, (stock, rows, docs, lines, un) in results.items():
        w = wb.create_sheet(("CL" if store == CL else "Siam") + " 在庫")
        w.append(["品番", "商品名", "基準の在庫", "+ 発送", "− 戻し", "− 販売", "同じ商品の品番の振り替え", "最新の在庫"])
        for c in sorted(rows, key=lambda c: (c[:3] != "VFF", c)):
            r = rows[c]
            if not any(r.values()) and not stock[c]:
                continue
            w.append([c, names.get(c, ""), r["base"], r["in"], r["out"], r["sold"], r["adj"] or None, stock[c]])
        w2 = wb.create_sheet(("CL" if store == CL else "Siam") + " 販売")
        w2.append(["日付", "販売表の品名", "数量", "引いた品番"])
        for date, item, q, pick in lines:
            w2.append([str(date), item, q, pick])
        for date, item, q in un:
            w2.append([str(date), item, q, "（品番に読み替えられず、引いていない）"])
        if store == SD and info[SD].get("count_rows"):
            w4 = wb.create_sheet("Siam 在庫表 " + info[SD]["count_date"])
            w4.append(["品番", "商品名", "計算 (在庫表の前日まで)", "在庫表の数", "− 在庫表の日以降の販売", "+ 在庫表の日以降の発送", "最新の在庫", "元の数"])
            for r in info[SD]["count_rows"]:
                w4.append(r)
        w3 = wb.create_sheet(("CL" if store == CL else "Siam") + " 発送")
        w3.append(["伝票", "日付", "移動元", "移動先", "品番", "商品名", "数量"])
        for d in docs:
            for c, q in d["items"]:
                w3.append([d["number"], str(d["date"]), d["from"], d["to"], c, names.get(c, ""), q])
    for w in wb.worksheets:
        for c in w[1]:
            c.font = Font(bold=True)
            c.fill = PatternFill("solid", fgColor="DDEBF7")
            c.alignment = Alignment(wrap_text=True, vertical="center")
        for col in w.columns:
            w.column_dimensions[col[0].column_letter].width = min(48, max(10, max(len(str(c.value or "")) for c in col) + 2))
        w.freeze_panes = "A2"
    wb.save(path)


def main(args):
    names = read_names(args)
    m = matcher(names)
    docs = read_transfers(arg(args, "--transfers"))
    cl_base, cl_date = read_consign_cl(arg(args, "--consign"))
    sd_base, sd_date = read_siam(arg(args, "--siam")), datetime.date.fromisoformat(arg(args, "--siam-date"))
    results, info = {}, {}
    for store, base, bdate, sheet in ((CL, cl_base, cl_date, "BFT Central CL"), (SD, sd_base, sd_date, "BFT Siam Dis")):
        sales = read_sales(arg(args, "--sales"), sheet)
        results[store] = compute(store, base, bdate, docs, sales, m, names)
        info[store] = {"base_date": bdate, "sales_to": max(d for d, *_ in sales)}
    if arg(args, "--siam-count"):
        stock, rows, used, lines, un = results[SD]
        new, crow, cj = apply_count(stock, arg(args, "--siam-count"), docs, names)
        results[SD] = (new, rows, used, lines, un)
        info[SD].update(count_rows=crow, count_date=cj["date"], sales_to=max(datetime.date.fromisoformat(x["date"]) for x in cj["sales"]))
        print(f"Siam Discovery: store count {cj['date']} ({len(cj['counted'])} SKUs) + sales report -> {sum(new.values()):.0f}")
    if arg(args, "--cl-sales"):
        stock, rows, used, lines, un = results[CL]
        stock, more, sj = apply_sales(stock, arg(args, "--cl-sales"), names)
        for d, t, q, c in more:
            rows[c]["sold"] += q
        results[CL] = (stock, rows, used, lines + more, un)
        info[CL]["sales_to"] = datetime.date.fromisoformat(sj["to"])
        print(f"Central CL: sales report {sj['from']}..{sj['to']} {sum(q for *_, q, _ in more):.0f} pcs")
    out = json.loads(CONSIGN.read_text(encoding="utf-8"))
    out.setdefault("latest", {})
    for store, (stock, rows, used, lines, un) in results.items():
        i = info[store]
        # マイナスになった品番は 0 として載せる (販売報告の品番違いなどで実在庫より多く引かれた分。下の negative に一覧を出す)
        out["stores"][store] = {k: int(v) if v == int(v) else v for k, v in sorted(stock.items()) if v > 0}
        out["latest"][store] = {"base": str(i["base_date"]), "salesTo": str(i["sales_to"]),
                                "transfers": [d["number"] for d in used], "unmatched": len(un)}
        if i.get("count_date"):
            out["latest"][store]["count"] = i["count_date"]
        for c in stock:
            if c in names and c not in out["names"]:
                out["names"][c] = names[c]
        by = collections.Counter()
        for k, v in stock.items():
            by[re.match(r"[A-Z]+", k).group(0)] += v
        print(f"{store}: base {i['base_date']} {sum(r['base'] for r in rows.values()):.0f}"
              f" + transfers {sum(r['in'] - r['out'] for r in rows.values()):.0f}"
              f" - sales {sum(r['sold'] for r in rows.values()):.0f} (to {i['sales_to']})"
              f" = {sum(stock.values()):.0f} {dict(by)}; unmatched {un}")
        neg = {k: v for k, v in stock.items() if v < 0}
        if neg:
            print("   negative:", neg)
    out["names"] = dict(sorted(out["names"].items()))
    CONSIGN.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    if arg(args, "--xlsx"):
        write_xlsx(arg(args, "--xlsx"), results, names, info)


if __name__ == "__main__":
    main(sys.argv[1:])
