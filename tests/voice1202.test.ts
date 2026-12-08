/**
 * #1202 その2: 持ち場ごとの短い引き継ぎ。人間は、3つの AI の意見から「その1とその2」を選んだ。
 * - 聞き取りAI(とプライベートAI)が、1日のまとめと一緒に「事業AIへ」「開発AIへ」を0〜3行ずつ書く
 * - 事業AI と開発AI(と、それぞれの作業用の子)は、自分宛ての分だけ読める。まとめと全文は、今のまま読めない
 * - 人の名前・取引先の名前・金額・番号は書かない(金額と長い番号は機械でも断る)
 * - 見張り(queue-check)は、まだ読んでいない引き継ぎがあれば起こす。読んだ印は付けない
 */
import "./setup";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { execFile } from "node:child_process";
import { sql } from "drizzle-orm";
import { getVoiceDb } from "../lib/voice/db";
import { addHandoff, checkHandoff, handoffAreaOf, listHandoffs, readHandoffs, NO_HANDOFF_ACCESS } from "../lib/voice/handoff";
import { registerVoiceTools } from "../lib/voice/mcp";
import { HANDOFF_MAX } from "../lib/voice/model";

const NOW = new Date("2031-07-09T22:00:00Z"); // 日本時間の 7/10 7:00
const VOICE = "ai:claude-code:voice";
const reset = () => getVoiceDb().run(sql`DELETE FROM voice_handoffs`);

test("宛先: 事業AI と開発AI と、その作業用の子だけ。似た名前・ほかの AI は宛先が無い", () => {
  assert.equal(handoffAreaOf("ai:claude-code:haruki"), "business");
  assert.equal(handoffAreaOf("ai:claude-code:haruki-lifelog"), "business", "作業用の子も読む");
  assert.equal(handoffAreaOf("ai:claude-code:app-dev"), "dev");
  assert.equal(handoffAreaOf("ai:claude-code:app-dev-mut"), "dev");
  for (const other of ["ai:claude-code:harukix", "ai:claude-code:voice", "ai:claude-code:private", "ai:claude-code:suggest", "claude-code:haruki"])
    assert.equal(handoffAreaOf(other), null, other);
});

test("書く: 0〜3行・400字まで。金額と長い番号は断る。同じ日・同じ宛先は書き直し、読んだ印を消す", () => {
  reset();
  assert.throws(() => addHandoff({ day: "7/9", area: "dev", text: "x" }, VOICE, NOW), /day は YYYY-MM-DD/);
  assert.throws(() => addHandoff({ day: "2031-07-09", area: "private", text: "x" }, VOICE, NOW), /area は business/);
  assert.throws(() => addHandoff({ day: "2031-07-09", area: "dev", text: "  " }, VOICE, NOW), /書く事が無い日は、書かなくてよい/);
  assert.throws(() => checkHandoff("1\n2\n3\n4"), new RegExp(`${HANDOFF_MAX.lines}行まで`));
  assert.equal(checkHandoff("1\n\n2\n\n3"), "1\n\n2\n\n3", "空の行は数えない");
  assert.throws(() => checkHandoff("あ".repeat(HANDOFF_MAX.chars + 1)), new RegExp(`${HANDOFF_MAX.chars}字まで`));
  assert.throws(() => checkHandoff("部品代は 5,000円と会話で出た"), /金額を書かずに/);
  assert.throws(() => checkHandoff("連絡先は 03-1234-5678"), /番号を書かずに/);

  const first = addHandoff({ day: "2031-07-09", area: "dev", text: " 週の集計の表が、スマホで見づらいと会話で出た \n" }, VOICE, NOW);
  assert.equal(first.text, "週の集計の表が、スマホで見づらいと会話で出た", "前後の空白は落とす");
  assert.equal(first.readAt, null);
  readHandoffs("ai:claude-code:app-dev", {}, NOW);
  assert.ok(readHandoffs("ai:claude-code:app-dev", { peek: true }, NOW).handoffs[0].readAt, "読んだ印が付いた");
  const again = addHandoff({ day: "2031-07-09", area: "dev", text: "書き直した" }, VOICE, new Date(NOW.getTime() + 60_000));
  assert.equal(again.text, "書き直した");
  assert.equal(again.readAt, null, "書き直すと、まだ読んでいない物に戻る");
  assert.equal(listHandoffs(14, NOW).length, 1, "同じ日・同じ宛先は1件");
});

