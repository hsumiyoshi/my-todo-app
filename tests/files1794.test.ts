/**
 * #1794: タスクのコメントに、PDF と文字のファイルを添える。担当の AI が道具(get_files)で読める所まで。
 * 名前と中身は作り物
 */
import "./setup";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getDb } from "../lib/db";
import { addComment, completeTask, createTask, deleteTask, getTaskActivity, updateTask, type Task } from "../lib/tasks";
import { addFiles, decodeText, FILE_RULES, getFile, listFiles, nextFilePosition, purgeFiles, sniffFile, totalBytes } from "../lib/files";
import { cleanName, FILE_MAX, fileNote, withoutFileNote, hideFileHint, MAX_FILES, MAX_SEND_BYTES, MAX_TOTAL_BYTES, notedPositions, refusal, sizeLabel, tooMany } from "../lib/fileRules";
import { hideAttachmentHint } from "../lib/attachmentNoteText";
import { listAttachments } from "../lib/attachments";
import { MAX_FORM_BYTES } from "../lib/photoForm";
import { buildBriefing } from "../lib/briefing";
import { sessionView } from "../lib/aiView";
import { POST } from "../app/api/tasks/[id]/comments/route";
import { GET as detailRoute } from "../app/api/tasks/[id]/route";
import { GET as fileRoute } from "../app/api/files/[id]/route";
import { POST as mcpRoute } from "../app/api/mcp/route";
import { clipboardFiles } from "../components/clipboardImages";
import { splitImages } from "../components/useFilePicks";
import { CommentFiles } from "../components/TaskFiles";

const BIZ = "claude-code:haruki";
const AI_HEADERS = { "x-actor-id": BIZ, authorization: "Bearer sk-1794" };
const asAi = async <R>(run: () => Promise<R>): Promise<R> => {
  process.env.API_TOKEN = "sk-1794";
  try {
    return await run();
  } finally {
    delete process.env.API_TOKEN;
  }
};
beforeEach(() => {
  for (const t of ["task_files", "attachments", "security_events", "questions", "activity_log", "ai_reads", "tasks"]) getDb().run(sql.raw(`DELETE FROM ${t}`));
});

const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n");
const SJIS = Buffer.from([0x95, 0x69, 0x96, 0xbc, 0x2c, 0x90, 0x94, 0x0d, 0x0a, 0x94, 0xc2, 0x2c, 0x33]); // 品名,数 / 板,3
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16, 1)]);
type Part = { name: string; data: Buffer };
const txt = (name: string, body: string): Part => ({ name, data: Buffer.from(body, "utf8") });

