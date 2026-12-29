/**
 * #1825 の1つ目: 秘書の窓で声で話す。話し終わりの見分け・鍵・費用・聞き取りの口を確かめる。
 * OpenAI と Claude は偽の物で受ける。本物には送らない
 */
import "./setup";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { POST as postHear } from "../app/api/speech/route";
import { POST as postKey } from "../app/api/speech/key/route";
import { audioType, micError } from "../components/useMic";
import { issueSession, SESSION_COOKIE } from "../lib/auth";
import { scrubChatSecrets } from "../lib/chat/settings";
import { chatState } from "../lib/chat/state";
import { runChatTurn, setChatModelForTest, VOICE_LINE, type ModelReply } from "../lib/chat/turn";
import { getDb } from "../lib/db";
import { recordSpeech, speechSpend } from "../lib/speech/cost";
import { AUDIO_MAX_BYTES, audioName, hearSpeech, silentWav, SpeechStoppedError, tryHearing } from "../lib/speech/hearing";
import { cleanHints, HINT_MAX, speechHints, wordsOf } from "../lib/speech/hints";
import { checkSpeechKey, clearSpeechKey, setSpeechKey, speechApiKey } from "../lib/speech/settings";
import { createTask } from "../lib/tasks";
import { hear, listenEnd, loudness, MAX_MS, NO_VOICE_MS, pauseMs, PAUSES, spoke, startListening, untilSend, type Listening } from "../lib/speech/listen";

/** 100ミリ秒ごとに、[長さ(ミリ秒), 大きさ(dB)] の並びを聞かせる */
function listen(parts: [number, number][], s: Listening = startListening(0)): Listening {
  let at = s.at;
  for (const [ms, db] of parts) for (let t = 0; t < ms; t += 100) s = hear(s, (at += 100), db);
  return s;
}

test("話し終わって黙ると、選んだ長さの後に送る", () => {
  const talked = listen([[500, -70], [2000, -25]]);
  assert.equal(spoke(talked), true);
  assert.equal(listenEnd(talked, 2500), null);
  assert.equal(listenEnd(listen([[2400, -70]], talked), 2500), null);
  assert.equal(listenEnd(listen([[2500, -70]], talked), 2500), "done");
  assert.equal(listenEnd(listen([[2500, -70]], talked), 4500), null);
});

test("考えて黙った後に話し始めると、そこから数え直す", () => {
  const s = listen([[300, -70], [1500, -25], [2000, -70], [800, -25], [2000, -70]]);
  assert.equal(listenEnd(s, 2500), null);
  assert.equal(listenEnd(listen([[500, -70]], s), 2500), "done");
});

test("掃除機のような続く音は声と見ず、その中の声は聞き分ける", () => {
  const noise = listen([[8000, -35]]);
  assert.equal(noise.voiceMs, 0);
  const talked = listen([[1500, -18]], noise);
  assert.equal(spoke(talked), true);
  assert.equal(listenEnd(listen([[2500, -35]], talked), 2500), "done");
  // 話した後に掃除機が動き出しても、続く音は「周りの音」に変わり、黙った事が分かる
  const later = listen([[1000, -70], [1500, -20], [10_000, -35]]);
  assert.equal(listenEnd(later, 2500), "done");
});

test("声の長さは、声が続いた間だけを数える。測れない値が混ざっても、その後の声を聞き分ける", () => {
  assert.equal(listen([[500, -70], [1000, -25]]).voiceMs, 900);
  let s = listen([[500, -70]]);
  s = hear(s, 600, NaN);
  s = hear(s, 700, -Infinity);
  assert.equal(listen([[1000, -25]], s).voiceMs, 900);
});

test("押してすぐ話し始めても、言葉の切れ目から後の声を数える", () => {
  const s = listen([[400, -25], [200, -60], [1000, -25]]);
  assert.equal(spoke(s), true);
});

test("声が無ければ、送らずに止める。咳や物音だけでも送らない", () => {
  assert.equal(listenEnd(listen([[NO_VOICE_MS - 100, -70]]), 2500), null);
  assert.equal(listenEnd(listen([[NO_VOICE_MS, -70]]), 2500), "empty");
  const cough = listen([[1000, -70], [200, -20], [3000, -70]]);
  assert.equal(spoke(cough), false);
  assert.equal(listenEnd(cough, 2500), null);
  assert.equal(listenEnd(listen([[NO_VOICE_MS, -70]], cough), 2500), "empty");
  const late = listen([[NO_VOICE_MS - 1000, -70], [200, -20], [2000, -70]]);
  assert.equal(listenEnd(late, 2500), null);
});

