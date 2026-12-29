// Claude Code の返事を、パソコンに入っている声で読み上げる(#1825)。`npm run voice` で始めた会話だけで動く(settings.json のフック)。
// 読み上げは、パソコンの中だけで済む。文も音も、外へは送らない。
//
//   node scripts/voice/speak.mjs        標準入力の JSON(Stop フック)から、最後の返事を読み上げる
//   node scripts/voice/speak.mjs stop   読み上げを止める(次の言葉を送った時)
//   node scripts/voice/speak.mjs test   声が出るかを試す
//
// Windows は System.Speech、Mac は say を使う。ほかの物を使う時は、環境変数 SPEAK_COMMAND に、標準入力の文を読むプログラムを書く

import { spawn } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text as readAll } from "node:stream/consumers";
import { pathToFileURL } from "node:url";

/** これより長い返事は、切りのよい所で止める(長く聞かせると、手がふさがっている時に困る) */
export const SPEAK_MAX = 400;
const MORE = "続きは、画面で読めます。";

/** 画面用の書き方(見出し・箇条書き・表・リンク)を、耳で聞く文に直す */
export function spoken(markdown) {
  const body = markdown
    .replace(/```[\s\S]*?(```|$)/g, "\n")
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
    .replace(/https?:\/\/[\x21-\x7e]+/g, "リンク")
    .replace(/#(\d+)/g, "$1番")
    .split("\n")
    .filter((l) => !/^\s*(\||([-*_]\s*){3,}$)/.test(l))
    .map((l) => l.replace(/^[\s>]*(#{1,6}\s+|[-*+]\s+(\[[ x]\]\s+)?)?/, "").replace(/\*\*|~~|`|\*/g, "").trim())
    .filter(Boolean)
    .map((l) => (/[。、.!?!?…:]$/.test(l) ? l : `${l}。`))
    .join("\n");
  const chars = [...body];
  if (chars.length <= SPEAK_MAX) return body;
  const head = chars.slice(0, SPEAK_MAX).join("");
  const end = Math.max(head.lastIndexOf("。"), head.lastIndexOf("\n"));
  return `${end > 0 ? head.slice(0, end + 1).trimEnd() : `${head}。`}\n${MORE}`;
}

// 文は環境変数で渡す。命令の文に混ぜると、引用符や記号で壊れる
const WINDOWS = [
  "Add-Type -AssemblyName System.Speech",
  "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
  "$v = $s.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -eq 'ja-JP' } | Select-Object -First 1",
  "if ($v) { $s.SelectVoice($v.VoiceInfo.Name) } else { [Console]::Error.WriteLine('Japanese voice is not installed') }",
  "$s.Speak($env:SPEAK_TEXT)",
].join("; ");

/** 読み上げるプログラム。知らない種類のパソコンなら null */
export function speaker(platform, text, own = process.env.SPEAK_COMMAND) {
  if (own) return { command: own, args: [], input: text, env: {} };
  if (platform === "win32") return { command: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-Command", WINDOWS], input: "", env: { SPEAK_TEXT: text } };
  if (platform === "darwin") return { command: "say", args: ["-f", "-"], input: text, env: {} };
  return null;
}

/** 今読んでいるプログラムの番号を置く所。my-todo の置き場所ごとに分ける */
const PID = join(tmpdir(), `my-todo-speak-${Buffer.from(import.meta.dirname).toString("base64url").slice(-24)}.pid`);

const reading = () => {
  try {
    return Number(readFileSync(PID, "utf8"));
  } catch {
    return 0;
  }
};

function hush() {
  const pid = reading();
  if (!pid) return;
  rmSync(PID, { force: true });
  try {
    process.kill(pid);
  } catch {
    // もう読み終えている
  }
}

/** 読み終えるまで待つ。戻り値は、読めたか */
function speak(text) {
  hush();
  const s = speaker(process.platform, text);
  if (!s) {
    console.error("このパソコンの読み上げ方が分かりません。環境変数 SPEAK_COMMAND に、標準入力の文を読むプログラムを書いてください");
    return Promise.resolve(false);
  }
  return new Promise((done) => {
    const p = spawn(s.command, s.args, { env: { ...process.env, ...s.env }, stdio: ["pipe", "ignore", "inherit"], windowsHide: true });
    p.on("error", (e) => (console.error(`読み上げを始められませんでした: ${e.message}`), done(false)));
    p.on("exit", (code) => {
      // 読み終えた番号を残すと、後で同じ番号になった別のプログラムを止めてしまう
      if (reading() === p.pid) rmSync(PID, { force: true });
      done(code === 0);
    });
    p.stdin.on("error", () => {});
    p.stdin.end(s.input);
    if (p.pid) writeFileSync(PID, String(p.pid));
  });
}

async function main(mode) {
  if (mode === "stop") return hush();
  if (mode === "test") {
    console.log("声が聞こえたら成功です");
    if (!(await speak("聞こえますか。これは、my-todo の声の試しです。"))) process.exitCode = 1;
    return;
  }
  const { last_assistant_message: last } = JSON.parse(await readAll(process.stdin));
  const text = spoken(String(last ?? ""));
  if (text) await speak(text);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv[2]).catch((e) => {
    console.error(`読み上げを始められませんでした: ${e instanceof Error ? e.message : e}`);
    process.exitCode = 1;
  });
}
