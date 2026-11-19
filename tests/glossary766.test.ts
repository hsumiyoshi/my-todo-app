/**
 * #766: 言葉の表(どの AI も同じ意味で言葉を使うための表)。人間が決めた形:
 * 共通の表と AI ごとの表の二本立て。AI は仕事の初めに、自分の表と共通の表を毎回受け取る。ほかの AI の表は探す時だけ見る。
 * 定義を決めるのは人間。AI は案を出し、人間が承認してから表に入る。人間は画面で直せる
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import {
  addTerm,
  approveDraft,
  COMMON_KB,
  deleteTerms,
  draftCount,
  getTerm,
  glossaryView,
  GlossaryInputError,
  listKbs,
  listTerms,
  proposeTerms,
  resolveKbForAi,
  restoreTerms,
  searchTerms,
  sessionGlossary,
  termLine,
  updateTerm,
  withdrawDrafts,
} from "../lib/glossary/store";
import { cleanFormer } from "../lib/glossary/model";
import { GET as glossaryGet, POST as glossaryPost } from "../app/api/glossary/route";
import { PATCH as termPatch } from "../app/api/glossary/[id]/route";
import { POST as approvePost } from "../app/api/glossary/[id]/approve/route";
import { POST as deletePost } from "../app/api/glossary/delete/route";
import { POST as restorePost } from "../app/api/glossary/restore/route";
import { GET as countsGet } from "../app/api/counts/route";

const BIZ = "ai:claude-code:haruki";
const DEV = "ai:claude-code:app-dev";
const reset = () => getDb().run(sql`DELETE FROM glossary_terms`);

test("AI の案は、人間が承認するまで、どの AI にも届かない", () => {
  reset();
  const r = proposeTerms([{ term: "報告待ち", means: "AI が報告し、人間が選ぶ前のタスク", kb: "common", reason: "会社の表から移す" }], BIZ);
  assert.equal(r.proposed.length, 1);
  assert.equal(r.proposed[0].kind, "new");
  assert.equal(sessionGlossary(DEV), null, "承認前は、ほかの AI には何も届かない");
  assert.deepEqual(sessionGlossary(BIZ)?.common, undefined, "出した AI にも、定義はまだ届かない");
  assert.equal(sessionGlossary(BIZ)?.myDrafts, 1, "出した AI には、承認待ちの数だけ届く");
  assert.equal(searchTerms("報告待ち").length, 0, "探しても、承認前の案は出ない");
  assert.equal(searchTerms("報告待ち", { includeDrafts: true }).length, 1, "案も含めると出る");
  approveDraft(r.proposed[0].id, {}, "human");
  assert.deepEqual(sessionGlossary(DEV)?.common, ["報告待ち — AI が報告し、人間が選ぶ前のタスク"]);
  assert.equal(draftCount(), 0);
});

test("毎回届くのは、共通の表と自分の表だけ。ほかの AI の表は探す時だけ", () => {
  reset();
  addTerm({ kb: COMMON_KB, term: "あなたの番", means: "人間が答える・選ぶのを待っている物" }, "human");
  addTerm({ kb: "claude-code:haruki", term: "二人三脚", means: "事業AI と人間が、毎日1つずつ進める取り組み" }, "human");
  addTerm({ kb: "claude-code:app-dev", term: "壊し方", means: "テストが本当に効くかを、わざとコードを壊して確かめる記録", former: ["ミュータント"] }, "human");
  const dev = sessionGlossary(DEV)!;
  assert.deepEqual(dev.common, ["あなたの番 — 人間が答える・選ぶのを待っている物"]);
  assert.deepEqual(dev.own, { name: "開発AI", terms: ["壊し方 — テストが本当に効くかを、わざとコードを壊して確かめる記録。旧称: ミュータント"] });
  assert.ok(!JSON.stringify(dev).includes("二人三脚"), "事業AI の言葉は、開発AI に毎回は届かない");
  assert.equal(sessionGlossary(BIZ)!.own!.name, "事業AI");
  assert.deepEqual(searchTerms("二人三脚").map((t) => t.kb), ["claude-code:haruki"], "ほかの AI の表も、探せば出る");
  assert.deepEqual(searchTerms("ミュータント").map((t) => t.term), ["壊し方"], "旧称でも探せる");
  // 人間には自分の表が無い。共通の表だけ
  assert.deepEqual(sessionGlossary("human")?.own, undefined);
});

test("同じ版を渡すと、中身を省く。表が変わると版が変わる", () => {
  reset();
  addTerm({ kb: COMMON_KB, term: "あなたの番", means: "人間が答える・選ぶのを待っている物" }, "human");
  const first = sessionGlossary(DEV)!;
  assert.ok(first.version && first.common && first.note);
  const again = sessionGlossary(DEV, first.version)!;
  assert.deepEqual(again, { version: first.version, unchanged: true });
  // ほかの AI の表が変わっても、自分に届く版は変わらない
  addTerm({ kb: "claude-code:haruki", term: "二人三脚", means: "毎日1つずつ進める取り組み" }, "human");
  assert.equal(sessionGlossary(DEV, first.version)!.unchanged, true);
  addTerm({ kb: COMMON_KB, term: "報告待ち", means: "人間が選ぶ前の報告" }, "human");
  const changed = sessionGlossary(DEV, first.version)!;
  assert.notEqual(changed.version, first.version);
  assert.equal(changed.unchanged, undefined);
  assert.equal(changed.common!.length, 2);
  assert.notEqual(sessionGlossary(DEV)!.version, sessionGlossary(BIZ)!.version, "版は AI ごと(自分の表が入るため)");
});

test("案を出せるのは、共通の表と自分の表だけ。名前の無い鍵は出せない", () => {
  reset();
  assert.equal(resolveKbForAi(undefined, DEV), "claude-code:app-dev");
  assert.equal(resolveKbForAi("own", DEV), "claude-code:app-dev");
  assert.equal(resolveKbForAi("開発AI", DEV), "claude-code:app-dev");
  assert.equal(resolveKbForAi("共通", DEV), COMMON_KB);
  assert.throws(() => resolveKbForAi("claude-code:haruki", DEV), /ほかの AI の表/);
  assert.throws(() => resolveKbForAi("事業AI", DEV), /ほかの AI の表/);
  assert.throws(() => resolveKbForAi(undefined, "human"), /AI だけ/);
  assert.throws(() => proposeTerms([{ term: "x", means: "y", kb: "claude-code:haruki" }], DEV), /1語目: ほかの AI の表/);
});

test("すでにある言葉の案は、直す案になる。承認すると、同じ言葉が書き換わる(id はそのまま)", () => {
  reset();
  const t = addTerm({ kb: COMMON_KB, term: "報告待ち", means: "人間が選ぶ前の報告" }, "human");
  const same = proposeTerms([{ term: "報告待ち", means: "人間が選ぶ前の報告", kb: "common" }], BIZ);
  assert.deepEqual(same.proposed, []);
  assert.equal(same.skipped[0].why, "承認済みの言葉と同じ中身です");
  const r = proposeTerms([{ term: "報告待ち", means: "AI が報告し、人間が選ぶ前のタスク", notMeans: "人間の返事待ち", kb: "common" }], BIZ);
  assert.equal(r.proposed[0].kind, "change");
  const view = glossaryView();
  assert.equal(view.drafts[0].current?.id, t.id, "画面には、今の定義を並べて出す");
  const approved = approveDraft(r.proposed[0].id, {}, "human");
  assert.equal(approved.id, t.id);
  assert.equal(approved.means, "AI が報告し、人間が選ぶ前のタスク");
  assert.equal(approved.notMeans, "人間の返事待ち");
  assert.equal(listTerms().length, 1, "案は消え、言葉は1つのまま");
});

test("名前を変える案は replaces で直す先を指す。変えた先の名前が重なる時は断る", () => {
  reset();
  const t = addTerm({ kb: COMMON_KB, term: "検収待ち", means: "人間が選ぶ前の報告" }, "human");
  addTerm({ kb: COMMON_KB, term: "あなたの番", means: "人間の番" }, "human");
  assert.throws(() => proposeTerms([{ term: "あなたの番", means: "z", kb: "common", replaces: t.id }], BIZ), /もうあります/);
  assert.throws(() => proposeTerms([{ term: "x", means: "z", replaces: t.id }], BIZ), /kb をそろえて/, "直す先と表が違う");
  const r = proposeTerms([{ term: "報告待ち", means: "人間が選ぶ前の報告", former: ["検収待ち"], kb: "common", replaces: t.id }], BIZ);
  const after = approveDraft(r.proposed[0].id, {}, "human");
  assert.equal(after.id, t.id);
  assert.equal(after.term, "報告待ち");
  assert.deepEqual(after.former, ["検収待ち"]);
  assert.deepEqual(searchTerms("検収待ち").map((x) => x.id), [t.id]);
});

test("同じ AI が同じ言葉の案を出し直すと、前の案が書き換わる。どれかが通らなければ、どれも書かない", () => {
  reset();
  const a = proposeTerms([{ term: "持ち場", means: "その AI が受け持つ仕事" }], DEV);
  const b = proposeTerms([{ term: "持ち場", means: "その AI が受け持つ仕事の範囲" }], DEV);
  assert.equal(b.proposed[0].id, a.proposed[0].id);
  assert.equal(b.proposed[0].updated, true);
  assert.equal(listTerms({ status: "draft" }).length, 1);
  // ほかの AI の同じ言葉の案は、別の案になる(人間が見比べる)
  proposeTerms([{ term: "持ち場", means: "別の言い方", kb: "common" }], BIZ);
  proposeTerms([{ term: "持ち場", means: "共通の案", kb: "common" }], DEV);
  assert.equal(listTerms({ status: "draft" }).length, 3);
  const before = listTerms().length;
  assert.throws(() => proposeTerms([{ term: "良い", means: "通る" }, { term: "", means: "通らない" }], DEV), /2語目: 言葉を書いて/);
  assert.equal(listTerms().length, before, "1語目も書かない");
  assert.throws(() => proposeTerms([{ term: "重なり", means: "a" }, { term: "重なり", means: "b" }], DEV), /2回/);
});

test("案を取り下げられるのは、出した AI だけ", () => {
  reset();
  const r = proposeTerms([{ term: "持ち場", means: "その AI が受け持つ仕事" }], DEV);
  const id = r.proposed[0].id;
  assert.throws(() => withdrawDrafts([id], BIZ), /自分が出した/);
  approveDraft(id, {}, "human");
  assert.throws(() => withdrawDrafts([id], DEV), /承認前/, "承認した後は取り下げられない");
  const r2 = proposeTerms([{ term: "版", means: "表の中身の印" }], DEV);
  assert.equal(withdrawDrafts([r2.proposed[0].id], DEV), 1);
  assert.equal(getTerm(r2.proposed[0].id), null);
});

test("人間は直してから承認できる。直す・表を移す・名前の重なりを断る", () => {
  reset();
  addTerm({ kb: COMMON_KB, term: "あなたの番", means: "人間の番" }, "human");
  const r = proposeTerms([{ term: "持ち場", means: "仮の説明" }], DEV);
  const t = approveDraft(r.proposed[0].id, { means: "その AI が受け持つ仕事の範囲", kb: "共通" }, "human");
  assert.equal(t.kb, COMMON_KB);
  assert.equal(t.means, "その AI が受け持つ仕事の範囲");
  assert.equal(t.status, "approved");
  assert.throws(() => updateTerm(t.id, { term: "あなたの番" }, "human"), /もうあります/);
  const u = updateTerm(t.id, { example: "開発AI の持ち場は my-todo-app", former: "担当範囲、受け持ち" }, "human");
  assert.deepEqual(u.former, ["担当範囲", "受け持ち"]);
  assert.equal(updateTerm(t.id, { example: "" }, "human").example, null, "空で消える");
  assert.throws(() => approveDraft(t.id, {}, "human"), /その案はありません/);
  const r2 = proposeTerms([{ term: "あなたの番", means: "z" }], DEV);
  assert.throws(() => approveDraft(r2.proposed[0].id, { kb: "共通" }, "human"), /もうあります/, "移した先に同じ言葉がある");
});

test("消した言葉は戻せる。戻す間に同じ言葉が足されていれば戻さない", () => {
  reset();
  const a = addTerm({ kb: COMMON_KB, term: "あなたの番", means: "人間の番", former: ["要対応"] }, "human");
  const d = proposeTerms([{ term: "持ち場", means: "受け持つ仕事" }], DEV).proposed[0];
  const rows = deleteTerms([a.id, d.id]);
  assert.equal(listTerms().length, 0);
  assert.equal(restoreTerms(JSON.parse(JSON.stringify(rows))), 2);
  assert.deepEqual(getTerm(a.id)?.former, ["要対応"]);
  assert.equal(getTerm(d.id)?.status, "draft");
  deleteTerms([a.id]);
  addTerm({ kb: COMMON_KB, term: "あなたの番", means: "足し直した" }, "human");
  assert.equal(restoreTerms([a]), 0);
  assert.throws(() => restoreTerms([{ id: "x" }]), /形が違います/);
});

test("1行の形と、旧称の受け方・長さの上限", () => {
  assert.equal(
    termLine({ term: "報告待ち", means: "人間が選ぶ前の報告", notMeans: "返事待ち", example: "AI 画面の右の列", former: ["検収待ち", "確認待ち"] }),
    "報告待ち — 人間が選ぶ前の報告。指さない: 返事待ち。例: AI 画面の右の列。旧称: 検収待ち、確認待ち"
  );
  assert.deepEqual(cleanFormer("検収待ち、確認待ち,検収待ち, "), ["検収待ち", "確認待ち"]);
  assert.deepEqual(cleanFormer(["報告待ち", "検収待ち"], "報告待ち"), ["検収待ち"], "言葉そのものは旧称にしない");
  assert.throws(() => cleanFormer(["a", "b", "c", "d", "e", "f"]), /5つまで/);
  reset();
  assert.throws(() => addTerm({ kb: COMMON_KB, term: "x", means: "あ".repeat(201) }, "human"), /200字まで/);
  assert.throws(() => addTerm({ kb: "nope", term: "x", means: "y" }, "human"), /その表はありません/);
  const t = addTerm({ kb: COMMON_KB, term: "改行", means: "1行目\n 2行目" }, "human");
  assert.equal(t.means, "1行目 2行目", "毎回届く行を1語1行に保つ");
  assert.throws(() => proposeTerms(Array.from({ length: 51 }, (_, i) => ({ term: `t${i}`, means: "m" })), DEV), /50語まで/);
});

test("探す: 言葉・旧称がそのまま同じ物が先。空白で区切ると、すべてを含む物", () => {
  reset();
  addTerm({ kb: COMMON_KB, term: "報告", means: "AI が終わった事を書く物" }, "human");
  addTerm({ kb: COMMON_KB, term: "報告待ち", means: "人間が選ぶ前の報告" }, "human");
  addTerm({ kb: "claude-code:haruki", term: "日報", means: "毎日の報告" }, "human");
  assert.deepEqual(searchTerms("報告").map((t) => t.term), ["報告", "報告待ち", "日報"]);
  assert.deepEqual(searchTerms("人間 報告").map((t) => t.term), ["報告待ち"]);
  assert.deepEqual(searchTerms("ＡＩ").map((t) => t.term), ["報告"], "全角と半角の違いを消す");
  assert.deepEqual(searchTerms("", { kb: "claude-code:haruki" }).map((t) => t.term), ["日報"]);
});

test("表の一覧: 共通が先、呼び名のある AI、言葉のある呼び名の無い AI", () => {
  reset();
  proposeTerms([{ term: "x", means: "y" }], "ai:claude-code:tf766");
  const kbs = listKbs();
  assert.deepEqual(kbs.slice(0, 1).map((k) => k.name), ["共通"]);
  assert.ok(kbs.some((k) => k.name === "事業AI") && kbs.some((k) => k.name === "開発AI"));
  const last = kbs[kbs.length - 1];
  assert.deepEqual([last.id, last.name, last.drafts], ["claude-code:tf766", "AI tf766", 1]);
});

test("API: 承認・直す・消す・戻すのは人間だけ。AI の POST は案になる", async () => {
  reset();
  const req = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
    new NextRequest(`http://localhost${url}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const p = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });
  const made = await glossaryPost(req("POST", "/api/glossary", { kb: "common", term: "あなたの番", means: "人間の番" }));
  assert.equal(made.status, 201);
  const tid = ((await made.json()) as { term: { id: number } }).term.id;
  assert.equal((await glossaryPost(req("POST", "/api/glossary", { kb: "common", term: "あなたの番", means: "z" }))).status, 400);
  process.env.API_TOKEN = "gl-766";
  try {
    const ai = { authorization: "Bearer gl-766", "x-actor-id": "claude-code:app-dev" };
    const prop = await glossaryPost(req("POST", "/api/glossary", { terms: [{ term: "持ち場", means: "受け持つ仕事" }] }, ai));
    assert.equal(prop.status, 201);
    const did = ((await prop.json()) as { proposed: { id: number }[] }).proposed[0].id;
    assert.equal(getTerm(did)?.status, "draft", "AI が POST しても、承認済みにはならない");
    assert.equal((await approvePost(req("POST", `/api/glossary/${did}/approve`, {}, ai), p(did))).status, 403);
    assert.equal((await termPatch(req("PATCH", `/api/glossary/${tid}`, { means: "x" }, ai), p(tid))).status, 403);
    assert.equal((await restorePost(req("POST", "/api/glossary/restore", { rows: [] }, ai))).status, 403);
    assert.equal((await deletePost(req("POST", "/api/glossary/delete", { ids: [tid] }, ai))).status, 400, "AI は承認済みの言葉を消せない");
    assert.equal(getTerm(tid)?.means, "人間の番");
    const list = (await (await glossaryGet(req("GET", "/api/glossary?q=持ち場", undefined, ai))).json()) as { terms: unknown[]; drafts: unknown[] };
    assert.equal(list.terms.length, 0, "探す時は、承認済みだけ");
    assert.equal(list.drafts.length, 1, "案の一覧は、どの鍵も読める");
    const counts = (await (await countsGet(req("GET", "/api/counts", undefined, ai))).json()) as { glossaryDrafts?: number };
    assert.equal(counts.glossaryDrafts, undefined, "承認待ちの数は、人間の画面にだけ返す");
  } finally {
    delete process.env.API_TOKEN;
  }
  const counts = (await (await countsGet(req("GET", "/api/counts"))).json()) as { glossaryDrafts?: number };
  assert.equal(counts.glossaryDrafts, 1);
  const did = listTerms({ status: "draft" })[0].id;
  const ap = await approvePost(req("POST", `/api/glossary/${did}/approve`, { means: "その AI が受け持つ仕事の範囲" }), p(did));
  assert.equal(ap.status, 200);
  assert.equal(getTerm(did)?.means, "その AI が受け持つ仕事の範囲");
  assert.equal((await termPatch(req("PATCH", `/api/glossary/${tid}`, { means: "人間が答えるのを待つ物" }), p(tid))).status, 200);
  const del = (await (await deletePost(req("POST", "/api/glossary/delete", { ids: [tid] }))).json()) as { deleted: unknown[] };
  assert.equal(getTerm(tid), null);
  assert.equal(((await (await restorePost(req("POST", "/api/glossary/restore", { rows: del.deleted }))).json()) as { restored: number }).restored, 1);
  assert.equal(getTerm(tid)?.means, "人間が答えるのを待つ物");
  assert.ok(GlossaryInputError);
});

test("直す案で省いた欄は、今の中身のまま。空で渡すと消す案になる", () => {
  reset();
  addTerm({ kb: COMMON_KB, term: "報告待ち", means: "人間が選ぶ前の報告", notMeans: "人間の返事待ち", example: "AI 画面の右の列", former: ["検収待ち"] }, "human");
  const r = proposeTerms([{ term: "報告待ち", means: "AI が報告し、人間が選ぶ前のタスク", kb: "common" }], BIZ);
  const after = approveDraft(r.proposed[0].id, {}, "human");
  assert.equal(after.means, "AI が報告し、人間が選ぶ前のタスク");
  assert.equal(after.notMeans, "人間の返事待ち", "省いた指さない物は残る");
  assert.equal(after.example, "AI 画面の右の列");
  assert.deepEqual(after.former, ["検収待ち"]);
  const r2 = proposeTerms([{ term: "報告待ち", means: "AI が報告し、人間が選ぶ前のタスク", notMeans: "", former: [], kb: "common" }], BIZ);
  const d = getTerm(r2.proposed[0].id)!;
  assert.equal(d.notMeans, null, "空で渡すと消す案");
  assert.deepEqual(d.former, []);
  assert.equal(d.example, "AI 画面の右の列", "渡していない例は残る");
  const same = proposeTerms([{ term: "報告待ち", means: "AI が報告し、人間が選ぶ前のタスク", kb: "common" }], DEV);
  assert.equal(same.skipped.length, 1, "省いた欄を今の中身で埋めると同じ中身になるので、出さない");
});

test("自分の表が変わると、自分に届く版が変わる(共通の表が同じでも)", () => {
  reset();
  addTerm({ kb: COMMON_KB, term: "あなたの番", means: "人間の番" }, "human");
  const v1 = sessionGlossary(DEV)!.version;
  addTerm({ kb: "claude-code:app-dev", term: "壊し方", means: "わざとコードを壊して、テストが気付くか確かめる記録" }, "human");
  const v2 = sessionGlossary(DEV, v1)!;
  assert.notEqual(v2.version, v1);
  assert.equal(v2.unchanged, undefined, "自分の表が変わったら、中身を届け直す");
  assert.equal(v2.own?.terms.length, 1);
});

test("新しい言葉の案の後に、人間が同じ言葉を足していたら、承認はその言葉を直す形になる", () => {
  reset();
  const d = proposeTerms([{ term: "持ち場", means: "その AI が受け持つ仕事の範囲", notMeans: "人間の仕事" }], DEV).proposed[0];
  assert.equal(d.kind, "new");
  const t = addTerm({ kb: "claude-code:app-dev", term: "持ち場", means: "仮の説明" }, "human");
  assert.equal(glossaryView().drafts[0].current?.id, t.id, "画面には、後から足した同じ言葉を今の定義として並べる");
  const after = approveDraft(d.id, {}, "human");
  assert.equal(after.id, t.id, "言葉は2つにならない");
  assert.equal(after.means, "その AI が受け持つ仕事の範囲");
  assert.equal(listTerms().length, 1);
});

test("探す: 足した順が後でも、言葉がそのまま同じ物を先に出す", () => {
  reset();
  addTerm({ kb: COMMON_KB, term: "報告待ち", means: "人間が選ぶ前の報告" }, "human");
  addTerm({ kb: COMMON_KB, term: "報告", means: "AI が終わった事を書く物" }, "human");
  addTerm({ kb: COMMON_KB, term: "検収", means: "前の呼び方", former: ["報告"] }, "human");
  assert.deepEqual(searchTerms("報告").map((t) => t.term), ["報告", "検収", "報告待ち"], "言葉・旧称がそのまま同じ物が、含むだけの物より先");
});
