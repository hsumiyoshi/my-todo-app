/**
 * #1932: スマホの枝の地図で、リンクが矢印だけになり、何のタスクやページが付いているか分からなかった。
 * 付ける時はタスクを番号で付け、読む時とページが訊いた時は、飛び先の名前を返す。地図とタスクは作り物
 */
import "./setup";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { POST as mcpRoute } from "../app/api/mcp/route";
import { addBookmark } from "../lib/bookmarks/store";
import { getDb } from "../lib/db";
import type { Op } from "../lib/mind/draft";
import { editMap } from "../lib/mind/edit";
import type { Branch } from "../lib/mind/model";
import { ASK_NAMES, pageNames, placesOf, tagsOf, untag } from "../lib/mind/places";
import { readMap } from "../lib/mind/read";
import { loadMap } from "../lib/mind/store";
import { syncMaps } from "../lib/mind/sync";
import { addComment, createTask, type Task, updateTask } from "../lib/tasks";

let clock = 0;
const now = () => (clock += 30_000);
const b = (n: number, t: string, p: string | null, over: Partial<Branch> = {}): Branch => ({ n, t, p, o: n, x: null, y: null, c: 0, d: 0, by: "me", u: 1000 + n, ut: 1000 + n, ...over });
const seed = () => syncMaps({ v: 1, dev: "dA", cur: "m1", maps: [{ id: "m1", rev: 0, top: { name: "庭", root: "b1", made: 5, gone: 0 }, nodes: { b1: b(1, "庭", null), b2: b(2, "棚", "b1"), b3: b(3, "水やり", "b1") } }] }, now());
/** 画面で足した枝を送る */
const send = (nodes: Record<string, Branch>) => syncMaps({ v: 1, maps: [{ id: "m1", rev: loadMap("m1")!.rev, nodes }] }, now());
const edit = (...ops: Op[]) => editMap({ ops, said: "お願い" }, now()).split("\n")[0];
const at = (n: number) => [...loadMap("m1")!.nodes.values()].find((x) => x.n === n)!;
const no = (op: Op, msg: RegExp) => assert.throws(() => edit(op), msg);
const url = (t: Task) => `https://todo.example.com/tasks/${t.id}`;
const ART = "https://claude.ai/artifact/AbCdEf123";

let shelf: Task;
let water: Task;
beforeEach(() => {
  clock = Date.UTC(2031, 1, 3);
  for (const t of ["mind_maps", "mind_nodes", "mind_edits", "mind_devs", "meta", "bookmarks", "activity_log", "tasks"]) getDb().run(sql.raw(`DELETE FROM ${t}`));
  shelf = createTask({ title: "棚を組み立てる", status: "todo" }, "human");
  water = createTask({ title: "じょうろを買う", status: "todo", assigneeType: "ai", assigneeId: "claude-code:app-dev" }, "human");
  seed();
});

test("字の中の番号を、地図のページと同じ決まりで読む", () => {
  assert.deepEqual(tagsOf("棚 #12 と#3、＃４ #12"), [12, 3, 4]);
  for (const t of ["a#12", "##12", "x/#12", "&#12;", "#123456", "#12a", "issue #12", "#0", "12"]) assert.deepEqual(tagsOf(t), [], t);
  assert.equal(untag("棚 #12 と #3 issue #12", [12]), "棚 と #3 issue #12");
});