test("とても静かな所の、かすかな音は声と見ない", () => {
  assert.equal(listen([[1000, -90], [2000, -62]]).voiceMs, 0);
});

test("話している間は、少し小さくなっても声のうち", () => {
  const s = listen([[500, -50], [500, -30], [1000, -41]]);
  assert.equal(s.voice, true);
  assert.equal(listen([[500, -50], [1000, -41]]).voice, false);
});

test("「まだ話す」の間は、黙っても送らない。長さの上限では送る", () => {
  const s = listen([[500, -70], [2000, -25], [20_000, -70]]);
  assert.equal(listenEnd(s, 2500, true), null);
  assert.equal(untilSend(s, 2500, true), null);
  assert.equal(listenEnd({ ...s, at: MAX_MS }, 2500, true), "max");
  assert.equal(listenEnd({ ...startListening(0), at: MAX_MS }, 2500, true), "empty");
});

test("送るまでの残りは、黙って少したってから出す", () => {
  const talked = listen([[500, -70], [2000, -25]]);
  assert.equal(untilSend(talked, 2500), null);
  assert.equal(untilSend(listen([[500, -70]], talked), 2500), null);
  assert.equal(untilSend(listen([[1000, -70]], talked), 2500), 0.6);
  assert.equal(untilSend(listen([[4000, -70]], talked), 2500), 0);
  assert.equal(untilSend(listen([[4000, -70]]), 2500), null);
});

test("黙ってから送るまでの長さを選べる。知らない値は「ふつう」", () => {
  assert.deepEqual(PAUSES.map((p) => pauseMs(p.id)), [1500, 2500, 4500]);
  assert.equal(pauseMs(null), 2500);
  assert.equal(pauseMs("x"), 2500);
});

test("音の波を大きさにする", () => {
  assert.equal(loudness([1, -1, 1, -1]), 0);
  assert.equal(Math.round(loudness([0.1, -0.1])), -20);
  assert.equal(loudness([0, 0]), -100);
  assert.equal(loudness([]), -100);
});

// ---- 鍵・費用・先に渡す言葉・聞き取りの口 ----

const KEY = "sk-test-speech-key-000000000000000";
const realFetch = globalThis.fetch;
type Sent = { url: string; auth: string | null; form: FormData };
/** 偽の OpenAI。答えを順に返し、送った物を残す */
function mockOpenAi(t: { after: (f: () => void) => void }, replies: { status: number; body: unknown }[]): Sent[] {
  const sent: Sent[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url: String(url), auth: new Headers(init.headers).get("authorization"), form: init.body as FormData });
    const r = replies[Math.min(sent.length, replies.length) - 1];
    return new Response(JSON.stringify(r.body), { status: r.status });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  return sent;
}
const clip = (bytes = 1000) => ({ data: Buffer.alloc(bytes, 1), mime: "audio/mp4;codecs=mp4a.40.2" });
const usage = () => getDb().all<{ seconds: number; cost_usd: number; model: string }>(sql`SELECT seconds, cost_usd, model FROM speech_usage ORDER BY id`);
const reset = () => {
  getDb().run(sql`DELETE FROM speech_usage`);
  clearSpeechKey();
};

test("鍵: 形を確かめ、入れた事だけを返す。外せる", () => {
  reset();
  assert.throws(() => checkSpeechKey(""), /貼って/);
  assert.throws(() => checkSpeechKey(undefined), /貼って/);
  assert.throws(() => checkSpeechKey("sk-ant-api03-aaaaaaaaaaaaaaaaaaaaaaaa"), /秘書\(Claude\)の鍵/);
  assert.throws(() => checkSpeechKey("abc-00000000000000000000000000"), /sk- で始まります/);
  assert.throws(() => checkSpeechKey("sk-短い"), /sk- で始まります/);
  const now = new Date("2031-02-03T04:05:06Z");
  assert.deepEqual(setSpeechKey(` ${KEY} `, now), { set: true, setAt: now.toISOString() });
  assert.equal(speechApiKey(), KEY);
  assert.equal(JSON.stringify(chatState()).includes(KEY), false);
  assert.equal(chatState().speech.key.set, true);
  assert.deepEqual(clearSpeechKey(), { set: false, setAt: null });
  assert.equal(speechApiKey(), null);
});

