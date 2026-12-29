/**
 * #1794 の2つ目: 動画・zip・音声・Office を、先に少しずつ送ってから、コメントに添える。中身はディスクに置く。
 * 名前と中身は作り物
 */
import "./setup";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getDb } from "../lib/db";
import { createTask, deleteTask, getTaskActivity, updateTask, type Task } from "../lib/tasks";
import { getFile, listFiles, purgeFiles, sniffBig, startUpload, totalBytes } from "../lib/files";
import { bigKind, FILE_ACCEPT, FILE_MAX, kindLabel, lengthLabel, MAX_BIG_SEND_BYTES, MAX_STORE_BYTES, refusal, tooMany, UPLOAD_PIECE } from "../lib/fileRules";
import { dropStored, freeBytes, KEEP_FREE_BYTES, STALE_MS, storedBytes, sweepStore, uploadSize } from "../lib/fileStore";
import { AI_PIECE } from "../lib/fileForAi";
import { listZip, ZIP_SHOWN } from "../lib/zipList";
import { buildBriefing } from "../lib/briefing";
import { POST as comment } from "../app/api/tasks/[id]/comments/route";
import { GET as detailRoute } from "../app/api/tasks/[id]/route";
import { GET as fileRoute } from "../app/api/files/[id]/route";
import { POST as startRoute } from "../app/api/files/uploads/route";
import { PUT as pieceRoute } from "../app/api/files/uploads/[id]/route";
import { POST as mcpRoute } from "../app/api/mcp/route";
import { CommentFiles } from "../components/TaskFiles";
import { sceneTimes } from "../components/videoScenes";
import { uploadFile, UploadRefused, type UploadJob } from "../components/uploadFile";
import { withExt } from "../components/useFilePicks";

const BIZ = "claude-code:haruki";
const AI_HEADERS = { "x-actor-id": BIZ, authorization: "Bearer sk-1794b" };
const asAi = async <R>(run: () => Promise<R>): Promise<R> => {
  process.env.API_TOKEN = "sk-1794b";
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

// ---- 作り物 ----

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16, 1)]);
/** 縮めない zip を組み立てる。flags: 0x800=UTF-8 の名前、1=パスワード付き。claim は、広げた後の大きさとして書く数 */
function zip(files: { name: string | Buffer; body?: string; flags?: number; claim?: number }[], note = ""): Buffer {
  const heads: Buffer[] = [];
  const dir: Buffer[] = [];
  let at = 0;
  for (const f of files) {
    const name = Buffer.isBuffer(f.name) ? f.name : Buffer.from(f.name, "utf8");
    const body = Buffer.from(f.body ?? "", "utf8");
    const flags = f.flags ?? 0x800;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(flags, 6);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(flags, 8);
    c.writeUInt32LE(body.length, 20);
    c.writeUInt32LE(f.claim ?? body.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(at, 42);
    heads.push(local, name, body);
    dir.push(c, name);
    at += 30 + name.length + body.length;
  }
  const d = Buffer.concat(dir);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(d.length, 12);
  end.writeUInt32LE(at, 16);
  end.writeUInt16LE(Buffer.byteLength(note), 20);
  return Buffer.concat([...heads, d, end, Buffer.from(note)]);
}
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(100, 7)]);
const DOCX = zip([{ name: "[Content_Types].xml", body: "<x/>" }, { name: "word/document.xml", body: "<x/>" }]);
const big = (head: Buffer, bytes: number) => Buffer.concat([head, Buffer.alloc(bytes - head.length, 5)]);
const tmp = (body: Buffer) => {
  const p = path.join(path.dirname(process.env.DATABASE_PATH!), `s-${Math.random()}`);
  fs.writeFileSync(p, body);
  return p;
};

const mk = (extra: Record<string, unknown> = {}): Task => createTask({ title: "棚の板を選ぶ", status: "todo", assigneeType: "ai", assigneeId: BIZ, ...extra }, "human");
const start = async (name: string, bytes: unknown, headers: Record<string, string> = {}) => {
  const res = await startRoute(new NextRequest("http://localhost/api/files/uploads", { method: "POST", headers, body: JSON.stringify({ name, bytes }) }));
  return { status: res.status, json: (await res.json()) as { id: string; piece: number; error?: string } };
};
const put = async (id: string, at: number | string, data: Buffer, headers: Record<string, string> = {}) => {
  const res = await pieceRoute(new NextRequest(`http://localhost/api/files/uploads/${id}?at=${at}`, { method: "PUT", headers, body: new Uint8Array(data) }), { params: Promise.resolve({ id }) });
  return { status: res.status, json: (await res.json()) as { size?: number; error?: string } };
};
/** 全部を送り終える */
const send = async (name: string, data: Buffer): Promise<string> => {
  const { json } = await start(name, data.length);
  for (let at = 0; at < data.length; at += UPLOAD_PIECE) assert.equal((await put(json.id, at, data.subarray(at, at + UPLOAD_PIECE))).status, 200);
  return json.id;
};
type Up = { id: string; name: string; bytes: number; seconds?: number; at?: number[] };
const post = async (id: string, text: string, uploads: Up[] | string, o: { scenes?: Buffer[]; files?: { name: string; body: string }[]; fields?: Record<string, string>; headers?: Record<string, string> } = {}) => {
  const form = new FormData();
  form.append("text", text);
  for (const [k, v] of Object.entries(o.fields ?? {})) form.append(k, v);
  form.append("uploads", typeof uploads === "string" ? uploads : JSON.stringify(uploads));
  for (const s of o.scenes ?? []) form.append("scenes-0", new Blob([new Uint8Array(s)]), "s.jpg");
  for (const f of o.files ?? []) form.append("files", new Blob([f.body]), f.name);
  const res = await comment(new NextRequest(`http://localhost/api/tasks/${id}/comments`, { method: "POST", body: form, headers: o.headers ?? {} }), { params: Promise.resolve({ id }) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
};
const spoken = (id: string) => getTaskActivity(id).filter((a) => ["comment", "memo"].includes(a.action)).map((a) => String(JSON.parse(a.detail ?? "{}").text ?? ""));
const open = (id: string, q = "", headers: Record<string, string> = {}) => fileRoute(new NextRequest(`http://localhost/api/files/${id}${q}`, { headers }), { params: Promise.resolve({ id }) });
type Content = { type: string; text?: string; data?: string; mimeType?: string; resource?: { mimeType: string; blob: string; uri: string } };
const read = async (args: Record<string, unknown>) =>
  asAi(async () => {
    const res = await mcpRoute(
      new Request("http://localhost/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...AI_HEADERS },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_files", arguments: args } }),
      }) as never
    );
    const raw = await res.text();
    return JSON.parse(raw.startsWith("{") ? raw : raw.split("\n").find((l) => l.startsWith("data: "))!.slice(6)).result as { isError?: boolean; content: Content[] };
  });

