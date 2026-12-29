/**
 * #1818: 添付の大きさと数の上限を外し、サーバーの空きだけを限りにする。週1回の控えは、8回分が500MB に収まるようにする。
 * 名前と中身は作り物
 */
import "./setup";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { createTask, deleteTask, getTaskActivity, type Task } from "../lib/tasks";
import { addAttachments, getAttachment, listAttachments, purgeCapturePhotos } from "../lib/attachments";
import { addFiles, getFile, listFiles, purgeFiles } from "../lib/files";
import { DB_MEDIA_BYTES, fileNote, goesAhead, INLINE_BYTES, INLINE_MAX, NOTE_NAMES, notedPositions, UPLOAD_PIECE, withoutFileNote } from "../lib/fileRules";
import { appendUpload, IDLE_MS, KEEP_FREE_BYTES, makeRoom, newUpload, STALE_MS, uploadSize } from "../lib/fileStore";
import { AI_PIECE, photoPage } from "../lib/fileForAi";
import { MAX_FORM_BYTES } from "../lib/photoForm";
import { dbMediaBytes } from "../lib/room";
import { POST as comment } from "../app/api/tasks/[id]/comments/route";
import { GET as readersRoute, POST as captureRoute } from "../app/api/capture/route";
import { GET as fileRoute } from "../app/api/files/[id]/route";
import { GET as photoRoute } from "../app/api/attachments/[id]/route";
import { GET as roomRoute, POST as startRoute } from "../app/api/files/uploads/route";
import { DELETE as dropRoute, GET as sizeRoute, PUT as pieceRoute } from "../app/api/files/uploads/[id]/route";
import { POST as chatRoute } from "../app/api/chat/route";
import { POST as mcpRoute } from "../app/api/mcp/route";
import { appendPhotos, inlinePhotos, photosAhead } from "../components/PhotoPicks";
import { forgetUpload, uploadAll, uploadFile, UploadRefused, type Ahead, type UploadJob } from "../components/uploadFile";
import { markAhead, roomNote } from "../components/useFilePicks";
import { scenesNote } from "../components/TaskFiles";
import { thinScenes } from "../components/videoScenes";

const BIZ = "claude-code:haruki";
const AI_HEADERS = { "x-actor-id": BIZ, authorization: "Bearer sk-1818" };
const asAi = async <R>(run: () => Promise<R>): Promise<R> => {
  process.env.API_TOKEN = "sk-1818";
  try {
    return await run();
  } finally {
    delete process.env.API_TOKEN;
  }
};
const DIR = path.join(path.dirname(process.env.DATABASE_PATH!), "task-files");
const onDisk = () => (fs.existsSync(DIR) ? fs.readdirSync(DIR).sort() : []);
beforeEach(() => {
  for (const t of ["task_files", "attachments", "security_events", "questions", "activity_log", "ai_reads", "tasks"]) getDb().run(sql.raw(`DELETE FROM ${t}`));
  fs.rmSync(DIR, { recursive: true, force: true });
});