test("鍵: バックアップの写しから消える", () => {
  reset();
  setSpeechKey(KEY);
  const file = join(mkdtempSync(join(tmpdir(), "speech-")), "copy.db");
  getDb().run(sql`VACUUM INTO ${file}`);
  scrubChatSecrets(file);
  assert.equal(readFileSync(file).includes(KEY), false);
  reset();
});

test("費用: 月の初めから数え、上限に近いと止める", () => {
  reset();
  const now = new Date(2031, 5, 10);
  const row = (at: Date, usd: number) => recordSpeech({ at: at.toISOString(), kind: "hear", model: "m", seconds: 1, usd });
  row(new Date(2031, 4, 31, 23, 59), 19);
  row(new Date(2031, 5, 1, 0, 0), 2);
  assert.deepEqual(speechSpend(now), { usd: 2, cap: 20, stopped: false });
  row(now, 17.96);
  assert.equal(speechSpend(now).stopped, true);
  process.env.SPEECH_MONTHLY_CAP_USD = "30";
  assert.deepEqual([speechSpend(now).cap, speechSpend(now).stopped], [30, false]);
  process.env.SPEECH_MONTHLY_CAP_USD = "0";
  assert.equal(speechSpend(now).cap, 20);
  delete process.env.SPEECH_MONTHLY_CAP_USD;
  reset();
});

test("先に渡す言葉: 名前らしい言葉だけを抜き、私生活・終わった物・秘密らしき物は使わない", () => {
  assert.deepEqual(wordsOf("【庭】ウッドデッキを、週末に API-V2 で塗る木"), ["ウッドデッキ", "週末", "API-V2"]);
  createTask({ title: "【ベランダ改修】プランターを選ぶ", status: "todo" }, "human");
  createTask({ title: "モンステラの鉢", status: "todo", project: "private" }, "human");
  createTask({ title: "サボテンの棚", status: "todo", assigneeType: "ai", assigneeId: "claude-code:private" }, "human");
  createTask({ title: "コスモスの種", status: "archived" }, "human");
  createTask({ title: "ルーターのパスワードは hogehoge99", status: "todo" }, "human");
  const words = speechHints();
  assert.ok(words.includes("ベランダ改修") && words.includes("プランター"), words.join(" "));
  assert.equal(words[0], "秘書");
  assert.ok(words.includes("プライベートAI"));
  for (const no of ["モンステラ", "サボテン", "コスモス", "ルーター", "hogehoge99"]) assert.equal(words.includes(no), false, no);
});

test("先に渡す言葉: 口が断る字と長い物を外し、重なりを除いて、数を抑える", () => {
  assert.deepEqual(cleanHints(["あ", " 庭木 ", "庭木", "a<b", "一\n二", "長".repeat(31), "長".repeat(30)]), ["庭木", "長".repeat(30)]);
  assert.equal(cleanHints(Array.from({ length: 300 }, (_, i) => `語${i}番`)).length, HINT_MAX);
});

test("聞き取り: 音・モデル・日本語・言葉を送り、文を返す。返った長さで費用を数える", async (t) => {
  reset();
  setSpeechKey(KEY);
  const sent = mockOpenAi(t, [{ status: 200, body: { text: " 明日の10時。 ", usage: { type: "duration", seconds: 60 } } }]);
  assert.deepEqual(await hearSpeech(clip(), 5000), { text: "明日の10時。" });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, "https://api.openai.com/v1/audio/transcriptions");
  assert.equal(sent[0].auth, `Bearer ${KEY}`);
  const f = sent[0].form;
  assert.deepEqual([f.get("model"), f.get("languages[]"), f.get("language"), f.get("response_format")], ["gpt-transcribe", "ja", null, "json"]);
  const file = f.get("file") as File;
  assert.deepEqual([file.name, file.type, file.size], ["voice.mp4", "audio/mp4", 1000]);
  assert.ok(f.getAll("keywords[]").length > 0);
  assert.deepEqual(usage(), [{ seconds: 60, cost_usd: 0.0045, model: "gpt-transcribe" }]);
  reset();
});