test("読む: 自分宛ての分だけ。peek では読んだ印を付けない。日数は1〜31。宛先の無い AI は断る", () => {
  reset();
  addHandoff({ day: "2031-07-09", area: "business", text: "展示会で聞いた事を、#951 に写す候補" }, VOICE, NOW);
  addHandoff({ day: "2031-07-09", area: "dev", text: "開発の話" }, VOICE, NOW);
  addHandoff({ day: "2031-07-08", area: "business", text: "前の日の事業の話" }, VOICE, NOW);
  addHandoff({ day: "2031-07-01", area: "business", text: "古い事業の話" }, VOICE, NOW);

  const peeked = readHandoffs("ai:claude-code:haruki-lifelog", { peek: true, area: "dev" }, NOW);
  assert.equal(peeked.area, "business", "事業AI の子は、area に dev を書いても事業の分だけ");
  assert.deepEqual(
    peeked.handoffs.map((h) => [h.day, h.text, h.unread]),
    [
      ["2031-07-09", "展示会で聞いた事を、#951 に写す候補", true],
      ["2031-07-08", "前の日の事業の話", true],
    ],
    "既定は7日(日本時間の今日から数える)。新しい日から",
  );
  assert.equal(readHandoffs("ai:claude-code:haruki", { peek: true, days: 10 }, NOW).handoffs.length, 3, "days を広げると古い物も");
  assert.equal(readHandoffs("ai:claude-code:haruki", { peek: true, days: 9 }, NOW).handoffs.length, 2, "9日なら 7/2〜7/10(日本時間の今日を1日目に数える)");
  assert.ok(readHandoffs("ai:claude-code:haruki", { peek: true }, NOW).handoffs.every((h) => h.unread), "peek では読んだ印を付けない");

  const read = readHandoffs("ai:claude-code:haruki", {}, NOW);
  assert.ok(read.handoffs.every((h) => h.unread), "読んだ時の返事では、まだ読んでいなかった物に印が出る");
  assert.ok(readHandoffs("ai:claude-code:haruki", { peek: true }, NOW).handoffs.every((h) => !h.unread), "読んだ後は印が消える");
  assert.ok(readHandoffs("ai:claude-code:app-dev", { peek: true }, NOW).handoffs.every((h) => h.unread), "ほかの宛先の印は変わらない");
  assert.equal(readHandoffs("ai:claude-code:haruki", { peek: true, days: 10 }, NOW).handoffs.find((h) => h.day === "2031-07-01")?.unread, true, "日数の外の物には印を付けない");

  // 聞き取りAI・プライベートAI は、宛先を選んで見直せる。読んだ印は付けない
  assert.deepEqual(readHandoffs(VOICE, { area: "dev" }, NOW).handoffs.map((h) => h.text), ["開発の話"]);
  assert.ok(readHandoffs("ai:claude-code:app-dev", { peek: true }, NOW).handoffs[0].unread, "聞き取りAIが見ても、開発AI の印は付かない");
  assert.throws(() => readHandoffs("ai:claude-code:private", {}, NOW), /area は business/, "宛先を選ばないと断る");
  assert.throws(() => readHandoffs("ai:claude-code:suggest", { area: "dev" }, NOW), { message: NO_HANDOFF_ACCESS });
  for (const days of [0, 32, 1.5]) assert.throws(() => readHandoffs("ai:claude-code:app-dev", { days }, NOW), /days は1〜31/, String(days));
});

test("人間の画面: 新しい日から、宛先と読んだかを返す", () => {
  reset();
  addHandoff({ day: "2031-07-08", area: "dev", text: "開発の話" }, VOICE, NOW);
  addHandoff({ day: "2031-07-09", area: "business", text: "事業の話" }, VOICE, NOW);
  addHandoff({ day: "2031-06-01", area: "business", text: "とても古い" }, VOICE, NOW);
  readHandoffs("ai:claude-code:app-dev", {}, NOW);
  const list = listHandoffs(14, NOW);
  assert.deepEqual(
    list.map((h) => [h.day, h.area, !!h.readAt]),
    [
      ["2031-07-09", "business", false],
      ["2031-07-08", "dev", true],
    ],
  );
});

test("MCP: 書くのは聞き取りAI とプライベートAI だけ。読むのは宛先の AI。1日のまとめの材料に添える", async () => {
  reset();
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>>();
  const metas = new Map<string, { inputSchema: Record<string, { safeParse: (v: unknown) => { success: boolean } }> }>();
  const server = {
    registerTool: (name: string, meta: never, fn: never) => {
      tools.set(name, fn);
      metas.set(name, meta);
    },
  };
  const call = (actor: string, name: string, args: Record<string, unknown> = {}) => {
    tools.clear();
    registerVoiceTools(server as never, { actor: () => actor });
    return tools.get(name)!(args);
  };
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
  const refused = await call("ai:claude-code:app-dev", "voice_add_handoff", { day: today, area: "dev", text: "自分で書く" });
  assert.ok(refused.isError && /聞き取りAI/.test(refused.content[0].text), "開発AIは書けない");
  const added = await call("ai:claude-code:private", "voice_add_handoff", { day: today, area: "dev", text: "開発への引き継ぎ" });
  assert.ok(!added.isError, added.content[0].text);
  const read = JSON.parse((await call("ai:claude-code:app-dev", "voice_handoff", {})).content[0].text);
  assert.deepEqual(read.handoffs.map((h: { text: string }) => h.text), ["開発への引き継ぎ"]);
  assert.equal(read.label, "開発AIへ");
  const biz = JSON.parse((await call("ai:claude-code:haruki", "voice_handoff", { area: "dev" })).content[0].text);
  assert.deepEqual(biz.handoffs, [], "事業AI は開発AI 宛てを読めない");
  const other = await call("ai:claude-code:suggest", "voice_handoff", {});
  assert.ok(other.isError && other.content[0].text.includes(NO_HANDOFF_ACCESS));
  const ctx = JSON.parse((await call(VOICE, "voice_digest_context", { kind: "day", period_start: today })).content[0].text);
  assert.deepEqual(ctx.handoffs, { business: null, dev: "開発への引き継ぎ" }, "1日のまとめの材料に、その日の引き継ぎを添える");
  const week = JSON.parse((await call(VOICE, "voice_digest_context", { kind: "share", period_start: "2031-07-07" })).content[0].text);
  assert.equal(week.handoffs, undefined, "週の材料には添えない");
  assert.equal(metas.get("voice_add_handoff")!.inputSchema.area.safeParse("private").success, false);
  assert.equal(metas.get("voice_handoff")!.inputSchema.days.safeParse(32).success, false);
});

