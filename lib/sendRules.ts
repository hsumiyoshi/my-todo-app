/**
 * コメントの送り方(#1792)。人間が選ぶのは「AI に送る」と「自分用の覚え書き」の2つだけにする。画面とサーバーの両方が使う。
 *
 * 前は、同じ「AI に読んでほしい」でも、担当・状態ごとに押す物が違った(コメント・届ける・渡す・頼み直す)。
 * 押し間違えると、どの AI にも届かなかった。担当を変えるかは、人間に選ばせず、AI が作業を始めた時に決まる。
 * 完了したタスクは、送った時に Todo へ戻す(#1816。やり取りの控えは lib/talk.ts)
 */
import { placeOf } from "./place";

/** 持ち場の AI。タスクにつながる AI が無い時の、送り先の初めの値 */
export const homeAi = (project: string | null | undefined): string =>
  project === "private" ? "claude-code:private" : project === "my-todo-app" ? "claude-code:app-dev" : "claude-code:haruki";

/** 送った文が、どう届くか */
export type SendCase =
  /** 片付いた(Archive)。覚え書きだけを書ける */
  | "closed"
  /** 質問の答え待ち。質問への答えになる */
  | "question"
  /** 報告待ち。「続けて依頼する」になる */
  | "report"
  /** 完了した繰り返し。開いている次の回へ届く */
  | "next"
  /** 完了。送ると、完了から Todo に戻る(#1816) */
  | "done"
  /** 完了した後のやり取りの途中(#1816) */
  | "talk"
  /** 送り先が担当の AI(作業中の AI も同じ) */
  | "ai"
  /** 担当は別の AI。送り先は、答えるだけ */
  | "other"
  /** 人間の担当で、担当が変わらない物(手順がある・繰り返し・相手を待っている) */
  | "keep"
  /** 人間の担当。AI が作業を始めた時に、担当が AI に変わる */
  | "mine";

export interface SendTask {
  status: string;
  waitingFor?: string | null;
  assigneeType: string;
  assigneeId?: string | null;
  steps: readonly string[];
  recur?: string | null;
  /** 完了した後のやり取り(#1816)の途中 */
  talk?: unknown;
}

/**
 * 送った相手の AI が作業を始めた時に、担当を AI へ変えるか。人間の担当の、開いているタスクだけ。
 * 手順のある物は人間が手を動かす。繰り返しは、変えると次の回からも AI の担当になる。相手を待っている物は、待ち相手の印が消える
 */
export function movesToAi(t: SendTask): boolean {
  return t.assigneeType !== "ai" && t.steps.length === 0 && !t.recur && ["inbox", "backlog", "todo", "doing"].includes(placeOf(t));
}

/** to は送り先の AI。pending は報告待ち、holder は作業中の AI、next は開いている次の回があるか */
export function sendCase(t: SendTask, o: { to: string; pending?: boolean; holder?: string | null; next?: boolean }): SendCase {
  if (t.status === "archived") return "closed";
  if (t.status === "waiting") return "question";
  if (o.pending) return "report";
  if (t.status === "done") return o.next ? "next" : "done";
  if (t.talk) return "talk";
  if (o.holder) return o.holder === o.to ? "ai" : "other";
  if (t.assigneeType === "ai") return !t.assigneeId || t.assigneeId === o.to ? "ai" : "other";
  return movesToAi(t) ? "mine" : "keep";
}

/** 送り先を選べるか。質問の答え・報告への返事と、作業中の AI がいる物は、相手が決まっている */
export const picksTo = (c: SendCase, holder?: string | null): boolean => !holder && !["closed", "question", "report"].includes(c);

/** 送る前に出す1行。name は送り先、owner は担当の AI の呼び名 */
export function sendLine(c: SendCase, name: string, owner = "別の AI"): string {
  switch (c) {
    case "question":
      return "質問への答えとして届きます。送った後は、取り消せません。";
    case "report":
      return `報告への返事として届き、${name}が続きをします(「続けて依頼する」と同じ)。`;
    case "next":
      return `この回は完了しているので、次の回に届きます。${name}が読みます。`;
    case "done":
      return `完了から Todo に戻り、${name}が読んで答えます。答えが届いたら、完了にするか選んでください。完了した日は変わりません。お礼だけなら、${name}が読んだ後に、完了へ戻ります。`;
    case "talk":
      return `${name}が読んで、答えます。答えが届いたら、完了にするか選んでください。`;
    case "ai":
      return `${name}が読んで、今の作業に入れます。`;
    case "other":
      return `${name}が読んで、答えます。担当は、${owner}のままです。`;
    case "keep":
      return `${name}が読んで、答えます。担当は、ずっとあなたのままです。`;
    case "mine":
      return `${name}が読んで、答えます。${name}が作業を始めた時だけ、担当が${name}に変わります。`;
    case "closed":
      return "";
  }
}

/** 秘書などに渡す記録での、覚え書きの書き手の名前。AI への頼みと取り違えないようにする */
export const MEMO_BY = "人間(自分用の覚え書き)";

/** 覚え書きの時に出す1行。AI は呼ばないが、タスクを開いた時には読める(隠した物と思わせない) */
export function memoLine(c: SendCase): string {
  const tail: Partial<Record<SendCase, string>> = {
    question: "質問は、答え待ちのままです。",
    report: "報告は、まだ選んでいないままです。",
    next: "完了のままです。",
    done: "完了のままです。",
    talk: "やり取りは、このまま続きます。",
    ai: "作業は、このまま続きます。",
    closed: "片付けたままです。",
  };
  return `自分用の覚え書きです。AI は呼びません(AI がタスクを開いた時は、読めます)。${tail[c] ?? ""}`;
}

/** 画面に渡す、送り先の初めの値。holder は作業中の AI、next は開いている次の回の番号、taken は送った文で担当が AI に変わったか */
export interface SendInfo {
  ai: string;
  holder: string | null;
  next: number | null;
  taken: boolean;
  /** 送った文に、まだ返していない AI と、最後に送った時刻。人間の画面の「○○の返事待ち」 */
  waiting: { ai: string; name: string; at: string }[];
}