const jpeg = (n: number, bytes = 20) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(bytes - 4, n)]);
const PDF_HEAD = Buffer.from("%PDF-1.4\n");
const mk = (): Task => createTask({ title: "棚の板を選ぶ", status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
const sent = (data: Buffer): string => {
  const id = newUpload();
  appendUpload(id, 0, data);
  return id;
};
const spoken = (id: string) => getTaskActivity(id).filter((a) => a.action === "comment").map((a) => String(JSON.parse(a.detail ?? "{}").text ?? ""));
const form = (o: { images?: Buffer[]; photoUploads?: unknown; uploads?: unknown; files?: { name: string; data: Buffer }[]; fields?: Record<string, string> }) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o.fields ?? {})) f.append(k, v);
  for (const i of o.images ?? []) {
    f.append("images", new Blob([new Uint8Array(i)]), "p.jpg");
    f.append("sizes", "10x20");
  }
  for (const x of o.files ?? []) f.append("files", new Blob([new Uint8Array(x.data)]), x.name);
  if (o.photoUploads !== undefined) f.append("photoUploads", typeof o.photoUploads === "string" ? o.photoUploads : JSON.stringify(o.photoUploads));
  if (o.uploads !== undefined) f.append("uploads", JSON.stringify(o.uploads));
  return f;
};
const post = async (id: string, o: Parameters<typeof form>[0]) => {
  const res = await comment(new NextRequest(`http://localhost/api/tasks/${id}/comments`, { method: "POST", body: form({ ...o, fields: { text: "見て", ...o.fields } }) }), { params: Promise.resolve({ id }) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
};
const open = (id: string, q = "", headers: Record<string, string> = {}) => fileRoute(new NextRequest(`http://localhost/api/files/${id}${q}`, { headers }), { params: Promise.resolve({ id }) });
type Content = { type: string; text?: string; data?: string; resource?: { mimeType: string; blob: string } };
const tool = (name: string, args: Record<string, unknown>) =>
  asAi(async () => {
    const res = await mcpRoute(
      new Request("http://localhost/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...AI_HEADERS },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      }) as never
    );
    const raw = await res.text();
    return JSON.parse(raw.startsWith("{") ? raw : raw.split("\n").find((l) => l.startsWith("data: "))!.slice(6)).result as { isError?: boolean; content: Content[] };
  });
/** ディスクの空きを、決めた数に見せる */
const withFree = async (bytes: number, run: () => unknown) => {
  const real = fs.statfsSync;
  (fs as { statfsSync: unknown }).statfsSync = () => ({ bavail: bytes, bsize: 1 });
  try {
    await run();
  } finally {
    (fs as { statfsSync: unknown }).statfsSync = real;
  }
};

// ---- 文と一緒に送るか、先に送るか ----

test("先に送る物: 動画や zip・大きい PDF と文字・合わせて20MB を超えた分", () => {
  assert.deepEqual([goesAhead("a.zip", 1, 0), goesAhead("a.mov", 1, 0), goesAhead("a.pdf", INLINE_MAX.pdf, 0), goesAhead("a.pdf", INLINE_MAX.pdf + 1, 0), goesAhead("a.log", INLINE_MAX.text, 0), goesAhead("a.log", INLINE_MAX.text + 1, 0)], [true, true, false, true, false, true]);
  assert.deepEqual([goesAhead("a.txt", 5, INLINE_BYTES.files - 5), goesAhead("a.txt", 5, INLINE_BYTES.files - 4)], [false, true]);
  const f = (name: string, size: number) => ({ name, size }) as File;
  const list = [f("a.pdf", 9_000_000), f("b.mp4", 90_000_000), f("c.pdf", 9_000_000), f("d.pdf", 3_000_000), f("e.txt", 1_000_000)];
  assert.deepEqual(markAhead(list, 0).map((x) => !!x.job), [false, true, false, true, false], "先に送る物は、一緒に送る分に数えない");
  assert.deepEqual(markAhead(list, 19_000_000).map((x) => !!x.job), [true, true, true, true, false]);
  assert.ok(INLINE_BYTES.files + INLINE_BYTES.photos + INLINE_BYTES.scenes < MAX_FORM_BYTES, "選んだ物が、1回の送りの大きさで断られない");
});

test("写真: 頭から14MB までは文と一緒に、残りは先に送る。選んだ順は変えない", async () => {
  const pic = (key: string, size: number) => ({ key, blob: { size, type: "image/jpeg" } as Blob, width: 10, height: 20 }) as Parameters<typeof photosAhead>[0][number];
  const M = 1_000_000;
  assert.equal(inlinePhotos([]), 0);
  assert.equal(inlinePhotos([pic("a", 14 * M)]), 1);
  assert.equal(inlinePhotos([pic("a", 13 * M), pic("b", 2 * M), pic("c", 1)]), 1, "後ろに小さい写真があっても、順を飛ばさない");
  const real = [0, 1, 2].map((n) => ({ key: `p${n}`, blob: new Blob([new Uint8Array(jpeg(n, 7 * M))], { type: "image/jpeg" }), width: 10 + n, height: 20 })) as unknown as Parameters<typeof photosAhead>[0];
  const jobs = new Map<string, Ahead>();
  const ahead = photosAhead(real, jobs);
  assert.deepEqual([ahead.length, ahead[0].file.size, ahead[0].job], [1, 7 * M, { id: null, sent: 0 }]);
  assert.equal(photosAhead(real, jobs)[0], ahead[0], "押し直した時は、同じ送りかけの続きから");
  ahead[0].job.id = "u1";
  const f = new FormData();
  appendPhotos(f, real, ahead);
  assert.deepEqual([f.getAll("images").length, f.getAll("sizes"), JSON.parse(String(f.get("photoUploads")))], [2, ["10x20", "11x20"], [{ id: "u1", bytes: 7 * M, width: 12, height: 20 }]]);
  const few = new FormData();
  appendPhotos(few, real.slice(0, 1), []);
  assert.equal(few.get("photoUploads"), null);
});

test("動画の場面の絵: 合わせて入らない時は、どの動画も同じ数まで減らす。1本1枚でも入らなければ、入る所まで", () => {
  const item = (n: number, size: number) => ({ scenes: { seconds: 8, shots: Array.from({ length: n }, (_, i) => ({ at: i, blob: { size } as Blob })) } });
  const few = [item(8, 10), {}, { scenes: null }];
  assert.equal(thinScenes(few, 80), few);
  const many: { scenes?: ReturnType<typeof item>["scenes"] }[] = [item(8, 10), item(8, 10), item(2, 10), {}];
  assert.deepEqual(thinScenes(many, 100).map((x) => x.scenes?.shots.map((s) => s.at) ?? null), [[1, 3, 5, 7], [1, 3, 5, 7], [0, 1], null]);
  assert.deepEqual(thinScenes([item(8, 60), item(8, 60)], 100).map((x) => x.scenes.shots.length), [1, 0]);
});

test("場面の絵の知らせ: 動画が何本あっても、まとめて書く。作れなかった動画は、名前で言う", () => {
  const v = (name: string, shots: number | null) => ({ file: { name } as File, scenes: shots === null ? null : { shots: Array.from({ length: shots }, (_, at) => ({ at, blob: new Blob([]) })) } });
  const zip = { file: { name: "a.zip" } as File };
  assert.deepEqual(scenesNote([zip]), []);
  assert.deepEqual(scenesNote([v("a.mov", 8), v("b.mov", null)]), ["AI に見せる場面の絵を作っています…"]);
  assert.deepEqual(scenesNote([zip, v("a.mov", 8), v("b.mov", 4)]), ["場面の絵 12枚も一緒に送ります(AI は、絵で動画の中を見ます)"]);
  assert.deepEqual(scenesNote([v("a.mov", 0)]).map((t) => t.slice(0, 7)), ["場面の絵は作れ"]);
  const [ok, no] = scenesNote([v("a.mov", 8), v("b.mov", 0), v("c.mov", 0)]);
  assert.match(ok, /^場面の絵 8枚/);
  assert.match(no, /^「b\.mov」「c\.mov」の場面の絵は作れませんでした/);
});

test("選んだ時に、空きに入らないと知らせる。空きが分からない時は、出さない", () => {
  const f = (name: string, size: number, seconds?: number) => ({ file: { name, size } as File, ...(seconds ? { scenes: { seconds, shots: [] } } : {}) });
  assert.equal(roomNote([f("a.zip", 100)], null), null);
  assert.equal(roomNote([], 0), null);
  assert.equal(roomNote([f("a.zip", 100)], 100), null);
  assert.match(roomNote([f("a.zip", 2_000_000)], 1_000_000)!, /空き 1\.0MB。添えた物は合わせて 2\.0MB\)。いくつか外してください$/);
  assert.match(roomNote([f("a.mov", 2_000_000, 20)], 1_000_000)!, /「a\.mov」は、9秒くらいまで/);
  assert.match(roomNote([f("a.mov", 2_000_000, 20), f("b.mp4", 2_000_000, 20)], 1_000_000)!, /元の動画も残ります\)$/, "ほかの物だけで入らない時は、秒数を言わない");
  assert.match(roomNote([f("a.mov", 200_000, 20), f("b.mp4", 2_000_000, 20)], 1_200_000)!, /「b\.mp4」は、9秒くらいまで/, "いちばん大きい動画を切るように言う");
  assert.match(roomNote([f("a.zip", 2_000_000)], 1_000_000, 700_000)!, /外してください。送りかけの物が 700KB あります。途中でやめた物なら、5分ほどで消えて空きます$/);
  assert.equal(roomNote([f("a.zip", 100)], 100, 700_000), null);
});

test("先に送る: 全部を合わせた割合を知らせる。外した物は、送りかけを消してもらう", async () => {
  const real = globalThis.fetch;
  const calls: string[] = [];
  const starts: { bytes: number; rest: number; mine: string[] }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push(`${init.method} ${url}`);
    if (init.method === "POST") starts.push(JSON.parse(init.body as string));
    return init.method === "POST" ? Response.json({ id: "u", piece: UPLOAD_PIECE }, { status: 201 }) : Response.json({ size: (init.body as Blob).size });
  }) as typeof fetch;
  try {
    const seen: number[] = [];
    const one = (n: number): Ahead => ({ file: new File([new Uint8Array(n)], "a.zip"), job: { id: null, sent: 0 } });
    await uploadAll([], (r) => seen.push(r));
    assert.equal(seen.length, 0, "先に送る物が無ければ、割合を出さない");
    await uploadAll([one(30), one(10)], (r) => seen.push(r));
    assert.deepEqual([seen[0], seen.at(-1), seen.includes(0.75)], [0, 1, true]);
    assert.deepEqual(starts.map(({ bytes, rest, mine }) => [bytes, rest, mine]), [[30, 40, []], [10, 10, ["u"]]], "残りの大きさと、もう送った物を伝える");
    calls.length = 0;
    forgetUpload();
    forgetUpload({ id: null, sent: 0 });
    forgetUpload({ id: "u9", sent: 3 });
    assert.deepEqual(calls, ["DELETE /api/files/uploads/u9"]);
  } finally {
    globalThis.fetch = real;
  }
});

