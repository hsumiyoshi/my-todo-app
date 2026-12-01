/**
 * #891: ブックマークを、AI が作ったページの入口にする。
 * 人間は「ポータル・ダッシュボード的な各Artifactを俯瞰できる入口がほしい」と言い、今の1行ずつの並びでは物足りなかった。
 * - 1件ごとに、いつ開くか・いまの状態・使える/準備中/しまった・ページを最後に直した日・棚・関係するタスクを持つ
 * - 事業AI は、自分の作業用の子が足したページも、区切りごとに書き直せる(#1018 から、子も親の物を書き直せる)
 * - 画面は棚ごとにカードで並べ、しまった物は下に畳む
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { createTask, deleteTask } from "../lib/tasks";
import { setupBookmarks } from "../lib/bookmarks/schema";
import { addBookmark, getBookmark, listBookmarks, updateBookmark } from "../lib/bookmarks/store";
import { registerBookmarkTools } from "../lib/bookmarks/mcp";
import { PATCH as patchRoute } from "../app/api/bookmarks/[id]/route";
import { GET as listRoute } from "../app/api/bookmarks/route";
import { dayLabel, groupByShelf, isFresh } from "../components/bookmarkShelves";

const BIZ = "ai:claude-code:haruki";
const CHILD = "ai:claude-code:haruki-work";
const OTHER = "ai:claude-code:private";
const clear = () => getDb().run(sql`DELETE FROM bookmarks`);

test("前の表に欄を足す。前の行は消えず「使える」になる。2度目は何もしない", () => {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE bookmarks (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, url TEXT NOT NULL, note TEXT,
    created_at TEXT NOT NULL, created_by TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL)`);
  db.exec("INSERT INTO bookmarks (title, url, created_at, created_by, updated_at, updated_by) VALUES ('図鑑', 'https://a.example', 'x', 'human', 'x', 'human')");
  setupBookmarks(db);
  setupBookmarks(db);
  assert.deepEqual(db.prepare("SELECT title, phase, state, shelf, open_when, page_updated_on, task_id FROM bookmarks").all(), [
    { title: "図鑑", phase: "live", state: null, shelf: null, open_when: null, page_updated_on: null, task_id: null },
  ]);
  db.close();
});

test("足す: いつ開くか・いまの状態・状態・最後に直した日・棚・関係するタスクを持つ。タスクは番号でも id でもよい", () => {
  clear();
  const t = createTask({ title: "P891 本線", status: "todo" }, "human");
  const a = addBookmark(
    { title: "本線の今", url: "https://claude.ai/artifact/p891", note: "事業の今の1枚", openWhen: "週の頭に見る", state: "R1a の注文待ち", phase: "wip", pageUpdatedOn: "2026-11-27", shelf: "  ロボット \n 本線 ", task: `#${t.seq}` },
    BIZ
  ).bookmark;
  assert.deepEqual(
    [a.openWhen, a.state, a.phase, a.pageUpdatedOn, a.shelf, a.taskId],
    ["週の頭に見る", "R1a の注文待ち", "wip", "2026-11-27", "ロボット 本線", t.id],
    "棚は見出しなので1行にする"
  );
  assert.equal(addBookmark({ url: "https://b.example", task: t.seq }, "human").bookmark.taskId, t.id, "数の番号");
  assert.equal(addBookmark({ url: "https://c.example", task: t.id }, "human").bookmark.taskId, t.id, "id");
  const plain = addBookmark({ url: "https://d.example" }, "human").bookmark;
  assert.deepEqual([plain.phase, plain.state, plain.shelf, plain.taskId], ["live", null, null, null], "書かなければ「使える」");
  for (const [raw, re] of [
    [{ pageUpdatedOn: "11/27" }, /YYYY-MM-DD/],
    [{ pageUpdatedOn: "2026-02-30" }, /という日はありません/],
    [{ phase: "old" }, /live\(使える\)・wip\(準備中\)・shelved\(しまった\)/],
    [{ shelf: "あ".repeat(21) }, /棚は20字まで/],
    [{ state: "あ".repeat(141) }, /いまの状態は140字まで/],
    [{ openWhen: 3 }, /いつ開くかは文字で/],
    [{ task: "#99999999" }, /#99999999 が見つかりません/],
    [{ task: "a b" }, /番号\(例: 880\)か id/],
  ] as const)
    assert.throws(() => addBookmark({ url: `https://e.example/${Math.random()}`, ...raw }, "human"), re, JSON.stringify(raw));
  assert.equal(listBookmarks().length, 4, "断った物は足さない");
});

test("直す: 送った欄だけ。空で消す。状態を書き直しても、ほかの欄は残る", () => {
  clear();
  const t = createTask({ title: "P891 直す", status: "todo" }, "human");
  const a = addBookmark({ url: "https://claude.ai/artifact/fix", openWhen: "朝", state: "古い状態", shelf: "事業", task: t.seq, pageUpdatedOn: "2026-11-20" }, BIZ).bookmark;
  const n = updateBookmark(a.id, { state: "新しい状態", pageUpdatedOn: "2026-11-27" }, BIZ, { owner: BIZ });
  assert.deepEqual([n.state, n.pageUpdatedOn, n.openWhen, n.shelf, n.taskId, n.phase], ["新しい状態", "2026-11-27", "朝", "事業", t.id, "live"]);
  const w = updateBookmark(a.id, { phase: "wip" }, "human");
  assert.deepEqual([w.phase, w.state, w.pageUpdatedOn, w.taskId], ["wip", "新しい状態", "2026-11-27", t.id], "状態だけ直すと、ほかの欄は残る");
  const c = updateBookmark(a.id, { state: "", pageUpdatedOn: "", shelf: "", task: "", openWhen: null, phase: "shelved" }, "human");
  assert.deepEqual([c.state, c.pageUpdatedOn, c.shelf, c.taskId, c.openWhen, c.phase], [null, null, null, null, null, "shelved"]);
});

test("持ち主: AI は、自分の作業用の子(自分の名前-札)が足した物も読み・直せる。子も親の物を読み・直せる(#1018)。ほかのAIはどちらも触れない", () => {
  clear();
  const mine = addBookmark({ title: "親の物", url: "https://p.example" }, BIZ).bookmark;
  const kid = addBookmark({ title: "子の物", url: "https://k.example" }, CHILD).bookmark;
  addBookmark({ title: "似た名前", url: "https://s.example" }, "ai:claude-code:harukix").bookmark;
  addBookmark({ title: "人間の物", url: "https://h.example" }, "human");
  assert.deepEqual(listBookmarks({ owner: BIZ }).map((b) => b.title).sort(), ["子の物", "親の物"], "名前の頭が同じでも、-札 の無い物は別のAI");
  assert.deepEqual(listBookmarks({ owner: CHILD }).map((b) => b.title).sort(), ["子の物", "親の物"], "子からも、親の物が返る(#1018)");
  assert.equal(updateBookmark(kid.id, { state: "親が書き直した" }, BIZ, { owner: BIZ }).state, "親が書き直した");
  assert.equal(updateBookmark(mine.id, { state: "子が書き直した" }, CHILD, { owner: CHILD }).state, "子が書き直した", "子も親の物を直せる(#1018)");
  assert.throws(() => updateBookmark(kid.id, { state: "x" }, OTHER, { owner: OTHER }), /見つかりません/);
  assert.equal(getBookmark(kid.id, "human"), null, "人間の持ち物の扱いは今までどおり(人間が足した物だけ)");
});

test("人間の一覧は、関係するタスクの番号と題名を付ける。消したタスクは出さない", async () => {
  clear();
  const t = createTask({ title: "P891 一覧のタスク", status: "todo" }, "human");
  const gone = createTask({ title: "P891 消すタスク", status: "todo" }, "human");
  addBookmark({ title: "付き", url: "https://t1.example", task: t.seq }, BIZ);
  addBookmark({ title: "消えた", url: "https://t2.example", task: gone.seq }, BIZ);
  deleteTask(gone.id, "human");
  const res = await listRoute(new NextRequest("http://localhost/api/bookmarks"));
  const list = ((await res.json()) as { bookmarks: { title: string; task?: unknown }[] }).bookmarks;
  assert.deepEqual(list.find((b) => b.title === "付き")?.task, { id: t.id, seq: t.seq, title: "P891 一覧のタスク" });
  assert.equal(list.find((b) => b.title === "消えた")?.task, null);
  assert.equal(listBookmarks().find((b) => b.title === "付き")?.task, undefined, "withTask を渡さなければ付けない");
});

test("画面の口: しまう・出す。状態の名前が違えば 400", async () => {
  clear();
  const b = addBookmark({ title: "しまう物", url: "https://sh.example" }, BIZ).bookmark;
  const req = (body: unknown) => new NextRequest(`http://localhost/api/bookmarks/${b.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const ctx = { params: Promise.resolve({ id: String(b.id) }) };
  assert.equal((await patchRoute(req({ phase: "shelved" }), ctx)).status, 200);
  assert.equal(getBookmark(b.id)?.phase, "shelved");
  assert.equal((await patchRoute(req({ phase: "live" }), ctx)).status, 200);
  assert.equal(getBookmark(b.id)?.phase, "live");
  assert.equal((await patchRoute(req({ phase: "gone" }), ctx)).status, 400);
});

test("MCP: 新しい欄を snake_case で足し・直せる。子の物は親の bookmark_list に出る。関係するタスクの題名は返さない", async () => {
  clear();
  const t = createTask({ title: "P891 私用の題名かもしれない", status: "todo" }, "human");
  const tools = new Map<string, (a: Record<string, unknown>) => Promise<{ isError?: boolean; content: { text: string }[] }>>();
  const server = { registerTool: (name: string, _meta: unknown, fn: never) => tools.set(name, fn) };
  const call = async (actor: string, name: string, args: Record<string, unknown> = {}) => {
    tools.clear();
    registerBookmarkTools(server as never, { actor: () => actor });
    const r = await tools.get(name)!(args);
    return r.isError ? { error: r.content[0].text } : (JSON.parse(r.content[0].text) as Record<string, unknown>);
  };
  const added = (await call(CHILD, "bookmark_add", {
    title: "工場の手引き",
    url: "https://claude.ai/artifact/kojo",
    open_when: "町工場の日の前の晩",
    state: "見方を3つに絞った",
    phase: "wip",
    page_updated_on: "2026-11-26",
    shelf: "ロボット",
    task_id: String(t.seq),
  })) as { bookmark: { id: number; phase: string; shelf: string; taskId: string } };
  assert.deepEqual([added.bookmark.phase, added.bookmark.shelf, added.bookmark.taskId], ["wip", "ロボット", t.id]);
  const parentList = (await call(BIZ, "bookmark_list")) as { bookmarks: { id: number }[] };
  assert.deepEqual(parentList.bookmarks.map((b) => b.id), [added.bookmark.id], "子が足した物も、親の一覧に出る");
  const again = (await call(BIZ, "bookmark_add", { title: "x", url: "https://claude.ai/artifact/kojo" })) as { existing: boolean; bookmark?: { id: number } };
  assert.equal(again.bookmark?.id, added.bookmark.id, "子の物なら、その1件を返す");
  const fixed = (await call(BIZ, "bookmark_update", { id: added.bookmark.id, state: "見学を終えた", page_updated_on: "2026-11-28", phase: "live" })) as {
    bookmark: { state: string; pageUpdatedOn: string; phase: string; openWhen: string };
  };
  assert.deepEqual([fixed.bookmark.state, fixed.bookmark.pageUpdatedOn, fixed.bookmark.phase, fixed.bookmark.openWhen], ["見学を終えた", "2026-11-28", "live", "町工場の日の前の晩"]);
  assert.doesNotMatch(JSON.stringify(await call(BIZ, "bookmark_list")), /私用の題名かもしれない/, "タスクの題名は AI に返さない");
  assert.match(String((await call(BIZ, "bookmark_update", { id: added.bookmark.id, page_updated_on: "明日" })).error), /YYYY-MM-DD/);
  assert.match(String((await call(OTHER, "bookmark_update", { id: added.bookmark.id, state: "乗っ取り" })).error), /見つかりません/);
  // 道具の説明に、書き直す決まりがある(AI は説明を読んで動く)
  let desc = "";
  registerBookmarkTools({ registerTool: (name: string, meta: { description: string }) => name === "bookmark_update" && (desc = meta.description) } as never, { actor: () => BIZ });
  assert.match(desc, /区切りごとに state と page_updated_on を書き直す/);
  assert.match(desc, /phase=shelved/);
});

test("画面: 棚は、初めて足した順。棚の無い物は最後。日は「今日・昨日・N日前」、7日より前は月/日。新しい印は3日の内", () => {
  const b = (shelf: string | null, createdAt: string) => ({ shelf, createdAt });
  const groups = groupByShelf([b("事業", "2026-11-20"), b(null, "2026-11-01"), b("ロボット", "2026-11-25"), b("ロボット", "2026-11-10"), b("事業", "2026-11-26")]);
  assert.deepEqual(
    groups.map((g) => [g.shelf, g.items.length]),
    [
      ["ロボット", 2],
      ["事業", 2],
      [null, 1],
    ]
  );
  assert.deepEqual(groups[0].items.map((x) => x.createdAt), ["2026-11-25", "2026-11-10"], "棚の中は渡された順(新しく足した順)のまま");
  const today = "2026-11-27";
  assert.deepEqual(
    ["2026-11-27", "2026-11-26", "2026-11-24", "2026-11-21", "2026-11-20"].map((d) => dayLabel(d, today)),
    ["今日", "昨日", "3日前", "6日前", "11/20"]
  );
  assert.deepEqual(
    ["2026-11-27", "2026-11-25", "2026-11-24", "2026-11-28", null].map((d) => isFresh({ pageUpdatedOn: d }, today)),
    [true, true, false, false, false],
    "先の日付は新しいに数えない"
  );
});
