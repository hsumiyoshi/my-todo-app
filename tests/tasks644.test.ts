/**
 * タスク一覧(#644)。状態ごとの画面を1つにまとめ、絞り込み(すべて・状態)と並び(やる順・日付順)を付けた。
 * 並べ方(lib/listOrder.ts)・「すべて」の顔ぶれ(lib/place.ts)・待たせている件数(lib/deps.ts)を確かめる
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { addComment, createTask, listTasks, updateTask } from "../lib/tasks";
import { setPrerequisites, waitingCountMap, withWaiting } from "../lib/deps";
import { ALL_VIEW, inPlaceView, OPEN_PLACES, viewStatuses, WAITING_PLACE } from "../lib/place";
import { DEFAULT_LIST_ORDER, isListOrder, LIST_ORDER_LABELS, LIST_ORDERS, sectionsFor, type Listable } from "../lib/listOrder";
import { KNOWN_PAGES, pagePath } from "../lib/pagePath";

const TODAY = "2031-06-10";
let n = 0;
/** 並べる物。作った時刻は、呼んだ順に1分ずつ新しくなる */
const row = (name: string, extra: Partial<Listable> = {}): Listable & { name: string } => ({
  name,
  seq: ++n,
  dueDate: null,
  scheduledDate: null,
  priority: null,
  waiting: 0,
  createdAt: new Date(Date.UTC(2031, 5, 1, 0, n)).toISOString(),
  ...extra,
});
const names = (rows: { name: string }[]) => rows.map((r) => r.name);

test("並びの種類: やる順・日付順・動いた順(#1831)の3つ。初めは、やる順", () => {
  assert.deepEqual(LIST_ORDERS, ["turn", "date", "moved"]);
  assert.equal(DEFAULT_LIST_ORDER, "turn");
  assert.deepEqual(LIST_ORDER_LABELS, { turn: "やる順", date: "日付順", moved: "動いた順" });
  assert.deepEqual(["turn", "date", "moved", "name", "", null, undefined].map(isListOrder), [true, true, true, false, false, false, false]);
});

test("やる順: 4つの段に分けて見出しを付ける。空の段は出さない。段の中は、依存図の「あなたの番」と同じ順", () => {
  const late = row("期限切れ", { dueDate: "2031-06-08" });
  const today = row("今日の予定", { scheduledDate: TODAY });
  const p1 = row("優先度が高い", { priority: 1 });
  const holds3 = row("3件を待たせる", { waiting: 3 });
  const holds1 = row("1件を待たせる", { waiting: 1 });
  const soon = row("3日後が締切", { dueDate: "2031-06-13" });
  const far = row("来月が締切", { dueDate: "2031-07-20" });
  const sections = sectionsFor([far, soon, holds1, holds3, p1, today, late], "turn", TODAY);
  assert.deepEqual(sections.map((s) => [s.key, s.label, names(s.rows)]), [
    ["now", "今日まで・優先", ["優先度が高い", "期限切れ", "今日の予定"]],
    ["blocking", "ほかを待たせている", ["3件を待たせる", "1件を待たせる"]],
    ["soon", "7日以内", ["3日後が締切"]],
    ["later", "その他", ["来月が締切"]],
  ]);
  // 空の段は返さない。何も無ければ、区切りも無い
  assert.deepEqual(sectionsFor([soon], "turn", TODAY).map((s) => s.key), ["soon"]);
  assert.deepEqual(sectionsFor([], "turn", TODAY), []);
  // 渡した並びは、書き換えない
  const input = [far, soon];
  sectionsFor(input, "turn", TODAY);
  assert.deepEqual(names(input), ["来月が締切", "3日後が締切"]);
});

test("やる順の「その他」: 手がかり(日付・優先度)の有る物を先に、無い物は新しく作った順に並べる", () => {
  const old = row("古いメモ");
  const p3 = row("優先度が低い", { priority: 3 });
  const far = row("来月が締切", { dueDate: "2031-07-20" });
  const mid = row("中ごろのメモ");
  const fresh = row("足したばかりのメモ");
  const [later] = sectionsFor([old, p3, far, mid, fresh], "turn", TODAY);
  assert.equal(later.key, "later");
  // 足したばかりの物が、いちばん下へ行かない(番号の順なら、古いメモが先になる)
  assert.deepEqual(names(later.rows), ["優先度が低い", "来月が締切", "足したばかりのメモ", "中ごろのメモ", "古いメモ"]);
  // ほかの段は、新しい順に並べ替えない(日付の近い順のまま)
  const a = row("5日後", { dueDate: "2031-06-15" });
  const b = row("2日後", { dueDate: "2031-06-12" });
  assert.deepEqual(names(sectionsFor([a, b], "turn", TODAY)[0].rows), ["2日後", "5日後"]);
});