// ── 見張り(queue-check)が、まだ読んでいない引き継ぎで起きる ──

const servers: http.Server[] = [];
after(() => {
  for (const s of servers) {
    s.closeAllConnections();
    s.close();
  }
});

async function fakeServer(handoffs: unknown) {
  const calls: { name?: string; args?: Record<string, unknown> }[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      const msg = JSON.parse(body);
      calls.push({ name: msg.params?.name, args: msg.params?.arguments });
      const view = { inProgress: [], rejected: [], answered: [], needsResponse: [], delegatedTodo: [] };
      const result =
        msg.method === "initialize"
          ? {}
          : msg.params?.name === "voice_handoff"
            ? handoffs === "error"
              ? { content: [{ type: "text", text: "Error: 聞き取りからの引き継ぎは…" }], isError: true }
              : { content: [{ type: "text", text: JSON.stringify({ area: "dev", handoffs }) }] }
            : { content: [{ type: "text", text: JSON.stringify(view) }] };
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  // 確かめが途中で失敗しても、サーバーを閉じる(開いたままだと、テストが終わらない)
  servers.push(server);
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, calls };
}

function check(url: string, extra: Record<string, string> = {}): Promise<{ code: number; out: { status: string; items: { bucket: string; title: string; at?: string }[] } }> {
  return new Promise((resolve) => {
    execFile(
      "node",
      [path.resolve(__dirname, "../scripts/queue-check.mjs")],
      { timeout: 30_000, env: { NODE_ENV: "test", PATH: process.env.PATH, TODO_URL: url, TODO_API_TOKEN: "t", TODO_ACTOR: "claude-code:app-dev", ...extra } },
      (err: { code?: unknown } | null, stdout: string) => resolve({ code: err ? Number(err.code) : 0, out: JSON.parse(stdout) }),
    );
  });
}

test("見張り: まだ読んでいない引き継ぎがあれば起こす。読んだ物・断られた時・止めた時は起こさない", async () => {
  const unread = await fakeServer([
    { day: "2031-07-09", text: "x", createdAt: "2031-07-09T20:00:00.000Z", unread: true },
    { day: "2031-07-08", text: "y", createdAt: "2031-07-08T20:00:00.000Z", unread: true },
    { day: "2031-07-07", text: "z", createdAt: "2031-07-07T20:00:00.000Z", unread: false },
  ]);
  const woke = await check(unread.url);
  assert.equal(woke.code, 10);
  assert.equal(woke.out.items.length, 1);
  assert.equal(woke.out.items[0].bucket, "handoff");
  assert.ok(woke.out.items[0].title.includes("2031-07-09・2031-07-08") && !woke.out.items[0].title.includes("2031-07-07"), woke.out.items[0].title);
  assert.equal(woke.out.items[0].at, "2031-07-09T20:00:00.000Z", "いちばん新しい書いた時刻で比べる(書き直しでも起きる)");
  const asked = unread.calls.find((c) => c.name === "voice_handoff");
  assert.deepEqual(asked?.args, { peek: true, days: 3 }, "読んだ印を付けずにのぞく");
  assert.equal((await check(unread.url, { TODO_HANDOFF: "0" })).code, 0, "TODO_HANDOFF=0 なら見ない");

  const read = await fakeServer([{ day: "2031-07-09", text: "x", createdAt: "2031-07-09T20:00:00.000Z", unread: false }]);
  assert.equal((await check(read.url)).code, 0, "読んだ物だけなら起こさない");

  const refused = await fakeServer("error");
  const r = await check(refused.url);
  assert.equal(r.code, 0, "宛先の無い AI(断られた時)は、黙って数えない");
  assert.equal(r.out.status, "empty");
});
