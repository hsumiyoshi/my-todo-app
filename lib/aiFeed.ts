import { and, desc, eq, gte, inArray, isNull, like, ne, or, sql } from "drizzle-orm";
import { getDb } from "./db";
import { activityLog, questions, tasks } from "./schema";
import { aiDisplayName, DEFAULT_AI_ALIASES, getAiAliases } from "./aliases";
import { awaitingAiReply, claimActive, isReportPending, lastScheduleChangeAt, reportPendingWhere, SYSTEM_ACTOR, toApi, type Task } from "./tasks";
import { echoedReportIds } from "./reportEcho";
import { notDeferred } from "./aiView";
import { waitingItems } from "./waitOn";
import { asideItems } from "./aside";
import { deliveredAt, heldAtNight, nightView, type NightView } from "./night";
import { tidyView } from "./tidy";
import { voiceKind } from "./voiceMark";
import type { TidyView } from "./topicRules";
import { pendingSends } from "./sent";
import { latestAlertByTask, repliesToAlert } from "./alertReply";
import { CLONE_ACTOR } from "./clone/outcome";
import { purposeLines } from "./purpose";
import { fromHuman, type Pen, penOf } from "./pen";
import { readDecided, readDecisions, stripLegend, type Decision } from "./reportDecisions";

/**
 * AI画面(/ai)の材料: 呼び名のあるAIごとに、人間とのやりとりをタスク単位で並べる(#196)。
 * Desktop で3人のAIを並べて使っていた形を、アプリの中で再現する。
 * やりとり = 人間の依頼(説明)・コメント・完了報告・質問と回答・差し戻し。
 * 人間が関わっていないタスク(AIが自分で起こして書いているだけの物)は出さない(#208 のレビュー)。
 * ただし人間が選ぶ前の報告は出す。検収の画面をやめたので、ここが報告を選ぶ場になる(#268)
 */

export type FeedKind = "request" | "comment" | "report" | "question" | "reject";

export interface FeedMessage {
  key: string;
  /** "human" か "ai:<セッション名>" */
  actor: string;
  /** 文を書いた印(lib/pen.ts)。書いた人の名前だけを変えて出す */
  penned?: Pen;
  kind: FeedKind;
  text: string;
  at: string;
  /** kind=question の時だけ。answeredBy は答えた人("human" か、クローンの段3の "clone")。答えが無ければ null */
  question?: {
    id: number;
    options: string[];
    answer: string | null;
    answeredBy?: string | null;
    /** AI の案(#1338)。勧める選択肢の文と、なぜ勧めるかの1行。付いていない質問は null */
    aiPick?: string | null;
    aiPickReason?: string | null;
    /** 本人だけ(#1336)。クローンと秘書長が答えない質問 */
    humanOnly?: boolean;
    nextDay?: boolean;
  };
  /** kind=report の時だけ。報告に付いた「決める事」と選択肢(#1625)。無い報告は付けない */
  decisions?: Decision[];
  /** 報告に書いた「最後に決まった事」(#1744)。頭の地図に残る文なので、人間が報告と一緒に確かめる */
  decided?: string;
}

/**
 * 誰の番か。ask=質問に答える review=AIの報告を見て、完了にするか選ぶ released=名指しが外れて誰も拾っていない
 * ai=AIの番(返事待ち・作業中) later=予定日まで誰も動かない(#274) done=終わった(完了にした物と、#268 より前の自動承認)
 * yours=人間の担当で開いている(「自分で続ける」で引き取った物など。AIは動かない。#306)
 * replied=報告に人間がコメントで返し、AIの返事を待っている(#714)。選ぶのは人間のままで、AIが返すと review に戻る
 * aside=人間が「あとで」にしまった(#998)。AI か人間が書くか、次の朝になると元の番に戻る。元の番は heldPhase に残す
 */
export type FeedPhase = "ask" | "review" | "replied" | "released" | "waiting" | "ai" | "later" | "done" | "yours" | "aside";

