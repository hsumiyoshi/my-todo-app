import { mileOfTask } from "./milestones";
import { and, desc, eq, like, notInArray, or, sql } from "drizzle-orm";
import { getDb } from "./db";
import { activityLog, tasks } from "./schema";
import { archiveRequestPending, getTask, latestReviewResult, toApi, type Task } from "./tasks";
import { questionsForTask } from "./questions";
import { dependentsOf, prerequisitesOf } from "./deps";
import { pathsOfTask } from "./paths";
import { STATUS_LABEL_JA } from "./labels";
import { reportRulesMarkdown } from "./reportRules";
import { topicRulesMarkdown } from "./topicRules";
import { STEPS_LABEL, stepsNumbered } from "./stepRules";
import { CAPTURE_RULES, CAPTURE_TAG, captureInfo } from "./attachments";
import { filesBriefing } from "./files";
import { bottleneckOfTask, resolveFinished } from "./chief/bottleneck";
import { todayForAi, todayKey } from "./todayMarkRules";
import { isPenned, PEN_FOR_AI } from "./pen";

function line(label: string, value: string | null | undefined): string {
  return value ? `- ${label}: ${value}\n` : "";
}

/**
 * タスク1件を「そのままAIセッションに投入できる完全な作業指示書」として組み立てる。
 * 運用プロンプトの大半をこちらに吸収し、貼るプロンプトを1行にするための基盤。
 */