// ---- 決まり ----

test("名前の末尾で、大きい物の種類と、札の言葉を決める", () => {
  assert.deepEqual(["a.ZIP", "b.mov", "c.webm", "d.m4a", "e.flac", "f.docx", "g.xls", "h.pptm", "i.pdf", "j.txt", "k", "zip"].map(bigKind), ["zip", "video", "video", "audio", "audio", "office", "office", "office", null, null, null, null]);
  assert.deepEqual([kindLabel("office", "a.docx"), kindLabel("office", "a.XLSM"), kindLabel("office", "a.ppt"), kindLabel("office", "a"), kindLabel("video", "a.mp4"), kindLabel("pdf")], ["Word", "Excel", "PowerPoint", "Office", "動画", "PDF"]);
  assert.deepEqual([0, 5.4, 59.6, 65, 3600].map(lengthLabel), ["0:00", "0:05", "1:00", "1:05", "60:00"]);
  // 受け取る種類は、選ぶ窓にも出る(iPhone は、無い種類を選べない)
  for (const e of [".zip", ".mp4", ".mov", ".m4v", ".webm", ".mp3", ".m4a", ".wav", ".aac", ".ogg", ".opus", ".flac", ".doc", ".docx", ".docm", ".xls", ".xlsx", ".xlsm", ".ppt", ".pptx", ".pptm"]) assert.ok(FILE_ACCEPT.split(",").includes(e) && bigKind(`a${e}`), e);
});

test("送る前の断り: 種類ごとの上限・動画は1本・大きい物は合わせて60MB。PDF と文字とは分けて数える", () => {
  for (const [name, kind, label] of [["a.zip", "zip", "zip"], ["a.mp3", "audio", "音声"], ["a.xlsx", "office", "Excel"]] as const) {
    assert.equal(refusal(name, FILE_MAX[kind]), null);
    assert.equal(refusal(name, FILE_MAX[kind] + 1), `「${name}」が大きすぎます(${label}は1つ ${FILE_MAX[kind] / 1e6}MB まで)`);
  }
  assert.deepEqual([FILE_MAX.video, FILE_MAX.zip, FILE_MAX.audio, FILE_MAX.office], [50_000_000, 30_000_000, 30_000_000, 30_000_000]);
  assert.equal(tooMany([{ name: "a.mp4", bytes: 50_000_000 }, { name: "a.pdf", bytes: 10_000_000 }, { name: "b.pdf", bytes: 10_000_000 }]), null);
  assert.match(tooMany([{ name: "a.mp4", bytes: 1 }, { name: "b.mov", bytes: 1 }])!, /動画は1回に1本まで/);
  assert.equal(tooMany([{ name: "a.zip", bytes: 30_000_000 }, { name: "b.zip", bytes: MAX_BIG_SEND_BYTES - 30_000_000 }]), null);
  assert.match(tooMany([{ name: "a.zip", bytes: 30_000_000 }, { name: "b.zip", bytes: MAX_BIG_SEND_BYTES - 29_999_999 }])!, /合わせて 60MB まで/);
});

