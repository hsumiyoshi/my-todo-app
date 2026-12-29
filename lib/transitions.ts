/**
 * 状態遷移の副作用を1か所で決める(DBに触らない純粋関数)。
 *
 * これまで updateTask の中で「AIなら」「人間なら」の if を経路ごとに足して直してきたため、
 * 片方の経路だけ直して、もう片方が残るバグが繰り返し出た(6回目のレビュー)。
 * ここでは「誰が(human / ai / system)× どの遷移か」から副作用を表のように決め、
 * tests/transitions.test.ts で組み合わせを総当たりで確かめる。
 *
 * | 遷移                 | 副作用                                                                 |
 * |----------------------|------------------------------------------------------------------------|
 * | → done               | 完了時刻・完了者を記録し、検収をやり直しにする。占有を外す             |
 * | done ⇄ archived      | 完了と検収の記録・次回分を残す(片付けただけで、やり直しではない)      |
 * | done/archived → 他   | 完了と検収の記録を消す。作成済みの次回分(未着手)を消す               |
 * | → doing(AI)          | その AI が占有する。既に作業中でも同じ(既に自分が占有中なら延ばすだけ)|
 * | → doing(人間/自動)   | 占有は付けない(AIはまだ着手していない。24時間で Todo に戻る)          |
 * | → doing 以外         | 占有を外す                                                             |
 * | 占有者自身の更新     | 占有を延ばす(ハートビート)                                            |
 * | waiting → 他 / 人間の完了 | 未回答の質問を取り下げる(誰が動かしても同じ)                       |
 * | 判断待ち以外になる   | 待ち相手の「質問: …」を消す                                            |
 * | 待ち → 着手できる置き場 | 待ち相手を消す(完了・Archive では残す)                             |
 * | 担当が人間へ         | 占有を外す                                                             |
 * | 報告待ち → done      | 「完了にする」: 報告したAIを完了者に残し、人間の選んだ記録を付ける(#459)|
 * | 報告待ち → archived  | 「取り下げる」: 完了にせず、人間の選んだ記録を付ける                   |
 * | 報告待ち → 他の置き場 | 報告の印を外す(差し戻し・自分で続ける・手で戻した)                  |
 * | done/archived → 他   | 報告の印も消す(Archive の取り消しで、古い報告が報告待ちに戻らないように)|
 * | done → 話をする      | 完了の記録と過ぎた日付を控える。次の回は消さない(#1816)              |
 * | 話の途中 → done など | 控えた完了の記録に戻す。次の回は作らない。やり直しの時は控えを捨てる   |
 *
 * 報告待ち = 作業中 + 報告の印(reportedAt)。AIの報告では完了にせず、人間が選ぶまで作業中のまま持つ(#459)
 */

import { takeTalk, talkPutBack, talkRecord, type Talk } from "./talk";

export type ActorKind = "human" | "ai" | "system";

export function actorKind(actor: string): ActorKind {
  if (actor === "human") return "human";
  if (actor.startsWith("ai:")) return "ai";
  return "system";
}

export const CLAIM_TTL_MS = 24 * 60 * 60 * 1000;

export function claimActive(
  row: { claimedBy: string | null; claimedAt: string | null },
  now = Date.now()
): boolean {
  return !!row.claimedBy && !!row.claimedAt && now - new Date(row.claimedAt).getTime() < CLAIM_TTL_MS;
}

export interface TransitionInput {
  existing: {
    status: string;
    claimedBy: string | null;
    claimedAt: string | null;
    waitingFor: string | null;
    assigneeType: string;
    completedAt?: string | null;
    reportedAt?: string | null;
    reportedBy?: string | null;
    reviewedAt?: string | null;
    reviewedBy?: string | null;
    dueDate?: string | null;
    scheduledDate?: string | null;
    /** 完了した後のやり取り(#1816)の途中なら、元の完了の控え */
    talk?: Talk | null;
  };
  /**
   * 今回の更新で決まった列(status と waitingFor・assigneeType だけを見る)。
   * status は今と同じ値でもよい(AIが「作業中にする」と言ったら、既に作業中でも占有する)
   */
  next: { status?: string; waitingFor?: string | null; assigneeType?: string };
  /** 完了した後のやり取り(#1816)で動かす。人間が送った(done → todo)・AI が答えた(todo → doing)・また送った(doing → todo) */
  talking?: boolean;
  /** 今日の日付(YYYY-MM-DD)。やり取りの間に外す、過ぎた日付を決める */
  today?: string;
  actor: string;
  now: string;
}

