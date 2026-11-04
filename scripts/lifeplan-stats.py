"""
ライフプランの年表(#493)の公の数字(lib/lifeplan/stats.ts)を作り直す。毎年秋の更新の依頼で使う。

1. 厚生労働省のサイトから、次の3つの表計算ファイルを、空のフォルダに落とす
   - 簡易生命表: https://www.mhlw.go.jp/toukei/saikin/hw/life/life25/index.html の「簡易生命表のダウンロード」(life25-12.xlsx)
     (次の年は life26 のように番号が1つ進む)
   - 人口動態統計(確定数): https://www.mhlw.go.jp/toukei/saikin/hw/jinkou/kakutei24/index.html の統計表(16_hyoR06.xlsx)
   - 人口動態統計月報年計(概数): https://www.mhlw.go.jp/toukei/saikin/hw/jinkou/geppo/nengai25/index.html の統計表(R7toukeihyou.xlsx)
2. python3 -I scripts/lifeplan-stats.py <生命表.xlsx> <確定数.xlsx> <概数.xlsx> "令和7年簡易生命表" > lib/lifeplan/stats.ts
3. 生命表の名前(4つ目の引数)と、下の LIFE_URL・確定数と概数の年を、落とした版に合わせて直す
4. tests/lifeplan493.test.ts を流し、PR にする

標準ライブラリだけで読む(コンテナに openpyxl が無いため)。
"""
import re
import sys
import zipfile
import xml.etree.ElementTree as ET

NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main", "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships"}
LIFE_URL = "https://www.mhlw.go.jp/toukei/saikin/hw/life/life25/index.html"


def _col(ref):
    n = 0
    for ch in re.match(r"[A-Z]+", ref).group(0):
        n = n * 26 + ord(ch) - 64
    return n - 1


def read_xlsx(path):
    """シートの名前 → 行の並び(セルの文字列の並び)"""
    z = zipfile.ZipFile(path)
    shared = []
    if "xl/sharedStrings.xml" in z.namelist():
        for si in ET.fromstring(z.read("xl/sharedStrings.xml")).findall("m:si", NS):
            shared.append("".join(t.text or "" for t in si.iter("{%s}t" % NS["m"])))
    wb = ET.fromstring(z.read("xl/workbook.xml"))
    rels = {r.get("Id"): r.get("Target") for r in ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))}
    out = {}
    for sh in wb.find("m:sheets", NS):
        target = rels[sh.get("{%s}id" % NS["r"])].lstrip("/")
        target = target if target.startswith("xl/") else "xl/" + target
        rows = []
        for row in ET.fromstring(z.read(target)).iter("{%s}row" % NS["m"]):
            cells = {}
            for c in row.findall("m:c", NS):
                v = c.find("m:v", NS)
                if v is not None:
                    cells[_col(c.get("r"))] = shared[int(v.text)] if c.get("t") == "s" else v.text
            if cells:
                rows.append([cells.get(i, "") for i in range(max(cells) + 1)])
        out[sh.get("name")] = rows
    return out


def life_table(path):
    """性別('m'|'f') → [(年齢, 生存数, 平均余命)]。1歳刻みの行(「0年」「1年」…)だけを使う"""
    out = {}
    for name, rows in read_xlsx(path).items():
        sex = "m" if "男" in name else "f"
        out[sex] = [
            (int(r[1][:-1]), int(float(r[3])), round(float(r[7]), 2))
            for r in rows
            if len(r) > 7 and isinstance(r[1], str) and re.fullmatch(r"\d+年", r[1])
        ]
    assert set(out) == {"m", "f"} and all(len(v) > 100 for v in out.values()), "生命表の形が変わった"
    return out


def births_confirmed(path):
    """確定数の「人口動態総覧の年次推移」(第2表①〜)から、年 → 出生数。年の欄は、10年ごとの4桁の年と、下1〜2桁の年が混ざる"""
    births = {}
    for name, rows in read_xlsx(path).items():
        if not name.startswith("第２表"):
            continue
        base = None
        for r in rows:
            if len(r) < 4:
                continue
            y = str(r[1]).strip()
            if not re.fullmatch(r"\d{1,4}", y):
                continue
            if len(y) == 4:
                base, year = int(y) // 10 * 10, int(y)
            elif base is None:
                continue
            else:
                year = base + int(y) % 10 if int(y) < 10 else base // 100 * 100 + int(y)
            v = str(r[3]).strip()
            if re.fullmatch(r"\d+", v):
                births[year] = int(v)
    assert births.get(1949) == 2696638, "確定数の年の読み方がずれた(1949年の出生数で確かめる)"
    return births


def births_provisional(path):
    """概数の第1表から、＊の付いた(概数の)年 → 出生数"""
    out = {}
    for r in read_xlsx(path)["第1表"]:
        if len(r) > 5 and re.fullmatch(r"\d{4}", str(r[1]).strip()) and "＊" in str(r[2]) and re.fullmatch(r"\d+", str(r[5]).strip()):
            out[int(r[1])] = int(r[5])
    return out


def fmt(e):
    return ("%.2f" % e).rstrip("0").rstrip(".")


def main():
    life_path, confirmed_path, provisional_path, life_name = sys.argv[1:5]
    life = life_table(life_path)
    births = births_confirmed(confirmed_path)
    prov = {y: v for y, v in births_provisional(provisional_path).items() if y not in births}
    births.update(prov)
    rows = lambda tab: ",\n".join("  [%d, %d, %s]" % (a, l, fmt(e)) for a, l, e in tab)
    years = sorted(births)
    last_confirmed = max(y for y in years if y not in prov)
    print(f'''/**
 * ライフプランの年表(#493)に使う公の数字。誰でも見られる統計なので、プログラムの中に置く。
 * 毎年秋に、開発AIへ更新の依頼が立つ(新しい生命表は7月、出生数の概数は6月・確定数は9月に出る)。
 * このファイルは scripts/lifeplan-stats.py で作り直す。手で書き換えない
 */

/**
 * {life_name}(厚生労働省)。年齢ごとの [年齢, 生存数, 平均余命]。生存数は0歳を100,000人とした数。
 * {LIFE_URL} の「簡易生命表のダウンロード」
 */
export const LIFE_TABLE_SOURCE = "厚生労働省「{life_name}」";

export const LIFE_TABLE_M: readonly (readonly [number, number, number])[] = [
{rows(life["m"])}
];

export const LIFE_TABLE_F: readonly (readonly [number, number, number])[] = [
{rows(life["f"])}
];

/**
 * 出生数(人)。{years[0]}〜{last_confirmed}年は確定数(人口動態統計(確定数)の「人口動態総覧の年次推移」)、
 * {", ".join(str(y) for y in sorted(prov)) or "なし"}年は概数(人口動態統計月報年計(概数))。統計の無い年は載せない
 */
export const BIRTHS_SOURCE = "厚生労働省「人口動態統計」";
export const BIRTHS_PROVISIONAL: readonly number[] = [{", ".join(str(y) for y in sorted(prov))}];

export const BIRTHS: Readonly<Record<number, number>> = {{
{",{}".format(chr(10)).join("  %d: %d" % (y, births[y]) for y in years)}
}};''')


if __name__ == "__main__":
    main()