/** 「あとで」にしまえる番(#998)。待っている・予定日待ち・自分で続ける・完了は、元からたたんである */
export const ASIDE_FROM: readonly FeedPhase[] = ["ask", "review", "replied", "released", "ai"];
/** あなたの番(上限と窓に関係なく出す番) */
const YOUR_TURN: readonly FeedPhase[] = ["ask", "review", "replied", "released"];

export interface FeedThread {
  task: Task;
  /** 古い順。最後の MAX_MESSAGES 件(未回答の質問は必ず含める) */
  messages: FeedMessage[];
  /** 省いた古いやりとりの数 */
  earlier: number;
  lastAt: string;
  /** AIの最後の発言の時刻(未読の判定に使う) */
  lastAiAt: string | null;
  /** AIの最後の発言が人間に届いた時刻(新着の印に使う)。夜に預かった物は朝7時、ほかは書いた時刻(#1748) */
  newAt: string | null;
  /** 選ぶ前の報告に付いた、題名の案と、合流した元のタスク(#1743)。無ければ null */
  tidy?: TidyView | null;
  /** 人間の最後の発言の時刻(返した後は未読にしない) */
  lastHumanAt: string | null;
  openQuestionId: number | null;
  /** 何のためのタスクか(#1625)の1行。無ければ null */
  purpose: string | null;
  /** AIが報告を出して、人間がまだ「完了にする」などを選んでいない */
  needsReview: boolean;
  phase: FeedPhase;
  /** ここからの返信が、このAIの作業キューに届くか(AI担当で、名指しがこのAIか無い物) */
  canReply: boolean;
  /** AIが受け取ったか(占有したか、人間の最後の発言より後に書いたか) */
  started: boolean;
  /** このAIが今占有して作業しているか。「AIが作業中」はこの時だけ出す(#275) */
  working: boolean;
  /** やりとりの数(省いた古い物も含む)。続けて依頼した数・質問の数も添える(#338) */
  counts: { total: number; rejects: number; questions: number };
  /**
   * 待っている物(#460)。あなたの番の項目が、終わっていない前提(手続き)を待っている時の、前提の番号。
   * phase は "waiting" になり、heldPhase に元の番(質問・報告・名指し外れ)を残す
   */
  waitingOn?: number[];
  heldPhase?: FeedPhase;
  /** 「声で話す」の印(#1852)。返事を待つ質問か報告にだけ付く */
  voice?: boolean;
  /** 「あとで」にしまった物(#998)が、次の朝に戻る時刻 */
  asideUntil?: string;
}

export interface FeedColumn {
  id: string;
  label: string;
  /** 「頼む」欄で作るタスクに付けるプロジェクト(このAIへの名指しで一番多い物) */
  project: string | null;
  /** このAIが最後に台帳を動かした時刻 */
  lastActiveAt: string | null;
  /**
   * 人間のコメント・続けての依頼に、このAIがまだ返していない物(#814 の D)。since はいちばん古い物を書いた時刻。
   * 外から返事の遅れを見るため。通知は足さない(#359・#640)。無ければ null
   */
  waiting: { count: number; since: string } | null;
  threads: FeedThread[];
  /** 上限で出さなかったスレッドの数 */
  more: number;
}

export const FEED_DAYS = 21;
export const MAX_THREADS = 25;
export const MAX_MESSAGES = 4;

/** 画面に出すAIの並び。既定の3人は 事業・プライベート・開発 の順、ほかは後ろ */
export function feedAis(): { id: string; label: string }[] {
  const aliases = getAiAliases();
  const order = ["claude-code:haruki", "claude-code:private", "claude-code:app-dev"].filter((id) => id in DEFAULT_AI_ALIASES);
  const ids = Object.keys(aliases).sort((a, b) => rank(order, a) - rank(order, b) || a.localeCompare(b));
  return ids.map((id) => ({ id, label: aliases[id] }));
}
const rank = (order: string[], id: string) => (order.includes(id) ? order.indexOf(id) : order.length);

