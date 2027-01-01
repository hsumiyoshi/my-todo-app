/**
 * AIセッションから台帳がどう見えるか(start_session の中身)を1か所で決める。
 *
 * 1つのタスクは1つの欄にだけ出す。欄の優先順は
 * inProgress > rejected > answered > needsResponse > delegatedTodo > stale。
 * 以前は欄ごとに独立に計算していたため、同じタスクが「差し戻し」と「回答あり」の両方に出て、
 * AIが同じタスクを二度完了しようとした。
 *
 * 不変条件(tests/ledger.test.ts): 着手できる未完了のAI担当は、どこかの欄に必ず出る
 */
import type { Actor } from "./auth";
import { isWaitingOn, placeOf } from "./place";
import { openPrerequisiteMap } from "./deps";
import { reportedByMine } from "./transitions";
import { CLONE_ACTOR } from "./clone/outcome";
import { pendingSends, sentCall, sentOwner } from "./sent";
export { reportedByMine };
import {
  AI_UNSTARTED_DUE_WINDOW_DAYS,
  claimActive,
  archiveRequestPending,
  humanTookOver,
  isReportPending,
  priorSessionInstructions,
  latestCommentByTask,
  humanThreadByTask,
  humanChangesSince,
  latestReportAt,
  silentHumanTurn,
  unrepliedInstructions,
  latestRejectionByTask,
  lastScheduleChangeAt,
  relaysSince,
  startedAt,
  listAnswered,
  listNeedsResponse,
  listRejectedOpen,
  listTasks,
  STALE_BUNDLE,
  STALE_KIND_LABELS,
  staleTasks,
  todayStr,
  type Task,
} from "./tasks";

/**
 * 担当スコープ: 呼び出し元セッションのタスクか。
 * assigneeId 未設定は共有プール(誰でも)。人間担当は対象外にしない(停滞の表示などで使う)
 */
export function forMe(task: { assigneeType: string; assigneeId: string | null }, me: Actor): boolean {
  if (task.assigneeType !== "ai") return true;
  if (!task.assigneeId) return true;
  return `ai:${task.assigneeId}` === me;
}

/**
 * 担当が、自分の作業用の子(#814 の C。「自分の名前-札」)のタスクか(#1665)。
 * 子は報告すると終わる事が多く、子の名指しの物に人間が書いた事(差し戻し・コメント・回答)を読む者がいなかった。
 * 人間が何も書いていない委任は、子がこれから始める物なので、この条件では拾わない(delegatedTodo は forMe のまま)
 */
export function childAssigned(task: { assigneeType: string; assigneeId: string | null }, me: Actor): boolean {
  return task.assigneeType === "ai" && !!task.assigneeId && reportedByMine(`ai:${task.assigneeId}`, me);
}

/**
 * 浮上日が未来のタスクは「その日から着手」の意思表示なので、まだ着手対象ではない。
 * ただし締切が今日以前なら先送りより締切を優先して見せる(先送りしたまま締切を過ぎると、誰の欄にも出なかった)
 */
export function notDeferred(task: { scheduledDate: string | null; dueDate?: string | null }): boolean {
  const today = todayStr();
  if (task.dueDate && task.dueDate <= today) return true;
  return !(task.scheduledDate && task.scheduledDate > today);
}

/** 他のセッションが作業占有中か */

export function heldByOther(task: { claimedBy: string | null; claimedAt: string | null }, me: Actor): boolean {
  return !!task.claimedBy && task.claimedBy !== me && claimActive(task);
}

/**
 * 共有プールで順番待ちのAI委任の件数。前提待ちの物は、着手できないので数えない
 * (ホームの「AI待ち」と queueLength が、前提待ちまで順番待ちに数えていた)
 */
export function queueLengthOf(list: (Parameters<typeof isQueued>[0] & { id: string })[], blocked = openPrerequisiteMap()): number {
  return list.filter((t) => isQueued(t) && !blocked.has(t.id)).length;
}

