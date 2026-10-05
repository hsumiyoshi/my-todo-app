// 台帳のユニットテストの検出力を測る(変異テスト)。
// 台帳の判定をわざと1か所ずつ壊し、npm test が失敗するか(=壊れを検出できるか)を数える。
//   node scripts/mutation.mjs
// 6回目のテストは 18/30(60%)だった。7回目に 29/30 にしたが、8回目に QA が考えた壊し方 36個のうち
// 32個が素通りした(テストのすぐ近くの壊し方しか測れていなかった)。QA の壊し方を取り込んで測り直す。
// 9回目は QA の新しい壊し方 57個のうち 36個が素通りした。取り込んでテストを足し、158/159 にした
// (残る1個は外部への通知で、ユニットテストの外)。
// 10回目は QA の壊し方 39個のうち 38個が素通りした(許す側を固定するテストが無かった)。取り込んで 216/217 にした。
// 11回目は 47個のうち 19個が素通りした(境界と負の場面)。取り込んで 283/284 にした。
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
  ["lib/aiView.ts","return !(task.scheduledDate && task.scheduledDate > today);","return true;","先送り中を出す"],
  ["lib/aiView.ts", "return !!task.claimedBy && task.claimedBy !== me && claimActive(task);", "return false;", "他のセッションの占有を無視する"],
  ["lib/aiView.ts", "        (a.priority ?? 9) - (b.priority ?? 9) ||\n", "", "委任の優先度順をやめる"],
  ["lib/aiView.ts", "    !task.assigneeId &&\n", "", "名指しを待ち行列に数える"],
  ["lib/aiView.ts", '    if (c.kind === "answer") return { answer: c.text, answeredAt: c.at };\n', "", "作業中の回答を添えない"],
  ["lib/tasks.ts", '!["reject", "answer", "withdraw"].includes(v.kind ?? "")', "true", "差し戻しを返信待ちに出す"],
  ["lib/tasks.ts", '      if (detail.kind !== "answer") continue;\n', "", "普通のコメントを回答扱いする"],
  ["lib/tasks.ts", 'inArray(tasks.status, ["todo", "doing", "waiting_ext", "backlog", "inbox"])', 'inArray(tasks.status, ["todo", "doing"])', "他者待ち・Backlog・Inbox へ戻った回答を届けない"],
  ["lib/tasks.ts","      return !replied && !touched && !claimed;","      return true;","受け取り済みの回答を出し続ける"],
  ["lib/tasks.ts","      return info.humanAssigned && (info.completedBy ?? \"\").startsWith(\"ai:\");","      return true;","人間が引き取った差し戻しを出す"],
  ["lib/tasks.ts", "if (c.actor === SYSTEM_ACTOR || isAutoNote(detail)) continue;", "if (c.actor === SYSTEM_ACTOR) continue;", "定型記録を会話に数える"],
  ["lib/tasks.ts", "      !deferred &&\n      ((row.claimedAt", "      ((row.claimedAt", "先送り中の作業を戻す"],
  ["lib/tasks.ts","    const since =\n      row.scheduledDate && row.scheduledDate <= today","    const since =\n      false && row.scheduledDate && row.scheduledDate <= today","寿命を予定日から数えない"],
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
  ["lib/questions.ts","row.prevStatus && [\"waiting_ext\", \"backlog\", \"inbox\", \"doing\"].includes(row.prevStatus)","false","回答後に質問前の置き場へ戻さない"],
  ["lib/questions.ts", "prevStatus: first?.prevStatus ?? null", "prevStatus: null", "2件目の質問が置き場を引き継がない"],
  // 8回目: QA が再現したバグの直し
  ["lib/tasks.ts", 'if (target === "done" && actor.startsWith("ai:")) {', "if (false) {", "AIが取り消しで報告なしの完了を作れる"],
  ["lib/tasks.ts", 'if (actor.startsWith("ai:") && patch.status === "archived" && existing.status !== "archived") {', "if (false) {", "AIが Archive にできる"],
  ["lib/tasks.ts", '        inArray(tasks.status, ["done", "archived"]),\n        like(tasks.completedBy, "ai:%"),', '        eq(tasks.status, "done"),\n        like(tasks.completedBy, "ai:%"),', "Archive した未検収を検収から外す"],
  ["lib/tasks.ts", "  assertNotHeldByOther(existing, actor);\n  // AIが消せるのは", "  // AIが消せるのは", "占有中でも削除できる"],
  ["lib/tasks.ts","  assertNotHeldByOther(existing, actor);\n  logActivity(id, actor, \"comment\", kind ?","  logActivity(id, actor, \"comment\", kind ?","占有中でもコメントできる"],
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
  ["lib/tasks.ts","      updated.recur &&\n      updated.acceptance &&\n","      updated.recur &&\n","受け入れ条件なしの日課も自動承認する"],
  ["lib/tasks.ts","      actor.startsWith(\"ai:\") &&\n      updated.recur &&","      updated.recur &&","人間の日課の完了も自動承認する"],
  ["lib/tasks.ts", "  if (already) return;\n  const today = todayStr();", "  const today = todayStr();", "次回分の二重生成を防がない"],
  ["lib/tasks.ts", "if (!next || next.updatedBy !== SYSTEM_ACTOR || next.createdAt !== next.updatedAt) return;", "if (!next) return;", "触られた次回分も取り消しで消す"],
  ["lib/questions.ts", ".where(and(isNull(questions.answeredAt), notInArray(tasks.status, CLOSED_TASK_STATUSES)))", ".where(isNull(questions.answeredAt))", "完了済みの質問を未回答に出す"],
  ["lib/questions.ts", 'if (["done", "archived"].includes(task.status)) {\n    throw new ValidationError(\n      "完了/アーカイブ済みのタスクには質問できません', 'if (false) {\n    throw new ValidationError(\n      "完了/アーカイブ済みのタスクには質問できません', "完了済みに質問できる"],
  ["lib/questions.ts", 'if (actor !== "human") {\n    throw new ValidationError("質問への回答は人間のみ', 'if (false) {\n    throw new ValidationError("質問への回答は人間のみ', "AIが自分の質問に回答できる"],
  ["lib/tasks.ts", "if (t.completedAt && t.completedAt < h48 && !seen.has(t.id)) {", "if (t.completedAt && t.completedAt < h24 && !seen.has(t.id)) {", "検収待ちの停滞を24時間にする"],
  ["lib/tasks.ts","      row.assigneeType === \"ai\" &&\n      (row.status === \"backlog\" || row.status === \"inbox\") &&\n      !(row.scheduledDate && row.scheduledDate > today)\n    ) {\n      push(\"ai_backlog\", row);","      false\n    ) {\n      push(\"ai_backlog\", row);","AI担当のBacklogを停滞に出さない"],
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
  ["lib/tasks.ts","      const touched = isAsker(row.updatedBy) && row.updatedAt > at;","      const touched = row.updatedAt > at;","人間の更新でも回答を受け取り済みにする"],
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
  ["lib/tasks.ts","export function addComment(id: string, text: string, actor: Actor, kind?: CommentKind): boolean {\n  assertText(text, \"comment text\", 20_000);\n","export function addComment(id: string, text: string, actor: Actor, kind?: CommentKind): boolean {\n","空のコメントを通す"],
  ["lib/tasks.ts", "  assertNotHeldByOther(existing, actor);\n  // 判断待ちは「未回答の質問がある」状態。", "  // 判断待ちは「未回答の質問がある」状態。", "更新で占有を確かめない"],
  ["lib/tasks.ts", "  if (claimActive(existing) && existing.claimedBy !== actor) {\n    return { ok: false, heldBy: existing.claimedBy!, task: toApi(existing) };\n  }\n", "", "claim_task が他人の占有を上書きする"],
  // --- 質問(prevStatus・askedBy・回答)
  ["lib/questions.ts", 'prevWaitingFor: task.status === "waiting_ext" ? task.waitingFor : null', "prevWaitingFor: null", "他者待ちの待ち相手を覚えない"],
  ["lib/questions.ts", '  if (row.answeredAt) throw new ValidationError("この質問は別の場所で回答済みです");\n', "", "回答済みの質問に二度回答できる"],
  ["lib/questions.ts", '  if (current && !remaining && current.status === "waiting") {', '  if (current && current.status === "waiting") {', "質問が残っていても1件の回答で判断待ちを抜ける"],
  ["lib/questions.ts", "        ? updateTask(row.taskId, { status: row.prevStatus, waitingFor: row.prevWaitingFor ?? \"\" }, actor)", "        ? updateTask(row.taskId, { status: row.prevStatus, waitingFor: \"\" }, actor)", "回答後に他者待ちへ戻しても待ち相手を戻さない"],
  ["lib/tasks.ts", "    .orderBy(asc(questions.answeredAt), asc(questions.id))\n    .all()) {\n    askedBy.set(q.taskId, q.askedBy);", "    .orderBy(desc(questions.answeredAt), desc(questions.id))\n    .all()) {\n    askedBy.set(q.taskId, q.askedBy);", "回答を届ける相手を最初の質問者にする"],
  ["lib/tasks.ts","      return !replied && !touched && !claimed;","      return !replied && !touched;","claim しただけでは回答を受け取り済みにしない"],
  // --- 状態遷移(transitions)
  ["lib/transitions.ts","  if (existing.status === \"waiting\" && finalStatus !== \"waiting\" && finalWaitingFor?.startsWith(\"質問:\")) {","  if (false) {","判断待ちを抜けても「質問: …」を残す"],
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
  ["lib/aiView.ts",".filter((r) => actionable(r.task) && (r.task.assigneeType === \"ai\" || r.completedBy === me) && take(r.task))",".filter((r) => (r.task.assigneeType === \"ai\" || r.completedBy === me) && take(r.task))","他のセッションの占有中でも差し戻しに出す"],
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
  ["lib/tasks.ts","if (patch.title !== undefined && patch.title.trim() !== existing.title && humanOwns(existing, \"title\")) {","if (false) {","AIが人間のタイトルを変えられる"],
  ["lib/tasks.ts","if (patch.acceptance !== undefined && (patch.acceptance || \"\") !== (existing.acceptance ?? \"\") && humanOwns(existing, \"acceptance\")) {","if (false) {","AIが人間の受け入れ条件を緩められる"],
  ["lib/tasks.ts","    ![\"todo\", \"doing\"].includes(existing.status) &&\n    !(ownQuestionOnly","    false &&\n    !(ownQuestionOnly","AIが Backlog・他者待ちから着手・完了できる"],
  ["lib/tasks.ts","if (askers.some((a) => a !== actor) && Object.keys(patch).length > 0) {","if (false) {","他のセッションの質問中に状態を動かせる"],
  ["lib/tasks.ts", 'if (patch.waitingFor !== undefined && (patch.status === undefined || patch.status === "waiting")) {', "if (false) {", "判断待ちの待ち相手をAIが書き換えられる"],
  ["lib/tasks.ts", 'if (existing.status === "waiting" && actor.startsWith("ai:") && openQuestionAskers(id).some((a) => a !== actor)) {', "if (false) {", "他のセッションの質問中に claim できる"],
  ["lib/tasks.ts", 'if (existing.createdBy !== actor || existing.completedAt || ["done", "archived"].includes(existing.status) || humanTouched) {', 'if (existing.completedAt || ["done", "archived"].includes(existing.status) || humanTouched) {', "AIが人間・他のAIの起票を削除できる"],
  ["lib/tasks.ts", 'if (existing.createdBy !== actor || existing.completedAt || ["done", "archived"].includes(existing.status) || humanTouched) {', 'if (existing.createdBy !== actor || existing.completedAt || ["done", "archived"].includes(existing.status)) {', "人間がコメントしたAIの起票をAIが削除できる"],
  ["lib/tasks.ts", "    db.update(tasks).set({ parentId: null, updatedAt: nowIso() }).where(eq(tasks.parentId, id)).run();\n", "", "親を消しても子が消えた親を指したまま"],
  ["lib/tasks.ts", "  if (from !== undefined && existing.status !== from) return toApi(existing);\n", "", "別の端末で戻された後の取り消しで、さらに戻す"],
  ["lib/tasks.ts", 'if (!["done", "archived"].includes(existing.status)) {\n    throw new ValidationError("取り消せる完了がありません");', 'if (false) {\n    throw new ValidationError("取り消せる完了がありません");', "完了でない物も取り消せる"],
  ["lib/tasks.ts", 'if (existing.status === "done" || existing.status === "archived") {\n    throw new ValidationError("既に完了済み', 'if (false) {\n    throw new ValidationError("既に完了済み', "完了済みに二度目の完了報告を出せる"],
  ["lib/tasks.ts", 'if (c.actor === "human" && !detail.kind && c.createdAt > since) unread', 'if (c.actor === "human" && !detail.kind) unread', "着手前のコメントも読み落としとして知らせる"],
  ["lib/tasks.ts","  })) {\n    return true;\n  }\n  if (!key) return addComment(id, text, actor, \"note\");","  }) && false) {\n    return true;\n  }\n  if (!key) return addComment(id, text, actor, \"note\");","定型記録の重複を止めない"],
  ["lib/tasks.ts", "const since = new Date(Date.now() - 60_000).toISOString();", "const since = new Date(0).toISOString();", "定型記録の重複を期限なしで止める"],
  ["lib/tasks.ts","  if (!/^[A-Za-z0-9-]{8,64}$/.test(clientId)) return null;\n","","端末の識別子の形を確かめない(% で何でも当たる)"],
  ["lib/tasks.ts", "months && anchor ? addMonthsAnchored(d, months, anchor) : shiftDate(d, recur)", "shiftDate(d, recur)", "毎月の繰り返しを今の回の日で決める(3/30 → 4/30 → 5/31)"],
  ["lib/tasks.ts","    let cur: TaskRow | undefined = row;\n    for (let i = 0; i < 500 && cur?.recurFrom; i++) {\n      const parent","    let cur: TaskRow | undefined = row;\n    for (let i = 0; i < 0 && cur?.recurFrom; i++) {\n      const parent","毎月の基準日を最初の回まで辿らない"],
  ["lib/tasks.ts","      const notes = followUps.get(c.taskId)?.filter((f) => f.at > c.createdAt).map((f) => f.text) ?? [];","      const notes: string[] = [];","回答の後の人間の補足を添えない"],
  ["lib/tasks.ts","      const replied = (aiComments.get(row.id) ?? []).some((c) => c.at > at && isAsker(c.actor));","      const replied = false;","AIが返事をした後も回答を届け続ける"],
  ["lib/tasks.ts", "  if (value.length > max) throw", "  if (false) throw", "長すぎる本文を通す"],
  ["lib/transitions.ts", "    !toHuman &&\n", "", "人間へ渡す更新でも着手の占有を記録する"],
  ["lib/transitions.ts", '    ["inbox", "backlog", "todo", "doing"].includes(finalStatus) &&', "    false &&", "他者待ちから戻しても待ち相手を残す"],
  ["lib/transitions.ts", '    ["inbox", "backlog", "todo", "doing"].includes(finalStatus) &&', '    finalStatus !== "waiting_ext" &&', "完了でも待ち相手を消す"],
  ["lib/aiView.ts", "        Number(urgent(b)) - Number(urgent(a)) ||\n", "", "締切が近い委任を先にしない"],
  ["lib/briefing.ts", 'latestReviewResult(id) === "reject"', "true", "承認後の差し戻しも直近の差し戻しとして渡す"],
  ["lib/auth.ts", "  return actor === ANONYMOUS_AI\n", "  return false\n", "名前の無いAIの書き込みを止めない"],
  ["lib/quickparse.ts", "      acText = m[1];", "      acText = m[1].replace(/\\s+/g, \" \");", "受け入れ条件の改行を潰す"],
  // 10回目: QA が考えた壊し方(39個中38個が素通りした)。予定日の基準を常に予定日から取る壊し方は、
  // 締切だけの繰り返しの直し(予定日の基準も締切から取る)で結果が変わらなくなったので除いた
  ["lib/tasks.ts","const since = startedAt(id) ?? existing.claimedAt ?? existing.updatedAt;","const since = existing.updatedAt;","読み落としを着手の記録でなく更新日時から数える"],
  ["lib/tasks.ts","if (detail.kind === \"note\" || c.actor === SYSTEM_ACTOR) continue;","if (c.actor === SYSTEM_ACTOR) continue;","着手後の定型記録(📅 等)で読み落としの判定を止める"],
  ["lib/tasks.ts","    .where(and(eq(questions.taskId, taskId), isNull(questions.answeredAt)))\n    .all()\n    .map((q) => q.askedBy);","    .where(eq(questions.taskId, taskId))\n    .all()\n    .map((q) => q.askedBy);","回答済みの質問者も判断待ちの持ち主に数える(前に質問した別セッションが本人を止める)"],
  ["lib/tasks.ts","    patch.status !== existing.status &&\n    ![\"todo\", \"doing\"].includes(existing.status)","    ![\"todo\", \"doing\"].includes(existing.status)","完了済み・判断待ちに同じ状態を再送したAIの更新を拒否する"],
  ["lib/tasks.ts","if (patch.waitingFor !== undefined && (patch.status === undefined || patch.status === \"waiting\")) {","if (patch.waitingFor !== undefined) {","AIが判断待ちから他者待ちへ相手つきで戻す更新を拒否する"],
  ["lib/tasks.ts","if (patch.acceptance !== undefined && (patch.acceptance || \"\") !== (existing.acceptance ?? \"\") && humanOwns(existing, \"acceptance\")) {","if (patch.acceptance !== undefined && patch.acceptance !== existing.acceptance && humanOwns(existing, \"acceptance\")) {","受け入れ条件が空の人間起票に、AIが空文字を送るだけで拒否する"],
  ["lib/tasks.ts","        .where(and(eq(activityLog.taskId, id), eq(activityLog.actor, \"human\")))\n        .get() ??","        .where(and(eq(activityLog.taskId, id), eq(activityLog.action, \"comment\")))\n        .get() ??","人間の更新(コメント以外)が入ったAIの起票を、AIが削除できる"],
  ["lib/tasks.ts","    for (const o of orphans) logActivity(o.id, SYSTEM_ACTOR, \"update\", { parentId: null, reason: \"parent_deleted\" });\n","","親を外した子に記録を残さない"],
  ["lib/tasks.ts","  logActivity(id, actor, \"delete\", { title: existing.title });\n","","削除の記録を残さない"],
  ["lib/tasks.ts","like(activityLog.detail, `%\"clientId\":\"${clientId}\"%`)","like(activityLog.detail, `%${clientId}%`)","端末の識別子をタイトルにも当てる(タイトルに識別子を含む起票が先に当たる)"],
  ["lib/tasks.ts","{ ...(extra.fields ?? {}), status: \"done\", ...(extra.actualMin !== undefined ? { actualMin: extra.actualMin } : {}) }","{ ...(extra.fields ?? {}), status: \"done\" }","完了の実績(actualMin)を保存しない"],
  ["lib/tasks.ts","    patch.waitingFor === undefined &&\n    existing.waitingFor?.startsWith(\"質問:\")","    existing.waitingFor?.startsWith(\"質問:\")","判断待ちから他者待ちへ戻す時、指定した相手を質問前の相手で上書きする"],
  ["lib/transitions.ts","const toHuman = next.assigneeType === \"human\" && existing.assigneeType !== \"human\";","const toHuman = next.assigneeType === \"human\";","人間担当のままの着手(assigneeType=human を添えた doing)で占有しない"],
  ["lib/transitions.ts","    [\"inbox\", \"backlog\", \"todo\", \"doing\"].includes(finalStatus) &&\n    next.waitingFor === undefined &&","    [\"todo\", \"doing\"].includes(finalStatus) &&\n    next.waitingFor === undefined &&","他者待ちから Backlog・Inbox へ戻しても待ち相手を残す"],
  ["lib/tasks.ts","    const d = cur?.[field] ?? (field === \"scheduledDate\" ? cur?.dueDate : null) ?? row[field];","    const d = cur?.[field] ?? row[field];","締切だけの繰り返しの予定日の基準を今の回から取る(2月の後ずっと28日)"],
  ["lib/tasks.ts","      priority: row.priority ?? undefined,\n","","次回分に優先度を引き継がない"],
  ["lib/tasks.ts","      } else if ([\"todo\", \"doing\"].includes(next.status) && next.scheduledDate && next.scheduledDate > todayStr()) {","      } else if ([\"todo\", \"doing\"].includes(next.status)) {","差し戻しの引き継ぎで、先送り中でない次回分の予定日も今日に書き換える"],
  ["lib/tasks.ts", "        inArray(tasks.status, [\"todo\", \"doing\"])\n      )\n    )\n    .all()\n    // 人間が引き取った物", "        inArray(tasks.status, [\"todo\", \"doing\", \"waiting\"])\n      )\n    )\n    .all()\n    // 人間が引き取った物", "質問中(判断待ち)の差し戻しも、やり直しの欄に出す"],
  ["lib/tasks.ts","    if (!aiOwned) continue;\n","","人間担当の占有切れにも 🔓 の記録と通知を出す"],
  ["lib/tasks.ts", "  if (!renewing) logActivity(id, actor, \"claim\", null);\n", "", "claim_task の記録を残さない"],
  ["lib/tasks.ts","last.action === \"update\" && last.actor === actor &&","last.action === \"update\" &&","別の人の続けての更新も1件の記録にまとめる"],
  ["lib/tasks.ts","        .where(and(eq(questions.taskId, id), sql`${questions.answeredAt} IS NULL`))\n        .run();","        .where(eq(questions.taskId, id))\n        .run();","取り下げで回答済みの質問の回答も上書きする"],
  ["lib/tasks.ts","export function listAutoApproved(days = 7): Task[] {","export function listAutoApproved(days = 0): Task[] {","直近の自動承認を検収画面に出さない"],
  ["lib/tasks.ts","    .orderBy(asc(tasks.completedAt))\n    .all()\n    .map(toApi);\n}\n\n/** 検収: ","    .orderBy(desc(tasks.completedAt))\n    .all()\n    .map(toApi);\n}\n\n/** 検収: ","検収待ちを古い順でなく新しい順に出す"],
  ["lib/questions.ts","  assertText(text, \"question text\", 5_000);\n","","質問の本文の型と長さを確かめない"],
  ["lib/questions.ts","  assertText(answer, \"answer\", 20_000);\n","","回答の型と長さを確かめない"],
  ["lib/questions.ts","options.length > 10","options.length > 1000","選択肢の数を制限しない"],
  ["lib/questions.ts","    .orderBy(asc(questions.createdAt))\n    .all();\n  return rows.map((r) => toApiQuestion(r.q, { seq: r.seq, title: r.title }));","    .orderBy(desc(questions.createdAt))\n    .all();\n  return rows.map((r) => toApiQuestion(r.q, { seq: r.seq, title: r.title }));","未回答の質問を待たせている順でなく新しい順に出す"],
  ["lib/tasks.ts","  reason = assertText(reason, \"reason\", 20_000, false) || undefined;\n","","差し戻し理由の型を確かめない"],
  ["lib/auth.ts","    return actorId ? `ai:${actorId}` : ANONYMOUS_AI;","    return actorId ? `ai:${actorId}` : \"ai:anonymous\";","名前の無い接続を ANONYMOUS_AI 以外の名前にする(書き込みの拒否が素通り)"],
  ["lib/auth.ts",".trim().slice(0, 100);",".trim();","長すぎるセッション名を切らない"],
  ["lib/quickparse.ts","let acText = acSplit.slice(1).join(\" ac:\").trim();","let acText = acSplit.slice(1).join(\" \").trim();","受け入れ条件の中の2つ目の ac: を落とす"],
  ["lib/quickparse.ts","const acSplit = input.split(/\\s+ac[::]/);","const acSplit = input.split(/\\s*ac[::]/);","単語の途中の ac:(mac: 等)で受け入れ条件を切る"],
  ["lib/quickparse.ts","while ((m = acText.match(/^([\\s\\S]*\\S)\\s+(\\S+)$/)) && tryConsume(m[2])) {","if ((m = acText.match(/^([\\s\\S]*\\S)\\s+(\\S+)$/)) && tryConsume(m[2])) {","受け入れ条件の末尾のトークンを1つしか救出しない(ac:条件 @ai p1 の p1 が条件に残る)"],
  ["lib/aiView.ts","    if (c.kind === \"withdraw\") return {};\n","","取り下げの記録を作業中の人間の指示として添える"],
  ["lib/aiView.ts","const inProgress = listTasks({ statuses: [\"doing\"] })","const inProgress = listTasks({ statuses: [\"doing\", \"todo\"] })","claim しただけの Todo を作業中(inProgress)に出す"],
  ["lib/aiView.ts","        (urgent(a) && urgent(b) ? a.dueDate!.localeCompare(b.dueDate!) : 0) ||\n","","締切の近い物どうしを締切順に並べない"],
  // 10回目: 自分で足した判定
  ["lib/tasks.ts","      originCreator(updated) === \"human\"\n    ) {","      true\n    ) {","AIが起票した日課も自動承認する"],
  ["lib/tasks.ts","if (patch.recur !== undefined && (patch.recur || \"\") !== (existing.recur ?? \"\") && humanOwns(existing, \"recur\")) {","if (false) {","AIが繰り返しを付けて自動承認に乗せられる"],
  ["lib/tasks.ts","        eq(activityLog.action, \"update\"),\n        like(activityLog.detail, `%\"${field}\":%`)","        eq(activityLog.action, \"never\"),\n        like(activityLog.detail, `%\"${field}\":%`)","人間が直した欄をAIが戻せる(起票者だけで判定する)"],
  ["lib/tasks.ts","  return cur?.createdBy ?? row.createdBy;","  return row.createdBy;","次回分の起票者を元の回まで辿らない"],
  ["lib/tasks.ts","    !(ownQuestionOnly && patch.status === \"doing\")","    true","質問者が作業中へ戻して取り下げられない"],
  ["lib/tasks.ts","if (first?.prevStatus && [\"waiting_ext\", \"backlog\", \"inbox\"].includes(first.prevStatus)) {\n      patch.status","if (false) {\n      patch.status","AIの取り下げで質問前の置き場へ戻さない"],
  ["lib/tasks.ts","    existing.reviewedAt &&\n    patch.status !== undefined &&","    false &&\n    patch.status !== undefined &&","AIが検収済みの完了を戻せる"],
  ["lib/tasks.ts","if (askers.some((a) => a !== actor) && Object.keys(patch).length > 0) {","if (askers.some((a) => a !== actor) && patch.status !== undefined && patch.status !== \"waiting\") {","他のセッションの質問中に、状態以外の欄を変えられる"],
  ["lib/tasks.ts","  if (carriedRejection(id)) {","  if (false) {","引き継いだ差し戻しの完了を取り消せる(日課が2本開く)"],
  ["lib/tasks.ts","if (actor.startsWith(\"ai:\") && [\"inbox\", \"backlog\", \"waiting_ext\"].includes(existing.status)) {","if (false) {","AIが Backlog・他者待ちを claim できる"],
  ["lib/tasks.ts",".where(and(eq(tasks.parentId, id), eq(tasks.createdBy, \"human\")))",".where(and(eq(tasks.parentId, id), eq(tasks.createdBy, \"nobody\")))","人間が子を作った親をAIが削除できる"],
  ["lib/tasks.ts","if (!/^[A-Za-z0-9-]{8,64}$/.test(clientId)) return null;","if (!/^[\\w%-]{8,64}$/.test(clientId)) return null;","識別子の _ と % を LIKE のワイルドカードとして通す"],
  ["lib/tasks.ts","      const followUp = notes.length ? notes.join(\"\\n\") : undefined;","      const followUp = notes.at(-1);","回答の後の補足を最後の1件だけ添える"],
  ["lib/tasks.ts","    const deferred = !!row.scheduledDate && row.scheduledDate > today && !overdue;","    const deferred = !!row.scheduledDate && row.scheduledDate > today;","締切を過ぎた先送りを停滞に出さない"],
  ["lib/tasks.ts","    if (same) return true;\n","","同じ鍵の定型記録を重ねる"],
  ["lib/tasks.ts","{ ...(extra.fields ?? {}), status: \"done\",","{ status: \"done\",","完了と一緒に送った欄を書かない"],
  ["lib/aiView.ts","  if (task.dueDate && task.dueDate <= today) return true;\n","","締切を過ぎた先送りの委任をAIの欄に出さない"],
  ["lib/questions.ts","    if (others.length > 0) {","    if (false) {","他のセッションの質問中に質問を重ねられる"],
  ["lib/questions.ts","  if (actor !== \"human\") return null;\n  const db = getDb();\n  const task = db.select().from(tasks).where(eq(tasks.id, taskId)).get();\n  if (!task || task.status !== \"waiting\") return null;","  const db = getDb();\n  const task = db.select().from(tasks).where(eq(tasks.id, taskId)).get();\n  if (!task || task.status !== \"waiting\") return null;","AIのコメントも質問への回答にする"],
  ["lib/reminderJob.ts","new Date(now - 24 * 3600_000)","new Date(0)","共有プールへ戻した記録を何日でも数える"],
  ["lib/reminderJob.ts", ".where(and(inArray(tasks.id, ids), eq(tasks.assigneeType, \"ai\"), notInArray(tasks.status, [\"done\", \"archived\"])))", ".where(and(inArray(tasks.id, ids), notInArray(tasks.status, [\"done\", \"archived\"])))", "人間担当の占有外しも共有プールへ戻したと数える"],
  // 11回目: QA が考えた壊し方(47個中19個が素通り)
  ["lib/tasks.ts","  return cur?.createdBy ?? row.createdBy;\n","  return row.createdBy;\n","起票者を元の回まで辿らない(次回分は system 起票になる)"],
  ["lib/tasks.ts","        eq(activityLog.actor, \"human\"),\n        eq(activityLog.action, \"update\"),\n        like(activityLog.detail, `%\"${field}\":%`)","        eq(activityLog.action, \"update\"),\n        like(activityLog.detail, `%\"${field}\":%`)","AIの更新記録でも人間の欄にする(自分の起票の題名を直せない)"],
  ["lib/tasks.ts","  if (patch.title !== undefined && patch.title.trim() !== existing.title && humanOwns(existing, \"title\")) {","  if (patch.title !== undefined && patch.title !== existing.title && humanOwns(existing, \"title\")) {","前後の空白だけのタイトルも拒否する"],
  ["lib/tasks.ts","    existing.reviewedAt &&\n    patch.status !== undefined","    existing.reviewedBy === \"human\" &&\n    patch.status !== undefined","自動承認の完了をAIが戻せる"],
  ["lib/tasks.ts","    if (log.action === \"claim\") {\n      start = log.createdAt;\n      continue;\n    }","    if (log.action === \"claim\") continue;","claim を着手と数えない(作業中にしないと読み落としを知らせない)"],
  ["lib/tasks.ts","    if (c.actor === \"human\" && !detail.kind && c.createdAt > since) unread = String(detail.text ?? \"\");","    if (c.actor === \"human\" && c.createdAt > since) unread = String(detail.text ?? \"\");","差し戻し・回答も読み落としに数える"],
  ["lib/tasks.ts","      if (detail.kind) continue;\n      const list = followUps.get(c.taskId) ?? [];","      const list = followUps.get(c.taskId) ?? [];","回答・差し戻しの記録も補足に添える"],
  ["lib/tasks.ts",".filter((f) => f.at > c.createdAt)",".filter(() => true)","回答より前の人間のコメントも補足に添える"],
  ["lib/tasks.ts","    const overdue = !!row.dueDate && row.dueDate <= today;","    const overdue = !!row.dueDate && row.dueDate < today;","今日が締切の先送りを停滞に出さない"],
  ["lib/aiView.ts","  if (task.dueDate && task.dueDate <= today) return true;","  if (task.dueDate && task.dueDate < today) return true;","今日が締切の先送りをAIの欄に出さない"],
  ["lib/reminderJob.ts",".where(and(eq(activityLog.action, \"release\"), gte(activityLog.createdAt, since)))",".where(and(inArray(activityLog.action, [\"release\", \"update\"]), gte(activityLog.createdAt, since)))","更新の記録も共有プールへ戻したと数える"],
  ["lib/questions.ts","            return { prevStatus: first?.prevStatus ?? null, prevWaitingFor: first?.prevWaitingFor ?? null };","            return { prevStatus: null, prevWaitingFor: null };","2つ目の質問が最初の質問の置き場を引き継がない"],
  ["lib/questions.ts","row.prevStatus && [\"waiting_ext\", \"backlog\", \"inbox\", \"doing\"].includes(row.prevStatus)","row.prevStatus && [\"waiting_ext\", \"backlog\", \"doing\"].includes(row.prevStatus)","Inbox からの質問は回答後に Todo へ出す"],
  ["lib/questions.ts","    .orderBy(asc(questions.createdAt), asc(questions.id))\n    .get();\n  if (!oldest) return null;","    .orderBy(desc(questions.createdAt), desc(questions.id))\n    .get();\n  if (!oldest) return null;","コメントを最も新しい質問への回答にする"],
  ["lib/questions.ts","  if (row.answeredAt) throw new ValidationError(\"この質問は別の場所で回答済みです\");\n","","二重回答を許す"],
  ["lib/tasks.ts","      .where(and(eq(questions.taskId, id), eq(questions.prevStatus, \"waiting_ext\"), isNull(questions.answeredAt)))","      .where(and(eq(questions.taskId, id), eq(questions.prevStatus, \"waiting_ext\")))","前のサイクルの質問の待ち相手を戻す"],
  ["lib/tasks.ts","    return d.result === \"reject\" && !!d.carriedTo;","    return d.result === \"reject\" && !!d.carriedFrom;","引き継いだ側でなく引き継がれた側の記録を見る(元の完了を取り消せる)"],
  ["lib/tasks.ts","  if (target === \"waiting\" && countOpenQuestions(id) === 0) target = \"todo\";\n","","質問ゼロの判断待ちへ戻す"],
  ["lib/tasks.ts","  if (patch.recur !== undefined && !patch.recur && existing.recur) {","  if (false) {","繰り返しを止めても次回分を止めない"],
  ["lib/tasks.ts","      } else if ([\"todo\", \"doing\"].includes(next.status) && next.scheduledDate && next.scheduledDate > todayStr()) {","      } else if (false) {","先送り中の次回分を差し戻しで今日に寄せない"],
  ["lib/tasks.ts","    if (item.kind === \"claim_expired\" && aiOwned) {","    if (item.kind === \"claim_expired\") {","人間担当の占有切れも Todo に戻す"],
  ["lib/tasks.ts","    if (t.completedAt && t.completedAt < h48 && !seen.has(t.id)) {","    if (t.completedAt && t.completedAt < h24 && !seen.has(t.id)) {","検収待ちを24時間で停滞にする"],
  ["lib/transitions.ts","    [\"inbox\", \"backlog\", \"todo\", \"doing\"].includes(finalStatus) &&","    [\"inbox\", \"backlog\", \"todo\"].includes(finalStatus) &&","作業中へ戻した待ち相手を残す"],
  ["lib/transitions.ts","    !(existing.claimedBy === actor && claimActive(existing, Date.parse(now)))\n","    true\n","既に自分が占有中でも再占有を記録する"],
  ["lib/tasks.ts","    else if (STRING_FIELDS.has(key)) data[key] = \"\";\n","","null を空文字に揃えない"],
  ["lib/aiView.ts","    notDeferred(task) &&\n    !claimActive(task)\n  );","    notDeferred(task)\n  );","占有中の委任を待ち行列に数える"],
  ["lib/tasks.ts","        notInArray(tasks.status, [\"done\", \"archived\", \"waiting\"]),","        notInArray(tasks.status, [\"done\", \"archived\"]),","判断待ちの人間コメントも返信待ちに出す"],
  ["lib/tasks.ts","    if (existing.createdBy !== actor || existing.completedAt || [\"done\", \"archived\"].includes(existing.status) || humanTouched) {","    if (existing.createdBy.slice(0, 3) !== actor.slice(0, 3) || existing.completedAt || [\"done\", \"archived\"].includes(existing.status) || humanTouched) {","他のAIの起票を消せる"],
  ["lib/tasks.ts","  if (actor.startsWith(\"ai:\") && [\"inbox\", \"backlog\", \"waiting_ext\"].includes(existing.status)) {","  if (actor.startsWith(\"ai:\") && [\"inbox\", \"backlog\", \"waiting_ext\", \"waiting\"].includes(existing.status)) {","自分の質問の判断待ちも claim できない"],
  ["lib/tasks.ts","  if (existing.status === \"waiting\" && actor.startsWith(\"ai:\") && openQuestionAskers(id).some((a) => a !== actor)) {","  if (false) {","他のセッションの質問中でも claim できる"],
  ["lib/questions.ts","  if ([\"done\", \"archived\"].includes(task.status)) {","  if ([\"done\"].includes(task.status)) {","Archive 済みに質問できる"],
  ["lib/tasks.ts","  if (actor.startsWith(\"ai:\") && patch.status === \"archived\" && existing.status !== \"archived\") {","  if (actor.startsWith(\"ai:\") && patch.status === \"archived\" && existing.status !== \"archived\" && existing.status !== \"done\") {","AIが完了を Archive にできる"],
  ["lib/tasks.ts","  if (existing.status === \"waiting\" && !opts.allowWaiting) {\n    const askers = openQuestionAskers(existing.id);","  if (existing.status === \"waiting\" && !opts.allowWaiting && patch.status !== undefined) {\n    const askers = openQuestionAskers(existing.id);","質問者以外でも状態を触らなければ欄を変えられる"],
  ["lib/tasks.ts","opts.clientId ? { title: row.title, clientId: opts.clientId } : { title: row.title }","{ title: row.title }","端末の識別子を記録しない"],
  ["lib/transitions.ts","  const toHuman = next.assigneeType === \"human\" && existing.assigneeType !== \"human\";","  const toHuman = false;","担当を人間へ移しながら作業中にしても占有する"],
  ["lib/tasks.ts","    if (patch.assigneeType === \"human\" && patch.assigneeId === undefined) {\n      // 人間担当に戻ったら担当AI指定も外す\n      assign(\"assigneeId\", null);\n    }\n","","人間担当に戻しても名指しを残す"],
  ["lib/tasks.ts","      (row.assigneeId !== null || (row.dueDate !== null && row.dueDate <= dueSoon))","      row.assigneeId !== null","締切3日以内の共有プールの未着手を停滞に出さない"],
  ["lib/aiView.ts","        Number(urgent(b)) - Number(urgent(a)) ||\n","","締切の近い委任を先に出さない"],
  ["lib/aiView.ts","...humanNote(t, null, true)","...humanNote(t, null)","作業中の日課へ引き継いだ差し戻しを添えない"],
  ["lib/tasks.ts","    if (latest.has(log.taskId)) continue;\n    try {\n      const detail = JSON.parse(log.detail ?? \"{}\");\n      latest.set(log.taskId, {","    try {\n      const detail = JSON.parse(log.detail ?? \"{}\");\n      latest.set(log.taskId, {","最新でなく最古の検収結果でやり直しを決める"],
  ["lib/tasks.ts","      if (next.status === \"backlog\" || next.status === \"inbox\") {","      if (next.status === \"backlog\") {","Inbox の次回分を差し戻しで Todo に出さない"],
  ["lib/tasks.ts","  if (patch.recur !== undefined && (patch.recur || \"\") !== (existing.recur ?? \"\") && humanOwns(existing, \"recur\")) {","  if (patch.recur !== undefined && patch.recur !== existing.recur && humanOwns(existing, \"recur\")) {","繰り返しなしに空文字を送ると拒否する"],
  ["lib/tasks.ts","if (last && last.action === \"update\" && last.actor === actor && Date.now()","if (last && last.action === \"update\" && Date.now()","別の人の更新の記録に重ねる"],
  ["lib/tasks.ts","        inArray(tasks.status, [\"done\", \"archived\"]),\n        like(tasks.completedBy, \"ai:%\"),","        inArray(tasks.status, [\"done\"]),\n        like(tasks.completedBy, \"ai:%\"),","Archive に片付けた未検収を検収から外す"],
  ["lib/tasks.ts","    (patch.status === \"doing\" || patch.status === \"done\") &&\n    patch.status !== existing.status &&","    (patch.status === \"doing\" || patch.status === \"done\" || patch.status === \"todo\") &&\n    patch.status !== existing.status &&","AIが Backlog・Inbox・他者待ちから Todo へ出せない(2段階の着手を塞ぐ向き)"],
  ["lib/tasks.ts","  const ownQuestionOnly =\n","  if (patch.status === \"todo\" && [\"inbox\", \"backlog\", \"waiting_ext\"].includes(existing.status)) throw new ValidationError(\"x\");\n  const ownQuestionOnly =\n","AIが Inbox・Backlog・他者待ちから Todo へ出せない(厳しくなる向き)"],
  ["lib/tasks.ts","  assertNotHeldByOther(existing, actor);\n  logActivity(id, actor, \"comment\", kind ?","  assertNotHeldByOther(existing, actor);\n  if (existing.status === \"waiting\" && actor.startsWith(\"ai:\")) throw new ValidationError(\"x\");\n  logActivity(id, actor, \"comment\", kind ?","判断待ちへのAIのコメントを断る(厳しくなる向き)"],
  // 11回目: 自分で足した判定
  ["lib/tasks.ts","    !opts.allowWaiting &&\n    humanOwns(existing, \"status\")\n  ) {","    false\n  ) {","AIが人間の Inbox・Backlog・他者待ちへ出し入れできる"],
  ["lib/tasks.ts","if (assigneeChanged && humanOwns(existing, \"assignee\")) {","if (false) {","AIが人間の決めた担当・名指しを変えられる"],
  ["lib/tasks.ts","if (patch.status === \"waiting_ext\" && existing.status !== \"waiting_ext\" && !(patch.waitingFor ?? existing.waitingFor)?.trim()) {","if (false) {","AIが相手の無い他者待ちを作れる"],
  ["lib/tasks.ts","    existing.completedBy !== actor &&\n    patch.status !== undefined &&","    false &&\n    patch.status !== undefined &&","他のセッションの未検収の完了を戻せる"],
  ["lib/tasks.ts",".where(and(eq(activityLog.taskId, row.id), eq(activityLog.actor, \"human\"), eq(activityLog.action, \"status_change\")))",".where(and(eq(activityLog.taskId, row.id), eq(activityLog.actor, \"human\"), eq(activityLog.action, \"never\")))","人間が状態を動かしたAIの起票を人間の物と見なさない"],
  ["lib/tasks.ts","    humanAssigned: existing.assigneeType !== \"ai\",","    humanAssigned: false,","人間担当をAIが完了した時の差し戻しを届けない"],
  ["lib/aiView.ts","(r.task.assigneeType === \"ai\" || r.completedBy === me) && take(r.task))","true && take(r.task))","人間担当の差し戻しを完了していないAIにも出す"],
  ["lib/tasks.ts","  if (!renewing) logActivity(id, actor, \"claim\", null);","  logActivity(id, actor, \"claim\", null);","自分の占有の取り直しも着手として記録する"],
  ["lib/tasks.ts","(row.status === \"backlog\" || row.status === \"inbox\") &&","row.status === \"backlog\" &&","AI担当の Inbox を停滞に出さない"],
  ["lib/reminderJob.ts","eq(tasks.assigneeType, \"ai\"), notInArray(tasks.status, [\"done\", \"archived\"])))","eq(tasks.assigneeType, \"ai\")))","戻した後に完了した物も🔓に数える"],
  ["lib/tasks.ts","          ? t.scheduledDate && t.scheduledDate > todayStr()\n            ?","          ? false\n            ?","先送り中の名指し解除もAIが来なかったと書く"],
  ["lib/questions.ts","(task.status === \"doing\" && task.assigneeType !== \"ai\")","false","人間担当の作業中への質問の回答で Todo へ落とす"],
  ["lib/questions.ts","  if (!actor.startsWith(\"ai:\")) {\n    throw new ValidationError(\"質問(判断待ち)","  if (false) {\n    throw new ValidationError(\"質問(判断待ち)","人間が質問(判断待ち)を作れる"],
  ["lib/tasks.ts","  if (!actor.startsWith(\"ai:\")) {\n    throw new ValidationError(\"claim はAIセッション専用です\");","  if (false) {\n    throw new ValidationError(\"claim はAIセッション専用です\");","人間が claim できる"],
  ["lib/questions.ts","row.text.length > 200 ?","false ?","回答の記録に長い質問を全文添える(長さで落ちる)"],
  ["lib/tasks.ts","  if (target === \"doing\" && actor.startsWith(\"ai:\")) target = \"todo\";\n","","AIの取り消しで完了から作業中へ戻そうとして断られる"],
  ["lib/transitions.ts","existing.status === \"waiting\" && finalStatus !== \"waiting\" && finalWaitingFor","finalStatus !== \"waiting\" && finalWaitingFor","「質問:」で始まる人間の待ち相手を消す"],
  ["lib/tasks.ts","      else if (start) break;\n","","前の作業の着手まで遡る"],
  ["lib/quickparse.ts","[1-9]\\d?[dwm])$/);","[1-9]\\d{0,2}[dwm])$/);","クイック記法で台帳が断る3桁の繰り返しを通す"],
  ["lib/tasks.ts","    if ((existing as Record<string, unknown>)[k] === v) delete nonStatusDiff[k];\n","","値の変わらない欄も更新として記録する"],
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
