// 台帳のユニットテストの検出力を測る(変異テスト)。
// 台帳の判定をわざと1か所ずつ壊し、npm test が失敗するか(=壊れを検出できるか)を数える。
//   node scripts/mutation.mjs
// 6回目のテストは 18/30(60%)だった。見えてはいけない物・移行・規則の例外を足した7回目で 29/30。
// 判定を足したら、ここにも「壊し方」を1行足す。生き残った物は、テストが足りない場所を指す
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** [ファイル, 壊す前, 壊した後, 何を壊すか] */
const MUTANTS = [
  ["lib/aiView.ts", ".filter((t) => t.claimedBy === me && claimActive(t))", ".filter((t) => t.claimedBy === me)", "切れた占有を作業中に出す"],
  ["lib/aiView.ts", "return `ai:${task.assigneeId}` === me;", "return true;", "他のAIの名指しを出す"],
  ["lib/aiView.ts", "return !(task.scheduledDate && task.scheduledDate > todayStr());", "return true;", "先送り中を出す"],
  ["lib/aiView.ts", "return !!task.claimedBy && task.claimedBy !== me && claimActive(task);", "return false;", "他のセッションの占有を無視する"],
  ["lib/aiView.ts", "(a.priority ?? 9) - (b.priority ?? 9) || ", "", "委任の優先度順をやめる"],
  ["lib/aiView.ts", "    !task.assigneeId &&\n", "", "名指しを待ち行列に数える"],
  ["lib/aiView.ts", '    if (c.kind === "answer") return { answer: c.text, answeredAt: c.at };\n', "", "作業中の回答を添えない"],
  ["lib/tasks.ts", '!["reject", "answer", "withdraw"].includes(v.kind ?? "")', "true", "差し戻しを返信待ちに出す"],
  ["lib/tasks.ts", 'v.actor === "human" && v.kind === "answer"', 'v.actor === "human"', "普通のコメントを回答扱いする"],
  ["lib/tasks.ts", 'inArray(tasks.status, ["todo", "doing", "waiting_ext"])', 'inArray(tasks.status, ["todo", "doing"])', "他者待ちへの回答を届けない"],
  ["lib/tasks.ts", "return !touched && !claimed;", "return true;", "受け取り済みの回答を出し続ける"],
  ["lib/tasks.ts", '        eq(tasks.assigneeType, "ai"),\n        inArray(tasks.status, ["todo", "doing"])', '        inArray(tasks.status, ["todo", "doing"])', "人間が引き取った差し戻しを出す"],
  ["lib/tasks.ts", "if (c.actor === SYSTEM_ACTOR || isAutoNote(detail)) continue;", "if (c.actor === SYSTEM_ACTOR) continue;", "定型記録を会話に数える"],
  ["lib/tasks.ts", "      !deferred &&\n      ((row.claimedAt", "      ((row.claimedAt", "先送り中の作業を戻す"],
  ["lib/tasks.ts", "const since = row.scheduledDate", "const since = false && row.scheduledDate", "寿命を予定日から数えない"],
  ["lib/tasks.ts", "Math.max(maxSeq, issued) + 1", "maxSeq + 1", "番号を再利用する"],
  ["lib/tasks.ts", "row.assigneeId ?? releasedAssignee(row.id) ?? undefined", "row.assigneeId ?? undefined", "次回分が元の名指しを引き継がない"],
  ["lib/tasks.ts", 'if (asked?.prevWaitingFor) assign("waitingFor", asked.prevWaitingFor);', "", "他者待ちへ戻す時に待ち相手を戻さない"],
  ["lib/tasks.ts", 'if (status === "done" && actor.startsWith("ai:")) {', "if (false) {", "AIの完了起票を許す"],
  ["lib/tasks.ts", 'if (plan.autoClaimed) logActivity(row.id, actor, "claim", { auto: true });', "", "起票時の占有を履歴に残さない"],
  ["lib/tasks.ts", '    if (t.status === "todo") void dispatchAiTask(after, SYSTEM_ACTOR);\n', "", "戻した Todo を通知しない(テスト対象外の外部通知)"],
  ["lib/tasks.ts", "if (row.claimedBy) {\n      db.update(tasks)", "if (false) {\n      db.update(tasks)", "Todo のままの占有を外さない"],
  ["lib/db.ts", '      ["🔙 差し戻し:%", "reject"],\n', "", "移行で差し戻しの種類を付けない"],
  ["lib/db.ts", '      "📝 週次レビューで%",\n', "", "移行で週次の記録を定型扱いしない"],
  ["lib/db.ts", 'if (!done("comment_kind_v65")) {', "if (true) {", "移行を毎回やり直す"],
  ["lib/db.ts", "UPDATE tasks SET status = 'backlog' WHERE status = 'someday';", "", "旧ステータスを読み替えない"],
  ["lib/transitions.ts", "} else if (closed(existing.status) && !closed(to!)) {", '} else if (existing.status === "done") {', "Archive で完了記録を消す"],
  ["lib/transitions.ts", 'if (to === "doing" && who === "ai" &&', 'if (statusChanged && to === "doing" && who === "ai" &&', "作業中の宣言で占有しない"],
  ["lib/questions.ts", 'row.prevStatus === "waiting_ext"\n        ? updateTask', "false\n        ? updateTask", "回答後に他者待ちへ戻さない"],
  ["lib/questions.ts", "prevStatus: first?.prevStatus ?? null", "prevStatus: null", "2件目の質問が置き場を引き継がない"],
];

const tests = fs.readdirSync(path.join(ROOT, "tests")).filter((f) => f.endsWith(".test.ts")).map((f) => `tests/${f}`);
let killed = 0;
const survived = [];
for (const [file, before, after, what] of MUTANTS) {
  const p = path.join(ROOT, file);
  const src = fs.readFileSync(p, "utf8");
  if (src.split(before).length !== 2) {
    console.log(`NOMATCH ${file}: ${what}(壊し方の文字列が見つからない・複数ある。直してから測る)`);
    process.exitCode = 2;
    continue;
  }
  fs.writeFileSync(p, src.replace(before, after));
  let caught = false;
  try {
    execFileSync("npx", ["tsx", "--test", ...tests], { cwd: ROOT, stdio: "ignore" });
  } catch {
    caught = true;
  } finally {
    fs.writeFileSync(p, src);
  }
  if (caught) killed++;
  else survived.push(`${file}: ${what}`);
  console.log(`${caught ? "検出" : "素通り"} ${file}: ${what}`);
}
console.log(`\n検出 ${killed}/${MUTANTS.length}(${Math.round((killed / MUTANTS.length) * 100)}%)`);
if (survived.length) console.log(`素通り:\n  ${survived.join("\n  ")}`);
