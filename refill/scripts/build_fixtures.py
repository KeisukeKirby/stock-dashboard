"""確定済みの補充計画 (Excel) を、テスト用の JSON (scripts/fixtures/*.json) にする。

  python scripts/build_fixtures.py "<Restock Proposal のフォルダ>"

各計画の「その日のオフィス在庫・店の在庫・Refill QTY」を行ごとに取り出す。テスト (scripts/test.js) は
この在庫を「同じ日のデータ」として使い、ツールの計算と Refill QTY を比べる。
"""
import json
import sys
from pathlib import Path

import openpyxl

OUT = Path(__file__).resolve().parent / "fixtures"
PLANS = [
    # (id, 店, 計画の日 = データの日, ファイル, [シート], 備考)
    ("sd_20261217", "sd", "2026-12-16", "Siam_VFF_Refill_Plan_20261217.xlsx", ["Appendix", "Socks & Oleno"], "12/17 Siam Discovery"),
    ("cl_20261217", "cl", "2026-12-16", "CentralCL_VFF_Refill_Plan_20261217.xlsx", ["Appendix", "Socks, Oleno, Coolcore"], "12/17 Central CL"),
    ("lp_20261228", "lp", "2026-12-25", "CentralLP_Refill_Plan_20261228.xlsx", ["Appendix", "Appendix - Socks, Oleno, CC"], "12/28 Central LP"),
    ("th_20261228", "th", "2026-12-25", "Thaniya_Refill_Plan_20261228.xlsx", ["Appendix"], "12/28 Thaniya (237)"),
    ("kv_20261228", "kv", "2026-12-28", "KVillage_Refill_Plan_20261228.xlsx", ["Appendix", "Socks", "Vivo"], "12/28 K Village"),
    ("pp_20261228", "pp", "2026-12-23", "ParadisePark_Refill_Return_Plan_20261228.xlsx", ["refill arrange"], "12/28 Paradise Park"),
]


def num(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else 0


def read_sheet(ws):
    rows = list(ws.iter_rows(values_only=True))
    # 1 枚のシートに表がいくつかある (上に補充リスト、下に全商品・モデル別の集計)。
    # 「Refill QTY と Size の列がある見出し」のうち、行数がいちばん多い表 (= 全商品の表) を使う
    txt = lambda r: [str(c or "").replace("\n", " ").strip() for c in r]
    is_head = lambda r: any(x in ("Grade", "Model") for x in txt(r)[:3])
    best = None
    for i, r in enumerate(rows):
        t = txt(r)
        if not (any(x in ("Refill QTY", "Refill to PP") for x in t) and "Size" in t):
            continue
        end = next((j for j in range(i + 1, len(rows)) if is_head(rows[j])), len(rows))
        if best is None or end - i > best[1] - best[0]:
            best = (i, end)
    if best is None:
        return []
    hi = best[0]
    rows = rows[:best[1]]
    head = [str(c or "").replace("\n", " ").strip() for c in rows[hi]]
    stop = next((i for i, h in enumerate(head) if i > 3 and h == "" and all(x == "" for x in head[i:i + 1])), len(head))
    head = head[:stop]

    def col(test):
        return next((i for i, h in enumerate(head) if test(h)), None)

    c = {
        "model": col(lambda h: h == "Model"), "color": col(lambda h: h == "Color"), "size": col(lambda h: h == "Size"),
        "grade": col(lambda h: h == "Grade"), "brand": col(lambda h: h == "Brand"),
        "office": col(lambda h: h == "Office stock"),
        "stock": col(lambda h: h.endswith(" stock") and not h.startswith("Office")),
        "qty": col(lambda h: h in ("Refill QTY", "Refill to PP")),
        "ret": col(lambda h: h == "RETURN"),
        "sold": col(lambda h: " sold" in h and "month" not in h.lower() and not h.startswith("Company")),
        "avg": col(lambda h: h.startswith("Sold per month")),
    }
    out = []
    for r in rows[hi + 1:]:
        g = lambda k: r[c[k]] if c[k] is not None and c[k] < len(r) else None
        model = g("model")
        if not model or str(model).strip() == "Total" or g("color") is None:
            continue
        out.append({
            "model": str(model).strip(), "color": str(g("color")).strip(), "size": str(g("size") if g("size") is not None else "-").strip(),
            "grade": g("grade"), "brand": g("brand"), "office": num(g("office")), "stock": num(g("stock")),
            "qty": num(g("qty")), "ret": num(g("ret")), "sold": num(g("sold")), "avg": round(num(g("avg")), 3),
        })
    return out


def main():
    src = Path(sys.argv[1])
    OUT.mkdir(exist_ok=True)
    for pid, store, as_of, fname, sheets, label in PLANS:
        wb = openpyxl.load_workbook(src / fname, data_only=True, read_only=True)
        rows = []
        for s in sheets:
            part = read_sheet(wb[s])
            for x in part:
                x["sheet"] = s
            rows += part
        doc = {"id": pid, "store": store, "asOf": as_of, "label": label, "source": fname, "rows": rows,
               "total": sum(x["qty"] for x in rows), "returns": sum(x["ret"] for x in rows)}
        (OUT / f"{pid}.json").write_text(json.dumps(doc, ensure_ascii=False, indent=0), encoding="utf-8")
        print(pid, len(rows), "rows, refill", doc["total"], "returns", doc["returns"])


if __name__ == "__main__":
    main()