const mk = (extra: Record<string, unknown> = {}): Task => createTask({ title: "棚の板を選ぶ", status: "todo", assigneeType: "ai", assigneeId: BIZ, ...extra }, "human");
const post = async (id: string, fields: Record<string, string>, files: Part[], images: Buffer[] = [], headers: Record<string, string> = {}) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  for (const f of files) form.append("files", new Blob([new Uint8Array(f.data)]), f.name);
  for (const i of images) {
    form.append("images", new Blob([new Uint8Array(i)], { type: "image/jpeg" }), "p.jpg");
    form.append("sizes", "10x10");
  }
  const res = await POST(new NextRequest(`http://localhost/api/tasks/${id}/comments`, { method: "POST", body: form, headers }), { params: Promise.resolve({ id }) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
};
const spoken = (id: string) => getTaskActivity(id).filter((a) => ["comment", "memo"].includes(a.action)).map((a) => String(JSON.parse(a.detail ?? "{}").text ?? ""));
const open = (id: string, q = "", headers: Record<string, string> = {}) => fileRoute(new NextRequest(`http://localhost/api/files/${id}${q}`, { headers }), { params: Promise.resolve({ id }) });
type Content = { type: string; text?: string; resource?: { mimeType: string; blob: string; uri: string } };
const tool = async (name: string, args: Record<string, unknown>) =>
  asAi(async () => {
    const res = await mcpRoute(
      new Request("http://localhost/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...AI_HEADERS },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      }) as never
    );
    const raw = await res.text();
    const line = raw.startsWith("{") ? raw : raw.split("\n").find((l) => l.startsWith("data: "))!.slice(6);
    return JSON.parse(line).result as { isError?: boolean; content: Content[] };
  });

// ---- 決まり(画面とサーバーの共通) ----

test("名前: 道・制御の字・向きを変える字を落とし、長い名前は種類を残して縮める", () => {
  assert.equal(cleanName("C:\\書類\\見積.pdf"), "見積.pdf");
  assert.equal(cleanName("../../etc/passwd"), "passwd");
  assert.equal(cleanName("a\u202efdp.txt"), "afdp.txt");
  assert.equal(cleanName("行\n替え.txt"), "行替え.txt");
  assert.equal(cleanName(" .. "), "名前なし");
  assert.equal(cleanName(""), "名前なし");
  const long = cleanName(`${"板".repeat(300)}.csv`);
  assert.equal([...long].length, 100);
  assert.ok(long.endsWith("….csv"));
});

test("大きさの出し方", () => {
  assert.deepEqual([1, 1499, 45_300, 999_499, 999_500, 9_960_000].map(sizeLabel), ["1KB", "1KB", "45KB", "999KB", "1.0MB", "10.0MB"]);
});

test("送る前の断り: 受け取らない種類・空・大きすぎる物を、名前と大きさだけで断る", () => {
  assert.match(refusal("旅行.7z", 10)!, /「旅行\.7z」は、この形のままでは添えられません\(zip にまとめると添えられます\)/);
  assert.match(refusal("動き.MKV", 10)!, /この形のままでは添えられません/);
  assert.match(refusal("動き.exe", 10)!, /この形のままでは添えられません/);
  assert.match(refusal("空.txt", 0)!, /中身が空/);
  assert.equal(refusal("a.pdf", FILE_MAX.pdf), null);
  assert.match(refusal("a.pdf", FILE_MAX.pdf + 1)!, /PDFは1つ 10MB まで/);
  assert.equal(refusal("a.log", FILE_MAX.text), null);
  assert.match(refusal("a.log", FILE_MAX.text + 1)!, /文字のファイルは1つ 2MB まで/);
  assert.equal(tooMany(Array(MAX_FILES).fill({ bytes: 1 })), null);
  assert.match(tooMany(Array(MAX_FILES + 1).fill({ bytes: 1 }))!, /1回に5個まで/);
  assert.equal(tooMany([{ bytes: MAX_SEND_BYTES }]), null);
  assert.match(tooMany([{ bytes: MAX_SEND_BYTES }, { bytes: 1 }])!, /合わせて 20MB まで/);
});

test("「添えました」の行: 番号を読み取り、人間の画面では読み方の案内だけを落とす", () => {
  const line = fileNote(["見積(改).pdf", "寸法.txt"], 3);
  assert.equal(line, "📎 ファイル 2個を添えました(get_files で from=3 から読む): 見積(改).pdf・寸法.txt");
  assert.equal(fileNote([], 1), "");
  const text = `板の件です\n\n${line}`;
  assert.deepEqual(notedPositions(text), [3, 4]);
  assert.equal(hideFileHint(text), "板の件です\n\n📎 ファイル 2個を添えました: 見積(改).pdf・寸法.txt");
  // 札を並べる時は、行ごと落とす(名前が二重に出るため)。写真の行は残る
  assert.equal(withoutFileNote(text), "板の件です");
  assert.equal(withoutFileNote(`📎 写真 1枚を添えました\n\n${line}`), "📎 写真 1枚を添えました");
  // 写真の行と同じ関数で、両方落とす
  assert.equal(hideAttachmentHint(`📎 写真 1枚を添えました(get_attachments で from=1 から読む)\n\n${line}`), "📎 写真 1枚を添えました\n\n📎 ファイル 2個を添えました: 見積(改).pdf・寸法.txt");
  // 大きな数を書かれても、並べる数は1回の上限まで
  assert.equal(notedPositions("📎 ファイル 99個を添えました(get_files で from=1 から読む)").length, MAX_FILES);
  assert.deepEqual(notedPositions("文の途中の 📎 ファイル 1個を添えました(get_files で from=1 から読む)"), []);
});

// ---- 中身で決める ----

test("種類は中身で決める: PDF・UTF-8・Excel の Shift_JIS・UTF-16 は受け、ほかは断る", () => {
  assert.equal(sniffFile(PDF), "pdf");
  assert.equal(sniffFile(Buffer.concat([Buffer.from("\r\n\r\n"), PDF])), "pdf");
  assert.equal(sniffFile(Buffer.from("寸法 60cm\n\t奥行き")), "text");
  assert.equal(sniffFile(SJIS), "text");
  assert.equal(decodeText(SJIS), "品名,数\r\n板,3");
  assert.equal(decodeText(Buffer.from([0xff, 0xfe, 0x7f, 0x67])), "板");
  assert.equal(decodeText(Buffer.from([0xfe, 0xff, 0x67, 0x7f])), "板");
  assert.equal(decodeText(Buffer.from("\ufeff板", "utf8")), "板");
  // 色付きのログ(ESC)は文字のファイル。NUL や、絵・zip の中身は違う
  assert.equal(sniffFile(Buffer.from("\u001b[31mNG\u001b[0m")), "text");
  assert.equal(sniffFile(Buffer.from("a\u0000b")), null);
  assert.equal(sniffFile(JPEG), null);
  assert.equal(sniffFile(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00])), null);
});

