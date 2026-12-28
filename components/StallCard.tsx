"use client";

import React, { Fragment, useCallback, useEffect, useState } from "react";
import { STALL_REPLY_MAX, stallActLabel, stallAnswerOnly, stallPlanLine, stallPressLine, stallRows, type StallItemView, type StallReportView } from "@/lib/chief/stallRules";
import { REFRESH_EVENT } from "./QuickAdd";
import { fetchWithTimeout, jaError, openTask, showToast } from "./taskActions";
import { useSecretaryName } from "./secretaryName";

type Act = "use" | "reply" | "wrong" | "undo";

/** たたんだ日。その日だけ覚える(次の朝は、また開いて出す) */
const FOLD_KEY = "todo:stall-folded";

/**
 * 秘書の朝の報告(#1754)。止まっているタスクから、きょうあなたに聞く事を多くて3件、ホームの頭に出す。
 * どれが止まっているかは、秘書が見つける。人間は、案のボタン・「返事を書く」・「もう聞かない」のどれかを押すだけ。
 * 案は一語でなく、誰が何をするかの文で出し、押すと何が起きるかをボタンの下に書く(#1775)
 */
export default function StallCard({ quiet = false }: { /** 今夜の順番を出している間は、頭の1行だけにする(#1759) */ quiet?: boolean }) {
  const [report, setReport] = useState<StallReportView | null>(null);
  const [closed, setFolded] = useState(false);
  // 夜に開いた時は、その場だけ開く
  const [peek, setPeek] = useState(false);
  const folded = quiet ? !peek : closed;
  const load = useCallback(async () => {
    const res = await fetch("/api/stall").catch(() => null);
    if (!res?.ok) return;
    const r = ((await res.json()) as { report: StallReportView | null }).report;
    setReport(r);
    setFolded(!!r && localStorage.getItem(FOLD_KEY) === r.day);
  }, []);
  useEffect(() => {
    void load();
    const again = () => void load();
    window.addEventListener(REFRESH_EVENT, again);
    return () => window.removeEventListener(REFRESH_EVENT, again);
  }, [load]);

  const send = async (id: number, act: Act, text?: string): Promise<boolean> => {
    try {
      const res = await fetchWithTimeout("/api/stall", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, act, text }) });
      const data = (await res.json().catch(() => null)) as { report?: StallReportView | null; error?: string } | null;
      if (!res.ok) {
        showToast({ text: `できませんでした: ${jaError(data?.error ?? String(res.status))}`, tone: "error" });
        return false;
      }
      setReport(data?.report ?? null);
      // 今日やる・計画の行・一覧を、押した後の様子にそろえる
      window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
      return true;
    } catch {
      showToast({ text: "つながらないため送れませんでした。電波の良い所でもう一度押してください", tone: "error" });
      return false;
    }
  };

  if (!report?.items.length) return null;
  const left = report.items.filter((it) => !it.outcome).length;
  const fold = (on: boolean) => {
    if (quiet) {
      setPeek(!on);
      return;
    }
    setFolded(on);
    if (on) localStorage.setItem(FOLD_KEY, report.day);
    else localStorage.removeItem(FOLD_KEY);
  };
  return (
    <section className="stall-card" aria-label="秘書の朝の報告">
      <div className="stall-head">
        <h2 className="stall-title">{left ? `きょう、あなたに聞くのは${left}件です` : "きょう聞く事は、終わりました"}</h2>
        <button type="button" className="link-btn stall-fold" aria-expanded={!folded} onClick={() => fold(!folded)}>
          {folded ? "開く" : "たたむ"}
        </button>
      </div>
      {!folded && (
        <>
          {report.note && <p className="stall-note">{report.note}</p>}
          <ol className="stall-items">
            {report.items.map((it) => (
              <StallItem key={it.id} it={it} send={send} />
            ))}
          </ol>
          {(report.aiOnly > 0 || report.waiting > 0) && (
            <p className="stall-foot">
              ほかに止まっている物: AI だけで進む {report.aiOnly}件・前の段が済めば動く {report.waiting}件(あなたの手は要りません)
            </p>
          )}
        </>
      )}
    </section>
  );
}

/** 1件。見本のページ(#1775)も、この部品で作る */
export function StallItem({ it, send }: { it: StallItemView; send: (id: number, act: Act, text?: string) => Promise<boolean> }) {
  const secretary = useSecretaryName();
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<string | null>(null);
  const act = async (a: Act, text?: string) => {
    setBusy(true);
    if (await send(it.id, a, text)) setReply(null);
    setBusy(false);
  };
  const answerOnly = stallAnswerOnly(it);
  const plan = stallPlanLine(it);
  return (
    <li className={`stall-item${it.outcome ? " answered" : ""}`} data-stall={it.id} data-outcome={it.outcome ?? undefined}>
      <button type="button" className="stall-task" onClick={() => openTask(it.taskId)}>
        {it.title}
        <span className="stall-seq"> #{it.seq}</span>
      </button>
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
          <p className="stall-facts">{it.facts}</p>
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
    </li>
  );
}