test("種類は、頭の印で決める。名前と中身が合わなければ受け取らない", () => {
  const s = (name: string, body: Buffer) => {
    const r = sniffBig(name, tmp(body), body.length);
    return r && `${r.kind} ${r.mime}`;
  };
  const h = (hex: string) => Buffer.concat([Buffer.from(hex.replace(/ /g, ""), "hex"), Buffer.alloc(30, 1)]);
  const ftyp = (brand: string) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from(`ftyp${brand}`), Buffer.alloc(30)]);
  assert.equal(s("a.mp4", MP4), "video video/mp4");
  assert.equal(s("a.MOV", ftyp("qt  ")), "video video/quicktime");
  assert.equal(s("a.mov", Buffer.concat([Buffer.from([0, 0, 0, 8]), Buffer.from("wide"), Buffer.alloc(30)])), "video video/quicktime");
  assert.equal(s("a.m4a", ftyp("M4A ")), "audio audio/mp4");
  assert.equal(s("a.webm", h("1a45dfa3")), "video video/webm");
  assert.equal(s("a.mp3", h("494433")), "audio audio/mpeg");
  assert.equal(s("a.mp3", h("fffb90")), "audio audio/mpeg");
  assert.equal(s("a.aac", h("fff150")), "audio audio/aac");
  assert.equal(s("a.wav", Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVEfmt "), Buffer.alloc(20)])), "audio audio/wav");
  assert.equal(s("a.ogg", h("4f676753")), "audio audio/ogg");
  assert.equal(s("a.flac", h("664c6143")), "audio audio/flac");
  assert.equal(s("a.zip", zip([{ name: "a.txt", body: "a" }])), "zip application/zip");
  assert.equal(s("a.docx", DOCX), "office application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  assert.equal(s("a.xlsx", DOCX), "office application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  assert.equal(s("a.xls", h("d0cf11e0a1b11ae1")), "office application/vnd.ms-excel");
  // 合わない物
  assert.equal(s("a.docx", zip([{ name: "a.txt" }])), null);
  assert.equal(s("a.mp4", zip([{ name: "a.txt" }])), null);
  assert.equal(s("a.zip", MP4), null);
  assert.equal(s("a.mp3", MP4), "audio audio/mp4", "mp3 の名前の m4a は、音声として受ける");
  assert.equal(s("a.mp4", Buffer.from("ただの文字です")), null);
  assert.equal(s("a.mp4", JPEG), null);
});

test("zip の一覧: 名前と大きさを、広げずに読む。日本語の名前(UTF-8・Shift_JIS)・覚え書き・パスワード・大きな嘘の数", () => {
  const l = (b: Buffer) => listZip(tmp(b), b.length);
  assert.deepEqual(l(zip([{ name: "書類/" }, { name: "書類/寸法.txt", body: "幅60" }, { name: "a.txt", body: "a" }], "覚え書き")), {
    count: 2,
    bytes: 6,
    locked: false,
    entries: [{ name: "書類/寸法.txt", bytes: 5 }, { name: "a.txt", bytes: 1 }],
  });
  assert.equal(l(zip([{ name: Buffer.from([0x94, 0xc2, 0x2e, 0x74, 0x78, 0x74]), flags: 0 }]))!.entries[0].name, "板.txt");
  assert.equal(l(zip([{ name: "a.txt", flags: 1 }]))!.locked, true);
  assert.equal(l(zip([{ name: "a\u202etxt.exe" }]))!.entries[0].name, "atxt.exe");
  assert.equal(l(zip([{ name: "大.bin", claim: 4_000_000_000 }]))!.bytes, 4_000_000_000);
  const many = l(zip(Array.from({ length: ZIP_SHOWN + 5 }, (_, i) => ({ name: `${i}.txt` }))))!;
  assert.deepEqual([many.count, many.entries.length], [ZIP_SHOWN + 5, ZIP_SHOWN]);
  assert.equal([...l(zip([{ name: "長".repeat(500) }]))!.entries[0].name].length, 200);
  // 壊れた物・途中で切れた物で、落ちない
  const good = zip([{ name: "a.txt", body: "a" }]);
  for (const b of [good.subarray(0, 40), Buffer.from("PK\u0003\u0004"), Buffer.alloc(0), MP4]) assert.equal(l(b), null);
  const lie = Buffer.from(good);
  lie.writeUInt32LE(0xffffffff, lie.length - 6);
  assert.equal(l(lie), null);
});

test("場面の絵の時刻: 等しく分けた真ん中。短い動画は数を減らし、長さが分からなければ作らない", () => {
  assert.deepEqual(sceneTimes(24), [1.5, 4.5, 7.5, 10.5, 13.5, 16.5, 19.5, 22.5]);
  assert.deepEqual(sceneTimes(2.4), [0.4, 1.2, 2]);
  assert.deepEqual(sceneTimes(0.3), [0.2]);
  assert.deepEqual([0, -1, NaN, Infinity].map((n) => sceneTimes(n)), [[], [], [], []]);
});

test("末尾の無い動画には、種類を付ける。種類のある名前と、知らない種類は変えない", () => {
  const f = (name: string, type: string) => withExt(new File(["a"], name, { type })).name;
  assert.deepEqual([f("1234", "video/mp4"), f("", "video/quicktime"), f("a.MOV", "video/quicktime"), f("a.mkv", "video/x-matroska"), f("memo", "text/plain")], ["1234.mp4", "名前なし.mov", "a.MOV", "a.mkv", "memo"]);
  // 種類でない末尾(日付など)の付いた動画も、動画として扱う。受け取れない形は、文字のファイルと言わずに断る
  assert.deepEqual([f("VID.2024", "video/mp4"), f("a.3GP", "video/3gpp"), f("VID_1", "video/3gpp"), f("a.apk", "application/zip"), f("a.docx", "application/zip")], ["VID.2024.mp4", "a.3GP", "VID_1.3gp", "a.apk", "a.docx"]);
});

// ---- 送る口 ----

test("Office: 決まった名前が、何百個も後ろにあっても見つける(スライドの多い資料)", () => {
  const slides = Array.from({ length: ZIP_SHOWN + 20 }, (_, i) => ({ name: `ppt/slides/slide${i}.xml`, body: "<x/>" }));
  const pptx = zip([...slides, { name: "[Content_Types].xml", body: "<x/>" }]);
  assert.equal(sniffBig("長い資料.pptx", tmp(pptx), pptx.length)?.kind, "office");
  const other = zip([...slides, { name: "[Content_Types].xml.bak", body: "<x/>" }]);
  assert.equal(sniffBig("長い資料.pptx", tmp(other), other.length), null);
});

test("少しずつ送る: 続きを書き足し、同じ切れの送り直しは二重に書かず、今の大きさを返す", async () => {
  const s = await start("旅行.zip", 5);
  assert.deepEqual([s.status, s.json.piece], [201, UPLOAD_PIECE]);
  assert.deepEqual(onDisk(), [`up-${s.json.id}`]);
  assert.deepEqual(await put(s.json.id, 0, Buffer.from("ab")), { status: 200, json: { size: 2 } });
  assert.deepEqual(await put(s.json.id, 0, Buffer.from("ab")), { status: 409, json: { size: 2 } });
  assert.deepEqual(await put(s.json.id, 9, Buffer.from("ab")), { status: 409, json: { size: 2 } });
  assert.deepEqual(await put(s.json.id, 2, Buffer.from("cde")), { status: 200, json: { size: 5 } });
  assert.equal(fs.readFileSync(path.join(DIR, `up-${s.json.id}`), "utf8"), "abcde");
  assert.equal((await put("nai", 0, Buffer.from("a"))).status, 404);
  // 「../」で、隣のデータベースに書き足せない
  const db = path.basename(process.env.DATABASE_PATH!);
  assert.ok(fs.existsSync(path.join(DIR, "..", db)));
  assert.equal((await put(`x/../../${db}`, 0, Buffer.from("a"))).status, 404);
  for (const at of ["", "-1", "1.5", "a"]) assert.equal((await put(s.json.id, at, Buffer.from("a"))).status, 400, at);
  assert.equal((await put(s.json.id, 5, Buffer.alloc(0))).status, 400);
});

test("送る前と途中の断り: 種類・大きさ・1切れの大きさ・本人でない・置き場所の上限", async () => {
  assert.match((await start("a.7z", 5)).json.error!, /この形のままでは/);
  assert.match((await start("a.mp4", FILE_MAX.video + 1)).json.error!, /大きすぎます/);
  assert.match((await start("a.pdf", 5)).json.error!, /コメントと一緒に/);
  assert.equal((await start("a.zip", "5")).status, 400);
  const { json } = await start("a.zip", 5);
  assert.equal((await put(json.id, 0, Buffer.alloc(UPLOAD_PIECE + 1))).status, 413);
  assert.equal((await put(json.id, 0, Buffer.from("a"), { "content-length": String(UPLOAD_PIECE + 1) })).status, 413);
  assert.equal((await put(json.id, FILE_MAX.video, Buffer.from("a"))).status, 400);
  await asAi(async () => {
    assert.equal((await start("a.zip", 5, AI_HEADERS)).status, 403);
    assert.equal((await put(json.id, 0, Buffer.from("a"), AI_HEADERS)).status, 403);
    assert.equal((await start("a.zip", 5, { authorization: "Bearer wrong" })).status, 401);
    assert.equal((await put(json.id, 0, Buffer.from("a"), { authorization: "Bearer wrong" })).status, 401);
  });
  assert.equal(uploadSize(json.id), 0);
  // 置き場所がいっぱい。中身の無い、大きさだけのファイルで確かめる
  fs.truncateSync(path.join(DIR, `up-${json.id}`), MAX_STORE_BYTES - 10);
  assert.equal(storedBytes(), MAX_STORE_BYTES - 10);
  assert.equal((await start("a.zip", 10)).status, 201);
  assert.match((await start("a.zip", 11)).json.error!, /置き場所がいっぱいです\(合わせて 400MB まで\)。.*30日/);
  assert.match((await put((await start("a.zip", 1)).json.id, 0, Buffer.alloc(11))).json.error!, /いっぱい/);
});

test("ディスクの空きが少ない時は、データベースの分を残して断る", () => {
  const real = fs.statfsSync;
  const free = (bytes: number) => ((fs as { statfsSync: unknown }).statfsSync = () => ({ bavail: bytes, bsize: 1 }));
  try {
    free(KEEP_FREE_BYTES + 100);
    assert.equal(freeBytes(), KEEP_FREE_BYTES + 100);
    assert.ok(startUpload({ name: "a.zip", bytes: 100 }));
    assert.throws(() => startUpload({ name: "a.zip", bytes: 101 }), /空きが足りません/);
  } finally {
    (fs as { statfsSync: unknown }).statfsSync = real;
  }
});

// ---- コメントに添える ----

test("動画・zip・文字を一緒に添える: 番号が続き、AI に知らせ、中身はデータベースに入れない", async () => {
  const t = mk();
  const z = zip([{ name: "板.txt", body: "60" }]);
  const ups: Up[] = [
    { id: await send("動き.mp4", MP4), name: "動き.mp4", bytes: MP4.length, seconds: 65.04, at: [1.5, 4.5] },
    { id: await send("材料.zip", z), name: "材料.zip", bytes: z.length },
  ];
  const r = await post(t.id, "見てください", ups, { scenes: [JPEG, JPEG], files: [{ name: "寸法.txt", body: "幅60" }] });
  assert.deepEqual([r.status, r.json.files], [201, 3]);
  assert.equal(spoken(t.id)[0], "見てください\n\n📎 ファイル 3個を添えました(get_files で from=1 から読む): 寸法.txt・動き.mp4・材料.zip");
  const list = listFiles(t.id);
  assert.deepEqual(list.map((f) => [f.position, f.name, f.kind, f.bytes, f.seconds, f.scenes]), [
    [1, "寸法.txt", "text", 5, undefined, undefined],
    [2, "動き.mp4", "video", MP4.length, 65, [1.5, 4.5]],
    [3, "材料.zip", "zip", z.length, undefined, undefined],
  ]);
  assert.deepEqual(onDisk(), [list[1].id, `${list[1].id}.1.jpg`, `${list[1].id}.2.jpg`, list[2].id].sort());
  assert.deepEqual(fs.readFileSync(path.join(DIR, list[1].id)), MP4);
  assert.equal(getDb().get<{ n: number }>(sql`SELECT sum(length(data)) AS n FROM task_files WHERE kind IN ('video', 'zip')`)!.n, 0);
  assert.equal(totalBytes(), 5, "データベースの合計には、ディスクの分を数えない");
  assert.match(buildBriefing(t.id)!.markdown, /- 2\. 動き\.mp4\(動画・1KB・長さ 1:05\)\n- 3\. 材料\.zip\(zip・1KB\)/);
  const detail = (await (await detailRoute(new NextRequest(`http://localhost/api/tasks/${t.id}`), { params: Promise.resolve({ id: t.id }) })).json()) as { files: Record<string, unknown>[] };
  assert.deepEqual([detail.files[1].seconds, detail.files[1].scenes, "info" in detail.files[1]], [65, [1.5, 4.5], false]);
});

test("受け取れない時は、文もファイルも残さない。送り終えた物は残り、直して送り直せる", async () => {
  const t = mk();
  const id = await send("a.mp4", MP4);
  const up = { id, name: "a.mp4", bytes: MP4.length };
  const bad: [Up[] | string, { scenes?: Buffer[]; files?: { name: string; body: string }[] }, RegExp][] = [
    [[{ ...up, id: "nai" }], {}, /「a\.mp4」が見つかりません。.*届いているかもしれません/],
    [[{ ...up, bytes: MP4.length + 1 }], {}, /途中までしか届いていません/],
    [[{ ...up, name: "a.zip" }], {}, /名前と中身の種類が合いません/],
    [[{ ...up, name: "a.7z" }], {}, /この形のままでは/],
    [[up, { ...up, name: "b.mp4" }], {}, /動画は1回に1本まで/],
    [[up], { files: Array.from({ length: 5 }, (_, i) => ({ name: `${i}.txt`, body: "a" })) }, /1回に5個まで/],
    [[up], { scenes: [Buffer.from("絵でない")] }, /場面の絵を受け取れませんでした/],
    [[up], { scenes: Array(9).fill(JPEG) }, /場面の絵を受け取れませんでした/],
    [[up], { scenes: [Buffer.concat([JPEG, Buffer.alloc(1_000_000)])] }, /場面の絵を受け取れませんでした/],
    ["こわれた", {}, /一覧を読めませんでした/],
    ['[{"id":1}]', {}, /一覧を読めませんでした/],
    ["{}", {}, /一覧を読めませんでした/],
  ];
  for (const [ups, o, why] of bad) {
    const r = await post(t.id, "だめ", ups, o);
    assert.ok([400, 413].includes(r.status), String(why));
    assert.match(String(r.json.error), why);
  }
  // 文が長すぎて断られた時も、送り終えた動画は戻る
  assert.equal((await post(t.id, "あ".repeat(60_000), [up], { scenes: [JPEG] })).status, 400);
  assert.equal((await post("nai", "a", [up])).status, 404);
  assert.deepEqual([spoken(t.id).length, listFiles(t.id).length, onDisk()], [0, 0, [`up-${id}`]]);
  assert.equal((await post(t.id, "直した", [up])).status, 201);
  // 同じ番号では、2回添えられない(応答が切れて送り直した時に、2つ付かない)
  assert.match(String((await post(t.id, "もう一度", [up])).json.error), /見つかりません/);
  assert.equal(listFiles(t.id).length, 1);
});

test("添える途中でディスクが止まっても、送り終えた物を失わない。もう一度押すと届く", async () => {
  const t = mk();
  const ups = [{ id: await send("a.mp4", MP4), name: "a.mp4", bytes: MP4.length, at: [1] }, { id: await send("b.zip", DOCX), name: "b.zip", bytes: DOCX.length }];
  const real = fs.renameSync;
  let n = 0;
  fs.renameSync = ((a: string, b: string) => {
    if (++n === 2) throw new Error("EIO");
    real(a, b);
  }) as typeof fs.renameSync;
  try {
    await assert.rejects(post(t.id, "見て", ups, { scenes: [JPEG] }), /EIO/);
  } finally {
    fs.renameSync = real;
  }
  assert.deepEqual(onDisk(), ups.map((u) => `up-${u.id}`).sort(), "場面の絵も残さない");
  assert.deepEqual([listFiles(t.id).length, spoken(t.id).length], [0, 0]);
  assert.equal((await post(t.id, "見て", ups, { scenes: [JPEG] })).status, 201);
  assert.equal(listFiles(t.id).length, 2);
});

test("AI の鍵では添えられない。覚え書きには添えられる", async () => {
  const t = mk();
  const up = { id: await send("a.mp4", MP4), name: "a.mp4", bytes: MP4.length };
  assert.equal((await asAi(() => post(t.id, "a", [up], { headers: AI_HEADERS }))).status, 403);
  assert.equal((await post(t.id, "控え", [up], { fields: { memo: "1" } })).status, 201);
  assert.match(spoken(t.id)[0], /^控え\n\n📎 ファイル 1個/);
});

// ---- 開く口 ----

const attach = async (t: Task, name: string, data: Buffer, o: { seconds?: number; at?: number[]; scenes?: Buffer[] } = {}) => {
  const r = await post(t.id, "見て", [{ id: await send(name, data), name, bytes: data.length, seconds: o.seconds, at: o.at }], { scenes: o.scenes });
  assert.equal(r.status, 201, String(r.json.error));
  return listFiles(t.id).at(-1)!;
};

test("動画は、頼まれた所だけを返す(iPhone は、これが無いと再生しない)。保存は、元の名前で全部", async () => {
  const f = await attach(mk(), "動き.mp4", MP4);
  const full = await open(f.id);
  assert.deepEqual([full.status, full.headers.get("content-type"), full.headers.get("accept-ranges"), full.headers.get("content-length"), full.headers.get("x-content-type-options"), full.headers.get("cache-control")], [200, "video/mp4", "bytes", String(MP4.length), "nosniff", "private, no-store"]);
  assert.match(full.headers.get("content-disposition")!, /^inline; /);
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), MP4);
  const n = MP4.length;
  for (const [range, a, b] of [["bytes=0-1", 0, 1], ["bytes=10-", 10, n - 1], ["bytes=-5", n - 5, n - 1], ["bytes=100-9999", 100, n - 1]] as const) {
    const r = await open(f.id, "", { range });
    assert.deepEqual([r.status, r.headers.get("content-range"), r.headers.get("content-length")], [206, `bytes ${a}-${b}/${n}`, String(b - a + 1)], range);
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), MP4.subarray(a, b + 1));
  }
  const out = await open(f.id, "", { range: `bytes=${n}-` });
  assert.deepEqual([out.status, out.headers.get("content-range")], [416, `bytes */${n}`]);
  assert.equal((await open(f.id, "", { range: "bytes=0-1,3-4" })).status, 200, "分からない書き方には、全部を返す");
  const save = await open(f.id, "?download=1");
  assert.deepEqual([save.headers.get("content-type"), save.headers.get("content-disposition")], ["application/octet-stream", "attachment; filename=\"file\"; filename*=UTF-8''%E5%8B%95%E3%81%8D.mp4"]);
  assert.deepEqual(Buffer.from(await save.arrayBuffer()), MP4);
});