// ---- 受け口 ----

test("空きを聞く口と、送りかけを消す口。どちらも本人だけ", async () => {
  const ask = (headers = {}) => roomRoute(new NextRequest("http://localhost/api/files/uploads", { headers }));
  await withFree(KEEP_FREE_BYTES + 7, async () => assert.deepEqual(await (await ask()).json(), { room: 7, held: 0 }));
  const id = sent(Buffer.from("abc"));
  await withFree(KEEP_FREE_BYTES + 7, async () => assert.deepEqual(await (await ask()).json(), { room: 7, held: 3 }));
  const size = (x: string, headers = {}) => sizeRoute(new NextRequest(`http://localhost/api/files/uploads/${x}`, { headers }), { params: Promise.resolve({ id: x }) });
  assert.deepEqual([await (await size(id)).json(), (await size("../todo")).status], [{ size: 3 }, 404]);
  const drop = (x: string, headers = {}) => dropRoute(new NextRequest(`http://localhost/api/files/uploads/${x}`, { method: "DELETE", headers }), { params: Promise.resolve({ id: x }) });
  await asAi(async () => {
    assert.deepEqual([(await ask(AI_HEADERS)).status, (await drop(id, AI_HEADERS)).status, (await size(id, AI_HEADERS)).status], [403, 403, 403]);
    const wrong = { authorization: "Bearer wrong" };
    assert.deepEqual([(await ask(wrong)).status, (await drop(id, wrong)).status, (await size(id, wrong)).status], [401, 401, 401]);
  });
  assert.equal(uploadSize(id), 3);
  assert.deepEqual([(await drop(id)).status, uploadSize(id), (await drop(id)).status], [204, null, 204]);
  // 添えた物は、この口では消えない
  const f = addFiles(mk().id, [{ name: "a.txt", data: Buffer.alloc(INLINE_MAX.text + 1, 97) }], "human")[0];
  await drop(f.id);
  assert.deepEqual(onDisk(), [f.id]);
});