test("日付順: やる日(予定日と締切の早い方)の早い順。日付の無い物は後ろにまとめ、新しく作った順", () => {
  const memo1 = row("古いメモ");
  const due = row("締切が20日", { dueDate: "2031-06-20" });
  const both = row("予定が12日・締切が30日", { scheduledDate: "2031-06-12", dueDate: "2031-06-30" });
  const late = row("期限切れ", { dueDate: "2031-06-01" });
  const memo2 = row("新しいメモ");
  const same = row("締切が20日(後から作った)", { dueDate: "2031-06-20" });
  const sections = sectionsFor([memo1, due, both, late, memo2, same], "date", TODAY);
  assert.deepEqual(sections.map((s) => [s.key, s.label, names(s.rows)]), [
    ["dated", "日付あり", ["期限切れ", "予定が12日・締切が30日", "締切が20日", "締切が20日(後から作った)"]],
    ["undated", "日付なし", ["新しいメモ", "古いメモ"]],
  ]);
  // 片方しか無ければ、その区切りだけ
  assert.deepEqual(sectionsFor([memo1], "date", TODAY).map((s) => s.key), ["undated"]);
  assert.deepEqual(sectionsFor([due], "date", TODAY).map((s) => s.key), ["dated"]);
  // 予定日だけの物も「日付あり」に入る(締切が無くても、やる日が決まっている)
  const planned = row("予定が15日(締切なし)", { scheduledDate: "2031-06-15" });
  assert.deepEqual(
    sectionsFor([memo1, due, planned], "date", TODAY).map((s) => [s.key, names(s.rows)]),
    [
      ["dated", ["予定が15日(締切なし)", "締切が20日"]],
      ["undated", ["古いメモ"]],
    ]
  );
  // 優先度や待たせている件数は、日付順では使わない
  const p0 = row("優先度が高いメモ", { priority: 0, waiting: 5 });
  assert.deepEqual(names(sectionsFor([due, p0], "date", TODAY).flatMap((s) => s.rows)), ["締切が20日", "優先度が高いメモ"]);
});

test("「すべて」: 開いている置き場(Inbox・Backlog・Todo・Doing・判断待ち)の物を出す。完了と Archive は出さない", () => {
  assert.deepEqual(OPEN_PLACES, ["inbox", "backlog", "todo", "doing", "waiting"]);
  const shown = (status: string, waitingFor: string | null = null) => inPlaceView(ALL_VIEW, { status, waitingFor });
  assert.deepEqual(["inbox", "backlog", "todo", "doing", "waiting", "done", "archived"].map((s) => shown(s)), [true, true, true, true, true, false, false]);
  // 他者待ち(Todo + 待ち相手)も、開いている物として出す
  assert.equal(shown("todo", "田中さんの返事"), true);
  // 取りに行く状態も、開いている置き場だけ
  assert.equal(viewStatuses(ALL_VIEW), "inbox,backlog,todo,doing,waiting");
  // ほかの絞り込みは、今までどおり
  assert.equal(viewStatuses("todo"), "todo");
  assert.equal(viewStatuses(WAITING_PLACE), "waiting,waiting_ext");
  assert.equal(inPlaceView("todo", { status: "todo" }), true);
  assert.equal(inPlaceView("todo", { status: "doing" }), false);
  assert.equal(inPlaceView(WAITING_PLACE, { status: "todo", waitingFor: "田中さんの返事" }), true);
});

test("待たせている件数: 矢印を先までたどり、終わっていないタスクを数える。待たせていない物には付けない", () => {
  const db = getDb();
  db.run(sql`DELETE FROM task_deps`);
  db.run(sql`DELETE FROM tasks`);
  const mk = (title: string) => createTask({ title, status: "todo" }, "human");
  // 図面 → 見積り → 発注 → 納品。図面は、別に「相談」も待たせる
  const plan = mk("図面を描く");
  const quote = mk("見積りを取る");
  const order = mk("発注する");
  const deliver = mk("納品を受ける");
  const talk = mk("相談する");
  const alone = mk("関係の無い用事");
  setPrerequisites(quote.id, [plan.id], "human");
  setPrerequisites(order.id, [quote.id], "human");
  setPrerequisites(deliver.id, [order.id], "human");
  setPrerequisites(talk.id, [plan.id], "human");
  const count = () => Object.fromEntries([...waitingCountMap()].map(([id, c]) => [[plan, quote, order, deliver, talk, alone].find((t) => t.id === id)!.title, c]));
  assert.deepEqual(count(), { 図面を描く: 4, 見積りを取る: 2, 発注する: 1 });
  // 一覧には、待たせている物にだけ付ける。ほかの欄は変えない
  const list = withWaiting([plan, deliver, alone]);
  assert.deepEqual(list.map((t) => [t.title, t.waiting]), [["図面を描く", 4], ["納品を受ける", undefined], ["関係の無い用事", undefined]]);
  assert.equal("waiting" in list[1], false);
  assert.equal(list[0].id, plan.id);
  // 終わった後続は数えない。先の後続が開いていれば、そこは数える
  updateTask(quote.id, { status: "done" }, "human");
  assert.deepEqual(count(), { 図面を描く: 3, 発注する: 1 });
  // 終わったタスクは、待たせている側に数えない
  updateTask(plan.id, { status: "done" }, "human");
  assert.deepEqual(count(), { 発注する: 1 });
  // 後続が全部終われば、付かない
  updateTask(deliver.id, { status: "done" }, "human");
  assert.deepEqual(count(), {});
  // 矢印が1本も無ければ、渡した一覧をそのまま返す
  db.run(sql`DELETE FROM task_deps`);
  const same = [alone];
  assert.equal(withWaiting(same), same);
});

