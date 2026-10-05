// 台帳のユニットテストの検出力を測る(変異テスト)。
// 台帳の判定をわざと1か所ずつ壊し、npm test が失敗するか(=壊れを検出できるか)を数える。
//   node scripts/mutation.mjs
// 6回目のテストは 18/30(60%)だった。7回目に 29/30 にしたが、8回目に QA が考えた壊し方 36個のうち
// 32個が素通りした(テストのすぐ近くの壊し方しか測れていなかった)。QA の壊し方を取り込んで測り直す。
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
  ["lib/tasks.ts", 'inArray(tasks.status, ["todo", "doing", "waiting_ext", "backlog", "inbox"])', 'inArray(tasks.status, ["todo", "doing"])', "他者待ち・Backlog・Inbox へ戻った回答を届けない"],
  ["lib/tasks.ts", "return !touched && !claimed;", "return true;", "受け取り済みの回答を出し続ける"],
  ["lib/tasks.ts", '        eq(tasks.assigneeType, "ai"),\n        inArray(tasks.status, ["todo", "doing"])', '        inArray(tasks.status, ["todo", "doing"])', "人間が引き取った差し戻しを出す"],
  ["lib/tasks.ts", "if (c.actor === SYSTEM_ACTOR || isAutoNote(detail)) continue;", "if (c.actor === SYSTEM_ACTOR) continue;", "定型記録を会話に数える"],
  ["lib/tasks.ts", "      !deferred &&\n      ((row.claimedAt", "      ((row.claimedAt", "先送り中の作業を戻す"],
  ["lib/tasks.ts", "const since = row.scheduledDate", "const since = false && row.scheduledDate", "寿命を予定日から数えない"],
  ["lib/tasks.ts", "Math.max(maxSeq, issued) + 1", "maxSeq + 1", "番号を再利用する"],
  ["lib/tasks.ts", "row.assigneeId ?? releasedAssignee(row.id) ?? undefined", "row.assigneeId ?? undefined", "次回分が元の名指しを引き継がない"],
  ["lib/tasks.ts", 'if (asked?.prevWaitingFor) assign("waitingFor", asked.prevWaitingFor);', "", "他者待ちへ戻す時に待ち相手を戻さない"],
  ["lib/tasks.ts", 'if ((status === "done" || status === "archived") && actor.startsWith("ai:")) {', "if (false) {", "AIの完了・Archive の起票を許す"],
  ["lib/tasks.ts", 'if (plan.autoClaimed) logActivity(row.id, actor, "claim", { auto: true });', "", "起票時の占有を履歴に残さない"],
  ["lib/tasks.ts", '    if (t.status === "todo") void dispatchAiTask(after, SYSTEM_ACTOR);\n', "", "戻した Todo を通知しない(テスト対象外の外部通知)"],
  ["lib/tasks.ts", "if (row.claimedBy) {\n      db.update(tasks)", "if (false) {\n      db.update(tasks)", "Todo のままの占有を外さない"],
  ["lib/db.ts", '      ["🔙 差し戻し:%", "reject"],\n', "", "移行で差し戻しの種類を付けない"],
  ["lib/db.ts", '      "📝 週次レビューで%",\n', "", "移行で週次の記録を定型扱いしない"],
  ["lib/db.ts", 'if (!done("comment_kind_v65")) {', "if (true) {", "移行を毎回やり直す"],
  ["lib/db.ts", "UPDATE tasks SET status = 'backlog' WHERE status = 'someday';", "", "旧ステータスを読み替えない"],
  ["lib/transitions.ts", "} else if (closed(existing.status) && !closed(to!)) {", '} else if (existing.status === "done") {', "Archive で完了記録を消す"],
  ["lib/transitions.ts", 'if (to === "doing" && who === "ai" &&', 'if (statusChanged && to === "doing" && who === "ai" &&', "作業中の宣言で占有しない"],
  ["lib/questions.ts", 'row.prevStatus && ["waiting_ext", "backlog", "inbox"].includes(row.prevStatus)', "false", "回答後に質問前の置き場へ戻さない"],
  ["lib/questions.ts", "prevStatus: first?.prevStatus ?? null", "prevStatus: null", "2件目の質問が置き場を引き継がない"],
  // 8回目: QA が再現したバグの直し
  ["lib/tasks.ts", 'if (target === "done" && actor.startsWith("ai:")) {', "if (false) {", "AIが取り消しで報告なしの完了を作れる"],
  ["lib/tasks.ts", 'if (actor.startsWith("ai:") && patch.status === "archived" && existing.status !== "archived") {', "if (false) {", "AIが Archive にできる"],
  ["lib/tasks.ts", '        inArray(tasks.status, ["done", "archived"]),\n        like(tasks.completedBy, "ai:%"),', '        eq(tasks.status, "done"),\n        like(tasks.completedBy, "ai:%"),', "Archive した未検収を検収から外す"],
  ["lib/tasks.ts", "  if (!existing) return false;\n  assertNotHeldByOther(existing, actor);\n  db.delete", "  if (!existing) return false;\n  db.delete", "占有中でも削除できる"],
  ["lib/tasks.ts", "  if (!existing) return false;\n  assertNotHeldByOther(existing, actor);\n  logActivity", "  if (!existing) return false;\n  logActivity", "占有中でもコメントできる"],
  ["lib/tasks.ts", "for (let i = 0; i < steps; i++) x = shiftDate(x, row.recur!);", "for (let i = 0; i < steps; i++) x = shiftDate(x, \"day\");", "締切を単位でなく日で進める"],
  ["lib/questions.ts", '["waiting_ext", "backlog", "inbox"].includes(task.status)', 'task.status === "waiting_ext"', "Backlog・Inbox の置き場を覚えない"],
  ["lib/aiView.ts", '(a.task.assigneeType === "ai" || a.askedBy === me)', "true", "人間担当への回答を他のセッションにも出す"],
  ["lib/tasks.ts", '.filter((row) => row.assigneeType === "ai" || (askedBy.get(row.id) ?? "").startsWith("ai:"))', '.filter((row) => row.assigneeType === "ai")', "人間担当への回答をAIに届けない"],
  ["lib/tasks.ts", 'if (patch.status === "waiting" && existing.status !== "waiting" && !opts.allowWaiting) {', "if (false) {", "手で判断待ちにできる"],
  ["lib/tasks.ts", 'notInArray(tasks.status, ["done", "archived", "waiting"]),', 'notInArray(tasks.status, ["done", "archived"]),', "質問中のコメントを返信待ちに出す"],
  ["lib/aiView.ts", 'if (c.kind === "reject") return withRejection ? { rejection: c.text, rejectedAt: c.at } : {};', 'if (c.kind === "reject") return {};', "作業中に差し戻しを添えない"],
  ["lib/tasks.ts", 'eq(questions.prevStatus, "waiting_ext"), isNull(questions.answeredAt))', 'eq(questions.prevStatus, "waiting_ext"))', "前のサイクルの待ち相手を戻す"],
  ["lib/tasks.ts", "  const result = TASK_FIELDS.safeParse(raw ?? {});\n  if (!result.success) {", "  const result = TASK_FIELDS.safeParse(raw ?? {});\n  if (false) {", "入力の型を確かめない"],
  ["lib/tasks.ts", 'if (selfId && parentId === selfId) throw new ValidationError("自分自身を親にはできません");', "", "自分自身を親にできる"],
  ["lib/tasks.ts", "  if (start && end && end <= start) throw", "  if (false) throw", "終了が開始より前のタイムブロックを通す"],
  // 8回目: QA が見つけた素通り
  ["lib/tasks.ts", 'if (["done", "archived"].includes(existing.status)) {\n    throw new ValidationError("完了/アーカイブ済みのタスクはclaimできません");', 'if (false) {\n    throw new ValidationError("完了/アーカイブ済みのタスクはclaimできません");', "完了済みを claim できる"],
  ["lib/tasks.ts", "if (claimActive(existing) && existing.claimedBy !== actor) {\n    return { ok: false", "if (!!existing.claimedBy && existing.claimedBy !== actor) {\n    return { ok: false", "claim_task が切れた占有でも拒否する"],
  ["lib/tasks.ts", 'if (actor !== "human") {\n    throw new ValidationError("検収は人間のみ', 'if (false) {\n    throw new ValidationError("検収は人間のみ', "AIが検収できる"],
  ["lib/tasks.ts", 'if (existing.status !== "done" && existing.status !== "archived") {\n    throw new ValidationError("完了状態ではない', 'if (false) {\n    throw new ValidationError("完了状態ではない', "未完了を検収できる"],
  ["lib/tasks.ts", '        like(tasks.completedBy, "ai:%"),\n', "", "人間の完了も検収キューに出る"],
  ["lib/tasks.ts", 'if (actor.startsWith("ai:") && updated.recur && updated.acceptance && latestReviewResult(id) !== "reject") {', 'if (actor.startsWith("ai:") && updated.recur && latestReviewResult(id) !== "reject") {', "受け入れ条件なしの日課も自動承認する"],
  ["lib/tasks.ts", 'if (actor.startsWith("ai:") && updated.recur && updated.acceptance && latestReviewResult(id) !== "reject") {', 'if (updated.recur && updated.acceptance && latestReviewResult(id) !== "reject") {', "人間の日課の完了も自動承認する"],
  ["lib/tasks.ts", "  if (already) return;\n  const today = todayStr();", "  const today = todayStr();", "次回分の二重生成を防がない"],
  ["lib/tasks.ts", "if (!next || next.updatedBy !== SYSTEM_ACTOR || next.createdAt !== next.updatedAt) return;", "if (!next) return;", "触られた次回分も取り消しで消す"],
  ["lib/questions.ts", ".where(and(isNull(questions.answeredAt), notInArray(tasks.status, CLOSED_TASK_STATUSES)))", ".where(isNull(questions.answeredAt))", "完了済みの質問を未回答に出す"],
  ["lib/questions.ts", 'if (["done", "archived"].includes(task.status)) {\n    throw new ValidationError(\n      "完了/アーカイブ済みのタスクには質問できません', 'if (false) {\n    throw new ValidationError(\n      "完了/アーカイブ済みのタスクには質問できません', "完了済みに質問できる"],
  ["lib/questions.ts", 'if (actor !== "human") {\n    throw new ValidationError("質問への回答は人間のみ', 'if (false) {\n    throw new ValidationError("質問への回答は人間のみ', "AIが自分の質問に回答できる"],
  ["lib/tasks.ts", "if (t.completedAt && t.completedAt < h48 && !seen.has(t.id)) {", "if (t.completedAt && t.completedAt < h24 && !seen.has(t.id)) {", "検収待ちの停滞を24時間にする"],
  ["lib/tasks.ts", '      row.assigneeType === "ai" &&\n      row.status === "backlog" &&\n      !(row.scheduledDate && row.scheduledDate > today)\n    ) {\n      push("ai_backlog", row);', '      false\n    ) {\n      push("ai_backlog", row);', "AI担当のBacklogを停滞に出さない"],
  ["lib/aiView.ts", 'const humanStaleCount = allStale.filter((s) => STALE_BUNDLE[s.kind] !== "ai").length;', "const humanStaleCount = 0;", "人間側の停滞件数を0にする"],
  ["lib/aiView.ts", '.filter((s) => STALE_BUNDLE[s.kind] === "ai" && forMe(s.task, me) && take(s.task))', ".filter((s) => forMe(s.task, me) && take(s.task))", "人間側の停滞をAIの欄に出す"],
  ["lib/tasks.ts", '    if (patch.assigneeType === "human" && patch.assigneeId === undefined) {\n      // 人間担当に戻ったら担当AI指定も外す\n      assign("assigneeId", null);\n    }\n', "", "人間担当へ戻しても名指しを残す"],
  ["lib/tasks.ts", "  if (\n    patch.assigneeType === \"ai\" &&\n    existing.assigneeType !== \"ai\" &&", "  if (\n    false &&", "AI起票の人間カードをAIへ戻す時に起票者を既定にしない"],
  ["lib/tasks.ts", "sql`${tasks.scheduledDate} <= ${today}`))\n    .all();\n  const now = nowIso();", "sql`${tasks.scheduledDate} < ${today}`))\n    .all();\n  const now = nowIso();", "浮上を1日遅らせる"],
  ["lib/tasks.ts", 'if (item.kind === "claim_expired" && aiOwned) {', 'if (item.kind === "claim_expired") {', "人間担当の占有切れも Todo・共有プールへ動かす"],
  ["lib/tasks.ts", "existing.claimedBy !== actor && claimActive(existing)) {\n    throw new ValidationError(", "existing.claimedBy !== actor) {\n    throw new ValidationError(", "切れた占有でも書き込みを拒否する"],
  ["lib/aiView.ts", '    task.status === "todo" &&\n    !task.assigneeId &&', '    ["todo", "doing"].includes(task.status) &&\n    !task.assigneeId &&', "占有の無い作業中も待ち行列に数える"],
  ["lib/tasks.ts", 'notInArray(tasks.status, ["done", "archived", "waiting"]),\n        // 人間担当', 'notInArray(tasks.status, ["waiting"]),\n        // 人間担当', "完了済みへのコメントも返信待ちに出す"],
  ["lib/tasks.ts", "      (input.assigneeType === \"ai\" && actor.startsWith(\"ai:\") && actor !== \"ai:unknown\"\n        ? actor.slice(3)\n        : null),", "      null,", "AI起票の委任を起票者の名指しにしない"],
  ["lib/tasks.ts", "  if (patch.recur !== undefined && !patch.recur && existing.recur) {", "  if (false) {", "繰り返しを止めても次回分を止めない"],
  ["lib/tasks.ts", "    while (d.getDay() === 0 || d.getDay() === 6);", "    while (false);", "weekday が週末を飛ばさない"],
  ["lib/tasks.ts", "for (let i = 0; i < 1000 && next <= today; i++) next = shiftDate(next, recur);", "for (let i = 0; i < 1000 && next < today; i++) next = shiftDate(next, recur);", "次回分が今日になる"],
  ["lib/tasks.ts", '    new Date(`${value}T00:00:00`).toLocaleDateString("sv-SE") === value;', "    true;", "実在しない日付を通す"],
  ["lib/tasks.ts", '  if (patch.status !== undefined) assertStatus(patch.status);\n', "", "更新で不正な状態を通す"],
  ["lib/tasks.ts", 'if (existing.recur) {\n    const next = db\n      .select()\n      .from(tasks)\n      .where(and(eq(tasks.recurFrom, id), notInArray(tasks.status, ["done", "archived"])))', 'if (existing.recur) {\n    const next = db\n      .select()\n      .from(tasks)\n      .where(and(eq(tasks.recurFrom, id), inArray(tasks.status, ["backlog"])))', "Todo・作業中・待ちの次回分へ差し戻しを引き継がない"],
  ["lib/tasks.ts", "  if (target === \"waiting\" && countOpenQuestions(id) === 0) target = \"todo\";\n", "", "質問ゼロの判断待ちへ戻す"],
  ["lib/tasks.ts", "if (existing.claimedBy === actor) {\n    db.update(tasks).set({ claimedAt: nowIso() })", "if (!!existing.claimedBy) {\n    db.update(tasks).set({ claimedAt: nowIso() })", "他人のコメントでも占有が延びる"],
  ["lib/tasks.ts", '    .filter((row) => {\n      const at = map.get(row.id)!.at;\n      const touched = row.updatedBy.startsWith("ai:") && row.updatedAt > at;', '    .filter((row) => {\n      const at = map.get(row.id)!.at;\n      const touched = row.updatedAt > at;', "人間の更新でも回答を受け取り済みにする"],
  ["lib/aiView.ts", '    (t) => (t.status === "todo" || !claimActive(t)) && actionable(t)', "    (t) => t.status === \"todo\" && actionable(t)", "占有の無い作業中を委任一覧に出さない"],
  ["lib/transitions.ts", '  if (next.assigneeType === "human" && existing.assigneeType !== "human") {', '  if (next.assigneeType === "human") {', "人間担当のままの更新でも占有を外す"],
  ["lib/tasks.ts", "  const seq = Math.max(maxSeq, issued) + 1;\n  db.run(sql`INSERT OR REPLACE INTO meta (key, value) VALUES ('task_seq', ${String(seq)})`);", "  const seq = Math.max(maxSeq, issued) + 1;", "払い出した番号を meta に記録しない"],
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