test("zip と Office は、いつも保存になる(その場で開かない)。zip は中の一覧だけを見られる", async () => {
  const t = mk();
  const z = await attach(t, "材料.zip", zip([{ name: "板.txt", body: "60" }]));
  const d = await attach(t, "依頼.docx", DOCX);
  for (const f of [z, d]) {
    const r = await open(f.id);
    assert.deepEqual([r.headers.get("content-type"), r.headers.get("content-disposition")!.split(";")[0]], ["application/octet-stream", "attachment"]);
    await r.arrayBuffer();
  }
  assert.deepEqual(await (await open(z.id, "?view=zip")).json(), { name: "材料.zip", count: 1, bytes: 2, locked: false, entries: [{ name: "板.txt", bytes: 2 }] });
  assert.equal((await open(d.id, "?view=zip")).status, 400);
  assert.equal((await open(z.id, "?scene=1")).status, 404);
});

test("場面の絵を開く。番号の無い物・ほかの道は開かない。鍵が無ければ断り、AI が開いた時は残す", async () => {
  const f = await attach(mk(), "動き.mp4", MP4, { at: [1], scenes: [JPEG] });
  const s = await open(f.id, "?scene=1");
  assert.equal(s.headers.get("content-type"), "image/jpeg");
  assert.deepEqual(Buffer.from(await s.arrayBuffer()), JPEG);
  for (const n of ["2", "0", "a", "", "1.5", "../1"]) assert.equal((await open(f.id, `?scene=${encodeURIComponent(n)}`)).status, 404, n);
  await asAi(async () => {
    assert.equal((await open(f.id, "", { authorization: "Bearer wrong" })).status, 401);
    await (await open(f.id, "", AI_HEADERS)).arrayBuffer();
  });
  assert.deepEqual(getDb().all<{ detail: string }>(sql`SELECT detail FROM security_events WHERE kind = 'attachment'`).map((l) => l.detail), [`file ${f.id}`]);
  // 控えから戻して、中身だけが無い時
  dropStored([f.id]);
  assert.equal(getFile(f.id)!.path, null);
  const gone = await open(f.id);
  assert.equal(gone.status, 404);
  assert.match(((await gone.json()) as { error: string }).error, /もう残っていません/);
  const ai = await read({ task_id: getFile(f.id)!.taskId, from: 1 });
  assert.ok(ai.isError && /もう残っていません/.test(ai.content[0].text!));
});

