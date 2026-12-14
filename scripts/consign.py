"""委託先の在庫 (Stock VFF Consignment.xlsx の各シートの Balance 列) を読み、ダッシュボード用にまとめる。

  python3 scripts/consign.py <Stock VFF Consignment.xlsx> [<Siam Discovery の在庫 Excel>] [--date 2026-11-28]
  → public/consign.json   { date, source, stores: { 拠点名: { 品番: 数 } } }
      (VFF 以外の表: Vivo・Socks・Oleno・Coolcore と、VFF の委託先の列に使う)

Central Chidlom (Department) はダッシュボードの「Central CL (Department)」。
Central Lat Phrao (Department)・Central World (Department) はダッシュボードに出さない (ENDED。2026/12)。
Siam Discovery の VFF 以外 (靴下・Oleno など) は店舗の在庫 Excel から取る (VFF の靴は data/counts の棚卸の数)。
このあと scripts/store_latest.py を実行して、Central CL・Siam Discovery を最新の在庫 (発送・販売を反映した数) にする。
"""
import collections
import json
import re
import sys
from pathlib import Path

import openpyxl

ROOT = Path(__file__).resolve().parent.parent
CODE = re.compile(r"^[A-Z]{2,4}\d{2,4}\(.+\)$")
# ダッシュボードに出さない委託先のシート (取引終了など)
ENDED = {"Central Lat Phrao (Department)", "Central World (Department)"}
# シート名 → ダッシュボードの拠点名 (同じ委託先の 2 枚のシートは合計する)
NAMES = {
    "Central Chidlom (Department)": "Central CL (Department)",
    "K.Pok (2)": "K.Pok",
    "Bananarun (2)": "Banana Run",
    "BananaRun": "Banana Run",
    "Highlandner": "Highlander",
}


def read_consign(path):
    wb = openpyxl.load_workbook(path, data_only=True)
    stores, names = collections.defaultdict(collections.Counter), {}
    for ws in wb.worksheets:
        bal = None
        for r in range(1, 5):
            for c in ws[r]:
                if str(c.value or "").strip().lower() == "balance":
                    bal = c.column - 1
        if bal is None or ws.title.strip() in ENDED:
            continue
        store = NAMES.get(ws.title.strip(), ws.title.strip())
        for row in ws.iter_rows(min_row=2, values_only=True):
            code = str(row[0] or "").strip()
            if not CODE.match(code) or bal >= len(row):
                continue
            v = row[bal]
            if isinstance(v, (int, float)) and v:
                stores[store][code] += v
            if row[1]:
                names.setdefault(code, str(row[1]).strip())
    return stores, names


def read_siam(path):
    """Siam Discovery の在庫 Excel (品番・品名・数)。VFF の靴以外だけ。同じ品番の行は合計"""
    ws = openpyxl.load_workbook(path, read_only=True, data_only=True).worksheets[0]
    out = collections.Counter()
    for r in ws.iter_rows(values_only=True):
        vals = [v for v in r if v is not None]
        if len(vals) < 3:
            continue
        code = str(vals[0]).strip()
        if not CODE.match(code) or (code.startswith("VFF") and not re.search(r"socks?\b", str(vals[1]), re.I)):
            continue
        try:
            out[code] += float(vals[2])
        except (TypeError, ValueError):
            pass
    return out


def main(args):
    date = next((args[i + 1] for i, a in enumerate(args) if a == "--date"), None)
    files = [a for i, a in enumerate(args) if not a.startswith("--") and (i == 0 or args[i - 1] != "--date")]
    stores, names = read_consign(files[0])
    if len(files) > 1:
        stores["Siam Discovery"] = read_siam(files[1])
    clean = lambda c: {k: int(v) if v == int(v) else v for k, v in sorted(c.items()) if v}
    out = {"date": date, "source": Path(files[0]).name, "stores": {s: clean(c) for s, c in stores.items() if any(c.values())}}
    used = {k for c in out["stores"].values() for k in c}
    out["names"] = {k: names[k] for k in sorted(used) if k in names}  # Zort に商品名がない品番の表示用
    (ROOT / "public" / "consign.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    for s, c in out["stores"].items():
        by = collections.Counter()
        for k, v in c.items():
            by[re.match(r"[A-Z]+", k).group(0)] += v
        print(f"{s:34} {dict(by)}")

if __name__ == "__main__":
    main(sys.argv[1:])