function parseDetail(detail: string | null): { text?: string; kind?: string; releasedAssignee?: string | null; decisions?: unknown; decided?: unknown; to?: unknown; cross?: unknown } {
  try {
    const v = JSON.parse(detail ?? "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

function parseOptions(raw: string | null): string[] {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

/** このAIへの名指しで一番多いプロジェクト(直近90日)。無ければ null */
export function homeProject(aiId: string, now = Date.now()): string | null {
  const since = new Date(now - 90 * 86_400_000).toISOString();
  const row = getDb()
    .select({ project: tasks.project, n: sql<number>`count(*)` })
    .from(tasks)
    .where(and(eq(tasks.assigneeId, aiId), sql`${tasks.project} IS NOT NULL`, gte(tasks.createdAt, since)))
    .groupBy(tasks.project)
    .orderBy(sql`count(*) DESC`)
    .limit(1)
    .get();
  return row?.project ?? null;
}

const OPEN = (status: string) => status !== "done" && status !== "archived";

/**
 * 1人のAIの列。now はテストで時刻を固定するため。
 * held は、夜の間に預かっているタスク(#1748)。人間の画面だけに渡し、列から外す(件数は画面の帯に出す)
 */
export function aiFeedColumn(aiId: string, label: string, now = Date.now(), night?: NightView): FeedColumn {
  const db = getDb();
  const since = new Date(now - FEED_DAYS * 86_400_000).toISOString();
  const actor = `ai:${aiId}`;

  // ---- 候補を集める(題名や本文はまだ読まない) ----
  const ids = new Set<string>();
  const add = (rows: { id: string }[]) => rows.forEach((r) => ids.add(r.id));
  // 人間がこのAIに頼んだ物(返事がまだでも、頼んだことが見えるように)。終わっていない物は窓に関係なく出す。
  // 日課の次回分(system の起票)も候補に入れる。差し戻しを引き継いだ回が、どの列にも出なかった(26回目)
  add(
    db
      .select({ id: tasks.id })
      .from(tasks)
      .where(
        and(
          eq(tasks.assigneeId, aiId),
          inArray(tasks.createdBy, ["human", SYSTEM_ACTOR]),
          sql`(${tasks.status} NOT IN ('done','archived') OR ${tasks.updatedAt} >= ${since})`
        )
      )
      .all()
  );
  // このAIの名指しで、人間が選ぶ前の報告は、誰が起票・完了しても出す。
  // AIが起票して別のAIを名指しし、3人目のAIが完了した報告が、どの列にも出なかった(26回目)
  add(
    db
      .select({ id: tasks.id })
      .from(tasks)
      .where(
        and(
          eq(tasks.assigneeType, "ai"),
          eq(tasks.assigneeId, aiId),
          reportPendingWhere()
        )
      )
      .all()
  );
  // このAIが占有している物・完了した物(共有プールから拾った依頼)
  add(db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.claimedBy, actor), ne(tasks.status, "archived"))).all());
  add(db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.completedBy, actor), gte(tasks.completedAt, since))).all());
  // 人間が選ぶ前の報告(報告待ち。#459)は窓に関係なく出す
  add(db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.reportedBy, actor), reportPendingWhere())).all());
  // このAIが書いた・聞いた物
  add(
    db
      .select({ id: activityLog.taskId })
      .from(activityLog)
      .where(and(eq(activityLog.actor, actor), eq(activityLog.action, "comment"), gte(activityLog.createdAt, since)))
      .all()
  );
  // 秘書の朝の報告(#1754)から、人間がこのAIあてに書いた物。このAIがまだ何も書いていない人間の担当のタスクも、頼んだ事が見えるように
  add(
    db
      .select({ id: activityLog.taskId })
      .from(activityLog)
      .where(and(eq(activityLog.action, "comment"), eq(activityLog.actor, "human"), like(activityLog.detail, `%"to":${JSON.stringify(aiId)}%`), gte(activityLog.createdAt, since)))
      .all()
  );
  add(db.select({ id: questions.taskId }).from(questions).where(and(eq(questions.askedBy, actor), gte(questions.createdAt, since))).all());
  // 未回答の質問は窓に関係なく出す(古い質問ほど答えを待たせている)
  add(db.select({ id: questions.taskId }).from(questions).where(and(eq(questions.askedBy, actor), isNull(questions.answeredAt))).all());
  // このAIの名指しが24時間で外れた依頼(誰も拾っていないまま消えていた)
  const releasedIds = new Set(
    db
      .select({ id: activityLog.taskId })
      .from(activityLog)
      .where(and(eq(activityLog.action, "release"), like(activityLog.detail, `%"releasedAssignee":${JSON.stringify(aiId)}%`)))
      .all()
      .map((r) => r.id)
  );
  releasedIds.forEach((id) => ids.add(id));
  // 人間がこの AI あてに送り、まだ返していない物(#1792)は、窓に関係なく出す
  const sentToMe = new Set(pendingSends().filter((p) => p.to === aiId).map((p) => p.taskId));
  sentToMe.forEach((id) => ids.add(id));
  if (!ids.size) return { id: aiId, label, project: homeProject(aiId, now), lastActiveAt: lastActive(actor), waiting: null, threads: [], more: 0 };

  const idList = [...ids];
  const rows = db
    .select()
    .from(tasks)
    .where(
      and(inArray(tasks.id, idList), ne(tasks.status, "archived"))
    )
    .all();
  const comments = db
    .select()
    .from(activityLog)
    .where(and(inArray(activityLog.taskId, idList), eq(activityLog.action, "comment"), ne(activityLog.actor, "system")))
    .orderBy(activityLog.createdAt, activityLog.id)
    .all();
  const qs = db.select().from(questions).where(inArray(questions.taskId, idList)).all();
  const byTask = <T extends { taskId: string }>(list: T[]) => {
    const m = new Map<string, T[]>();
    for (const x of list) m.set(x.taskId, [...(m.get(x.taskId) ?? []), x]);
    return m;
  };
  const commentsOf = byTask(comments);
  const questionsOf = byTask(qs);

  const threads: FeedThread[] = [];
  // 返事を待たせている物の、最初に書いた時刻(#814 の D)
  const waitingFrom: string[] = [];
  // あなたの番の項目のうち、手続きを待っている物(#460)。前提が終わるか、待ち始めた後に AI が書くと戻る
  const waits = waitingItems(rows.map((r) => r.id));
  // 「あとで」にしまった物(#998)。AI か人間が書くか、次の朝になると戻る
  const asides = asideItems(rows.map((r) => r.id), now);
  // 報告に人間が返し、AIの返事を待っている物(#714)。AIの番に置く。報告の選択肢は出したまま
  const replied = awaitingAiReply(rows.filter((r) => isReportPending(r)).map((r) => r.id));
  // 急ぎの知らせ(#877)の後に、人間が返した物(32回目)。人間の担当でも、知らせたAIの返事を待つ
  const alerts = latestAlertByTask();
  for (const row of rows) {
    const cs = commentsOf.get(row.id) ?? [];
    const tq = questionsOf.get(row.id) ?? [];
    const humanAsked = row.createdBy === "human" && row.assigneeType === "ai";
    const humanWrote = cs.some((c) => fromHuman(c.actor, c.detail));
    const needsReview = isReportPending(row);
    // 人間が関わっていない物(AIが自分で起こした作業の途中経過だけ)は出さない。報告は人間が選ぶので出す
    if (!humanAsked && !humanWrote && tq.length === 0 && !needsReview) continue;
    // 名指しが外れて共有プールにいる物だけ。人間が自分の担当にした物と、答えただけで担当が人間に戻った物(#823)は外す。
    // 人間が担当にしても「名指しが外れ、誰も拾っていません」と出し、あなたの番に数えていた(#832)
    const released = releasedIds.has(row.id) && row.assigneeType === "ai" && !row.assigneeId && OPEN(row.status) && !row.claimedBy;
    const mine =
      row.assigneeId === aiId ||
      row.claimedBy === actor ||
      row.completedBy === actor ||
      row.reportedBy === actor ||
      released ||
      tq.some((q) => q.askedBy === actor) ||
      cs.some((c) => c.actor === actor || (c.actor === "human" && parseDetail(c.detail).to === aiId));
    if (!mine) continue;
    // 担当のAIが決まっている物は、そのAIの列にだけ出す。
    // 前に書いたAIの列にも残り、そこでは別のAIの番なのに「受け取り待ち」と出ていた(#210)
    const owner =
      row.assigneeType === "ai" && row.assigneeId ? row.assigneeId : row.claimedBy?.startsWith("ai:") ? row.claimedBy.slice(3) : null;
    // 担当でない AI あてに送った物(#1792)は、返すまで、送り先の列にも出す
    const sentHere = sentToMe.has(row.id);
    if (owner && owner !== aiId && !sentHere) continue;

    // 担当でない AI とのやりとりは、担当の AI の列では、読めるだけにする(片方の返事で、もう片方の返事待ちを消さない)
    const elsewhere = new Set<string>();
    // 「読みました」の印(#1792)。返事として見せず、聞いた時刻だけに数える
    const readAt: string[] = [];
    const msgs: FeedMessage[] = [];
    // 依頼の題名は見出しに出るので、説明だけを依頼として出す(題名を2回読ませていた)
    if (humanAsked && row.description?.trim()) {
      msgs.push({ key: "req", actor: "human", kind: "request", text: row.description.trim(), at: row.createdAt });
    }
    // 報告と同じ文の先のコメントは出さない(同じ答えが2通並んでいた。#270)
    const echoed = echoedReportIds(cs);
    for (const c of cs) {
      const d = parseDetail(c.detail);
      // 回答は質問の欄に添えて出す。取り下げ・台帳の注記は、やりとりではないので出さない
      if (d.kind === "answer" || d.kind === "withdraw" || d.kind === "note") continue;
      if (echoed.has(c.id)) continue;
      // 昼の質問・報告に、夜に AI が足した分(#1748)。昼の分だけを出す
      if (night?.kept.has(row.id) && heldAtNight(night, row.id, c.actor, c.createdAt)) continue;
      if (d.kind === "read") {
        readAt.push(c.createdAt);
        continue;
      }
      if (d.cross === true && (c.actor === "human" ? d.to !== aiId : c.actor !== actor)) elsewhere.add(`c${c.id}`);
      const kind: FeedKind = d.kind === "report" ? "report" : d.kind === "reject" ? "reject" : "comment";
      const decisions = kind === "report" ? readDecisions(d.decisions) : [];
      msgs.push({
        key: `c${c.id}`,
        // 声の会話の AI が人間の頼みとして書いた物(#1848)は、人間の側に並べ、AI の番にする
        actor: fromHuman(c.actor, d) ? "human" : c.actor,
        kind,
        // 記号の意味は AI のための文(#1625)。人間の画面には、短い返事だけを出す
        text: kind === "reject" ? stripLegend(String(d.text ?? "")) : String(d.text ?? ""),
        at: c.createdAt,
        ...(penOf(d) ? { penned: penOf(d)! } : {}),
        ...(decisions.length ? { decisions } : {}),
        ...(kind === "report" && readDecided(d.decided) ? { decided: readDecided(d.decided)! } : {}),
      });
    }
    let openQuestion: FeedMessage | null = null;
    for (const q of tq) {
      if (night?.kept.has(row.id) && heldAtNight(night, row.id, q.askedBy, q.createdAt)) continue;
      const m: FeedMessage = {
        key: `q${q.id}`,
        actor: q.askedBy,
        kind: "question",
        text: q.text,
        at: q.createdAt,
        question: {
          id: q.id,
          options: parseOptions(q.options),
          answer: q.answeredAt ? q.answer : null,
          answeredBy: q.answeredAt ? q.answeredBy : null,
          aiPick: q.aiPick,
          aiPickReason: q.aiPickReason,
          humanOnly: q.humanOnly,
          nextDay: q.nextDay,
        },
      };
      if (!q.answeredAt) openQuestion = m;
      msgs.push(m);
    }
    // 同じ時刻なら依頼を先に置く(起票と同じ瞬間に書かれたコメントより前)
    msgs.sort((a, b) => a.at.localeCompare(b.at) || Number(b.kind === "request") - Number(a.kind === "request") || a.key.localeCompare(b.key));
    const lastAt = msgs.length ? msgs[msgs.length - 1].at : row.updatedAt;
    const aiMsgs = msgs.filter((m) => m.actor.startsWith("ai:") && !elsewhere.has(m.key));
    const humanMsgs = msgs.filter((m) => m.actor === "human" && !elsewhere.has(m.key));
    // 回答も人間の発言として数える(答えた後に、質問を未読として出さない)。クローンの答え(#1261 の段3)も、人間の側の答えとして数える
    const answeredAt = tq.filter((q) => q.answeredAt && (q.answeredBy === "human" || q.answeredBy === CLONE_ACTOR)).map((q) => q.answeredAt!);
    const lastHumanAt = [...humanMsgs.map((m) => m.at), ...answeredAt].sort().pop() ?? null;
    const lastAiAt = aiMsgs.length ? aiMsgs[aiMsgs.length - 1].at : null;
    // AI が最後に聞いた時刻。「読みました」の印も数える(新しい返事の印には数えない)
    const heardAt = [lastAiAt ?? "", ...readAt].sort().pop() || null;
    // このAIが急ぎの知らせを出した後に、人間がコメントで返し、AIがまだ書いていない(人間の担当でもAIの番。32回目)
    const alert = alerts.get(row.id);
    const lastHumanComment = humanMsgs.filter((m) => m.kind === "comment").map((m) => m.at).pop();
    const alertAwaiting = !!lastHumanComment && alert?.actor === actor && repliesToAlert(alert, lastHumanComment) && (heardAt ?? "") < lastHumanComment;
    // 人間がこの AI あてに送り、まだ返していない物(#1754・#1777・#1792)は、担当や完了に関わらず、この AI の番
    const turn: FeedPhase = sentHere
      ? "ai"
      : needsReview
      ? replied.has(row.id)
        ? "replied"
        : "review"
      : row.status === "done"
        ? "done"
        : openQuestion
          ? "ask"
          : released
            ? "released"
            : humanOwned(row) && !alertAwaiting
              ? "yours"
              : !alertAwaiting && waitsForDate(row, lastSaidAt(humanMsgs, answeredAt), heardAt)
                ? "later"
                : "ai";
    // あなたの番(質問・報告・名指し外れ)のうち、手続きを待っている物は「待っている」へ(#460)
    const wait = ["ask", "review", "released"].includes(turn) ? waits.get(row.id) : undefined;
    // 「あとで」にしまった物(#998)。手続きを待っている物は「待っている」を先にする(元からたたんである)
    const aside = !wait && ASIDE_FROM.includes(turn) ? asides.get(row.id) : undefined;
    const phase: FeedPhase = wait ? "waiting" : aside ? "aside" : turn;
    // 夜の間に AI が書いた物は、朝7時まで出さない(#1748)
    if (night?.held.has(row.id) && phase !== "done") continue;
    // 最後の4件に、未回答の質問を必ず含める(後ろのコメントに押し出されて、選択肢が消えていた)
    let shown = msgs.slice(-MAX_MESSAGES);
    if (openQuestion && !shown.includes(openQuestion)) shown = [openQuestion, ...shown.slice(1)];
    // 人間が最後に書いた(依頼・返信・差し戻し・回答)後に、AIが受け取ったか
    const humanLast = [humanAsked ? row.createdAt : "", lastHumanAt ?? ""].sort().pop()!;
    // 返事の遅れ(#814 の D): AIの番で、AIの最後の発言より後に人間がコメントか続けての依頼を書いた物。最初に書いた時刻から数える
    if (turn === "ai" || turn === "replied") {
      const from = msgs.find((m) => m.actor === "human" && (m.kind === "comment" || m.kind === "reject") && !elsewhere.has(m.key) && m.at > (heardAt ?? ""))?.at;
      if (from) waitingFrom.push(from);
    }
    threads.push({
      task: toApi(row),
      messages: shown,
      earlier: Math.max(0, msgs.length - shown.length),
      lastAt: lastAt > row.createdAt ? lastAt : row.createdAt,
      lastAiAt,
      newAt: lastAiAt && deliveredAt(lastAiAt),
      lastHumanAt,
      openQuestionId: openQuestion?.question?.id ?? null,
      purpose: null,
      needsReview,
      phase,
      // 報告待ちは人間が選ぶ番。返信は「続けて依頼する」で届ける
      canReply: row.assigneeType === "ai" && (!row.assigneeId || row.assigneeId === aiId) && OPEN(row.status) && !needsReview,
      // 状態が作業中なだけでは受け取りに数えない。人間が作業中にした物や、作業中のまま置かれた物があった(#275)
      started: !!row.claimedBy?.startsWith("ai:") || (!!heardAt && heardAt > humanLast),
      working: row.claimedBy === actor && claimActive(row),
      counts: { total: msgs.length, rejects: msgs.filter((m) => m.kind === "reject").length, questions: tq.length },
      ...(wait ? { waitingOn: wait.on, heldPhase: turn } : {}),
      ...(aside ? { heldPhase: turn, asideUntil: aside.until } : {}),
      // 報告に付いた題名の案と、合流した元のタスク(#1743)
      ...(needsReview ? { tidy: tidyView(row) } : {}),
      ...(voiceKind(row) ? { voice: true } : {}),
    });
  }

  // 人間の番(質問・検収・名指し外れ)は上限と窓に関係なく出す。残りは新しい順に上限まで
  // 報告に返した物(#714)も、選ぶまでは人間の判断が残るので、上限と窓に関係なく出す
  // 「あとで」にしまった物(#998)も出す。人間が自分でしまった物で、あなたの番の数からも外すので、見失わないように
  const pinned = threads.filter((t) => YOUR_TURN.includes(t.phase) || t.phase === "waiting" || t.phase === "aside");
  const rest = threads
    .filter((t) => !pinned.includes(t))
    .filter((t) => t.lastAt >= since || ((t.phase === "ai" || t.phase === "later") && OPEN(t.task.status)))
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  const room = Math.max(0, MAX_THREADS - pinned.length);
  const list = [...pinned, ...rest.slice(0, room)].sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  // 何のため(#1625)は、出す物だけ、まとめて読む
  const purposes = purposeLines(list.map((t) => t.task));
  for (const t of list) t.purpose = purposes.get(t.task.id) ?? null;
  const waiting = waitingFrom.length ? { count: waitingFrom.length, since: waitingFrom.sort()[0] } : null;
  return { id: aiId, label, project: homeProject(aiId, now), lastActiveAt: lastActive(actor), waiting, threads: list, more: Math.max(0, rest.length - room) };
}