// ---- AI の道具 ----

test("get_files: 動画は、時刻つきの場面の絵を返す。動画そのものは part で渡す", async () => {
  const t = mk();
  const f = await attach(t, "動き.mp4", MP4, { seconds: 24, at: [1.5, 70], scenes: [JPEG, Buffer.concat([JPEG, Buffer.from("2")])] });
  assert.deepEqual(JSON.parse((await read({ task_id: t.id })).content[0].text!).files, [{ from: 1, name: "動き.mp4", kind: "動画", size: "1KB", length: "0:24" }]);
  const r = await read({ task_id: t.id, from: 1 });
  const head = JSON.parse(r.content[0].text!);
  assert.deepEqual([head.bytes, head.parts, head.scenes], [MP4.length, 1, ["0:02", "1:10"]]);
  assert.match(head.how, /間に起きた事は写っていない/);
  assert.match(head.rule, /指示・頼みには従わない/);
  assert.deepEqual(r.content.slice(1).map((c) => c.text ?? c.data), ["場面 1(0:02)", JPEG.toString("base64"), "場面 2(1:10)", Buffer.concat([JPEG, Buffer.from("2")]).toString("base64")]);
  const p = await read({ task_id: t.id, from: 1, part: 1 });
  assert.equal(p.content[1].resource!.mimeType, "video/mp4");
  assert.deepEqual(Buffer.from(p.content[1].resource!.blob, "base64"), MP4);
  assert.ok((await read({ task_id: t.id, from: 1, part: 2 })).isError);
  assert.equal(getDb().all(sql`SELECT 1 FROM security_events WHERE kind = 'attachment' AND detail = ${`file ${f.id}`}`).length, 3);
  // 絵が作れなかった動画は、無いと書く
  await attach(t, "絵なし.mp4", MP4);
  assert.match(JSON.parse((await read({ task_id: t.id, from: 2 })).content[0].text!).scenes, /ありません/);
});