test("聞き取り: 長さが返らなければ、録った長さと、大きさから見た長さの長い方で数える", async (t) => {
  reset();
  setSpeechKey(KEY);
  mockOpenAi(t, [{ status: 200, body: { text: "a", usage: { type: "tokens", input_tokens: 14 } } }]);
  await hearSpeech(clip(32_000), 30_000);
  await hearSpeech(clip(320_000), 1000);
  await hearSpeech(clip(64_000), NaN);
  assert.deepEqual(usage().map((u) => u.seconds), [30, 10, 2]);
  reset();
});

test("聞き取り: 言葉の数を断られたら、言葉なしで1回だけやり直す", async (t) => {
  reset();
  setSpeechKey(KEY);
  const sent = mockOpenAi(t, [{ status: 400, body: { error: { code: "invalid_value" } } }, { status: 200, body: { text: "はい" } }]);
  assert.deepEqual(await hearSpeech(clip(), 1000), { text: "はい" });
  assert.deepEqual(sent.map((s) => s.form.getAll("keywords[]").length > 0), [true, false]);
  assert.equal(usage().length, 1);
  sent.length = 0;
  const again = mockOpenAi(t, [{ status: 400, body: {} }]);
  await assert.rejects(hearSpeech(clip(), 1000), /聞き取れませんでした\(400\)/);
  assert.equal(again.length, 2);
  reset();
});

test("聞き取り: 断られた訳を、直し方の分かる言葉にする。費用は数えない", async (t) => {
  reset();
  setSpeechKey(KEY);
  const cases: [number, unknown, RegExp][] = [
    [401, {}, /鍵が使えません/],
    [403, {}, /許可がありません/],
    [429, { error: { code: "api_key_spend_limit_exceeded" } }, /月の上限に届いています/],
    [429, { error: { code: "credit_balance_exhausted" } }, /前払いの残り/],
    [429, { error: { type: "insufficient_quota" } }, /前払いの残り/],
    [429, { error: { code: "rate_limit_exceeded" } }, /混んでいます/],
    [503, {}, /混んでいます/],
    [413, {}, /長すぎました/],
  ];
  for (const [status, body, want] of cases) {
    mockOpenAi(t, [{ status, body }]);
    await assert.rejects(hearSpeech(clip(), 1000), (e: Error) => e instanceof SpeechStoppedError && want.test(e.message), String(status));
  }
  globalThis.fetch = (async () => Promise.reject(new Error("down"))) as unknown as typeof fetch;
  await assert.rejects(hearSpeech(clip(), 1000), /つながりませんでした/);
  assert.equal(usage().length, 0);
  reset();
});

test("聞き取り: 鍵が無い・上限・読めない形・空・大きすぎる音は、送る前に断る", async (t) => {
  reset();
  const sent = mockOpenAi(t, [{ status: 200, body: { text: "a" } }]);
  await assert.rejects(hearSpeech(clip(), 1000), /鍵がまだありません/);
  setSpeechKey(KEY);
  await assert.rejects(hearSpeech({ data: Buffer.alloc(10), mime: "video/mp4" }, 1000), /この形の音/);
  await assert.rejects(hearSpeech(clip(0), 1000), /届きませんでした/);
  await assert.rejects(hearSpeech(clip(AUDIO_MAX_BYTES + 1), 1000), /長すぎます/);
  recordSpeech({ at: new Date().toISOString(), kind: "hear", model: "m", seconds: 1, usd: 20 });
  await assert.rejects(hearSpeech(clip(), 1000), /今月の声の上限\(20ドル\)/);
  assert.equal(sent.length, 0);
  reset();
});

test("鍵の確かめ: 音の無い1秒を送る。違う鍵と許可の無い鍵は、入れない印を返す", async (t) => {
  const wav = silentWav();
  assert.deepEqual([wav.length, wav.toString("latin1", 0, 4), wav.readUInt32LE(40)], [32_044, "RIFF", 32_000]);
  const sent = mockOpenAi(t, [{ status: 200, body: { text: "" } }]);
  assert.deepEqual(await tryHearing(KEY), { ok: true, why: null, refused: false });
  assert.equal((sent[0].form.get("file") as File).name, "voice.wav");
  assert.equal(sent[0].form.getAll("keywords[]").length, 0);
  for (const [status, refused] of [[401, true], [403, true], [429, false], [500, false]] as const) {
    mockOpenAi(t, [{ status, body: {} }]);
    const r = await tryHearing(KEY);
    assert.deepEqual([r.ok, r.refused, !!r.why], [false, refused, true], String(status));
  }
});