test("探す: 空白で区切った語を、すべて含む物を返す。題名・説明・コメントから探し、全角と半角・大文字と小文字の違いは見ない", () => {
  const db = getDb();
  db.run(sql`DELETE FROM task_deps`);
  db.run(sql`DELETE FROM activity_log`);
  db.run(sql`DELETE FROM tasks`);
  const mk = (title: string, extra: Record<string, unknown> = {}) => createTask({ title, status: "todo", ...extra }, "human");
  const memo = mk("引っ越しの古いメモ");
  const quote = mk("引っ越しの見積り", { description: "3社に頼む。メモは台所の引き出し" });
  const api = mk("API Key を取り直す");
  const wide = mk("ＡＢＣ商事へ電話");
  const talk = mk("相談する");
  addComment(talk.id, "引っ越しの日を決めた", "human");
  const finished = mk("引っ越しの済んだメモ");
  updateTask(finished.id, { status: "done" }, "human");
  const found = (q: string) => listTasks({ q }).map((t) => t.title).sort();
  // 語を1つ: 題名・説明・コメントのどれかに入る物。状態は問わない(完了も出す)
  assert.deepEqual(found("引っ越し"), ["引っ越しの古いメモ", "引っ越しの済んだメモ", "引っ越しの見積り", "相談する"]);
  // 語を2つ: 両方を含む物だけ。続けて書いてある必要は無い。語ごとに、別の欄に入っていてもよい(題名と説明)
  assert.deepEqual(found("引っ越し メモ"), ["引っ越しの古いメモ", "引っ越しの済んだメモ", "引っ越しの見積り"]);
  assert.deepEqual(found("メモ 引っ越し"), found("引っ越し メモ"));
  assert.deepEqual(found("引っ越し　済んだ"), ["引っ越しの済んだメモ"], "全角の空白でも区切る");
  assert.deepEqual(found("引っ越し 決めた"), ["相談する"], "コメントの中の語");
  assert.deepEqual(found("引っ越し 電話"), [], "片方だけの物は出さない");
  // 大文字と小文字・全角と半角の違いは見ない(探す側も、探される側も)
  assert.deepEqual(found("api key"), ["API Key を取り直す"]);
  assert.deepEqual(found("ａｐｉ"), ["API Key を取り直す"]);
  assert.deepEqual(found("abc"), ["ＡＢＣ商事へ電話"]);
  assert.deepEqual(found("ｱﾋﾟ"), []);
  // 番号は、今までどおり1件を指す。全角で打っても同じ
  assert.deepEqual(found(`#${api.seq}`), ["API Key を取り直す"]);
  assert.deepEqual(found(String(wide.seq)), ["ＡＢＣ商事へ電話"]);
  assert.deepEqual(found(`＃${String(memo.seq).replace(/\d/g, (d) => String.fromCharCode(d.charCodeAt(0) + 0xfee0))}`), ["引っ越しの古いメモ"]);
  // ほかの絞り込みと一緒に使える
  assert.deepEqual(listTasks({ q: "引っ越し メモ", statuses: ["done"] }).map((t) => t.title), ["引っ越しの済んだメモ"]);
  assert.equal(quote.status, "todo");
});

test("画面の道: 「すべて」の一覧は /tasks。タスク1件の道(/tasks/:id)とは別に数える", () => {
  assert.equal(pagePath("/tasks"), "/tasks");
  assert.equal(pagePath("/tasks/"), "/tasks");
  assert.equal(pagePath("/tasks/abc-123"), "/tasks/:id");
  assert.equal(KNOWN_PAGES.includes("/tasks"), true);
  // 状態で絞った一覧は、今までの道のまま
  assert.equal(pagePath("/todo"), "/todo");
});