test("写真を20枚: 先に送った分は後ろに並び、中身はディスクに置く。AI は同じ道具で読める", async () => {
  const t = mk();
  const later = Array.from({ length: 8 }, (_, i) => jpeg(100 + i));
  const r = await post(t.id, { images: Array.from({ length: 12 }, (_, i) => jpeg(i)), photoUploads: later.map((d, i) => ({ id: sent(d), bytes: d.length, width: 30 + i, height: 40.4 })) });
  assert.deepEqual([r.status, r.json.photos], [201, 20]);
  assert.equal(spoken(t.id)[0], "見て\n\n📎 写真 20枚を添えました(get_attachments で from=1 から読む)");
  const list = listAttachments(t.id);
  assert.deepEqual([list.length, list.at(-1)!.position, list.at(-1)!.width, list.at(-1)!.height, list.at(-1)!.bytes], [20, 20, 37, 40, 20]);
  assert.deepEqual(onDisk(), list.slice(12).map((a) => a.id).sort());
  assert.equal(dbMediaBytes(), 12 * 20);
  assert.ok(getAttachment(list[11].id)!.data.equals(jpeg(11)));
  assert.ok(getAttachment(list[19].id)!.data.equals(jpeg(107)));
  const page = await photoRoute(new NextRequest(`http://localhost/api/attachments/${list[19].id}`), { params: Promise.resolve({ id: list[19].id }) });
  assert.ok(Buffer.from(await page.arrayBuffer()).equals(jpeg(107)));
  const ai = await tool("get_attachments", { task_id: t.id, from: 20 });
  assert.ok(ai.content.some((c) => c.data === jpeg(107).toString("base64")));
  // 持ち主のいる写真は、片付けで消えない
  purgeFiles(Date.now() + STALE_MS * 2);
  assert.equal(onDisk().length, 8);
  // 控えから戻して、中身だけが無い時
  fs.rmSync(path.join(DIR, list[18].id));
  assert.equal(getAttachment(list[18].id), null);
  const lost = await tool("get_attachments", { task_id: t.id, from: 18 });
  const said = JSON.parse(lost.content[0].text!) as { shown: { position: number }[]; gone: number[]; goneNote: string };
  assert.deepEqual([said.shown.map((x) => x.position), said.gone, lost.content.filter((c) => c.type === "image").length], [[18, 20], [19], 2], "抜けた番号を知らせ、次の写真と取り違えさせない");
  assert.match(said.goneNote, /もう一度添えてもらって/);
  assert.equal(JSON.parse(ai.content[0].text!).gone, undefined);
  deleteTask(t.id, "human");
  assert.deepEqual([listAttachments(t.id).length, onDisk()], [0, []]);
});

test("AI が読む写真: 4枚までで、合わせて5MB に収まる所まで。大きい1枚は、1枚だけで返す", async () => {
  const size = (...mb: number[]) => mb.map((n, i) => ({ position: i + 1, bytes: n * 1_000_000 }));
  const at = (list: ReturnType<typeof size>, from = 1) => photoPage(list, from).map((m) => m.position);
  assert.deepEqual([at(size(1, 1, 1, 1, 1)), at(size(1, 1, 1, 1, 1), 5), at(size(2, 3, 0.1)), at(size(2, 2, 2, 0.1)), at(size(6, 0.1))], [[1, 2, 3, 4], [5], [1, 2], [1, 2], [1]]);
  const t = mk();
  await post(t.id, { images: [jpeg(1, 2_900_000), jpeg(2, 2_900_000), jpeg(3)] });
  const ai = await tool("get_attachments", { task_id: t.id });
  assert.deepEqual([ai.content.filter((c) => c.type === "image").length, JSON.parse(ai.content[0].text!).next], [1, 2], "続きの番号を返す");
  assert.equal((await tool("get_attachments", { task_id: t.id, from: 2 })).content.filter((c) => c.type === "image").length, 2);
});

test("先に送った写真が受け取れない時は、何も残さない。送り終えた物は残り、直して送り直せる", async () => {
  const t = mk();
  const id = sent(jpeg(1));
  const up = { id, bytes: 20 };
  const text = sent(Buffer.from("絵でない物です。"));
  const huge = sent(jpeg(1, 3_000_001));
  const bad: [Parameters<typeof form>[0], RegExp][] = [
    [{ images: [jpeg(9)], photoUploads: [{ ...up, id: "nai" }] }, /^2枚目の写真が見つかりません/],
    [{ photoUploads: [{ ...up, bytes: 21 }] }, /^1枚目の写真が、途中までしか届いていません/],
    [{ photoUploads: [up, { id: text, bytes: uploadSize(text) }] }, /^2枚目は画像ではありません/],
    [{ photoUploads: [{ id: huge, bytes: 3_000_001 }] }, /^1枚目が大きすぎます/],
    [{ photoUploads: "こわれた" }, /写真の一覧を読めませんでした/],
    [{ photoUploads: [{ id: 1, bytes: 2 }] }, /写真の一覧を読めませんでした/],
    [{ photoUploads: [up], fields: { text: "あ".repeat(60_000) } }, /文字/],
    [{ images: [jpeg(9)], photoUploads: [up], uploads: [{ id: "nai", name: "a.zip", bytes: 5 }] }, /「a\.zip」が見つかりません/],
  ];
  for (const [o, why] of bad) {
    const r = await post(t.id, o);
    assert.ok([400, 413].includes(r.status), String(why));
    assert.match(String(r.json.error), why);
  }
  assert.deepEqual([spoken(t.id).length, listAttachments(t.id).length, onDisk()], [0, 0, [id, text, huge].map((x) => `up-${x}`).sort()]);
  assert.throws(() => addAttachments(t.id, [], "human", [up, up]), "同じ物が2回並ぶと、2つ目で止まる");
  assert.ok(onDisk().includes(`up-${id}`), "途中で止まっても、1つ目は送り終えた物に戻る");
  assert.equal((await post(t.id, { photoUploads: [up] })).status, 201);
  assert.match(String((await post(t.id, { photoUploads: [up] })).json.error), /前の送りで届いているかもしれません/);
});