export interface TransitionPlan {
  /** tasks に書き込む列 */
  changes: Record<string, unknown>;
  /** 履歴の「更新」に載せる列(利用者に見える意味の変化) */
  logged: string[];
  statusChanged: boolean;
  autoClaimed: boolean;
  /** DB に書いた後で行う処理 */
  after: {
    /** 繰り返しの次回分を作り、日課なら自動承認を検討する */
    completed: boolean;
    /** 作成済みの次回分(未着手)を消す */
    reopened: boolean;
    /** 未回答の質問を取り下げる */
    withdrawQuestions: boolean;
    /** 報告待ちを人間が閉じた(完了にする・取り下げる)。検収の記録を残す */
    reportClosed: "approve" | "withdraw" | null;
  };
}

/** 選ぶ前のAIの報告(#459)。作業中のまま、報告の印だけ付いている */
export function isReportPending(row: { status: string; reportedAt?: string | null }): boolean {
  return row.status === "doing" && !!row.reportedAt;
}

/**
 * 報告したのが自分か、自分の作業用の子のセッション(#814 の C。「親の名前-札」と名乗る)か(#872)。
 * 子は報告すると終わる事が多い。報告への人間のコメントが子にだけ届き、受付の親が24分返せなかった(#831)
 */
export function reportedByMine(reporter: string | null | undefined, me: string): boolean {
  if (!reporter) return false;
  return reporter === me || (me.startsWith("ai:") && reporter.startsWith(`${me}-`) && reporter.length > me.length + 1);
}

/** 報告待ちの間も、報告したAI(と受付の親)が直せる欄(#876)。コメントで届いた詳しい事を写すため */
export const REPORT_PENDING_EDITABLE = ["description", "steps"] as const;