/**
 * 共有プールで順番待ちのAI委任か(停滞ではない)。
 * start_session の queueLength とホームの「AI待ち」の件数を、同じ条件で数える
 */
export function isQueued(task: {
  assigneeType: string;
  assigneeId: string | null;
  status: string;
  scheduledDate: string | null;
  dueDate?: string | null;
  waitingFor?: string | null;
  /** 完了した後のやり取り(#1816)の途中。作業の委任ではない */
  talk?: unknown;
  claimedBy: string | null;
  claimedAt: string | null;
}): boolean {
  return (
    task.assigneeType === "ai" &&
    task.status === "todo" &&
    !task.talk &&
    !isWaitingOn(task) &&
    !task.assigneeId &&
    notDeferred(task) &&
    !claimActive(task)
  );
}

function addDaysStr(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString("sv-SE");
}

export interface ViewItem {
  id: string;
  seq: number | null;
  title: string;
  status: string;
  task: Task;
  /** 欄ごとの補足(差し戻し理由・回答本文・人間のコメント・停滞の種類) */
  detail?: Record<string, unknown>;
}

export interface SessionView {
  buckets: {
    inProgress: ViewItem[];
    rejected: ViewItem[];
    answered: ViewItem[];
    needsResponse: ViewItem[];
    delegatedTodo: ViewItem[];
    stale: ViewItem[];
  };
  /** 共有プールで順番待ちのAI委任(停滞ではない) */
  queueLength: number;
  /** 人間側の停滞の件数(AIには中身を渡さない) */
  humanStaleCount: number;
}