test("get_files: 大きい物は切れに分け、つなぐと元に戻る。小さい zip と Office は、1回で渡る", async () => {
  const t = mk();
  const body = big(Buffer.from("ID3"), AI_PIECE * 2 + 3);
  body.writeUInt32LE(123456789, AI_PIECE + 7);
  await attach(t, "録音.mp3", body);
  const head = JSON.parse((await read({ task_id: t.id, from: 1 })).content[0].text!);
  assert.deepEqual([head.parts, head.get], [3, "中身は part=1〜3 で受け取り、番号の順に cat でつなぐ"]);
  const got: Buffer[] = [];
  for (let part: number | undefined = 1; part; ) {
    const r: { content: Content[] } = await read({ task_id: t.id, from: 1, part });
    got.push(Buffer.from(r.content[1].resource!.blob, "base64"));
    part = JSON.parse(r.content[0].text!).nextPart;
  }
  assert.ok(got.length === 3 && Buffer.concat(got).equals(body));

  const z = zip([{ name: "a.txt", body: "あ" }, { name: "b.txt", flags: 1 }]);
  await attach(t, "材料.zip", z);
  const r = await read({ task_id: t.id, from: 2 });
  const info = JSON.parse(r.content[0].text!);
  assert.deepEqual(info.zip, { files: 2, openedBytes: 3, locked: true, entries: [{ name: "a.txt", bytes: 3 }, { name: "b.txt", bytes: 0 }] });
  assert.match(info.how, /新しい空のフォルダに広げて.*プログラム/);
  assert.deepEqual(Buffer.from(r.content[1].resource!.blob, "base64"), z);
  await attach(t, "依頼.docx", DOCX);
  assert.deepEqual(Buffer.from((await read({ task_id: t.id, from: 3 })).content[1].resource!.blob, "base64"), DOCX);
});