test("データベースに置く分がいっぱいなら、写真も小さいファイルもディスクに置く。開き方は変わらない", async () => {
  const t = mk();
  const old = addFiles(t.id, [{ name: "古い.txt", data: Buffer.from("古い") }], "human")[0];
  getDb().run(sql`UPDATE task_files SET data = zeroblob(${DB_MEDIA_BYTES - 25}) WHERE id = ${old.id}`);
  const [a, b] = addAttachments(t.id, [{ data: jpeg(1) }, { data: jpeg(2) }], "human");
  assert.equal(dbMediaBytes(), DB_MEDIA_BYTES - 5);
  const [c, d] = addFiles(t.id, [{ name: "寸法.txt", data: Buffer.from("幅は60cm") }, { name: "x.txt", data: Buffer.from("12345") }], "human");
  assert.deepEqual([dbMediaBytes(), onDisk()], [DB_MEDIA_BYTES, [b.id, c.id].sort()]);
  assert.ok(getAttachment(a.id)!.data.equals(jpeg(1)) && getAttachment(b.id)!.data.equals(jpeg(2)));
  assert.equal(getFile(d.id)!.data.toString(), "12345");
  assert.equal(await (await open(c.id)).text(), "幅は60cm");
  assert.deepEqual(await (await open(c.id, "?view=text")).json(), { name: "寸法.txt", text: "幅は60cm", cut: false });
  assert.equal((await tool("get_files", { task_id: t.id, from: 2 })).content[1].text, "幅は60cm");
  // 中身だけが無い時は、無いと言う
  fs.rmSync(path.join(DIR, c.id));
  assert.equal((await open(c.id)).status, 404);
  assert.match((await tool("get_files", { task_id: t.id, from: 2 })).content[0].text!, /もう残っていません/);
});

/** 送りかけを、決めた時間だけ前に動いた事にする */
const rest = (id: string, ms: number) => {
  const at = new Date(Date.now() - ms);
  fs.utimesSync(path.join(DIR, `up-${id}`), at, at);
};
const start = async (name: string, bytes: number, more: object = {}) => {
  const res = await startRoute(new NextRequest("http://localhost/api/files/uploads", { method: "POST", body: JSON.stringify({ name, bytes, ...more }) }));
  return { status: res.status, json: (await res.json()) as { id: string; error?: string } };
};
const put = async (id: string, at: number, data: Buffer, name?: string) => {
  const res = await pieceRoute(new NextRequest(`http://localhost/api/files/uploads/${id}?at=${at}${name === undefined ? "" : `&name=${encodeURIComponent(name)}`}`, { method: "PUT", body: new Uint8Array(data) }), { params: Promise.resolve({ id }) });
  return { status: res.status, json: (await res.json()) as { size?: number; error?: string } };
};

test("止まった送りかけは、空きが要る時に、古い順に足りる分だけ消す。5分たつまでは消さない", async () => {
  const left = sent(Buffer.alloc(200));
  await withFree(KEEP_FREE_BYTES + 90, async () => {
    const early = await start("a.zip", 220);
    assert.deepEqual([early.status, uploadSize(left)], [400, 200]);
    assert.match(early.json.error!, /空き 1KB。.*送りかけの物が 1KB あります。途中でやめた物なら、5分ほどで消えて空きます。片付いたタスク/);
    rest(left, IDLE_MS - 5_000);
    assert.equal((await start("a.zip", 220)).status, 400);
    const later = sent(Buffer.alloc(50));
    rest(later, IDLE_MS);
    rest(left, IDLE_MS + 5_000);
    assert.equal((await start("a.zip", 90)).status, 201);
    assert.deepEqual([uploadSize(left), uploadSize(later)], [200, 50], "今ある空きに入る物なら、消さない");
    assert.equal((await start("a.zip", 341)).status, 400);
    assert.deepEqual([uploadSize(left), uploadSize(later)], [200, 50], "消しても入らない時は、消さずに断る");
    assert.equal((await start("a.zip", 290)).status, 201);
    assert.deepEqual([uploadSize(left), uploadSize(later)], [null, 50], "足りたら、新しい方は残す");
    const moving = sent(Buffer.alloc(5));
    makeRoom(10_000);
    assert.deepEqual([uploadSize(later), uploadSize(moving)], [null, 5], "比べた後に空きが減っても、動いている送りは消さない");
  });
});

test("続けて送る物は、残りも合わせて初めに確かめる。もう送った物は、5分より前の物でも消さない", async () => {
  const [left, mine] = [sent(Buffer.alloc(200)), sent(Buffer.alloc(100))];
  for (const id of [left, mine]) rest(id, IDLE_MS * 2);
  await withFree(KEEP_FREE_BYTES + 90, async () => {
    const no = await start("a.zip", 10, { rest: 291, mine: [mine, 5, "nai"] });
    assert.equal(no.status, 400);
    assert.match(no.json.error!, /いくつか外してください。片付いたタスク/, "自分の送りかけは、待てば空く物として数えない");
    rest(mine, IDLE_MS * 2);
    assert.equal((await start("a.zip", 10, { rest: 290, mine: [mine] })).status, 201);
    assert.deepEqual([uploadSize(left), uploadSize(mine)], [null, 100]);
    rest(mine, IDLE_MS * 2);
    const ask = async (q: string) => await (await roomRoute(new NextRequest(`http://localhost/api/files/uploads${q}`))).json();
    assert.deepEqual([await ask(""), await ask(`?mine=${mine},nai`), await ask("")], [{ room: 190, held: 0 }, { room: 90, held: 0 }, { room: 90, held: 100 }]);
  });
});

test("空きが無い時の1切れ: 送っている途中だと言い、1切れの大きさは言わない。5分後には、ほかの止まった物を消して続ける", async () => {
  const [a, b] = [sent(Buffer.alloc(200)), sent(Buffer.alloc(100))];
  await withFree(KEEP_FREE_BYTES - 40, async () => {
    const no = await put(a, 200, Buffer.alloc(30));
    assert.deepEqual([no.status, uploadSize(a)], [400, 200]);
    assert.match(no.json.error!, /^送っている途中で、サーバーの空きが足りなくなりました\(空き 1KB\)。いくつか外してください。片付いたタスク/);
    rest(a, IDLE_MS + 5_000);
    rest(b, IDLE_MS);
    assert.deepEqual([await put(a, 200, Buffer.alloc(30)), uploadSize(b)], [{ status: 200, json: { size: 230 } }, null], "続きを送る物そのものは、消さない");
  });
});

