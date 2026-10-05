// 台帳のユニットテストの検出力を測る(変異テスト)。
// 台帳の判定をわざと1か所ずつ壊し、npm test が失敗するか(=壊れを検出できるか)を数える。
//   node scripts/mutation.mjs
// 6回目のテストは 18/30(60%)だった。7回目に 29/30 にしたが、8回目に QA が考えた壊し方 36個のうち
// 32個が素通りした(テストのすぐ近くの壊し方しか測れていなかった)。QA の壊し方を取り込んで測り直す。
// 9回目は QA の新しい壊し方 57個のうち 36個が素通りした。取り込んでテストを足し、158/159 にした
// (残る1個は外部への通知で、ユニットテストの外)。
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
  ["lib/aiView.ts", "        (a.priority ?? 9) - (b.priority ?? 9) ||\n", "", "委任の優先度順をやめる"],
  ["lib/aiView.ts", "    !task.assigneeId &&\n", "", "名指しを待ち行列に数える"],
  ["lib/aiView.ts", '    if (c.kind === "answer") return { answer: c.text, answeredAt: c.at };\n', "", "作業中の回答を添えない"],
  ["lib/tasks.ts", '!["reject", "answer", "withdraw"].includes(v.kind ?? "")', "true", "差し戻しを返信待ちに出す"],
  ["lib/tasks.ts", '      if (detail.kind !== "answer") continue;\n', "", "普通のコメントを回答扱いする"],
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
  ["lib/transitions.ts", '    to === "doing" &&\n    who === "ai" &&', '    statusChanged && to === "doing" &&\n    who === "ai" &&', "作業中の宣言で占有しない"],
  ["lib/questions.ts", 'row.prevStatus && ["waiting_ext", "backlog", "inbox"].includes(row.prevStatus)', "false", "回答後に質問前の置き場へ戻さない"],
  ["lib/questions.ts", "prevStatus: first?.prevStatus ?? null", "prevStatus: null", "2件目の質問が置き場を引き継がない"],
  // 8回目: QA が再現したバグの直し
  ["lib/tasks.ts", 'if (target === "done" && actor.startsWith("ai:")) {', "if (false) {", "AIが取り消しで報告なしの完了を作れる"],
  ["lib/tasks.ts", 'if (actor.startsWith("ai:") && patch.status === "archived" && existing.status !== "archived") {', "if (false) {", "AIが Archive にできる"],
  ["lib/tasks.ts", '        inArray(tasks.status, ["done", "archived"]),\n        like(tasks.completedBy, "ai:%"),', '        eq(tasks.status, "done"),\n        like(tasks.completedBy, "ai:%"),', "Archive した未検収を検収から外す"],
  ["lib/tasks.ts", "  assertNotHeldByOther(existing, actor);\n  // AIが消せるのは", "  // AIが消せるのは", "占有中でも削除できる"],
  ["lib/tasks.ts", "  if (!existing) return false;\n  assertNotHeldByOther(existing, actor);\n  logActivity", "  if (!existing) return false;\n  logActivity", "占有中でもコメントできる"],
  ["lib/tasks.ts", "for (let i = 0; i < steps; i++) x = step(x, anchor);", "for (let i = 0; i < steps; i++) x = shiftDate(x, \"day\");", "締切を単位でなく日で進める"],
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
  // 9回目: QA が考えた壊し方。次の物は今のコードでは結果が変わらない(等価な壊し方)ので除いた。
  // - title: null の削除: 入力の型の検証が先に null のタイトルを断る
  // - 取り消しの allowWaiting・from の選び方: 取り消せるのは完了・Archive だけになり、判断待ちを経由しない
  // - 質問1件での完了: 判断待ちのAIは「着手・完了は Todo・作業中から」の判定で先に止まる
  // - 差し戻しより前のコメント: 差し戻しのコメント自体が常に最新になる
  // REST・MCP の層(app/api)はユニットテストの外なので除いた(e2e の r4api・r5api で確かめる)
  // --- 8回目に足した入力の検証(parseTaskFields・assertParent)
  ["lib/tasks.ts", '    else if (STRING_FIELDS.has(key)) data[key] = "";\n', "", "文字列の欄の null を空文字にそろえない"],
  ["lib/tasks.ts", "for (let i = 0; cursor && i < 50; i++) {", "for (let i = 0; cursor && i < 1; i++) {", "親の連なりを1段しか辿らない(孫を親にできる)"],
  ["lib/tasks.ts", "      if (i === 0) throw new ValidationError(`parent not found: ${parentId}`);", "      if (i === 0) return;", "実在しない親を通す"],
  ["lib/tasks.ts", "  if (patch.parentId) assertParent(patch.parentId, id);\n", "", "更新では親の循環を確かめない"],
  ["lib/tasks.ts", "  priority: opt(z.number().int().min(0).max(3)),", "  priority: opt(z.number().min(0).max(3)),", "優先度に小数を通す"],
  ["lib/tasks.ts", "  tags: opt(z.array(z.string().max(100)).max(50)),", "  tags: opt(z.array(z.unknown()).max(50)),", "タグに文字列以外を通す"],
  ["lib/tasks.ts", "  estimateMin: opt(z.number().int().min(0).max(10_000)),", "  estimateMin: opt(z.number().int().max(10_000)),", "見積りに負の数を通す(更新の経路)"],
  // --- 履歴の1分まとめ(logUpdate)
  ["lib/tasks.ts", "Date.now() - Date.parse(last.createdAt) < UPDATE_COALESCE_MS", "true", "何分経っても同じ人の更新を1件にまとめる"],
  ["lib/tasks.ts", ".set({ detail: JSON.stringify({ ...prev, ...diff }), createdAt: nowIso() })", ".set({ detail: JSON.stringify({ ...diff }), createdAt: nowIso() })", "まとめる時に前の欄の変更を捨てる"],
  ["lib/tasks.ts", ".set({ detail: JSON.stringify({ ...prev, ...diff }), createdAt: nowIso() })", ".set({ detail: JSON.stringify({ ...prev, ...diff }) })", "まとめた記録の時刻を進めない"],
  ["lib/tasks.ts", "  if (Object.keys(nonStatusDiff).length > 0 && !noiseOnly) {\n    logUpdate(id, actor, nonStatusDiff);", "  if (Object.keys(nonStatusDiff).length > 0) {\n    logUpdate(id, actor, nonStatusDiff);", "並び替え・ドラッグだけの更新も履歴に残す"],
  // --- 取り消し(revertStatus)
  ["lib/tasks.ts", '    previous && (TASK_STATUSES as readonly string[]).includes(previous) ? previous : "todo";', '    "todo";', "取り消しが常に Todo へ戻る"],
  // --- 検収(archived・undo・自動承認)
  ["lib/tasks.ts", '    if (!existing.reviewedAt || existing.reviewedBy !== "human" || latestReviewResult(id) !== "approve") {', '    if (!existing.reviewedAt || existing.reviewedBy !== "human") {', "差し戻しを引き継いだ記録でも承認の取り消しができる"],
  ["lib/tasks.ts", "  if (existing.reviewedAt && !(existing.reviewedBy === AUTO_REVIEWER && action === \"reject\")) {", "  if (existing.reviewedAt && action !== \"reject\") {", "人間が承認済みでも差し戻せる"],
  ["lib/tasks.ts", "      .set({ reviewedAt: nowIso(), reviewedBy: actor })\n      .where(eq(tasks.id, id))\n      .run();\n    logActivity(id, actor, \"review\", { result: \"approve\" });", "      .set({ reviewedAt: nowIso(), reviewedBy: AUTO_REVIEWER })\n      .where(eq(tasks.id, id))\n      .run();\n    logActivity(id, actor, \"review\", { result: \"approve\" });", "人間の承認を自動承認として記録する"],
  ["lib/tasks.ts", '      if (next.status === "backlog" || next.status === "inbox") {\n        updateTask(next.id, { status: "todo", scheduledDate: todayStr() }, actor);', '      if (true) {\n        updateTask(next.id, { status: "todo", scheduledDate: todayStr() }, actor);', "判断待ち・他者待ちの次回分も差し戻しで Todo に動かす(質問が取り下がる)"],
  ["lib/tasks.ts", '        updateTask(next.id, { status: "todo", scheduledDate: todayStr() }, actor);', '        updateTask(next.id, { status: "todo" }, actor);', "差し戻しで浮上させた次回分の予定日を今日にしない(先送り中のまま見えない)"],
  ["lib/tasks.ts", '    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))\n    .limit(1)\n    .get();\n  if (!log) return null;', '    .orderBy(asc(activityLog.createdAt), asc(activityLog.id))\n    .limit(1)\n    .get();\n  if (!log) return null;', "直近の検収結果でなく最初の結果を見る"],
  ["lib/tasks.ts", "    if (latest.has(log.taskId)) continue;\n    try {\n      const detail = JSON.parse(log.detail ?? \"{}\");\n      latest.set(log.taskId, {", "    try {\n      const detail = JSON.parse(log.detail ?? \"{}\");\n      latest.set(log.taskId, {", "差し戻し一覧が最新でなく最古の検収結果を使う"],
  // --- 占有(addComment・deleteTask・claim)
  ["lib/tasks.ts", '  assertText(text, "comment text", 20_000);\n', "", "空のコメントを通す"],
  ["lib/tasks.ts", "  assertNotHeldByOther(existing, actor);\n  // 判断待ちは「未回答の質問がある」状態。", "  // 判断待ちは「未回答の質問がある」状態。", "更新で占有を確かめない"],
  ["lib/tasks.ts", "  if (claimActive(existing) && existing.claimedBy !== actor) {\n    return { ok: false, heldBy: existing.claimedBy!, task: toApi(existing) };\n  }\n", "", "claim_task が他人の占有を上書きする"],
  // --- 質問(prevStatus・askedBy・回答)
  ["lib/questions.ts", 'prevWaitingFor: task.status === "waiting_ext" ? task.waitingFor : null', "prevWaitingFor: null", "他者待ちの待ち相手を覚えない"],
  ["lib/questions.ts", '  if (row.answeredAt) throw new ValidationError("この質問は別の場所で回答済みです");\n', "", "回答済みの質問に二度回答できる"],
  ["lib/questions.ts", '  if (current && !remaining && current.status === "waiting") {', '  if (current && current.status === "waiting") {', "質問が残っていても1件の回答で判断待ちを抜ける"],
  ["lib/questions.ts", "        ? updateTask(row.taskId, { status: row.prevStatus, waitingFor: row.prevWaitingFor ?? \"\" }, actor)", "        ? updateTask(row.taskId, { status: row.prevStatus, waitingFor: \"\" }, actor)", "回答後に他者待ちへ戻しても待ち相手を戻さない"],
  ["lib/tasks.ts", "    .orderBy(asc(questions.answeredAt), asc(questions.id))\n    .all()) {\n    askedBy.set(q.taskId, q.askedBy);", "    .orderBy(desc(questions.answeredAt), desc(questions.id))\n    .all()) {\n    askedBy.set(q.taskId, q.askedBy);", "回答を届ける相手を最初の質問者にする"],
  ["lib/tasks.ts", "      const claimed = !!row.claimedAt && row.claimedAt > at;\n      return !touched && !claimed;", "      return !touched;", "claim しただけでは回答を受け取り済みにしない"],
  // --- 状態遷移(transitions)
  ["lib/transitions.ts", '  if (finalStatus !== "waiting" && finalWaitingFor?.startsWith("質問:")) {', "  if (false) {", "判断待ちを抜けても「質問: …」を残す"],
  ["lib/transitions.ts", "  const completing = statusChanged && to === \"done\" && !(existing.status === \"archived\" && !!existing.completedAt);", "  const completing = statusChanged && to === \"done\";", "Archive → 完了 で完了者と検収を上書きする"],
  ["lib/transitions.ts", "    if (to !== \"doing\") {\n      // 占有は「AIが今触っている」の表明。", "    if (to !== \"doing\" && to !== \"waiting\") {\n      // 占有は「AIが今触っている」の表明。", "質問しても占有を外さない"],
  ["lib/transitions.ts", "      changes.reviewedAt = null;\n      changes.reviewedBy = null;\n    }\n    if (to !== \"doing\") {", "    }\n    if (to !== \"doing\") {", "完了から戻しても検収の記録を消さない"],
  ["lib/transitions.ts", "  if (!(\"claimedBy\" in changes) && existing.claimedBy !== null && existing.claimedBy === actor) {\n    changes.claimedAt = now;\n  }", "", "占有者自身の更新で占有を延ばさない"],
  // --- 毎月の繰り返し(addMonths・steps)
  ["lib/tasks.ts", "  const isMonthEnd = day === lastDay(y, m);", "  const isMonthEnd = false;", "月末日を毎月末日として扱わない(2/28 → 3/28)"],
  ["lib/tasks.ts", "  const nd = isMonthEnd ? lastDay(ny, nm) : Math.min(day, lastDay(ny, nm));", "  const nd = isMonthEnd ? lastDay(ny, nm) : day;", "日が無い月で丸めない(1/30 → 2/30)"],
  ["lib/tasks.ts", "for (let d = base; d < next && steps < 1000; steps++)", "for (let d = base; d <= next && steps < 1000; steps++)", "締切を予定日より1単位多く進める"],
  ["lib/tasks.ts", "  const base = row.scheduledDate ?? row.dueDate ?? today;", "  const base = row.scheduledDate ?? today;", "予定日の無い繰り返しの基準を締切でなく今日にする"],
  // --- 自動の戻し・停滞
  ["lib/tasks.ts", '    if (item.kind !== "claim_expired" && !(item.kind === "ai_unstarted" && item.task.assigneeId)) continue;', '    if (item.kind !== "claim_expired" && item.kind !== "ai_unstarted") continue;', "共有プールの締切間近の未着手も「戻し」の対象にする"],
  ["lib/tasks.ts", "    } else if (row.status === \"inbox\" && row.createdAt < d7) {", "    } else if (row.status === \"inbox\" && row.createdAt < h24) {", "Inbox の停滞を1日にする"],
  ["lib/tasks.ts", "      row.assigneeType !== \"ai\" &&\n      !row.scheduledDate &&\n      !row.dueDate &&\n      touched(row) < d14", "      !row.scheduledDate &&\n      !row.dueDate &&\n      touched(row) < d14", "AI担当の日付なし Todo も人間の放置に数える"],
  // --- 見え方(aiView)
  ["lib/aiView.ts", "    .filter((n) => actionable(n.task) && take(n.task))", "    .filter((n) => take(n.task))", "他のセッションの占有中・先送り中でも返信待ちに出す"],
  ["lib/aiView.ts", "        a.createdAt.localeCompare(b.createdAt)\n    )", "        b.createdAt.localeCompare(a.createdAt)\n    )", "同じ優先度の委任を新しい順にする(古い委任が後回し)"],
  ["lib/aiView.ts", "    notDeferred(task) &&\n    !claimActive(task)", "    !claimActive(task)", "先送り中の委任を待ち行列に数える"],
  ["lib/aiView.ts", "    .filter((r) => actionable(r.task) && take(r.task))", "    .filter((r) => take(r.task))", "他のセッションの占有中でも差し戻しに出す"],
  // --- 起票・更新の担当
  ["lib/tasks.ts", '      input.assigneeId?.trim().replace(/^ai:/, "") ||', '      input.assigneeId?.trim() ||', "起票の名指しの ai: 接頭辞を外さない(名指しが永久に見えない)"],
  ["lib/tasks.ts", '    assign("assigneeId", patch.assigneeId.trim().replace(/^ai:/, "") || null);', '    assign("assigneeId", patch.assigneeId.trim() || null);', "更新の名指しの ai: 接頭辞を外さない"],
  // --- 見積りとタイムブロック
  ["lib/tasks.ts", "    const end = blockLocalDatetime(date, Math.min(startMin + est, 24 * 60));", "    const end = blockLocalDatetime(date, startMin + est);", "見積りで終了時刻が 24:00 を超える"],
  // --- クイック記法
  ["lib/quickparse.ts", "    const prio = word.match(/^[pP]([0-3])$/);", "    const prio = word.match(/^[pP](\\d)$/);", "p4〜p9 を優先度として通す"],
  ["lib/quickparse.ts", "    if (word === \"@ai\") {", "    if (word.startsWith(\"@\")) {", "@誰でも AI委任にする"],
  // --- REST層(app/api はユニットテストの外)
  // 9回目: 自分で足した判定(AIの書き込みの制限・取り消し・完了報告・定型記録・毎月の繰り返し・回答の届け方)
  ["lib/tasks.ts", "if (patch.title !== undefined && patch.title.trim() !== existing.title) {", "if (false) {", "AIが人間のタイトルを変えられる"],
  ["lib/tasks.ts", 'if (patch.acceptance !== undefined && (patch.acceptance || "") !== (existing.acceptance ?? "")) {', "if (false) {", "AIが人間の受け入れ条件を緩められる"],
  ["lib/tasks.ts", '    !["todo", "doing"].includes(existing.status)\n  ) {', "    false\n  ) {", "AIが Backlog・他者待ちから着手・完了できる"],
  ["lib/tasks.ts", 'if (patch.status !== undefined && patch.status !== "waiting" && askers.some((a) => a !== actor)) {', "if (false) {", "他のセッションの質問中に状態を動かせる"],
  ["lib/tasks.ts", 'if (patch.waitingFor !== undefined && (patch.status === undefined || patch.status === "waiting")) {', "if (false) {", "判断待ちの待ち相手をAIが書き換えられる"],
  ["lib/tasks.ts", 'if (existing.status === "waiting" && actor.startsWith("ai:") && openQuestionAskers(id).some((a) => a !== actor)) {', "if (false) {", "他のセッションの質問中に claim できる"],
  ["lib/tasks.ts", 'if (existing.createdBy !== actor || existing.completedAt || ["done", "archived"].includes(existing.status) || humanTouched) {', 'if (existing.completedAt || ["done", "archived"].includes(existing.status) || humanTouched) {', "AIが人間・他のAIの起票を削除できる"],
  ["lib/tasks.ts", 'if (existing.createdBy !== actor || existing.completedAt || ["done", "archived"].includes(existing.status) || humanTouched) {', 'if (existing.createdBy !== actor || existing.completedAt || ["done", "archived"].includes(existing.status)) {', "人間がコメントしたAIの起票をAIが削除できる"],
  ["lib/tasks.ts", "    db.update(tasks).set({ parentId: null, updatedAt: nowIso() }).where(eq(tasks.parentId, id)).run();\n", "", "親を消しても子が消えた親を指したまま"],
  ["lib/tasks.ts", "  if (from !== undefined && existing.status !== from) return toApi(existing);\n", "", "別の端末で戻された後の取り消しで、さらに戻す"],
  ["lib/tasks.ts", 'if (!["done", "archived"].includes(existing.status)) {\n    throw new ValidationError("取り消せる完了がありません");', 'if (false) {\n    throw new ValidationError("取り消せる完了がありません");', "完了でない物も取り消せる"],
  ["lib/tasks.ts", 'if (existing.status === "done" || existing.status === "archived") {\n    throw new ValidationError("既に完了済み', 'if (false) {\n    throw new ValidationError("既に完了済み', "完了済みに二度目の完了報告を出せる"],
  ["lib/tasks.ts", 'if (c.actor === "human" && !detail.kind && c.createdAt > since) unread', 'if (c.actor === "human" && !detail.kind) unread', "着手前のコメントも読み落としとして知らせる"],
  ["lib/tasks.ts", '  })) {\n    return true;\n  }\n  return addComment(id, text, actor, "note");', '  }) && false) {\n    return true;\n  }\n  return addComment(id, text, actor, "note");', "定型記録の重複を止めない"],
  ["lib/tasks.ts", "const since = new Date(Date.now() - 60_000).toISOString();", "const since = new Date(0).toISOString();", "定型記録の重複を期限なしで止める"],
  ["lib/tasks.ts", "  if (!/^[\\w-]{8,64}$/.test(clientId)) return null;\n", "", "端末の識別子の形を確かめない(% で何でも当たる)"],
  ["lib/tasks.ts", "months && anchor ? addMonthsAnchored(d, months, anchor) : shiftDate(d, recur)", "shiftDate(d, recur)", "毎月の繰り返しを今の回の日で決める(3/30 → 4/30 → 5/31)"],
  ["lib/tasks.ts", "for (let i = 0; i < 500 && cur?.recurFrom; i++) {", "for (let i = 0; i < 0 && cur?.recurFrom; i++) {", "毎月の基準日を最初の回まで辿らない"],
  ["lib/tasks.ts", 'const followUp = last && last.actor === "human" && last.kind !== "answer" && last.at > c.createdAt ? last.text : undefined;', "const followUp = undefined;", "回答の後の人間の補足を添えない"],
  ["lib/tasks.ts", '      if (last && last.actor !== "human" && last.at > c.createdAt) continue;\n', "", "AIが返事をした後も回答を届け続ける"],
  ["lib/tasks.ts", "  if (value.length > max) throw", "  if (false) throw", "長すぎる本文を通す"],
  ["lib/transitions.ts", "    !toHuman &&\n", "", "人間へ渡す更新でも着手の占有を記録する"],
  ["lib/transitions.ts", '    ["inbox", "backlog", "todo", "doing"].includes(finalStatus) &&', "    false &&", "他者待ちから戻しても待ち相手を残す"],
  ["lib/transitions.ts", '    ["inbox", "backlog", "todo", "doing"].includes(finalStatus) &&', '    finalStatus !== "waiting_ext" &&', "完了でも待ち相手を消す"],
  ["lib/aiView.ts", "        Number(urgent(b)) - Number(urgent(a)) ||\n", "", "締切が近い委任を先にしない"],
  ["lib/briefing.ts", 'latestReviewResult(id) === "reject"', "true", "承認後の差し戻しも直近の差し戻しとして渡す"],
  ["lib/auth.ts", "  return actor === ANONYMOUS_AI\n", "  return false\n", "名前の無いAIの書き込みを止めない"],
  ["lib/quickparse.ts", "      acText = m[1];", "      acText = m[1].replace(/\\s+/g, \" \");", "受け入れ条件の改行を潰す"],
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
