/**
 * #1825: Claude Code の返事を読み上げる scripts/voice/speak.mjs と、その設定。
 * 本物の声は出さず、読む文と、動かすプログラムを確かめる
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { SPEAK_MAX, speaker, spoken } from "../scripts/voice/speak.mjs";

const ROOT = path.join(import.meta.dirname, "..");
const SCRIPT = path.join(ROOT, "scripts/voice/speak.mjs");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "speak-"));
after(() => fs.rmSync(dir, { recursive: true }));

/** 声の代わりに、受けた文をファイルに書くプログラム */
function mouth(name: string, wait = 0) {
  const file = path.join(dir, `${name}.txt`);
  const cmd = path.join(dir, name);
  fs.writeFileSync(cmd, `#!/bin/sh\ncat > "${file}"\n${wait ? `exec sleep ${wait}\n` : ""}`, { mode: 0o755 });
  return { cmd, read: () => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null) };
}
function run(cmd: string, input: string, args: string[] = []) {
  const p = spawn(process.execPath, [SCRIPT, ...args], { env: { NODE_ENV: "test", PATH: process.env.PATH, TMPDIR: dir, SPEAK_COMMAND: cmd } });
  let out = "";
  p.stdout.on("data", (d) => (out += d));
  p.stderr.on("data", (d) => (out += d));
  p.stdin.end(input);
  return new Promise<{ code: number | null; out: string }>((r) => p.on("close", (code) => r({ code, out })));
}

test("画面用の書き方を、耳で聞く文に直す", () => {
  assert.equal(
    spoken("## 今日の話\n\n- **牛乳**を買う\n- [ ] #12 の[見積もり](https://example.com/a)を見る\n1. 店へ行く\n\n| 列 | 列 |\n|---|---|\n| あ | い |\n\n---\n```js\nconst a = 1;\n```\n続きは https://example.com/x を見て。`npm` も使う"),
    ["今日の話。", "牛乳を買う。", "12番 の見積もりを見る。", "1. 店へ行く。", "続きは リンク を見て。npm も使う。"].join("\n")
  );
  assert.equal(spoken("  \n```\n閉じていない"), "");
});

test("長い返事は、文の切れ目で止めて、続きは画面だと言う", () => {
  assert.equal(spoken("あ".repeat(SPEAK_MAX - 1)), `${"あ".repeat(SPEAK_MAX - 1)}。`);
  const long = spoken(`${"い".repeat(300)}。${"う".repeat(300)}`);
  assert.equal(long, `${"い".repeat(300)}。\n続きは、画面で読めます。`);
  assert.equal([...spoken("😀".repeat(500))].length, SPEAK_MAX + 1 + 1 + "続きは、画面で読めます。".length);
});

test("パソコンの種類ごとの読み方。文は、命令の文に混ぜない", () => {
  const win = speaker("win32", "'; Remove-Item \"x\"", "")!;
  assert.equal(win.command, "powershell.exe");
  assert.ok(!win.args.join(" ").includes("Remove-Item"));
  assert.deepEqual(win.env, { SPEAK_TEXT: "'; Remove-Item \"x\"" });
  assert.match(win.args.at(-1)!, /ja-JP.*\$env:SPEAK_TEXT/);
  assert.deepEqual(speaker("darwin", "-v こんにちは", ""), { command: "say", args: ["-f", "-"], input: "-v こんにちは", env: {} });
  assert.equal(speaker("linux", "a", ""), null);
});

test("最後の返事を読み上げる。返事が無ければ、何もしない", async () => {
  const m = mouth("say1");
  const r = await run(m.cmd, JSON.stringify({ hook_event_name: "Stop", last_assistant_message: "**3件**あります" }));
  assert.deepEqual(r, { code: 0, out: "" }, "出した物は会話に混ざるので、何も出さない");
  assert.equal(m.read(), "3件あります。");
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith(".pid")), [], "読み終えた番号を残さない");
  const n = mouth("say2");
  await run(n.cmd, JSON.stringify({ hook_event_name: "Stop" }));
  assert.equal(n.read(), null);
});

test("次の言葉を送ると、読み上げが止まる。次の返事でも、前の読み上げは止まる", async () => {
  const long = mouth("say3", 60);
  const started = Date.now();
  const wait = async (text: string) => {
    for (let i = 0; i < 100 && long.read() !== text; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(long.read(), text);
  };
  const first = run(long.cmd, JSON.stringify({ last_assistant_message: "1つ目" }));
  await wait("1つ目。");
  const second = run(long.cmd, JSON.stringify({ last_assistant_message: "2つ目" }));
  await first;
  await wait("2つ目。");
  assert.deepEqual(await run(long.cmd, "{}", ["stop"]), { code: 0, out: "" });
  await second;
  assert.ok(Date.now() - started < 30_000);
  assert.equal((await run(long.cmd, "{}", ["stop"])).code, 0, "読んでいない時に止めても、困らない");
});

test("声の試し: 読めない時は、訳を出して失敗にする", async () => {
  const m = mouth("say4");
  assert.deepEqual([(await run(m.cmd, "", ["test"])).code, m.read()?.includes("聞こえますか")], [0, true]);
  const bad = await run(path.join(dir, "ない"), "", ["test"]);
  assert.equal(bad.code, 1);
  assert.match(bad.out, /読み上げを始められませんでした/);
});

test("設定: 動かすプログラムと置き場所が合い、声で使う4つの道具だけを、押さずに使える", () => {
  const read = (f: string) => JSON.parse(fs.readFileSync(path.join(ROOT, f), "utf8"));
  const settings = read("scripts/voice/settings.json") as { permissions: { allow: string[] }; hooks: Record<string, { hooks: { args: string[] }[] }[]> };
  assert.deepEqual(settings.permissions.allow, ["live_start", "live_task", "live_do", "live_yes", "live_end"].map((n) => `mcp__my-todo__${n}`));
  for (const event of ["Stop", "UserPromptSubmit"]) assert.equal(settings.hooks[event][0].hooks[0].args[0].replace("${CLAUDE_PROJECT_DIR}", ROOT), SCRIPT);
  const { mcpServers } = read("scripts/voice/mcp.json") as { mcpServers: Record<string, { args: string[]; env: Record<string, string> }> };
  assert.ok(fs.existsSync(path.join(ROOT, mcpServers["my-todo"].args[0])));
  assert.doesNotMatch(mcpServers["my-todo"].env.TODO_ACTOR, /^claude-code:/, "作業のセッションの名前だと、声で決める道具を使えない");
  const line = (read("package.json") as { scripts: Record<string, string> }).scripts.voice;
  for (const f of ["scripts/voice/settings.json", "scripts/voice/mcp.json"]) assert.ok(line.includes(f), f);
});