test("送り終えて5分より長く待った物は、添える時に、止まった物として消さない", async () => {
  const t = mk();
  const id = sent(jpeg(5));
  const other = sent(Buffer.alloc(60));
  for (const x of [id, other]) rest(x, IDLE_MS * 2);
  await withFree(KEEP_FREE_BYTES + 10, async () => {
    assert.equal((await post(t.id, { images: [jpeg(1)], photoUploads: [{ id, bytes: 20 }] })).status, 201);
    assert.deepEqual([uploadSize(other), listAttachments(t.id).length], [null, 2]);
    const one = sent(jpeg(6));
    rest(one, IDLE_MS * 2);
    const capture = (images: Buffer[]) => captureRoute(new NextRequest("http://localhost/api/capture", { method: "POST", body: form({ images, photoUploads: [{ id: one, bytes: 20 }] }) }));
    assert.deepEqual([(await capture([jpeg(1)])).status, uploadSize(one)], [400, 20]);
    assert.equal((await capture([])).status, 201);
  });
});

test("受け取れない中身は、頭の1切れで断る。写真と Office と、字の途中で切れた文字は通す", async () => {
  const bin = Buffer.concat([Buffer.from([1, 0, 2, 0]), Buffer.alloc(500, 7)]);
  const first = async (name: string, data: Buffer, total = 5_000_000) => {
    const { json } = await start(name, total);
    const r = await put(json.id, 0, data, name);
    return [r.status, r.json.error ?? "", uploadSize(json.id)];
  };
  assert.deepEqual(await first("記録.bin", bin), [400, "「記録.bin」は、文字としても PDF としても読めませんでした(zip にまとめると添えられます)", null]);
  assert.deepEqual(await first("動き.mp4", bin), [400, "「動き.mp4」は、名前と中身の種類が合いません(zip にまとめると添えられます)", null]);
  const cut = Buffer.from("棚の寸法").subarray(0, 11);
  for (const [name, data] of [["a.log", cut], ["a.pdf", PDF_HEAD], ["photo-15.jpg", jpeg(1)], ["a.docx", bin], ["a.zip", Buffer.from("PK\u0003\u0004abc")]] as const) {
    assert.deepEqual(await first(name, data), [200, "", data.length], name);
  }
  // 名前の無い送り(前の版の画面)と、2切れ目からは、今までどおり終わりに確かめる
  const { json } = await start("x.bin", 1000);
  assert.equal((await put(json.id, 0, bin)).status, 200);
  assert.equal((await put(json.id, bin.length, bin, "x.bin")).status, 200);
  const t = mk();
  assert.match(String((await post(t.id, { uploads: [{ id: json.id, name: "x.bin", bytes: bin.length * 2 }] })).json.error), /文字としても PDF としても/);
});

test("もう一度「送る」を押した時: 送り終えた物が消えていれば初めから送り、残っていれば送り直さない", async () => {
  const real = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const u = new URL(url, "http://localhost");
    calls.push(`${init.method ?? "GET"}${u.searchParams.get("at") ?? ""}${u.searchParams.has("name") ? ` ${u.searchParams.get("name")}` : ""}`);
    const req = new NextRequest(u, { method: init.method ?? "GET", body: init.body instanceof Blob ? new Uint8Array(await init.body.arrayBuffer()) : (init.body as string | undefined) });
    const params = { params: Promise.resolve({ id: u.pathname.split("/").at(-1)! }) };
    return init.method === "POST" ? startRoute(req) : init.method === "PUT" ? pieceRoute(req, params) : sizeRoute(req, params);
  }) as typeof fetch;
  try {
    const file = new File([new Uint8Array(jpeg(3))], "棚&奥.jpg");
    const job: UploadJob = { id: null, sent: 0 };
    const id = await uploadFile(file, job, () => {}, []);
    assert.deepEqual([calls.splice(0), await uploadFile(file, job, () => {}, []), calls.splice(0)], [["POST", "PUT0 棚&奥.jpg"], id, ["GET"]]);
    assert.equal((await post(mk().id, { photoUploads: [{ id, bytes: 20 }] })).status, 201);
    const next = await uploadFile(file, job, () => {}, []);
    assert.deepEqual([calls.splice(0), next === id, uploadSize(next)], [["GET", "POST", "PUT0 棚&奥.jpg"], false, 20], "前の送りが使った物は、送り直す");
    // 残っていると答えた物は、すぐ後の送りが空きを作る時にも消さない
    rest(next, IDLE_MS * 2);
    assert.equal(await uploadFile(file, job, () => {}, []), next);
    makeRoom(Number.MAX_SAFE_INTEGER);
    assert.deepEqual([calls.splice(0), uploadSize(next)], [["GET"], 20]);
    // 途中までしか無ければ、続きから
    fs.truncateSync(path.join(DIR, `up-${next}`), 5);
    await uploadFile(file, job, () => {}, []);
    assert.deepEqual([calls.splice(0), uploadSize(next)], [["GET", "PUT5"], 20]);
    await asAi(async () => {
      globalThis.fetch = (async () => Response.json({ error: "ファイルは、人間が添えます" }, { status: 403 })) as typeof fetch;
      await assert.rejects(uploadFile(file, job, () => {}, []), (e: unknown) => e instanceof UploadRefused && /人間が添えます/.test(e.message));
    });
  } finally {
    globalThis.fetch = real;
  }
});