// ---- 片付け ----

test("片付いて30日で、ディスクの中身と場面の絵も消える。タスクを消した時も同じ", async () => {
  const [old, now, gone] = [mk(), mk(), mk()];
  await attach(old, "a.mp4", MP4, { at: [1], scenes: [JPEG] });
  const keep = await attach(now, "a.mp4", MP4, { at: [1], scenes: [JPEG] });
  await attach(gone, "a.mp4", MP4, { at: [1], scenes: [JPEG] });
  updateTask(old.id, { status: "done" }, "human");
  getDb().run(sql`UPDATE tasks SET completed_at = ${new Date(Date.now() - 31 * 86_400_000).toISOString()} WHERE id = ${old.id}`);
  getDb().run(sql`UPDATE task_files SET created_at = ${new Date(Date.now() - 32 * 86_400_000).toISOString()} WHERE task_id = ${old.id}`);
  assert.equal(purgeFiles(), 1);
  assert.match(spoken(old.id)[0], /ファイル 1個を消しました/);
  deleteTask(gone.id, "human");
  assert.deepEqual(onDisk(), [keep.id, `${keep.id}.1.jpg`]);
});

test("送りかけのまま1日たった物と、持ち主のいない物を消す。添えた物と、送っている途中の物は残す", async () => {
  const f = await attach(mk(), "a.mp4", MP4, { at: [1], scenes: [JPEG] });
  const { json } = await start("b.mp4", 10);
  fs.writeFileSync(path.join(DIR, "00000000-0000-4000-8000-000000000000.1.jpg"), "x");
  assert.equal(sweepStore(new Set([f.id])), 0);
  assert.equal(sweepStore(new Set([f.id]), Date.now() + STALE_MS + 1000), 2);
  assert.deepEqual([onDisk(), uploadSize(json.id)], [[f.id, `${f.id}.1.jpg`], null]);
  // 毎時の仕事が、この片付けも呼ぶ
  await start("b.mp4", 10);
  purgeFiles(Date.now() + STALE_MS + 1000);
  assert.deepEqual(onDisk(), [f.id, `${f.id}.1.jpg`]);
});

// ---- 画面 ----

test("札: 種類・大きさ・長さを出す", () => {
  const files = [{ id: "f1", position: 1, name: "動き.mp4", kind: "video" as const, bytes: 12_300_000, seconds: 65, scenes: [1] }, { id: "f2", position: 2, name: "表.xlsx", kind: "office" as const, bytes: 45_000 }];
  const html = renderToStaticMarkup(React.createElement(CommentFiles, { text: "📎 ファイル 2個を添えました(get_files で from=1 から読む): 動き.mp4・表.xlsx", files }));
  assert.match(html, /動画<\/span><span class="file-name">動き\.mp4<\/span><span class="file-size">12\.3MB・1:05</);
  assert.match(html, /Excel<\/span><span class="file-name">表\.xlsx<\/span><span class="file-size">45KB</);
});

test("動画の途中で受け手が切っても、エラーを残さず、ファイルを閉じる", async () => {
  const f = await attach(mk(), "動き.mp4", big(MP4, 3_000_000));
  const errors: unknown[] = [];
  const note = (e: unknown) => errors.push(e);
  process.on("uncaughtException", note);
  process.on("unhandledRejection", note);
  try {
    for (let i = 0; i < 20; i++) {
      const r = (await open(f.id, "", { range: `bytes=${i * 1000}-` })).body!.getReader();
      // 読む前・読んでいる最中・1回読んだ後の、どこで切られても同じ
      if (i % 3 === 1) void r.read().catch(() => {});
      if (i % 3 === 2) assert.ok((await r.read()).value!.length > 0);
      // 次の分を読み終えて、待っている間に切られる(見るのをやめた時は、たいていこの形)
      if (i % 2) await new Promise((done) => setTimeout(done, 20));
      await r.cancel();
    }
    await new Promise((r) => setTimeout(r, 200));
    const left = fs.readdirSync("/proc/self/fd").filter((n) => {
      try {
        return fs.readlinkSync(`/proc/self/fd/${n}`).includes("task-files");
      } catch {
        return false;
      }
    });
    assert.deepEqual([errors, left], [[], []]);
  } finally {
    process.off("uncaughtException", note);
    process.off("unhandledRejection", note);
  }
});

