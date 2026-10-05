// CSS の構造チェック(サーバー不要。CI でも回す)。
// v60 の事故(セレクタが壊れてモバイルの＋ボタンのスタイルが丸ごと無効になった)と、
// 6回目の事故(AI行の控えめな色が締切超過の赤を上書きした)と、7回目の事故
// (控えめの opacity が締切超過の行にも掛かった・シートの項目名が中央に寄った)を、人が気づく前に止める。
//   node scripts/ui-check/css.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postcss from "postcss";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const css = fs.readFileSync(path.join(ROOT, "app/globals.css"), "utf8");
const root = postcss.parse(css);
const problems = [];

root.walkRules((r) => {
  const line = r.source?.start?.line;
  // 1. 壊れたセレクタ(末尾カンマ・@ や波括弧の混入)と、ルールの中に入り込んだルール
  if (/[@{}]/.test(r.selector) || r.selector.trim().endsWith(",") || r.parent.type === "rule") {
    problems.push(`${line}: 壊れたセレクタ/ネスト: ${r.selector.slice(0, 60).replace(/\n/g, " ")}`);
  }
  // 2. 意味の色(赤=締切超過・橙=持ち越し)を「控えめ表示」の色で上書きしない。
  //    控えめにする時は opacity を使う
  if (/\.ai-row\b/.test(r.selector) && r.nodes.some((n) => n.type === "decl" && n.prop === "color")) {
    problems.push(`${line}: .ai-row に color を指定している(意味の色を上書きする): ${r.selector}`);
  }
  // 3. 控えめの opacity も締切超過の行には掛けない。掛けると赤の実効コントラストが 3.0 を割る(7回目で混入)
  const decl = (prop) => r.nodes.find((n) => n.type === "decl" && n.prop === prop);
  if (decl("opacity")) {
    for (const sel of r.selector.split(",")) {
      if (/\.ai-row\b/.test(sel) && !/\.ai-row:not\(\.overdue-row\)/.test(sel)) {
        problems.push(`${line}: .ai-row の opacity は :not(.overdue-row) に限る: ${sel.trim()}`);
      }
    }
  }
  // 4. シートの項目名は左寄せ(button の既定の中央寄せで、項目ごとに書き出しがずれた。7回目)
  if (/\.sheet-label\b/.test(r.selector) && decl("text-align") && decl("text-align").value !== "left") {
    problems.push(`${line}: .sheet-label は text-align: left にする: ${r.selector}`);
  }
});
const sheetLabelLeft = (() => {
  let ok = false;
  root.walkRules((r) => {
    if (/\.sheet-item \.sheet-label\b/.test(r.selector) && r.nodes.some((n) => n.type === "decl" && n.prop === "text-align" && n.value === "left")) ok = true;
  });
  return ok;
})();
if (!sheetLabelLeft) problems.push(".sheet-item .sheet-label に text-align: left が無い(項目名が中央に寄る)");

// 5. 使われていないクラス(参考情報。失敗にはしない)
const classes = new Set();
root.walkRules((r) => {
  for (const m of r.selector.matchAll(/\.([a-zA-Z][\w-]*)/g)) classes.add(m[1]);
});
let src = "";
for (const dir of ["components", "app"]) {
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(tsx?|js)$/.test(e.name)) src += fs.readFileSync(p, "utf8");
    }
  };
  walk(path.join(ROOT, dir));
}
const unused = [...classes].filter((c) => !new RegExp(`(?<![\\w-])${c}(?![\\w-])`).test(src));

if (unused.length) console.log(`参考: 未使用のクラス ${unused.length}件: ${unused.join(" ")}`);
if (problems.length) {
  for (const p of problems) console.log(`FAIL ${p}`);
  process.exit(1);
}
console.log(`CSS OK(${classes.size}クラス)`);