test("たくさんのファイル: 知らせの行に並べる名前は20個まで。番号は全部を指す", async () => {
  const names = Array.from({ length: 230 }, (_, i) => `${"長い名前".repeat(20)}${i}.txt`);
  const line = fileNote(names, 3);
  assert.ok(line.length < 2_000 && line.endsWith(`${names[NOTE_NAMES - 1]}・ほか 210個`), String(line.length));
  assert.deepEqual([notedPositions(line).length, notedPositions(line).at(-1), withoutFileNote(`見て\n\n${line}`)], [230, 232, "見て"]);
  assert.ok(!fileNote(names.slice(0, NOTE_NAMES), 1).includes("ほか"));
  const t = mk();
  assert.equal((await post(t.id, { files: names.map((name) => ({ name, data: Buffer.from("棚") })) })).status, 201);
  assert.equal(listFiles(t.id).length, 230);
});

test("秘書の窓からタスクへ写すファイルも、空きに入らなければ、1つも足さない", async () => {
  const t = mk();
  const two = () => addFiles(t.id, [{ name: "a.txt", data: Buffer.from("棚") }, { name: "b.txt", data: Buffer.alloc(40, 97) }], "human");
  await withFree(KEEP_FREE_BYTES + 42, () => assert.throws(two, /空きが足りません/));
  assert.deepEqual([listFiles(t.id), onDisk()], [[], []]);
  await withFree(KEEP_FREE_BYTES + 43, two);
  assert.deepEqual(listFiles(t.id).map((f) => f.name), ["a.txt", "b.txt"], "ちょうど入る時は足す");
});

test("空きに入らない送りは、文も写真も残さない", async () => {
  const t = mk();
  await withFree(KEEP_FREE_BYTES + 30, async () => {
    const r = await post(t.id, { images: [jpeg(1)], files: [{ name: "a.txt", data: Buffer.from("12345678901") }] });
    assert.equal(r.status, 400);
    assert.match(String(r.json.error), /サーバーの空きが足りません/);
    assert.equal((await captureRoute(new NextRequest("http://localhost/api/capture", { method: "POST", body: form({ images: [jpeg(1), jpeg(2)] }) }))).status, 400);
    assert.equal((await post(t.id, { images: [jpeg(1)], files: [{ name: "a.txt", data: Buffer.from("1234567890") }] })).status, 201);
  });
  assert.deepEqual([spoken(t.id).length, listAttachments(t.id).length, listFiles(t.id).length], [1, 1, 1]);
});

test("写真から取り込む画面: 枚数の上限が無く、先に送った分も続きに並ぶ。30日後は、ディスクの分も消える", async () => {
  assert.deepEqual(Object.keys((await (await readersRoute(new NextRequest("http://localhost/api/capture"))).json()) as object), ["readers"]);
  const res = await captureRoute(new NextRequest("http://localhost/api/capture", { method: "POST", body: form({ images: Array.from({ length: 9 }, (_, i) => jpeg(i)), photoUploads: [{ id: sent(jpeg(50)), bytes: 20 }], fields: { note: "棚の寸法\r\nだけ" } }) }));
  assert.equal(res.status, 201);
  const { task } = (await res.json()) as { task: Task };
  assert.equal(task.title, "写真から取り込む: 棚の寸法");
  assert.match(task.description!, /^AIへの一言: 棚の寸法\nだけ\n\n写真 10枚。/);
  assert.equal(listAttachments(task.id).length, 10);
  assert.equal(onDisk().length, 1);
  const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
  getDb().run(sql`UPDATE tasks SET status = 'done', completed_at = ${old} WHERE id = ${task.id}`);
  getDb().run(sql`UPDATE attachments SET created_at = ${old}`);
  assert.equal(purgeCapturePhotos(), 10);
  assert.deepEqual([listAttachments(task.id).length, onDisk()], [0, []]);
  const only = await captureRoute(new NextRequest("http://localhost/api/capture", { method: "POST", body: form({ photoUploads: [{ id: sent(jpeg(1)), bytes: 20 }] }) }));
  assert.equal(only.status, 201);
  assert.equal((await captureRoute(new NextRequest("http://localhost/api/capture", { method: "POST", body: form({}) }))).status, 400);
  assert.equal((await captureRoute(new NextRequest("http://localhost/api/capture", { method: "POST", body: "{}", headers: { "content-type": "application/json" } }))).status, 400);
});

test("秘書の窓: 先に送り終えた写真・大きい PDF は、受け取らない", async () => {
  const ask = async (o: Parameters<typeof form>[0]) => {
    const r = await chatRoute(new NextRequest("http://localhost/api/chat", { method: "POST", body: form({ ...o, fields: { text: "見て" } }) }));
    return [r.status, ((await r.json()) as { error: string }).error] as const;
  };
  assert.deepEqual(await ask({ photoUploads: [{ id: sent(jpeg(1)), bytes: 20 }] }), [400, "秘書の窓では、写真は1回に8枚までです"]);
  assert.match((await ask({ uploads: [{ id: sent(PDF_HEAD), name: "a.pdf", bytes: 9 }] }))[1], /「a\.pdf」は、秘書の窓に送れませんでした。AI の画面の依頼か/);
});

// ---- 大きい PDF と文字 ----

