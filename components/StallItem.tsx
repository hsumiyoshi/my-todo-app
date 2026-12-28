"use client";

import React, { Fragment, useState } from "react";
import { STALL_REPLY_MAX, stallActLabel, stallAnswerOnly, stallPlanLine, stallPressLine, stallRows, stallSameAsFlag, type StallItemView, type StallReportView } from "@/lib/chief/stallRules";
import { REFRESH_EVENT } from "./QuickAdd";
import { fetchWithTimeout, jaError, openTask, showToast } from "./taskActions";
import { useSecretaryName } from "./secretaryName";

export type StallAct = "use" | "reply" | "wrong" | "undo";

/** 秘書の朝の報告(#1754)の1件に答える。押した後の1件を返す。送れない時は null */
export async function sendStall(id: number, act: StallAct, text?: string): Promise<StallItemView | null> {
  try {
    const res = await fetchWithTimeout("/api/stall", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, act, text }) });
    const data = (await res.json().catch(() => null)) as { report?: StallReportView | null; error?: string } | null;
    if (!res.ok) {
      showToast({ text: `できませんでした: ${jaError(data?.error ?? String(res.status))}`, tone: "error" });
      return null;
    }
    // 今日やる・計画の行・一覧を、押した後の様子にそろえる
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
    return data?.report?.items.find((it) => it.id === id) ?? null;
  } catch {
    showToast({ text: "つながらないため送れませんでした。電波の良い所でもう一度押してください", tone: "error" });
    return null;
  }
}

/**
 * 秘書の朝の報告の1件。訳と案を読み、その場で答える。見本のページ(#1775)も、この部品で作る。
 * above は、今日やるの候補(#1781)の中で開いた時に渡す、候補の行に出ている訳。題名・同じ訳・「きょう始める」は、もう上にあるので出さない
 */
export default function StallItem({ it, above, send }: { it: StallItemView; above?: string; send: (id: number, act: StallAct, text?: string) => Promise<boolean> }) {
  const secretary = useSecretaryName();
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<string | null>(null);
  const act = async (a: StallAct, text?: string) => {
    setBusy(true);
    if (await send(it.id, a, text)) setReply(null);
    setBusy(false);
  };
  const answerOnly = stallAnswerOnly(it);
  const plan = stallPlanLine(it);
  const bare = above !== undefined;
  const Tag = bare ? "div" : "li";
  // 候補の行の「⚑ 今日やる」と同じ事しかしない案のボタンは、2つ並べない
  const same = bare && stallSameAsFlag(it);
  return (
    <Tag className={`stall-item${it.outcome ? " answered" : ""}${bare ? " bare" : ""}`} data-stall={it.id} data-outcome={it.outcome ?? undefined}>
      {!bare && (
        <button type="button" className="stall-task" onClick={() => openTask(it.taskId)}>
          {it.title}
          <span className="stall-seq"> #{it.seq}</span>
        </button>
      )}
      {it.outcome ? (
        <div className="stall-done">
          <span>{it.done}</span>
          {it.canUndo && (
            <button type="button" className="link-btn stall-undo" disabled={busy} onClick={() => void act("undo")}>
              元に戻す
            </button>
          )}
        </div>
      ) : (
        <>
          {it.facts !== above && <p className="stall-facts">{it.facts}</p>}
          {it.behind.length > 0 && <p className="stall-behind">待っている物: {it.behind.map((b) => b.title).join(" / ")}</p>}
          <dl className="stall-body">
            {it.why && (
              <>
                <dt>止まっている訳</dt>
                <dd>
                  {it.why}
                  <span className="stall-guess">{it.asked ? "(担当の AI に聞いた)" : `(${secretary}の見立て)`}</span>
                </dd>
              </>
            )}
            {plan && (
              <>
                <dt>案</dt>
                <dd>
                  <b className={`stall-plan ${it.plan}`}>{plan}</b>
                  {it.into && (
                    <>
                      {" "}
                      →{" "}
                      <button type="button" className="link-btn stall-into" onClick={() => openTask(it.into!.id)}>
                        {it.into.title} #{it.into.seq}
                      </button>
                    </>
                  )}
                </dd>
              </>
            )}
            {stallRows(it).map((r) => (
              <Fragment key={r.key}>
                <dt className={`stall-who ${r.key}`}>{r.label}</dt>
                <dd>{r.text}</dd>
              </Fragment>
            ))}
          </dl>
          {!same && (
            <>
              <div className="stall-acts">
                {it.waits && (
                  <button type="button" className="btn small primary stall-answer" onClick={() => openTask(it.taskId)}>
                    {it.waits === "question" ? "質問に答える" : "報告を読む"}
                  </button>
                )}
                {!answerOnly && (
                  <button type="button" className={`btn small stall-use${it.waits ? "" : " primary"}`} disabled={busy} onClick={() => void act("use")}>
                    {stallActLabel(it)}
                  </button>
                )}
              </div>
              {/* 押すと何が起きるか。ほかのボタンの話に見えないように、案のボタンのすぐ下に置く(#1775) */}
              <p className="stall-press">{stallPressLine(it)}</p>
            </>
          )}
          <div className="stall-acts">
            {it.waits !== "question" && (
              <button type="button" className="btn small stall-reply" aria-expanded={reply !== null} disabled={busy} onClick={() => setReply((v) => (v === null ? "" : null))}>
                返事を書く
              </button>
            )}
            <button type="button" className="btn small stall-wrong" disabled={busy} title="この物は止まっていない・聞かなくてよい時に押します" onClick={() => void act("wrong")}>
              もう聞かない
            </button>
          </div>
          {reply !== null && (
            <div className="stall-reply-box">
              <textarea
                rows={2}
                maxLength={STALL_REPLY_MAX}
                aria-label="返事"
                placeholder="例: 来週に回す。先に見積もりを取って"
                value={reply}
                onChange={(e) => setReply(e.target.value)}
              />
              <button type="button" className="btn small primary stall-send" disabled={busy || !reply.trim()} onClick={() => void act("reply", reply)}>
                送る
              </button>
              <span className="stall-reply-hint">タスクのコメントに残り、担当の AI に届きます</span>
            </div>
          )}
        </>
      )}
    </Tag>
  );
}