test("声の口: 人間の画面だけ。鍵は確かめてから入れ、後で直る訳なら入れて伝える", async (t) => {
  reset();
  process.env.API_TOKEN = "speech-token";
  t.after(() => {
    delete process.env.API_TOKEN;
    delete process.env.APP_PASSWORD;
  });
  const ai = { authorization: "Bearer speech-token", "x-actor-id": "claude-code:app-dev" };
  process.env.APP_PASSWORD = "speech-password";
  const me = { cookie: `${SESSION_COOKIE}=${issueSession()}` };
  const keyReq = (h: Record<string, string>, body: unknown) => postKey(new NextRequest("http://x/api/speech/key", { method: "POST", headers: h, body: JSON.stringify(body) }));
  const hearReq = (h: Record<string, string>) => postHear(new NextRequest("http://x/api/speech?ms=2000", { method: "POST", headers: { "content-type": "audio/webm", ...h }, body: Buffer.alloc(100, 1) }));
  assert.deepEqual([(await keyReq({}, { key: KEY })).status, (await keyReq(ai, { key: KEY })).status], [401, 403]);
  assert.deepEqual([(await hearReq({})).status, (await hearReq(ai)).status], [401, 403]);
  assert.equal((await keyReq(me, {})).status, 400);
  mockOpenAi(t, [{ status: 401, body: {} }]);
  const bad = await keyReq(me, { key: KEY });
  assert.deepEqual([bad.status, speechApiKey()], [400, null]);
  assert.equal((await hearReq(me)).status, 503);
  mockOpenAi(t, [{ status: 429, body: { error: { code: "credit_balance_exhausted" } } }]);
  const later = await (await keyReq(me, { key: KEY })).json();
  assert.match(later.warning, /まだ使えません.*前払い/);
  assert.equal(speechApiKey(), KEY);
  assert.equal(JSON.stringify(later).includes(KEY), false);
  mockOpenAi(t, [{ status: 200, body: { text: "はい" } }]);
  assert.deepEqual(await (await hearReq(me)).json(), { text: "はい" });
  assert.equal(usage()[0].seconds, 2);
  const off = await (await keyReq(me, { key: null })).json();
  assert.equal(off.key.set, false);
  reset();
});

test("録る形: Safari は mp4、ほかは webm。どちらも無ければ任せる", () => {
  const ios = "Mozilla/5.0 (iPhone; CPU iPhone OS 27_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3 Mobile/15E148 Safari/604.1";
  const chrome = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
  assert.equal(audioType(() => true, ios), "audio/mp4");
  assert.equal(audioType(() => true, chrome), "audio/webm;codecs=opus");
  assert.equal(audioType((x) => x === "audio/mp4", chrome), "audio/mp4");
  assert.equal(audioType(() => false, ios), null);
  assert.equal(audioName("audio/webm;codecs=opus"), "voice.webm");
  assert.equal(audioName("text/plain"), null);
});

test("マイクを開けない訳を、直し方の分かる言葉にする", () => {
  const named = (name: string) => Object.assign(new Error("x"), { name });
  assert.match(micError(named("NotAllowedError")), /許されていません/);
  assert.match(micError(named("NotFoundError")), /見つかりません/);
  assert.match(micError(named("NotReadableError")), /ほかのアプリ/);
  assert.match(micError("?"), /もう一度/);
});

test("声の発言だけ、聞き間違いに気を付ける文を秘書に添える", async () => {
  const seen: string[] = [];
  setChatModelForTest(async (params) => {
    const last = (params.messages as { content: { text?: string }[] }[]).at(-1)!;
    seen.push(last.content.map((c) => c.text ?? "").join("\n"));
    const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    return { content: [{ type: "text", text: "はい", citations: null }], stop_reason: "end_turn", model: "claude-opus-5-6", usage } as ModelReply;
  });
  try {
    await runChatTurn("明日の10時", () => {}, new Date(), [], [], { voice: true });
    await runChatTurn("明日の10時", () => {});
  } finally {
    setChatModelForTest(null);
  }
  assert.deepEqual(seen.map((s) => s.includes(VOICE_LINE)), [true, false]);
});