test("タスクは、番号でも住所でも付けられる。字の後ろの番号になり、答えは題名で返る", () => {
  assert.equal(edit({ do: "set", n: 2, was: "棚", link: `#${shelf.seq}` }), "『庭』で、2番『棚』に、タスク『棚を組み立てる』を付けました");
  assert.deepEqual([at(2).t, at(2).ln], [`棚 #${shelf.seq}`, undefined]);
  for (const link of [url(water), ` ${water.seq} `, `https://todo.example.com/ai?task=${water.id}`]) {
    edit({ do: "set", n: 3, was: "水やり", link });
    assert.equal(at(3).t, `水やり #${water.seq}`, link);
    edit({ do: "undo" });
    assert.equal(at(3).t, "水やり");
  }
  assert.match(edit({ do: "set", n: 2, was: "棚", link: url(shelf) }), /もうその形です/);
  no({ do: "set", n: 3, was: "水やり", link: "#99999" }, /#99999 というタスクは有りません。何も変えていません/);
  // 足す枝にも付く
  assert.equal(edit({ do: "add", under: 1, text: "道具", kind: "やる事", link: `＃${water.seq}` }), "『庭』で、1番の下に、4番『道具』(やる事)を足しました。同じ枝に、タスク『じょうろを買う』を付けました");
  assert.equal(at(4).t, `道具 #${water.seq}`);
});

test("続けて直す時の返事に、付いたタスクの番号は混ざらない(声で読み上げるため)", () => {
  edit({ do: "set", n: 2, was: "棚", link: `#${shelf.seq}` });
  assert.equal(edit({ do: "set", n: 2, was: "棚", kind: "やる事" }), "『庭』で、2番『棚』を、やる事にしました");
  assert.match(edit({ do: "move", n: 2, was: "棚", under: 3 }), /2番『棚』を/);
  send({ b9: b(9, `#${shelf.seq}`, "b1") });
  assert.match(edit({ do: "remove", n: 9, was: `#${shelf.seq}` }), /9番『棚を組み立てる』/);
});

test("タスクを付けても、ほかのページのリンクは消えない", () => {
  edit({ do: "set", n: 2, was: "棚", link: ART, link_name: "棚の図面" });
  edit({ do: "set", n: 2, was: "棚", link: `#${shelf.seq}` });
  assert.deepEqual([at(2).t, at(2).ln, at(2).lt], [`棚 #${shelf.seq}`, ART, "棚の図面"]);
  // 外すのは、リンクが先。もう1回で、タスクを外す
  assert.match(edit({ do: "set", n: 2, was: "棚", link: "" }), /のリンクを外しました$/);
  assert.deepEqual([at(2).t, at(2).ln, at(2).lt], [`棚 #${shelf.seq}`, "", ""]);
  assert.match(edit({ do: "set", n: 2, was: "棚", link: " " }), /から、タスク『棚を組み立てる』を外しました$/);
  assert.equal(at(2).t, "棚");
  assert.match(edit({ do: "set", n: 2, was: "棚", link: "" }), /もうその形です/);
});

test("番号だけの枝からタスクを外すと、題名が字として残る。写真の枝は、字が空のまま", () => {
  send({ b4: b(4, `#${shelf.seq}`, "b1"), b5: b(5, `#${water.seq}`, "b1", { im: { f: "x" } }) });
  edit({ do: "set", n: 4, was: `#${shelf.seq}`, link: "" }, { do: "set", n: 5, was: `#${water.seq}`, link: "" });
  assert.deepEqual([at(4).t, at(5).t], ["棚を組み立てる", ""]);
});

test("字を言い直しても、付いたタスクは残る。新しい字に番号が有れば、そちらにする", () => {
  edit({ do: "set", n: 2, was: "棚", link: `#${shelf.seq}` });
  assert.match(edit({ do: "text", n: 2, was: "棚", text: "物置" }), /2番を、『物置』に直しました$/);
  assert.equal(at(2).t, `物置 #${shelf.seq}`);
  edit({ do: "text", n: 2, was: "物置", text: `道具箱 #${water.seq}` });
  assert.equal(at(2).t, `道具箱 #${water.seq}`);
  // タスクの無い番号は、ただの字
  edit({ do: "text", n: 3, was: "水やり", text: "水やり #99999" });
  edit({ do: "text", n: 3, was: "水やり", text: "水まき" });
  assert.equal(at(3).t, "水まき");
  no({ do: "text", n: 2, was: "道具箱", text: "あ".repeat(999) }, /1000字まで/);
});

test("リンクの名前: 付ける・替える・外す。住所を替えると、前の名前は残らない", () => {
  assert.match(edit({ do: "set", n: 2, was: "棚", link: ART, link_name: " 棚の\n図面 " }), /2番『棚』に、リンク『棚の 図面』を付けました$/);
  assert.match(edit({ do: "set", n: 2, was: "棚", link_name: "新しい図面" }), /のリンクの名前を、『新しい図面』にしました$/);
  assert.deepEqual([at(2).ln, at(2).lt], [ART, "新しい図面"]);
  assert.match(edit({ do: "set", n: 2, was: "棚", link: "https://example.com/b" }), /にリンクを付けました$/);
  assert.equal(at(2).lt, "");
  edit({ do: "undo" });
  assert.deepEqual([at(2).ln, at(2).lt], [ART, "新しい図面"]);
  assert.match(edit({ do: "set", n: 2, was: "棚", link_name: "" }), /のリンクの名前を外しました$/);
  no({ do: "set", n: 3, was: "水やり", link_name: "図面" }, /3番には、リンクが付いていません/);
  no({ do: "set", n: 3, was: "水やり", link: "http://example.com", link_name: "図面" }, /https:\/\/ で始まる住所だけ/);
});

test("声で読むと、付いているタスクとページの名前が出る", () => {
  addBookmark({ title: "庭の間取り", url: `${ART}/` }, "human");
  send({
    b4: b(4, `棚 #${shelf.seq}`, "b1", { ln: url(shelf), kd: "t" }),
    b5: b(5, "雨水", "b1", { ln: url(water) }),
    b6: b(6, "図", "b1", { ln: ART }),
    b7: b(7, "外", "b1", { ln: "https://www.example.com/a", lt: "種の店" }),
    b8: b(8, "外2 #99999", "b1", { ln: "https://www.example.com/a" }),
    b9: b(9, "壊れた住所", "b1", { ln: "https://" }),
  });
  const text = readMap({});
  for (const line of [
    `  4 棚 #${shelf.seq}［やる事］（タスク『棚を組み立てる』）`,
    "  5 雨水（タスク『じょうろを買う』）",
    "  6 図（リンク『庭の間取り』）",
    "  7 外（リンク『種の店』）",
    "  8 外2 #99999（リンク example.com）",
    "  9 壊れた住所（リンク ）",
    "  3 水やり",
  ]) assert.ok(text.split("\n").includes(line), `${line}\n---\n${text}`);
  assert.match(readMap({ find: "雨水" }), /\n5 雨水（タスク『じょうろを買う』）\(1番『庭』の下\)\n/);
});

test("ページの名前は、ブックマーク → タスクの資料と説明 → 新しいコメントの順に探す", () => {
  const u = (k: string) => `https://claude.ai/artifact/${k}`;
  addComment(shelf.id, `前の版は [古い名前](${u("a")})`, "ai:claude-code:app-dev");
  addComment(shelf.id, `[新しい名前](${u("a")}#top) と [こちら](${u("b")}) と [${u("c")}](${u("c")})`, "ai:claude-code:app-dev");
  addComment(water.id, `[コメントの名前](${u("d")}) [コメントの名前2](${u("e")})`, "ai:claude-code:app-dev");
  updateTask(water.id, { links: [`[資料の名前](${u("d")})`, u("f")], description: `下書き: [説明の名前](${u("f")})` }, "human");
  addBookmark({ title: "しおりの名前", url: u("e") }, "human");
  assert.deepEqual(Object.fromEntries(pageNames(["a", "b", "c", "d", "e", "f", "g"].map(u))), { [u("a")]: "新しい名前", [u("d")]: "資料の名前", [u("e")]: "しおりの名前", [u("f")]: "説明の名前" });
  assert.deepEqual([...pageNames([u("e"), `${u("e")}#top`, `${u("e")}/`]).values()], ["しおりの名前", "しおりの名前", "しおりの名前"]);
  // 古いコメントまで、分けて読む
  getDb().transaction(() => { for (let i = 0; i < 1100; i++) addComment(shelf.id, `[別の物${i}](${u("z")}${i})`, "ai:claude-code:app-dev"); });
  assert.deepEqual([...pageNames([u("a"), u("z7"), u("no")])], [[u("a"), "新しい名前"], [u("z7"), "別の物7"]]);
  // 住所の頭が同じだけの、別のページの名前は取らない
  assert.deepEqual([...pageNames([u("")])], []);
});

test("ページが訊くと、タスクは短い一覧の形、ほかのページは名前、分からない物は null で返る", () => {
  addBookmark({ title: "庭の間取り", url: ART }, "human");
  const names = [url(water), ART, "https://example.com/x", "https://todo.example.com/tasks/no-such-task"];
  const r = syncMaps({ v: 1, maps: [], names }, now());
  const { task } = r.names![names[0]] as unknown as { task: Record<string, unknown> };
  assert.deepEqual([task.id, task.seq, task.title, task.status, task.who], [water.id, water.seq, "じょうろを買う", "todo", "claude-code:app-dev"]);
  assert.deepEqual(names.slice(1).map((u) => r.names![u]), [{ name: "庭の間取り" }, null, null]);
  assert.ok(!("names" in syncMaps({ v: 1, maps: [] }, now())), "訊かれない時は、付けない");
  assert.ok(!("names" in syncMaps({ v: 1, maps: [], names: [] }, now())));
  assert.equal(Object.keys(placesOf(Array.from({ length: 30 }, (_, i) => `https://example.com/${i}`))).length, ASK_NAMES);
});

test("道具の口: 名前を訊ける。作業のセッションには返さない", async () => {
  process.env.API_TOKEN = "tok";
  const call = async (ai: string, name: string, args: unknown) => {
    const res = await mcpRoute(
      new NextRequest("http://localhost/api/mcp", {
        method: "POST",
        headers: { Authorization: "Bearer tok", "X-Actor-Id": ai, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      })
    );
    const raw = await res.text();
    return JSON.parse(raw.match(/^data: (.*)$/m)?.[1] ?? raw).result as { isError?: boolean; content: { text: string }[] };
  };
  try {
    const args = { v: 1, maps: [], names: [url(shelf)] };
    const ok = await call("ClaudePage", "mind_sync", args);
    assert.equal(JSON.parse(ok.content[0].text).names[url(shelf)].task.title, "棚を組み立てる");
    assert.equal(ok.content.length, 1);
    const ng = await call("claude-code:app-dev", "mind_sync", args);
    assert.ok(ng.isError && !ng.content[0].text.includes("棚"));
    const said = await call("ClaudeTalk", "mind_edit", { map: "m1", ops: [{ do: "set", n: 2, was: "棚", link: ART, link_name: "棚の図面" }], said: "図面を付けて" });
    assert.match(said.content[0].text, /リンク『棚の図面』を付けました/);
  } finally {
    delete process.env.API_TOKEN;
  }
});