/**
 * 人間の担当で開いている物。「自分で続ける」で引き取った報告(#279)が「AIの番」に出ていた(#306)。
 * 人間担当へのコメントはAIに届かないので、AIは動かない。ただしAIが占有して手伝っている間は、AIの番のまま
 */
function humanOwned(row: typeof tasks.$inferSelect): boolean {
  return OPEN(row.status) && row.assigneeType === "human" && !(row.claimedBy?.startsWith("ai:") && claimActive(row));
}

/** 起票の後に人間が書いた最後の時刻(返信・差し戻し・回答)。依頼の本文は、予定日に着手すればよいので数えない */
function lastSaidAt(humanMsgs: FeedMessage[], answeredAt: string[]): string | null {
  return [...humanMsgs.filter((m) => m.kind !== "request").map((m) => m.at), ...answeredAt].sort().pop() ?? null;
}

/**
 * 予定日が先で、AIが返すべき人間の発言も無い物(#274)。
 * 予定日を先にして保留した物(#108)や、来月の日課(#129)が「AIが作業中」と出続けていた。
 * セッションの欄と同じく、予定日を決めた後の人間の発言にAIがまだ返していなければ、AIの番に残す(#212)。
 * AIが占有して作業している物も、AIの番に残す
 */
function waitsForDate(row: typeof tasks.$inferSelect, lastSaid: string | null, lastAiAt: string | null): boolean {
  if (!OPEN(row.status) || notDeferred(row)) return false;
  if (row.claimedBy?.startsWith("ai:") && claimActive(row)) return false;
  const unheard = !!lastSaid && (!lastAiAt || lastAiAt < lastSaid) && lastSaid > (lastScheduleChangeAt(row.id) ?? "");
  return !unheard;
}