test("大きい PDF: その場で開け、頼まれた所だけも返す。AI には切れに分けて渡す", async () => {
  const t = mk();
  const body = Buffer.concat([PDF_HEAD, Buffer.alloc(AI_PIECE * 2, 7)]);
  assert.equal((await post(t.id, { uploads: [{ id: sent(body), name: "図面.pdf", bytes: body.length }] })).status, 201);
  const f = listFiles(t.id)[0];
  assert.deepEqual([f.kind, onDisk()], ["pdf", [f.id]]);
  // 中身が10MB を超える時だけ、切れに分ける
  assert.ok(body.length > INLINE_MAX.pdf);
  const page = await open(f.id);
  assert.deepEqual([page.headers.get("content-type"), page.headers.get("content-disposition")!.split(";")[0], page.headers.get("accept-ranges")], ["application/pdf", "inline", "bytes"]);
  assert.ok(Buffer.from(await page.arrayBuffer()).equals(body));
  const part = await open(f.id, "", { range: "bytes=0-7" });
  assert.deepEqual([part.status, await part.text()], [206, "%PDF-1.4"]);
  assert.equal((await open(f.id, "?download=1")).headers.get("content-disposition")!.split(";")[0], "attachment");
  assert.equal((await open(f.id, "?view=text")).status, 400);
  const head = JSON.parse((await tool("get_files", { task_id: t.id, from: 1 })).content[0].text!);
  assert.deepEqual([head.parts, head.get], [3, "中身は part=1〜3 で受け取り、番号の順に cat でつなぐ"]);
  assert.match(head.how, /大きい PDF/);
  const last = await tool("get_files", { task_id: t.id, from: 1, part: 3 });
  assert.equal(last.content[1].resource!.mimeType, "application/pdf");
  assert.equal(Buffer.from(last.content[1].resource!.blob, "base64").length, PDF_HEAD.length);
});

test("大きい文字のファイル: 画面には頭の10万字だけを出し、全部を読み込まない。切れ目の字でも壊れない", async () => {
  const t = mk();
  const body = Buffer.from(`頭${"あ".repeat(700_000)}`);
  assert.equal((await post(t.id, { uploads: [{ id: sent(body), name: "長い.log", bytes: body.length }] })).status, 201);
  const f = listFiles(t.id)[0];
  assert.equal(f.kind, "text");
  const view = (await (await open(f.id, "?view=text")).json()) as { text: string; cut: boolean };
  assert.deepEqual([view.text.length, view.text.slice(0, 2), view.text.at(-1), view.cut], [100_000, "頭あ", "あ", true]);
  const save = await open(f.id);
  assert.deepEqual([save.headers.get("content-type"), save.headers.get("content-disposition")!.split(";")[0]], ["application/octet-stream", "attachment"], "大きい文字は、そのままでは開かず、保存にする");
  await save.body!.cancel();
  assert.match(JSON.parse((await tool("get_files", { task_id: t.id, from: 1 })).content[0].text!).how, /grep/);
  // 切れが多い時は、一度に受け取る道も教える
  const long = Buffer.alloc(AI_PIECE * 10 + 1, 97);
  await post(t.id, { uploads: [{ id: sent(long), name: "とても長い.log", bytes: long.length }] });
  const many = JSON.parse((await tool("get_files", { task_id: t.id, from: 2 })).content[0].text!);
  assert.equal(many.parts, 11);
  assert.ok(many.get.includes(`GET /api/files/${listFiles(t.id)[1].id}?download=1`));
  // 中身が文字でない物は、名前だけでは受け取らない
  const bad = Buffer.concat([Buffer.alloc(1_500_000, 97), Buffer.from([0])]);
  assert.equal((await post(t.id, { uploads: [{ id: sent(Buffer.concat([Buffer.from([0]), bad])), name: "a.log", bytes: bad.length + 1 }] })).status, 400);
});

// ---- 週1回の控え ----

const YML = fs.readFileSync(".github/workflows/backup.yml", "utf8");
const keep = (sizes: number[], next: number, extra: object[] = []) => {
  const rule = /<<'JQ'\n([\s\S]*?)\n\s*JQ\n/.exec(YML)![1];
  const artifacts = sizes.map((mb, i) => ({ id: i + 1, name: `todo-backup-${i}`, expired: false, size_in_bytes: mb * 1_000_000, created_at: `2026-11-${String(28 - i).padStart(2, "0")}T00:00:00Z` }));
  const r = spawnSync("jq", ["--argjson", "new", String(next * 1_000_000), rule], { input: JSON.stringify({ artifacts: [...extra, ...artifacts.reverse()] }), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.split("\n").filter(Boolean).map(Number);
};

test("古い控えを消す決まり: 今回と合わせて8回分・450MB まで。前の1回分は必ず残し、ほかの成果物は消さない", () => {
  assert.deepEqual(keep(Array(8).fill(45), 45), [8]);
  assert.deepEqual(keep(Array(7).fill(45), 45), []);
  assert.deepEqual(keep(Array(12).fill(1), 1), [8, 9, 10, 11, 12]);
  assert.deepEqual(keep([60, 60, 60, 60, 60, 60, 60], 90), [7], "合わせて450MB ちょうどまで");
  assert.deepEqual(keep([60, 60, 60, 300, 1, 1], 60), [4, 5, 6], "入らない物より古い物は、小さくても残さない");
  assert.deepEqual(keep([300, 1], 300), [2]);
  assert.deepEqual(keep([], 45), []);
  const old = { expired: true, size_in_bytes: 9e9, created_at: "2026-11-29T00:00:00Z" };
  assert.deepEqual(keep([45], 45, [{ id: 90, name: "todo-backup-x", ...old }, { id: 91, name: "screens", ...old, expired: false }]), []);
});

test("控えの手順: 縮めた名前で受け取り、消せなくても今回の分は控える", () => {
  assert.equal((YML.match(/todo\.db\.gz\.age/g) ?? []).length, 5);
  assert.ok(!/todo\.db\.age/.test(YML));
  assert.match(YML, /actions: write/);
  assert.match(YML, /if: \$\{\{ !cancelled\(\) && steps\.take\.outcome == 'success' \}\}/);
  assert.ok(Number(/retention-days: (\d+)/.exec(YML)![1]) >= 7 * 8, "8回分を消す前に、期限で消えない");
});