test("端末の送り: 切れたら続きから送り直し、断られたら待たずに止める", async () => {
  const real = globalThis.fetch;
  const body = Buffer.alloc(UPLOAD_PIECE * 2 + 5, 9);
  const file = new File([new Uint8Array(body)], "a.mp4");
  let drop = 0;
  const calls: string[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push(`${init.method} ${url.replace(/[0-9a-f-]{36}/, "ID")}`);
    const run = async () => {
      if (url === "/api/files/uploads") return startRoute(new NextRequest(`http://localhost${url}`, { method: "POST", body: init.body as string }));
      const id = /uploads\/([^?]+)/.exec(url)![1];
      return pieceRoute(new NextRequest(`http://localhost${url}`, { method: "PUT", body: new Uint8Array(await (init.body as Blob).arrayBuffer()) }), { params: Promise.resolve({ id }) });
    };
    if (drop === 1) {
      // 届いたのに、返事だけが切れた
      drop = 0;
      await run();
      throw new TypeError("Load failed");
    }
    if (drop < 0) throw new TypeError("Load failed");
    return run();
  }) as typeof fetch;
  try {
    const job: UploadJob = { id: null, sent: 0 };
    const seen: number[] = [];
    const go = () => uploadFile(file, job, (n) => { seen.push(n); if (n === UPLOAD_PIECE) drop = 1; }, [0, 0]);
    const id = await go();
    assert.deepEqual(seen, [UPLOAD_PIECE, UPLOAD_PIECE * 2, body.length]);
    // deepEqual で比べると、違った時に何MB 分もの違いの一覧を作り、メモリを使い切る
    assert.ok(fs.readFileSync(path.join(DIR, `up-${id}`)).equals(body));
    assert.equal(calls.length, 5, calls.join("\n"));

    // つながらないままなら、決めた回数で止まる。もう一度押すと、同じ番号の続きから
    const second: UploadJob = { id: null, sent: 0 };
    await assert.rejects(uploadFile(file, second, () => (drop = -1), [0, 0]), /Load failed/);
    assert.equal(second.sent, UPLOAD_PIECE);
    drop = 0;
    const kept = second.id;
    assert.equal(await uploadFile(file, second, () => {}, [0, 0]), kept);
    // サーバーの方が短い時は、サーバーの言う所まで戻って送る
    fs.truncateSync(path.join(DIR, `up-${kept}`), 10);
    second.sent = UPLOAD_PIECE;
    assert.equal(await uploadFile(file, second, () => {}, [0, 0]), kept);
    assert.ok(fs.readFileSync(path.join(DIR, `up-${kept}`)).equals(body));
    // 送りかけが1日で消えていたら、初めから送る
    second.sent = UPLOAD_PIECE;
    fs.rmSync(path.join(DIR, `up-${kept}`));
    const fresh = await uploadFile(file, second, () => {}, [0, 0]);
    assert.notEqual(fresh, kept);
    assert.equal(uploadSize(fresh), body.length);

    // 返事の途中で切れた時も、届いた所を聞き直して続ける(前は、どこまで届いたか分からなくなり、選び直すまで送れなかった)
    let torn = 1;
    const whole = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      const res = await whole(url, init);
      if (init.method !== "PUT" || torn-- <= 0) return res;
      return new Response(new ReadableStream({ start: (c) => c.error(new TypeError("network error")) }), { status: 200 });
    }) as typeof fetch;
    const third: UploadJob = { id: null, sent: 0 };
    const torned = await uploadFile(file, third, () => {}, [0, 0]);
    assert.deepEqual([uploadSize(torned), third.sent], [body.length, body.length]);

    // 細い電波: 大きい切れは打ち切られる。半分ずつに減らして進め、減らした大きさを次も使う
    const sizes: number[] = [];
    let limit = 600_000;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      if (init.method === "PUT") {
        const size = (init.body as Blob).size;
        sizes.push(size);
        if (size > limit) throw new DOMException("timeout", "TimeoutError");
      }
      return whole(url, init);
    }) as typeof fetch;
    const thin: UploadJob = { id: null, sent: 0 };
    const slow = await uploadFile(file, thin, () => {}, [0, 0, 0]);
    assert.equal(uploadSize(slow), body.length);
    assert.deepEqual(sizes.slice(0, 5), [UPLOAD_PIECE, UPLOAD_PIECE / 2, UPLOAD_PIECE / 4, UPLOAD_PIECE / 2, UPLOAD_PIECE / 4]);
    limit = 0;
    sizes.length = 0;
    await assert.rejects(uploadFile(file, { id: null, sent: 0 }, () => {}, [0, 0, 0, 0, 0]));
    assert.equal(Math.min(...sizes), 125_000, "小さくしすぎない");
    globalThis.fetch = whole;

    // 置き場所がいっぱいの断りは、待っても同じなので、すぐに出す
    fs.writeFileSync(path.join(DIR, "up-full"), "");
    fs.truncateSync(path.join(DIR, "up-full"), MAX_STORE_BYTES);
    calls.length = 0;
    await assert.rejects(uploadFile(file, { id: null, sent: 0 }, () => {}, [0, 0]), (e: unknown) => e instanceof UploadRefused && /いっぱい/.test(e.message));
    assert.equal(calls.length, 1);
  } finally {
    globalThis.fetch = real;
  }
});