/** そのAIが最後に台帳を動かした時刻 */
function lastActive(actor: string): string | null {
  const row = getDb()
    .select({ at: activityLog.createdAt })
    .from(activityLog)
    .where(eq(activityLog.actor, actor))
    .orderBy(desc(activityLog.createdAt))
    .limit(1)
    .get();
  return row?.at ?? null;
}

/** 全部の列。night を付けると、夜の間に預かっている物を外す(人間の画面だけ。AI には全部返す) */
export function aiFeed(now = Date.now(), opts: { night?: boolean } = {}): FeedColumn[] {
  const night = opts.night ? nightView(now) : undefined;
  const named = feedAis();
  const known = new Set(named.map((a) => a.id));
  // 呼び名の無いAIでも、人間の番(選ぶ前の報告・未回答の質問)があれば列を出す。
  // 検収の画面をやめたので、ここに出さないと「あなたの番」の数だけ残り、選ぶ場が無かった(#268)
  const aliases = getAiAliases();
  const extra = pendingAis()
    .filter((id) => !known.has(id))
    .sort()
    .map((id) => ({ id, label: aiDisplayName(id, aliases) }));
  return [...named, ...extra].map(({ id, label }) => aiFeedColumn(id, label, now, night));
}

/** 人間の番がある列のAI。列は担当のAI(名指し)を優先し、無ければ完了・質問したAI(aiFeedColumn の owner と同じ) */
function pendingAis(): string[] {
  const db = getDb();
  const ids = new Set<string>();
  const ownerOf = (row: { assigneeType: string | null; assigneeId: string | null }, actor: string) =>
    row.assigneeType === "ai" && row.assigneeId ? row.assigneeId : actor.slice(3);
  const reports = db
    .select({ assigneeType: tasks.assigneeType, assigneeId: tasks.assigneeId, reportedBy: tasks.reportedBy })
    .from(tasks)
    .where(and(reportPendingWhere(), like(tasks.reportedBy, "ai:%")))
    .all();
  for (const r of reports) ids.add(ownerOf(r, r.reportedBy!));
  const asks = db
    .select({ assigneeType: tasks.assigneeType, assigneeId: tasks.assigneeId, askedBy: questions.askedBy })
    .from(questions)
    .innerJoin(tasks, eq(tasks.id, questions.taskId))
    .where(and(isNull(questions.answeredAt), like(questions.askedBy, "ai:%")))
    .all();
  for (const q of asks) ids.add(ownerOf(q, q.askedBy));
  return [...ids];
}