export function buildBriefing(id: string): { task: Task; markdown: string } | null {
  const task = getTask(id);
  if (!task) return null;
  const db = getDb();

  let md = `# 作業指示書 #${task.seq}: ${task.title}\n\n`;
  // 片付けを望んだらしい回答の後は、着手させずに聞き直させる(start_session を通らない起動で着手していた)
  if (archiveRequestPending(id)) {
    md += `> ⚠ 最新の回答は、人間が片付けを望んだ可能性があります。着手せず、ask_human で「Archive する」「続ける」を聞き直してください\n\n`;
  }
  // 今の詰まり(#1348・#1754)。秘書か人間が計画ごとに選んだ、先に解く段
  resolveFinished();
  const neck = bottleneckOfTask(id);
  if (neck) md += `> このタスクは、計画「${neck.planTitle}」の今の詰まりです(${neck.setBy === "chief" ? "秘書が選んだ" : "人間が決めた"}${neck.why ? `。${neck.why}` : ""})。計画の中で、先に進めるタスクです\n\n`;
  // 計画の節目(#1776)。この段が、いつまでの何のためにあるか
  const mile = mileOfTask(id);
  if (mile) md += `> このタスクは、計画の節目「${mile}」に入るタスクです。間に合わないと分かったら、日を黙って動かさず、コメントで知らせてください\n\n`;
  // この話の道筋(#1757)。やめた案と訳が残っているので、同じ検討をやり直す前に読む
  for (const l of pathsOfTask(task.seq)) md += `> この話には、道筋「${l.title}」があります(get_path の path: ${l.id})。やめた案と訳が書いてあります。人間の答えで話が進んだら、write_path で話の区切りを足してください\n\n`;
  // 今日やる(#1477)と今日の現況(#1531)。人間が今日手を付けると決めたタスク
  const today = todayForAi(task, todayKey());
  if (today) {
    const wish = today.note ? `今日やりたい事は「${today.note}」。` : "";
    const now = today.status ? `今の現況は「${today.status.text}」。` : "現況はまだありません。";
    md += `> このタスクは、人間が今日やるに入れています。${wish}${now}${today.rule}\n\n`;
  }
  md += line("ステータス", STATUS_LABEL_JA[task.status] ?? task.status);
  md += line("締切", task.dueDate);
  md += line("優先度", task.priority !== null ? `P${task.priority}` : null);
  md += line("プロジェクト", task.project);
  md += line("タグ", task.tags.length ? task.tags.map((t) => `#${t}`).join(" ") : null);
  md += line("見積り", task.estimateMin ? `${task.estimateMin}分` : null);

  if (task.aiDigest) md += `\n## AIの要約・現状(set_ai_digest で更新する)\n${task.aiDigest}\n`;
  // 手順(#666)。人間がやる動作。題名のすぐ下に出る物なので、説明より先に載せる
  if (task.steps.length) md += `\n## ${STEPS_LABEL}(人間の画面で、題名のすぐ下に出る。update_task の steps で直す)\n${stepsNumbered(task.steps)}\n`;
  if (task.description) md += `\n## 説明\n${task.description}\n`;
  if (task.acceptance) md += `\n## 受け入れ条件(これを満たしたら完了)\n${task.acceptance}\n`;
  if (task.links.length) {
    md += `\n## 関連資料\n${task.links.map((l) => `- ${l}`).join("\n")}\n`;
  }
  // 写真の取り込み(#239)。写真は get_attachments で読む
  const capture = captureInfo(id);
  if (capture.attachments.length) {
    // 写真の取り込みなら起票の決まり、頼む欄・返信・続けて依頼・質問の答えに添えた写真(#427・#430・#440)なら依頼の資料として読む
    md += task.tags.includes(CAPTURE_TAG)
      ? `\n## 写真(${capture.attachments.length}枚。get_attachments で読む)\n${CAPTURE_RULES}\n`
      : `\n## 写真(${capture.attachments.length}枚。get_attachments で読む)\n人間が頼む欄・返信・続けて依頼・質問の答えに添えた写真。依頼や返信の資料として読む(写真から起票はしない)。どれに添えたかは「📎 写真」の行に書いてある\n`;
  }
  // 添えられた PDF・文字のファイル(#1794)
  md += filesBriefing(id);
  if (capture.derived.length) {
    md += `\n## この取り込みから作ったタスク\n${capture.derived
      .map((d) => `- #${d.seq} ${d.title}(${STATUS_LABEL_JA[d.status] ?? d.status})`)
      .join("\n")}\n`;
  }
  if (capture.source) {
    md += `\n## 元の写真\n#${capture.source.seq} ${capture.source.title} から作った。写真 ${capture.source.photos}枚(get_attachments に #${capture.source.seq} のIDを渡すと読める)\n`;
  }

  // 依存関係。終わっていない前提があるうちは、着手せず前提の側を進めるか待つ
  const pres = prerequisitesOf(id);
  const deps = dependentsOf(id);
  const ref = (t: { seq: number | null; title: string; status: string }) =>
    `${t.seq !== null ? `#${t.seq} ` : ""}${t.title}(${STATUS_LABEL_JA[t.status] ?? t.status})`;
  if (pres.length) {
    const open = pres.filter((p) => !p.resolved);
    md += `\n## 前提タスク${open.length ? `(⚠ ${open.length}件が終わっていない。着手せず、前提の側を進めるか待つ)` : "(すべて終わっている)"}\n`;
    md += pres.map((p) => `- ${p.resolved ? "✓" : "⏳"} ${ref(p)}`).join("\n") + "\n";
  }
  if (deps.length) {
    md += `\n## このタスクを待っているタスク(終えると着手できるようになる)\n`;
    md += deps.map((d) => `- ${ref(d)}`).join("\n") + "\n";
  }

  const qs = questionsForTask(id);
  const answered = qs.filter((q) => q.answeredAt);
  const open = qs.filter((q) => !q.answeredAt);
  if (answered.length) {
    md += `\n## 過去の質問と回答\n`;
    for (const q of answered.slice(0, 5)) {
      // クローンの答え(#1261 の段3)は、人間の答えと分けて書く(本番に出す許可には数えない)
      md += `- Q: ${q.text}\n  A${q.answeredBy === "clone" ? "(秘書の答え。人間の答えではない)" : ""}: ${q.answer}\n`;
    }
  }
  if (open.length) {
    md += `\n## ⚠ 未回答の質問(回答が付くまで本作業は保留のはず)\n`;
    for (const q of open) md += `- ${q.text}\n`;
  }

  const comments = db
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "comment")))
    .orderBy(desc(activityLog.createdAt))
    .limit(10)
    .all()
    .map((c) => {
      try {
        const detail = JSON.parse(c.detail ?? "{}");
        return { actor: isPenned(detail) ? PEN_FOR_AI : c.actor, text: String(detail.text ?? ""), kind: detail.kind as string | undefined };
      } catch {
        return { actor: c.actor, text: "", kind: undefined };
      }
    })
    .filter((c) => c.text);

  // 差し戻しと完了報告はループの生命線なので、全文を専用セクションで渡す。判定はコメントの種類で行う(本文の絵文字は見ない)。
  // 差し戻しの後で承認された物は、片付いた指摘として「過去の差し戻し」に格下げする
  const rejection = comments.find((c) => c.kind === "reject");
  if (rejection) {
    md +=
      latestReviewResult(id) === "reject"
        ? `\n## ⚠ 直近の差し戻し(このフィードバックに必ず対応すること)\n${rejection.text}\n`
        : `\n## 過去の差し戻し(その後に承認済み。参考)\n${rejection.text}\n`;
  }
  const lastReport = comments.find((c) => c.kind === "report");
  if (lastReport) {
    md += `\n## 前回の完了報告(全文)\n${lastReport.text}\n`;
  }

  const others = comments.filter((c) => c !== rejection && c !== lastReport).slice(0, 5);
  if (others.length) {
    md += `\n## 直近のコメント(新しい順・全文)\n`;
    for (const c of others) {
      const body = c.text.length > 600 ? `${c.text.slice(0, 600)}…` : c.text;
      // 秘書長(#1348)のコメントは、人間の指示ではない。聞かれた事には add_comment で返す
      md += `### [${c.actor === "chief" ? "秘書(人間のコメントではない)" : c.actor}]\n${body}\n`;
    }
  }

  // 人間の自分用の覚え書き(#1792)。AI は呼ばれていないが、作業の手がかりになるので、分けて出す
  const memos = db
    .select({ detail: activityLog.detail })
    .from(activityLog)
    .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "memo")))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .limit(5)
    .all()
    .flatMap((m) => {
      try {
        const text = String(JSON.parse(m.detail ?? "{}").text ?? "");
        return text ? [text.length > 600 ? `${text.slice(0, 600)}…` : text] : [];
      } catch {
        return [];
      }
    });
  if (memos.length) md += `\n## 人間の自分用の覚え書き(あなたあてではない。返事はしない)\n${memos.map((m) => `- ${m.replace(/\n/g, "\n  ")}`).join("\n")}\n`;

  if (task.tags.length) {
    const siblings = db
      .select()
      .from(tasks)
      .where(
        and(
          notInArray(tasks.status, ["done", "archived"]),
          sql`${tasks.id} != ${id}`,
          or(...task.tags.map((t) => like(tasks.tags, `%${JSON.stringify(t)}%`)))!
        )
      )
      .limit(5)
      .all()
      .map(toApi);
    if (siblings.length) {
      md += `\n## 同じタグの進行中タスク(文脈参考)\n`;
      for (const s of siblings) {
        md += `- #${s.seq} ${s.title} (${STATUS_LABEL_JA[s.status] ?? s.status})\n`;
      }
    }
  }

  md += `\n## 進め方\n`;
  md += `1. claim_task で着手を宣言し、update_task で status を doing に(doing にすると自動で作業占有される)\n`;
  md += `2. 判断に迷ったら ask_human で質問を発行(タスクは自動で判断待ちになる)\n`;
  md += `3. 完了したら complete_task に report(何をした・受け入れ条件を満たした根拠)を付ける。報告として人間に届く\n`;
  md += `   - 人間が「完了にする」「続けて依頼する」「自分で続ける」「取り下げる」から選ぶ。日課・相談・調査も同じ(自動承認は無い)\n`;
  md += `   - 「続けて依頼する」は差し戻しとして次の start_session の rejected に届く。理由の欄が、人間が続けて頼んだ内容\n`;
  md += `   - 相談・調査・作業の別はタグで決まらない(人間は頼み方を選ばない)。依頼の中身から読み、答えを求める依頼なら答えを report にそのまま書く\n`;
  md += `   - report と同じ文を、先に add_comment で書かない(人間には同じ答えが2通届く)\n`;
  md += `   - 未回答の質問が残っていると完了できない。不要な質問は update_task で status=todo に戻すと取り下げられる\n`;
  md += `4. 勝手に削除・archived にしない\n`;
  md += reportRulesMarkdown();
  md += topicRulesMarkdown();

  return { task, markdown: md };
}