// ---- コメントに添える ----

test("コメントに添えると、ファイルが付き、文の末尾で AI に知らせ、返信待ちに届く", async () => {
  const t = mk();
  const r = await post(t.id, { text: "この中から選んで" }, [{ name: "見積.pdf", data: PDF }, txt("寸法.txt", "幅60")]);
  assert.equal(r.status, 201);
  assert.equal(r.json.files, 2);
  assert.equal(r.json.photos, undefined);
  assert.deepEqual(listFiles(t.id).map((f) => [f.position, f.name, f.kind, f.bytes]), [
    [1, "見積.pdf", "pdf", PDF.length],
    [2, "寸法.txt", "text", 5],
  ]);
  assert.equal(spoken(t.id)[0], "この中から選んで\n\n📎 ファイル 2個を添えました(get_files で from=1 から読む): 見積.pdf・寸法.txt");
  const row = (sessionView(`ai:${BIZ}`).buckets.needsResponse as { id: string; detail?: { comment?: string } }[]).find((v) => v.id === t.id);
  assert.match(row!.detail!.comment!, /get_files で from=1/);
  // 次の分は、続きの番号になる。文が空でも、ファイルだけで送れる
  await post(t.id, { text: "" }, [txt("追加.md", "# 追加")]);
  assert.equal(spoken(t.id)[0], "📎 ファイル 1個を添えました(get_files で from=3 から読む): 追加.md");
  const brief = buildBriefing(t.id)!.markdown;
  assert.match(brief, /## 添えられたファイル\(3個。get_files で読む\)\n- 1\. 見積\.pdf\(PDF・1KB\)\n- 2\. 寸法\.txt\(文字・1KB\)\n- 3\. 追加\.md/);
  assert.ok(brief.includes(FILE_RULES));
  assert.ok(!buildBriefing(mk().id)!.markdown.includes("添えられたファイル"));
});

test("写真とファイルを一緒に送れる。写真の番号・枚数は、ファイルと混ざらない", async () => {
  const t = mk();
  const r = await post(t.id, { text: "両方" }, [txt("a.txt", "a")], [JPEG]);
  assert.deepEqual([r.status, r.json.photos, r.json.files], [201, 1, 1]);
  assert.equal(listAttachments(t.id).length, 1);
  assert.equal(listFiles(t.id).length, 1);
  assert.equal(spoken(t.id)[0], "両方\n\n📎 写真 1枚を添えました(get_attachments で from=1 から読む)\n\n📎 ファイル 1個を添えました(get_files で from=1 から読む): a.txt");
});

test("1つでも受け取れなければ、文も写真もほかのファイルも残さない", async () => {
  const t = mk();
  const cases: [Part[], RegExp][] = [
    [[txt("a.txt", "a"), { name: "b.7z", data: PDF }], /「b\.7z」は、この形のままでは添えられません/],
    [[txt("a.txt", "a"), { name: "b.txt", data: JPEG }], /「b\.txt」は、文字として読めませんでした/],
    [[{ name: "b.txt", data: Buffer.alloc(0) }], /中身が空/],
    [Array.from({ length: 6 }, (_, i) => txt(`${i}.txt`, "a")), /1回に5個まで/],
    // 名前は PDF でも、中身が文字なら文字の上限で見る
    [[{ name: "大きい.pdf", data: Buffer.alloc(FILE_MAX.text + 1, 97) }], /大きすぎます\(文字のファイルは1つ 2MB まで\)/],
  ];
  for (const [files, why] of cases) {
    const r = await post(t.id, { text: "だめな送り" }, files, [JPEG]);
    assert.equal(r.status, 400);
    assert.match(String(r.json.error), why);
  }
  // ファイルを足した後に、コメントが断られた時(長すぎる本文)も、残さない
  assert.equal((await post(t.id, { text: "あ".repeat(60_000) }, [txt("a.txt", "a")], [JPEG])).status, 400);
  assert.deepEqual([spoken(t.id).length, listFiles(t.id).length, listAttachments(t.id).length], [0, 0, 0]);
});

test("送り全体が大きすぎる時は、読み込む前に断る", async () => {
  const t = mk();
  const r = await post(t.id, { text: "a" }, [txt("a.txt", "a")], [], { "content-length": String(MAX_FORM_BYTES + 1) });
  assert.equal(r.status, 413);
  assert.match(String(r.json.error), /大きすぎます/);
  assert.equal(listFiles(t.id).length, 0);
});

test("置き場所の合計の上限を超える時は、1つも足さず、コメントも残さない", async () => {
  const t = mk();
  addFiles(t.id, [txt("a.txt", "a")], "human");
  getDb().run(sql`UPDATE task_files SET bytes = ${MAX_TOTAL_BYTES - 1}`);
  assert.equal(totalBytes(), MAX_TOTAL_BYTES - 1);
  const full = await post(t.id, { text: "入らない" }, [txt("b.txt", "b"), txt("c.txt", "c")]);
  assert.equal(full.status, 400);
  assert.match(String(full.json.error), /置き場所がいっぱい.*30日/);
  assert.deepEqual([spoken(t.id).length, listFiles(t.id).length], [0, 1]);
  assert.equal((await post(t.id, { text: "ちょうど入る" }, [txt("b.txt", "b")])).status, 201);
});

test("覚え書きにも添えられる(AI は呼ばない)。AI の鍵では添えられない", async () => {
  const t = mk({ assigneeType: "human", assigneeId: "" });
  assert.equal((await post(t.id, { text: "控え", memo: "1" }, [txt("控え.txt", "棚")])).status, 201);
  assert.match(spoken(t.id)[0], /^控え\n\n📎 ファイル 1個/);
  assert.equal((sessionView(`ai:${BIZ}`).buckets.needsResponse as unknown[]).length, 0);
  const byAi = await asAi(() => post(t.id, { text: "a" }, [txt("a.txt", "a")], [], AI_HEADERS));
  assert.equal(byAi.status, 403);
  assert.equal(listFiles(t.id).length, 1);
});

test("報告待ちに添えて返すと、続けての依頼として届く", async () => {
  const t = mk();
  updateTask(t.id, { status: "doing" }, `ai:${BIZ}`);
  completeTask(t.id, "何の話か: 練習です。あなたの分は、ありません", `ai:${BIZ}`);
  const r = await post(t.id, { text: "この表で直して", continue: "1" }, [txt("表.csv", "a,b")]);
  assert.deepEqual([r.status, r.json.continued, r.json.files], [201, true, 1]);
  const row = (sessionView(`ai:${BIZ}`).buckets.rejected as { id: string; detail?: { reason?: string } }[]).find((v) => v.id === t.id);
  assert.match(JSON.stringify(row), /get_files で from=1/);
});

// ---- 開く口 ----

test("開く口: 鍵が無ければ断り、HTML も画面として動かさず、元のまま保存できる", async () => {
  const t = mk();
  const [html, pdf, sjis] = addFiles(t.id, [txt("a'(1)*.html", "<script>alert(1)</script>"), { name: "見積.pdf", data: PDF }, { name: "表.csv", data: SJIS }], "human");
  const h = await open(html.id);
  assert.equal(h.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(h.headers.get("x-content-type-options"), "nosniff");
  assert.equal(h.headers.get("cache-control"), "private, no-store");
  assert.match(h.headers.get("content-disposition")!, /^inline; filename="file"; filename\*=UTF-8''a%27%281%29%2A\.html$/);
  const p = await open(pdf.id);
  assert.equal(p.headers.get("content-type"), "application/pdf");
  assert.deepEqual(Buffer.from(await p.arrayBuffer()), PDF);
  // 画面には読める字で、保存は元のままで
  assert.equal(await (await open(sjis.id)).text(), "品名,数\r\n板,3");
  const saved = await open(sjis.id, "?download=1");
  assert.equal(saved.headers.get("content-type"), "application/octet-stream");
  assert.match(saved.headers.get("content-disposition")!, /^attachment; /);
  assert.deepEqual(Buffer.from(await saved.arrayBuffer()), SJIS);
  assert.deepEqual(await (await open(sjis.id, "?view=text")).json(), { name: "表.csv", text: "品名,数\r\n板,3", cut: false });
  assert.equal((await open(pdf.id, "?view=text")).status, 400);
  const [long] = addFiles(t.id, [txt("長い.log", "あ".repeat(100_001))], "human");
  const cut = (await (await open(long.id, "?view=text")).json()) as { text: string; cut: boolean };
  assert.deepEqual([cut.text.length, cut.cut], [100_000, true]);
  assert.equal((await open("nai")).status, 404);
  await asAi(async () => {
    assert.equal((await open(pdf.id, "", { authorization: "Bearer wrong" })).status, 401);
    assert.equal((await open(pdf.id, "", AI_HEADERS)).status, 200);
  });
  const log = getDb().all<{ kind: string; detail: string }>(sql`SELECT kind, detail FROM security_events WHERE kind = 'attachment'`);
  assert.deepEqual(log.map((l) => l.detail), [`file ${pdf.id}`], "AI が読んだ時だけ、守りの記録に残す");
});

test("タスクの詳細は、名前・種類・大きさを返し、中身は返さない", async () => {
  const t = mk();
  addFiles(t.id, [txt("a.txt", "ひみつの中身")], "human");
  const res = await detailRoute(new NextRequest(`http://localhost/api/tasks/${t.id}`), { params: Promise.resolve({ id: t.id }) });
  const body = await res.text();
  assert.deepEqual((JSON.parse(body).files as { name: string; kind: string }[]).map((f) => [f.name, f.kind]), [["a.txt", "text"]]);
  assert.ok(!body.includes("ひみつの中身"));
});

// ---- AI の道具 ----

test("get_files: 一覧 → 文字は区切って、PDF はそのまま返す。中身は資料だと添える", async () => {
  const t = mk();
  const body = `頭${"あ".repeat(19_998)}尾`;
  addFiles(t.id, [txt("長い.log", body), { name: "見積.pdf", data: PDF }], "human");
  const list = JSON.parse((await tool("get_files", { task_id: t.id })).content[0].text!);
  assert.deepEqual(list.files, [
    { from: 1, name: "長い.log", kind: "文字", size: "60KB" },
    { from: 2, name: "見積.pdf", kind: "PDF", size: "1KB" },
  ]);
  const first = await tool("get_files", { task_id: t.id, from: 1 });
  const head = JSON.parse(first.content[0].text!);
  assert.deepEqual([head.chars, head.nextChar, head.nextFile, head.shown], [20_000, 15_000, 2, "0〜15000字"]);
  assert.equal(head.rule, FILE_RULES);
  assert.equal(first.content[1].text, body.slice(0, 15_000));
  const second = await tool("get_files", { task_id: t.id, from: 1, char: 15_000 });
  assert.equal(JSON.parse(second.content[0].text!).nextChar, undefined);
  assert.equal(first.content[1].text! + second.content[1].text!, body);
  assert.equal((await tool("get_files", { task_id: t.id, from: 1, whole: true })).content[1].text, body);
  const pdf = await tool("get_files", { task_id: t.id, from: 2 });
  assert.equal(pdf.content[1].type, "resource");
  assert.equal(pdf.content[1].resource!.mimeType, "application/pdf");
  assert.deepEqual(Buffer.from(pdf.content[1].resource!.blob, "base64"), PDF);
  assert.equal(JSON.parse(pdf.content[0].text!).nextFile, undefined);
  const log = getDb().all<{ actor: string; detail: string }>(sql`SELECT actor, detail FROM security_events WHERE kind = 'attachment' ORDER BY id`);
  const ids = listFiles(t.id).map((f) => `file ${f.id}`);
  assert.deepEqual(log.map((l) => [l.actor, l.detail]), [ids[0], ids[0], ids[0], ids[1]].map((d) => [`ai:${BIZ}`, d]), "中身を読んだ時だけ、守りの記録に残す(一覧は残さない)");
  const none = await tool("get_files", { task_id: t.id, from: 9 });
  assert.ok(none.isError && /9番のファイルはありません\(あるのは 1・2番\)/.test(none.content[0].text!));
  assert.ok((await tool("get_files", { task_id: mk().id })).isError);
});

// ---- 片付け ----

test("片付いて30日たったら消し、履歴に残す。開いているタスク・30日以内の物は残す", () => {
  const [open_, fresh, old] = [mk(), mk(), mk()];
  for (const t of [open_, fresh, old]) addFiles(t.id, [txt("a.txt", "a"), txt("b.txt", "b")], "human");
  const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
  getDb().run(sql`UPDATE tasks SET status = 'done', completed_at = ${day(29)} WHERE id = ${fresh.id}`);
  getDb().run(sql`UPDATE tasks SET status = 'done', completed_at = ${day(31)} WHERE id = ${old.id}`);
  getDb().run(sql`UPDATE tasks SET updated_at = ${day(90)} WHERE id = ${open_.id}`);
  getDb().run(sql`UPDATE task_files SET created_at = ${day(40)}`);
  assert.equal(purgeFiles(), 2);
  assert.deepEqual([open_, fresh, old].map((t) => listFiles(t.id).length), [2, 2, 0]);
  assert.equal(spoken(old.id)[0], "🗑 添えたファイル 2個を消しました(片付いて30日たったため)");
  assert.equal(purgeFiles(), 0);
});

test("前に片付いたタスクに、後から添えた物は、添えてから30日残す。消した番号は使い回さない", () => {
  const t = mk();
  const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
  addFiles(t.id, [txt("a.txt", "a"), txt("b.txt", "b")], "human");
  getDb().run(sql`UPDATE task_files SET created_at = ${day(60)}`);
  getDb().run(sql`UPDATE tasks SET status = 'done', completed_at = ${day(45)} WHERE id = ${t.id}`);
  addFiles(t.id, [txt("c.txt", "c")], "human");
  assert.equal(purgeFiles(), 2);
  assert.deepEqual(listFiles(t.id).map((f) => [f.position, f.name]), [[3, "c.txt"]]);
  // 全部消えた後に添えても、前のコメントの「from=1」が別の物を指さない
  getDb().run(sql`UPDATE task_files SET created_at = ${day(31)}`);
  assert.equal(purgeFiles(), 1);
  assert.equal(addFiles(t.id, [txt("d.txt", "d")], "human")[0].position, 4);
  // 人間が書いた文に同じ言葉があっても、番号には数えない
  addComment(t.id, '"filesUpTo":90', "human");
  assert.equal(nextFilePosition(t.id), 5);
});

test("タスクを消すと、ファイルも消える", () => {
  const t = mk();
  const [f] = addFiles(t.id, [txt("a.txt", "a")], "human");
  deleteTask(t.id, "human");
  assert.equal(getFile(f.id), null);
});

// ---- 画面 ----

test("コメントの札: そのコメントに添えた物だけを、名前・種類・大きさで出す", () => {
  const files = [
    { id: "f1", position: 1, name: "前の.txt", kind: "text" as const, bytes: 10 },
    { id: "f2", position: 2, name: "見積<b>.pdf", kind: "pdf" as const, bytes: 1_234_567 },
  ];
  const html = renderToStaticMarkup(React.createElement(CommentFiles, { text: `見て\n\n${fileNote(["見積<b>.pdf"], 2)}`, files }));
  assert.match(html, /PDF<\/span><span class="file-name">見積&lt;b&gt;\.pdf<\/span><span class="file-size">1\.2MB/);
  assert.match(html, /href="\/api\/files\/f2\?download=1"/);
  assert.ok(!html.includes("前の.txt"));
  // 添えていないコメント・消した後のコメントには、何も出さない
  assert.equal(renderToStaticMarkup(React.createElement(CommentFiles, { text: "ふつうの文", files })), "");
  assert.equal(renderToStaticMarkup(React.createElement(CommentFiles, { text: fileNote(["a"], 2), files: [] })), "");
});

test("貼り付け・選んだ物を、写真とファイルに分ける", () => {
  const f = (name: string, type: string) => new File(["a"], name, { type });
  const list = [f("a.png", "image/png"), f("b.pdf", "application/pdf"), f("c", "")];
  assert.deepEqual(clipboardFiles({ files: list }).map((x) => x.name), ["b.pdf", "c"]);
  assert.deepEqual(clipboardFiles(null), []);
  const s = splitImages(list);
  assert.deepEqual([s.images.map((x) => x.name), s.others.map((x) => x.name)], [["a.png"], ["b.pdf", "c"]]);
});