export function sessionView(me: Actor): SessionView {
  const seen = new Set<string>();
  // 片付けを望んだらしい回答の印は、どの欄に出ても付ける(欄ごとに足していて、差し戻しの欄では落ちていた)
  const item = (task: Task, detail?: Record<string, unknown>): ViewItem => ({
    id: task.id,
    seq: task.seq,
    title: task.title,
    status: task.status,
    task,
    detail: archiveRequestPending(task.id) ? { ...(detail ?? {}), archiveRequested: true } : detail,
  });
  /** 先に入った欄を優先し、同じタスクを後ろの欄に出さない */
  const take = (task: Task) => {
    if (seen.has(task.id)) return false;
    seen.add(task.id);
    return true;
  };
  /** やり直し・回答・返信の欄に共通の条件: 自分の担当範囲・先送り中でない・他人が作業中でない */
  const actionable = (t: Task) => forMe(t, me) && notDeferred(t) && !heldByOther(t, me);
  /**
   * 先送り中でも、予定日を決めた後に人間が書いた物(コメント・回答・差し戻し)には返事をさせる(#212)。
   * 予定日の先のタスクへのコメントが、予定日まで誰にも届かなかった。
   * 書いた後に先送りした物は「後でやる」なので出さない(A9・R14-10)。着手は予定日まで待たせる(deferredUntil)
   */
  const heardAfterDeferral = (t: Task, humanAt: string | null | undefined) =>
    !notDeferred(t) && !!humanAt && humanAt > (lastScheduleChangeAt(t.id) ?? "");
  // 担当が作業用の子の物も、受付の親に届ける(#1665。先に返すか着手した方で、両方の欄から消える)
  const respondable = (t: Task, humanAt: string | null | undefined) =>
    (forMe(t, me) || childAssigned(t, me)) && !heldByOther(t, me) && (notDeferred(t) || heardAfterDeferral(t, humanAt));
  const deferral = (t: Task) => (notDeferred(t) ? {} : { deferredUntil: t.scheduledDate });

  // 欄は1つでも、作業中や差し戻し中に人間が書いた指示・回答は落とさない(本文を添える)
  const latest = latestCommentByTask();
  // AIの最後の発言より後の人間の発言。連投・重ねた質問の回答を最新1件に絞らずに添える
  const thread = humanThreadByTask();
  const { threads, omitted } = thread;
  const rejectedById = latestRejectionByTask();
  const humanNote = (t: Task, after?: string | null, withRejection = false): Record<string, unknown> => {
    const thread = (threads.get(t.id) ?? []).filter((c) => !after || c.at >= after);
    const many = (kind: string | undefined) => thread.filter((c) => c.kind === kind).map((c) => c.text);
    const extra: Record<string, unknown> = {
      ...(many(undefined).length > 1 ? { humanComments: many(undefined) } : {}),
      // 返事を待つ人間のコメントの件数(#814。省いた古い物を含む)。1件でも付け、読み落としに気付けるようにする
      ...(many(undefined).length > 0 ? { humanCommentCount: many(undefined).length + (omitted.get(t.id) ?? 0) } : {}),
      // 20件を超えて省いた古い発言の件数(全文は get_briefing)
      ...(omitted.get(t.id) ? { omittedComments: omitted.get(t.id) } : {}),
      ...(many("answer").length > 1 ? { answers: many("answer") } : {}),
    };
    // 作業中の日課へ引き継いだ差し戻しは rejected 欄に出ない(1欄の規則)ので、作業中の項目に添える。
    // 最新の発言に頼らず、今回の着手より後の差し戻しで決める(AIが途中経過を書くと消えていた)
    const rejection = withRejection ? rejectionSince(t) : {};
    // 区切りより後の回答・指示が1件だけの時も、最新の発言でなくても添える
    // (「自分でやる」の後に一言書き足すと回答が消え、AIが作業を続けた)
    const one = (kind: string | undefined) => {
      const list = thread.filter((x) => x.kind === kind);
      return list.length === 1 ? list[0] : undefined;
    };
    const soleAnswer = one("answer");
    const soleComment = one(undefined);
    if (soleAnswer) Object.assign(extra, { answer: soleAnswer.text, answeredAt: soleAnswer.at });
    const c = latest.get(t.id);
    // クローンの答え(#1261 の段3)は、人間の答えと同じに届ける
    const said = !!c && (c.actor === "human" || (c.actor === CLONE_ACTOR && c.kind === "answer"));
    if (!c || !said || (after && c.at < after)) {
      return { ...rejection, ...extra, ...(soleComment ? { humanComment: soleComment.text, humanCommentAt: soleComment.at } : {}) };
    }
    if (c.kind === "answer") {
      return { ...(soleComment ? { humanComment: soleComment.text, humanCommentAt: soleComment.at } : {}), answer: c.text, answeredAt: c.at, ...rejection, ...extra };
    }
    if (c.kind === "reject" || c.kind === "withdraw") {
      // 差し戻し・取り下げの直前に書いた指示が1件だけなら、それも添える
      const untyped = many(undefined);
      return { ...rejection, ...extra, ...(untyped.length === 1 ? { humanComment: untyped[0] } : {}) };
    }
    return { humanComment: c.text, humanCommentAt: c.at, ...rejection, ...extra };
  };
  // 人間が「AI に送る」で、この AI あてに書き、まだ返していない物(#1792)。作業用の子には、受付の親あての物も見せる
  const sent = pendingSends();
  const sentToMe = new Map(sent.filter((p) => p.to === sentOwner(me)).map((p) => [p.taskId, p]));
  /**
   * 作業中・差し戻し・回答の欄が先に取ったタスクに、この AI あてに送られた文と時刻を添える(#1916)。
   * 1つのタスクは1つの欄にだけ出すので、送った物を届ける needsResponse には入らず、どの欄にも文が出なかった。
   * 担当でない AI あての文(cross)は、humanNote が見ない。担当にも届く物は humanNote にもあるので、時刻と文で1つにする。
   * この欄を見ているほかの AI には添えない(送り先の AI だけが返す)
   */
  const withSent = (t: Task, after: string | null | undefined, note = humanNote(t, after)): Record<string, unknown> => {
    const p = sentToMe.get(t.id);
    if (!p) return note;
    const own = (threads.get(t.id) ?? []).filter((c) => !c.kind && (!after || c.at >= after));
    const both = new Map([...own, ...p.texts.map((text, i) => ({ text, at: p.ats[i] }))].map((c) => [`${c.at} ${c.text}`, c]));
    const list = [...both.values()].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    const last = list[list.length - 1];
    return {
      ...note,
      humanComment: last.text,
      humanCommentAt: last.at,
      ...(list.length > 1 ? { humanComments: list.map((c) => c.text) } : {}),
      humanCommentCount: list.length + (omitted.get(t.id) ?? 0),
      sentToYou: true,
    };
  };
  const rejectionSince = (t: Task): Record<string, unknown> => {
    const start = startedAt(t.id);
    const r = rejectedById.get(t.id);
    return r && start && r.at >= start ? { rejection: r.text, rejectedAt: r.at } : {};
  };

  // 人間担当でも、自分が占有して作業中にした物は自分の作業中に出す
  const inProgress = listTasks({ statuses: ["doing"] })
    .filter((t) => t.claimedBy === me && claimActive(t))
    .filter(take)
    .map((t) => {
      // 着手の後に人間が書き換えた欄(受け入れ条件・説明など)。get_briefing で読み直す
      const start = startedAt(t.id);
      const changed = humanChangesSince(t.id, start);
      // 添える発言も着手より後に限る(着手前の古い自分用メモまで「作業中に届いた指示」に出ていた)
      // 人間担当を手伝う占有の後で、人間が自分で作業中にした(手伝いのAIが黙って続けていた。外すかは D42)
      // 比べるのは claim の記録の時刻(占有の時刻はAIのコメントで延び、AIが読む前に印が消えた)
      const humanStarted = t.assigneeType !== "ai" && humanTookOver(t.id, me);
      // 前のセッションへの指示で、まだ誰も返していない物も添える(着手より前なので作業中の欄に出なかった)
      const earlier = priorSessionInstructions(t.id, me, start);
      // 占有中に、ほかのAIが書いた申し送り(#275。返事は要らない)
      const relays = relaysSince(t.id, me, start);
      return item(t, {
        claimedAt: t.claimedAt,
        ...withSent(t, start, humanNote(t, start, true)),
        ...(earlier.length ? { earlierInstructions: earlier } : {}),
        ...(relays.length ? { otherAiComments: relays } : {}),
        ...(changed.length ? { changedFields: changed } : {}),
        ...(humanStarted ? { humanStarted: true } : {}),
      });
    });

  // 人間担当の差し戻しは、完了したセッション(と、その子に任せた親。#872)にだけ届ける
  const rejected = listRejectedOpen()
    .filter((r) => respondable(r.task, r.rejectedAt) && (r.task.assigneeType === "ai" || reportedByMine(r.completedBy, me)) && take(r.task))
    // 差し戻しの直前(完了報告の後)に書いた指摘も添える(理由に「コメント参照」と書かれると、指摘が届かなかった)
    .map((r) =>
      item(r.task, {
        reason: r.reason,
        rejectedAt: r.rejectedAt,
        // 前に報告したAI(#596)。名指しの無い委任の差し戻しは、どのAIの欄にも出る。
        // メール由来の Todo が共有プールを通るようになり、報告していないAIまで続きを書くおそれが出た
        ...(r.completedBy ? { reportedBy: r.completedBy } : {}),
        ...deferral(r.task),
        ...withSent(r.task, latestReportAt(r.task.id) ?? r.rejectedAt),
        // 作業中に書かれて返事の無い指示も添える(報告で発言の区切りが切れ、届かなかった)
        ...(() => {
          // 完了報告より後の指摘は humanComment で届けるので、報告より前に限る(同じ指摘が2回届いた)
          const reportAt = latestReportAt(r.task.id);
          const list = unrepliedInstructions(r.task.id, startedAt(r.task.id, reportAt), reportAt);
          return list.length ? { unansweredInstructions: list } : {};
        })(),
        // 人間が答えずに取り下げた質問の印(同じ質問を繰り返さない)
        ...silentHumanTurn(r.task.id),
      })
    );

  // 人間担当のタスクへの回答は、質問したセッションにだけ届ける
  // 名指しが別のセッションでも、質問した自分には回答を届ける
  const answered = listAnswered()
    .filter(
      (a) =>
        (respondable(a.task, a.answeredAt) ||
          (a.askedBy === me && (notDeferred(a.task) || heardAfterDeferral(a.task, a.answeredAt)) && !heldByOther(a.task, me))) &&
        (a.task.assigneeType === "ai" || a.askedBy === me) &&
        take(a.task)
    )
    .map((a) => {
      // 重ねた質問の回答はすべて添える(最後の1件だけだと、前の回答が get_briefing にしか無かった)
      const answers = (threads.get(a.task.id) ?? []).filter((c) => c.kind === "answer").map((c) => c.text);
      return item(a.task, {
        ...silentHumanTurn(a.task.id),
        answer: a.answer,
        answeredAt: a.answeredAt,
        // クローンが答えた(#1261 の段3)。人間の答えではないので、本番に出す許可には数えない
        ...(a.answeredBy ? { answeredBy: a.answeredBy } : {}),
        followUp: a.followUp,
        // 回答の後に送られた文は followUp にも入るが、時刻と、この AI あてだと分かる印が無い(#1916)
        ...withSent(a.task, a.answeredAt, {}),
        ...deferral(a.task),
        ...(answers.length > 1 ? { answers } : {}),
        ...(a.archiveRequested ? { archiveRequested: true } : {}),
      });
    });

  // 報告待ち(#459)への確認は、報告したセッションにだけ届ける(作業していないセッションが返事をしないように)。
  // 作業用の子が報告した物は、受付の親にも届ける(#872。子は報告すると終わる事が多い。先に返した方で欄から消える)
  // 人間の担当で、急ぎの知らせ(#877)の後に人間が返した物は、知らせたAI(と子が出した時は受付の親)にだけ届ける(32回目)
  const needsResponse = listNeedsResponse({ latest, thread, sent })
    // 人間がこの AI あてに送った物(#1792)は、ほかの AI が作業中でも、報告待ちでも、送り先に届ける
    .filter((n) =>
      n.sentTo
        ? reportedByMine(n.sentTo, me) && take(n.task)
        : isReportPending(n.task)
        ? reportedByMine(n.task.reportedBy, me) && take(n.task)
        : n.alertedBy
          ? reportedByMine(n.alertedBy, me) && !heldByOther(n.task, me) && take(n.task)
          : respondable(n.task, n.commentAt) && take(n.task)
    )
    // 着手できるか(Todo・作業中)と、検収待ちの完了への確認か(返信だけで状態は動かさない)を添える
    .map((n) =>
      item(n.task, {
        comment: n.comment,
        commentAt: n.commentAt,
        ...(n.comments ? { comments: n.comments } : {}),
        ...(n.omittedComments ? { omittedComments: n.omittedComments } : {}),
        commentCount: n.commentCount,
        ...(n.sentTo ? { sentToYou: true } : {}),
        // 先送り中は返事だけ。着手は予定日から(deferredUntil)
        canStart: ["todo", "doing"].includes(placeOf(n.task)) && notDeferred(n.task) && !isReportPending(n.task),
        ...deferral(n.task),
        ...(isReportPending(n.task) ? { awaitingReview: true } : {}),
        // 急ぎの知らせへの返事。人間の担当なので、返信だけで、状態と担当は変えない
        ...(n.alertedBy ? { alertReply: true, canStart: false } : {}),
        // 人間がこの AI あてに送った(コメントの「AI に送る」 #1792・秘書の報告 #1754)。答えるだけか、作業するかは AI が読んで決める。
        // onClaim: 作業を始めると変わる物(take = 担当がこの AI に変わる・reopen = 完了した物のやり直しになる)。無ければ、担当と状態は変わらない。
        // 名指しの無い委任に送った物は、ふつうの委任と同じに着手できる
        ...(n.sentTo && !(n.task.assigneeType === "ai" && !n.task.assigneeId && n.task.status !== "done" && !n.task.talk)
          ? { sentByHuman: true, canStart: false, ...(n.task.status === "waiting" ? { openQuestion: true } : {}), ...(sentCall(n.task, me) ? { onClaim: sentCall(n.task, me) } : {}) }
          : {}),
      })
    );

  // 着手できる委任: Todo と、占有の無い作業中(人間が作業中にした・占有が外れた)。
  // 優先度 → 古い順に並べ、上から取れば古い委任が後回しにならない
  const candidates = listTasks({ assigneeType: "ai", statuses: ["todo", "doing"] }).filter(
    // 待ち相手のある Todo は他者待ち(lib/place.ts)。着手できる委任に数えない
    // 報告待ち(#459)は人間が選ぶ番。占有が無くても拾わない(拾うと、選ぶ前の報告をやり直していた)
    (t) => (t.status === "todo" || !claimActive(t)) && !isWaitingOn(t) && actionable(t) && !isReportPending(t) &&
      // 完了した後のやり取り(#1816)は、作業の委任ではない。返信待ち(needsResponse)に出る
      !t.talk
  );
  // 締切超過・3日以内の物を先頭に置く(優先度と起票順だけだと、締切の迫った委任が下に沈む)
  const soon = addDaysStr(todayStr(), AI_UNSTARTED_DUE_WINDOW_DAYS);
  const urgent = (t: Task) => !!t.dueDate && t.dueDate <= soon;
  // 終わっていない前提がある物は末尾へ回し、blockedBy を添える(締切が近いと前提待ちが先頭に来ていた)
  const blockedMap = openPrerequisiteMap();
  const blocked = (t: Task) => blockedMap.has(t.id);
  const delegatedTodo = candidates
    .sort(
      (a, b) =>
        Number(blocked(a)) - Number(blocked(b)) ||
        Number(urgent(b)) - Number(urgent(a)) ||
        (urgent(a) && urgent(b) ? a.dueDate!.localeCompare(b.dueDate!) : 0) ||
        (a.priority ?? 9) - (b.priority ?? 9) ||
        a.createdAt.localeCompare(b.createdAt)
    )
    .filter(take)
    .map((t) => {
      const turn = silentHumanTurn(t.id);
      const extra = {
        ...(urgent(t) ? { urgent: true, dueDate: t.dueDate } : {}),
        ...(blocked(t) ? { blockedBy: blockedMap.get(t.id) } : {}),
        ...turn,
      };
      return item(t, Object.keys(extra).length ? extra : undefined);
    });

  const allStale = staleTasks();
  const stale = allStale
    .filter((s) => STALE_BUNDLE[s.kind] === "ai" && forMe(s.task, me) && take(s.task))
    .map((s) => item(s.task, { kind: s.kind, label: STALE_KIND_LABELS[s.kind] }));

  const queueLength = queueLengthOf(candidates, blockedMap);
  const humanStaleCount = allStale.filter((s) => STALE_BUNDLE[s.kind] !== "ai").length;
  // 差し戻し・回答・返信待ちの欄でも、終わっていない前提には blockedBy を添える。
  // 前提と後続を両方差し戻すと、後続を前提より先にやり直させていた(26回目)
  const withBlocked = (v: ViewItem): ViewItem =>
    blockedMap.has(v.id) ? { ...v, detail: { ...(v.detail ?? {}), blockedBy: blockedMap.get(v.id) } } : v;

  return {
    buckets: {
      inProgress,
      rejected: rejected.map(withBlocked),
      answered: answered.map(withBlocked),
      needsResponse: needsResponse.map(withBlocked),
      delegatedTodo,
      stale,
    },
    queueLength,
    humanStaleCount,
  };
}