export function planTransition({ existing, next, actor, now, talking = false, today = now.slice(0, 10) }: TransitionInput): TransitionPlan {
  const who = actorKind(actor);
  const changes: Record<string, unknown> = {};
  const logged: string[] = [];
  const to = next.status;
  const statusChanged = to !== undefined && to !== existing.status;
  let autoClaimed = false;

  const closed = (st: string) => st === "done" || st === "archived";
  const pending = isReportPending(existing);
  // Archive から完了に戻すだけなら、完了の記録はそのまま(次回分を作り直さない)
  const talk = existing.talk ?? null;
  // 話をしただけの物(#1816)を完了に戻すのは、完了のやり直しではない
  const completing = statusChanged && to === "done" && !(existing.status === "archived" && !!existing.completedAt) && !talk;
  if (statusChanged) {
    if (completing && pending) {
      // 報告待ちを完了にする = 人間が「完了にする」を選んだ。完了者は報告したAIのまま残す(AIの分担の数え方・報告の表示)
      changes.completedAt = now;
      changes.completedBy = existing.reportedBy ?? actor;
      changes.reviewedAt = now;
      changes.reviewedBy = actor;
    } else if (completing) {
      changes.completedAt = now;
      changes.completedBy = actor;
      // 再完了は改めて検収対象にする(過去の検収を引き継がない)
      changes.reviewedAt = null;
      changes.reviewedBy = null;
    } else if (closed(existing.status) && !closed(to!)) {
      changes.completedAt = null;
      changes.completedBy = null;
      changes.reviewedAt = null;
      changes.reviewedBy = null;
    }
    if (pending && to === "archived") {
      // 報告待ちを Archive にする = 「取り下げる」。完了にはしない。報告の印は取り消しのために残す
      changes.reviewedAt = now;
      changes.reviewedBy = actor;
    }
    // 開いた置き場へ移ったら、報告の印を外す。報告待ちは作業中の時だけの意味
    if (!closed(to!) && (pending || existing.reportedAt)) {
      changes.reportedAt = null;
      changes.reportedBy = null;
    }
    if (talking && closed(existing.status) && !closed(to!)) {
      const kept = takeTalk(existing, now, today);
      changes.talk = JSON.stringify(kept);
      for (const k of Object.keys(kept.put)) changes[k] = null;
    } else if (talk && closed(to!)) {
      Object.assign(changes, talkRecord(talk, pending), pending ? { reviewedAt: now, reviewedBy: actor } : {}, talkPutBack(talk, existing, true), { talk: null });
    } else if (talk && !talking && to !== "waiting" && existing.status !== "waiting") {
      // AI が作業を始めた・人間が置き場を変えた。やり直しなので、控えを捨てる(質問と答えの行き来では捨てない)
      Object.assign(changes, talkPutBack(talk, existing, false), { talk: null });
    }
    if (to !== "doing") {
      // 占有は「AIが今触っている」の表明。doing 以外へ移ったら外す(明示の解放を故障点にしない)
      changes.claimedBy = null;
      changes.claimedAt = null;
    }
  }
  // AIが doing にしたら、その場で占有する(claim_task を呼び忘れても誰からも見える)。
  // 人間が先に作業中にした物でも同じ。占有しないと別のセッションも同時に着手できてしまう
  // 同じ更新で担当を人間へ移すなら占有しない(占有しないのに「着手」の記録だけが残るのを防ぐ)
  const toHuman = next.assigneeType === "human" && existing.assigneeType !== "human";
  if (
    to === "doing" &&
    who === "ai" &&
    !toHuman &&
    !talking &&
    !(existing.claimedBy === actor && claimActive(existing, Date.parse(now)))
  ) {
    changes.claimedBy = actor;
    changes.claimedAt = now;
    autoClaimed = true;
  }
  // 占有者自身が触っている間は占有を延ばす。解放処理より先に本人が戻ってきたなら続けてよい
  if (!("claimedBy" in changes) && existing.claimedBy !== null && existing.claimedBy === actor) {
    changes.claimedAt = now;
  }
  // 担当が人間に移ったら占有は意味を失う
  if (next.assigneeType === "human" && existing.assigneeType !== "human") {
    changes.claimedBy = null;
    changes.claimedAt = null;
  }
  // 「質問: …」は判断待ちの間だけ意味を持つ。どの経路で判断待ちを抜けても消す
  const finalStatus = to ?? existing.status;
  const finalWaitingFor = next.waitingFor !== undefined ? next.waitingFor : existing.waitingFor;
  // 消すのは判断待ちから抜けた時だけ(人間が「質問: …」で始まる待ち相手を書いても消さない)
  if (existing.status === "waiting" && finalStatus !== "waiting" && finalWaitingFor?.startsWith("質問:")) {
    changes.waitingFor = null;
    logged.push("waitingFor");
  } else if (
    // 待ち相手は待っている間だけ意味を持つ。他者待ちから着手できる置き場へ戻したら消す
    // (残すと、行にも詳細にも出ない「待ち相手付きの Todo」が溜まる)。
    // 完了・Archive では残す(取り消しで他者待ちへ戻った時に相手が分かるように)
    statusChanged &&
    ["inbox", "backlog", "todo", "doing"].includes(finalStatus) &&
    next.waitingFor === undefined &&
    existing.waitingFor
  ) {
    changes.waitingFor = null;
    logged.push("waitingFor");
  }

  return {
    changes,
    logged,
    statusChanged,
    autoClaimed,
    after: {
      completed: completing,
      // 話をするだけ(#1816)なら、次の回はそのまま残す
      reopened: statusChanged && closed(existing.status) && !closed(to!) && !talking,
      // 判断待ちを抜けた時は誰が動かしても取り下げる。人間が完了にした時も残った質問は意味を失う。
      // (AIの完了は未回答の質問があると拒否するので、ここには来ない)
      withdrawQuestions: statusChanged && (existing.status === "waiting" || (to === "done" && who === "human")),
      reportClosed: statusChanged && pending ? (to === "done" ? "approve" : to === "archived" ? "withdraw" : null) : null,
    },
  };
}
