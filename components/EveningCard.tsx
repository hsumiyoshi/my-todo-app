"use client";

import React, { useRef, useState, type ReactNode } from "react";
import {
  EVENING_MEMO_MAX,
  EVENING_TELL_MAX,
  eveningPlan,
  repliesThatFit,
  STUCK_REASONS,
  type EveningItemView,
  type EveningLast,
  type EveningRef,
  type EveningView,
} from "@/lib/evening/rules";
import { fmtMinutes } from "@/lib/todayMarkRules";
import { guardLastTap } from "./tapGuard";
import { openTask } from "./taskActions";
import type { Evening, EveningSend } from "./useEvening";

/** ホームの一番上に、今夜の順番の札を出している間か(ほかの札をたたむのに使う) */
export const eveningOn = (e: Pick<Evening, "view">): boolean => !!e.view && e.view.phase === "on" && !e.view.rest;

const hm = (ms: number) => {
  const d = new Date(ms);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const WEEK = ["日", "月", "火", "水", "木", "金", "土"];
const weekday = (day: string) => WEEK[new Date(`${day}T00:00:00Z`).getUTCDay()];

/**
 * 今夜の順番(#1759)。20時から 23:45 まで、ホームの一番上に出す。
 * 秘書が付けた順に、残り時間に入る分だけを出す。人間は選ばず、一番上の1件を始めるだけ。違う時だけ「これを先にやる」で入れ替える
 */
export default function EveningCard({ evening }: { evening: Evening }) {
  const { view, making, now, send } = evening;
  const top = useRef<HTMLElement>(null);
  /** 押した結果の1行。札の中に出す(下から出る知らせは、続けて押すボタンに重なる) */
  const [note, setNote] = useState("");
  if (!view) {
    if (!making) return null;
    return (
      <section className="evening making" aria-label="今夜の順番" role="status">
        今夜の順番を作っています。1分ほどで出ます
      </section>
    );
  }
  if (view.rest) {
    if (view.phase !== "on") return null;
    return (
      <section className="evening resting" aria-label="今夜の順番">
        <span>今夜は休みます</span>
        <button type="button" className="link-btn evening-wake" onClick={() => void send({ act: "wake" })}>
          やっぱり順番を出す
        </button>
        <Last rows={view.last.filter((l) => l.task && !l.read)} />
      </section>
    );
  }
  const plan = eveningPlan(view, now);
  /** 押した後に、札の頭へ戻る。押した所に次のボタンが来るので、続けての押下は捨てる */
  const act = async (body: EveningSend, said?: (next: string) => string) => {
    const next = await send(body);
    if (!next) return false;
    guardLastTap();
    if (said) {
      const head = eveningPlan(next, Date.now()).fit[0];
      setNote(said(head ? "次は、下の1件です" : "今夜の分は、これで終わりです"));
      top.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    } else setNote("");
    return true;
  };
  const [head, ...rest] = plan.fit;
  return (
    <section ref={top} className={`evening${head ? "" : " finished"}`} aria-label="今夜の順番">
      <p className="evening-said" role="status">
        {note}
      </p>
      {head ? (
        <>
          <div className="evening-top">
            <h2 className="evening-title">今夜の順番</h2>
            <p className="evening-left">
              23:45 まで <b>{fmtMinutes(plan.left)}</b>
            </p>
          </div>
          <Bar fit={plan.fit} free={plan.free} />
          {view.note && <p className="evening-note">{view.note}</p>}
          <Now key={head.id} it={head} until={now + head.minutes * 60_000} act={act} />
          {rest.length > 0 && <Rest rows={rest} act={act} />}
        </>
      ) : (
        <Finished view={view} left={plan.left} now={now} />
      )}
      <Last rows={view.last} />
      <Hidden view={view} over={plan.over} act={act} />
      {view.phase === "on" && head && (
        <button type="button" className="link-btn evening-rest" onClick={() => void send({ act: "rest" })}>
          今夜は休む
        </button>
      )}
    </section>
  );
}

type Act = (body: EveningSend, said?: (next: string) => string) => Promise<boolean>;

/** 残り時間の使い方。幅は、かかる分数 */
function Bar({ fit, free }: { fit: EveningItemView[]; free: number }) {
  return (
    <div className="evening-bar" role="img" aria-label={`残り時間の使い方: ${fit.map((it) => `${it.minutes}分`).join("、")}${free ? `、空き ${free}分` : ""}`}>
      {fit.map((it, i) => (
        <i key={it.id} className={i ? "" : "cur"} style={{ flexGrow: it.minutes }}>
          {i + 1}
        </i>
      ))}
      {free > 4 && (
        <i className="free" style={{ flexGrow: free }}>
          {free >= 25 ? `空き ${free}分` : ""}
        </i>
      )}
    </div>
  );
}

const saidThen = (done: string) => (next: string) => `${done}${next}`;

/** いちばん上の1件。始める所まで、押すのは1回 */
function Now({ it, until, act }: { it: EveningItemView; until: number; act: Act }) {
  const [busy, setBusy] = useState(false);
  const [stuck, setStuck] = useState(false);
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<number | null>(null);
  const [own, setOwn] = useState(false);
  const go: Act = async (body, said) => {
    setBusy(true);
    const ok = await act(body, said);
    setBusy(false);
    return ok;
  };
  const kick = it.running ? `いま、やっている物・${hm(until)} ごろまで` : it.form === "hands" ? "まず、この1つ" : "まず、この1つ・選ぶだけ";
  const steps = it.first && it.steps[0] !== it.first ? [it.first, ...it.steps] : it.steps;
  const later = (
    <button type="button" className="btn evening-later" disabled={busy} onClick={() => void go({ act: "later", id: it.id }, saidThen("今夜は外しました。"))}>
      今夜はやらない
    </button>
  );
  const think = (
    <button type="button" className="btn evening-stuck" aria-expanded={stuck} disabled={busy} onClick={() => setStuck((v) => !v)}>
      考えが要る
    </button>
  );
  return (
    <div className="evening-now" data-evening={it.id} data-form={it.form}>
      <p className={`evening-kick${it.form === "hands" ? "" : " choose"}`}>
        {kick}・{it.minutes}分
      </p>
      <button type="button" className="evening-task" onClick={() => openTask(it.taskId)}>
        {it.title}
        <span className="evening-seq"> #{it.seq}</span>
      </button>
      {it.sub && <p className="evening-sub">何のため: {it.sub}</p>}
      {it.why && <p className="evening-why">{it.why}</p>}
      {it.prepNote && <p className="evening-prep">AI の下ごしらえ: {it.prepNote}</p>}

      {it.form === "pick" && (
        <button type="button" className="btn primary evening-main" onClick={() => openTask(it.taskId)}>
          {it.waits === "question" ? "質問を開いて、答える" : "報告を開いて、選ぶ"}
        </button>
      )}

      {it.form === "choose" && it.decision && (
        <>
          <div className="evening-box">
            <b>決める事</b>
            {it.decision.ask}
          </div>
          <div className="evening-opts" role="radiogroup" aria-label={it.decision.ask}>
            {it.decision.options.map((o, i) => (
              <button
                key={o.text}
                type="button"
                role="radio"
                aria-checked={picked === i}
                className={`evening-opt${picked === i ? " on" : ""}`}
                onClick={() => {
                  setPicked(i);
                  setOwn(false);
                }}
              >
                {it.decision!.recommended === i && <em>AI の勧め</em>}
                <b>{o.text}</b>
                {o.note && <small>{o.note}</small>}
                {it.decision!.recommended === i && it.decision!.reason && <small>勧める訳: {it.decision!.reason}</small>}
              </button>
            ))}
            <button
              type="button"
              role="radio"
              aria-checked={own}
              className={`evening-opt own${own ? " on" : ""}`}
              onClick={() => {
                setOwn(true);
                setPicked(null);
              }}
            >
              <b>自分の答えを書く</b>
            </button>
          </div>
          {(own || picked !== null) && (
            <textarea
              className="evening-text"
              rows={2}
              maxLength={EVENING_TELL_MAX}
              aria-label={own ? "自分の答え" : "添える一言"}
              placeholder={own ? "決めた事を書く" : "添える一言(書かなくてもよい)"}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          )}
          <button
            type="button"
            className="btn primary evening-main"
            disabled={busy || (picked === null && !(own && text.trim()))}
            onClick={() => void go({ act: "choose", id: it.id, ...(picked === null ? {} : { option: picked }), text }, saidThen("決めました。"))}
          >
            これに決める
          </button>
        </>
      )}

      {it.form === "hands" && !it.running && (
        <>
          {it.first && (
            <div className="evening-box">
              <b>最初の一歩</b>
              {it.first}
            </div>
          )}
          <button type="button" className="btn primary evening-main" disabled={busy} onClick={() => void go({ act: "run", id: it.id })}>
            始める
          </button>
        </>
      )}

      {it.form === "hands" && it.running && (
        <>
          {steps.length > 0 && (
            <div className="evening-box">
              <b>やる順</b>
              <ol>
                {steps.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ol>
            </div>
          )}
          {it.aiName && (
            <textarea
              className="evening-text"
              rows={2}
              maxLength={EVENING_TELL_MAX}
              aria-label={`${it.aiName}に渡す事`}
              placeholder={`${it.aiName}に渡す事。出た結果など(書かなくてもよい)`}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          )}
          <button type="button" className="btn primary evening-main" disabled={busy} onClick={() => void go({ act: "done", id: it.id, text }, saidThen("済みました。"))}>
            済んだ
          </button>
        </>
      )}

      <div className="evening-two">
        {think}
        {it.running ? (
          <button type="button" className="btn evening-stop" disabled={busy} onClick={() => void go({ act: "stop", id: it.id })}>
            いったん止める
          </button>
        ) : (
          later
        )}
      </div>
      {stuck && <Stuck busy={busy} send={(reason, memo) => void go({ act: "stuck", id: it.id, reason, text: memo }, saidThen("AI が下ごしらえに回しました。"))} />}
    </div>
  );
}

/** どこで止まったか。選ばず、書かずに頼んでもよい */
function Stuck({ busy, send }: { busy: boolean; send: (reason: string | undefined, memo: string) => void }) {
  const [reason, setReason] = useState<string | undefined>();
  const [memo, setMemo] = useState("");
  return (
    <div className="evening-stuck-box" role="group" aria-label="どこで止まりましたか">
      <b>どこで止まりましたか</b>
      <span className="evening-hint">選ばず、書かずに頼んでも大丈夫です。選ぶだけの形になった夜に、また順番に出ます</span>
      <div className="evening-chips">
        {STUCK_REASONS.map((r) => (
          <button key={r} type="button" aria-pressed={reason === r} onClick={() => setReason((v) => (v === r ? undefined : r))}>
            {r}
          </button>
        ))}
      </div>
      <textarea
        className="evening-text"
        rows={2}
        maxLength={EVENING_MEMO_MAX}
        aria-label="どこで止まったかの一言"
        placeholder="一言だけ書く(書かなくてもよい)"
        value={memo}
        onChange={(e) => setMemo(e.target.value)}
      />
      <button type="button" className="btn primary evening-ask" disabled={busy} onClick={() => send(reason, memo)}>
        AI に下ごしらえを頼む
      </button>
    </div>
  );
}

/** この後の物。押すと「これを先にやる」が出る */
function Rest({ rows, act }: { rows: EveningItemView[]; act: Act }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <>
      <p className="evening-label">この後(上から順に)</p>
      <ol className="evening-rows">
        {rows.map((it, i) => (
          <li key={it.id} data-evening-row={it.id}>
            <button type="button" className="evening-row" aria-expanded={open === it.id} onClick={() => setOpen((v) => (v === it.id ? null : it.id))}>
              <i>{i + 2}</i>
              <span>
                <b>{it.title}</b>
                <small>
                  {it.form !== "hands" && <span className="evening-tag">選ぶだけ</span>}
                  {it.why}
                </small>
              </span>
              <span className="evening-min">{it.minutes}分</span>
            </button>
            {open === it.id && (
              <div className="evening-pull">
                <button type="button" className="btn small evening-first" onClick={() => void act({ act: "first", id: it.id }, () => "順番を入れ替えました").then((ok) => ok && setOpen(null))}>
                  これを先にやる
                </button>
                <button type="button" className="btn small" onClick={() => openTask(it.taskId)}>
                  タスクを開く
                </button>
              </div>
            )}
          </li>
        ))}
      </ol>
    </>
  );
}

/**
 * 夜の締めに読む物。順番の最後に置く。届く前も場所を出し、届いたら色を付けて、1回で開けるようにする。
 * 「これを先にやる」や「今夜はやらない」は付けない(読むだけの物で、時間は決まっている)
 */
function Last({ rows }: { rows: EveningLast[] }) {
  if (!rows.length) return null;
  return (
    <div className="evening-last">
      <p className="evening-label">最後に読む物</p>
      <ul className="evening-rows">
        {rows.map((l) => {
          const body = (
            <>
              <i aria-hidden="true">{l.read ? "✓" : "終"}</i>
              <span>
                <b>{l.name}</b>
                <small>
                  {l.read
                    ? "読みました"
                    : l.task
                      ? `届きました。${l.ask ? "読んで、1つ選ぶと終わりです" : "読んだら、済んだ印を付けると終わりです"}`
                      : `まだ届いていません。${l.before.yesterday ? "きのう" : "前"}は ${l.before.time} に届きました`}
                </small>
              </span>
            </>
          );
          return (
            <li key={l.name} className={l.read ? "read" : l.task ? "here" : "wait"}>
              {l.task ? (
                <button type="button" className="evening-row" onClick={() => openTask(l.task!.taskId)}>
                  {body}
                  <span className="evening-min">{l.read ? "開く" : "読む"}</span>
                </button>
              ) : (
                <div className="evening-row">{body}</div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** 順番の物が残っていない時。済んだ数・続いた夜・残り時間で返せる AI への返事 */
function Finished({ view, left, now }: { view: EveningView; left: number; now: number }) {
  const spent = view.done.reduce((n, d) => n + d.minutes, 0);
  const fit = repliesThatFit(view.replies, left);
  const over = now >= view.untilMs;
  return (
    <>
      <h2 className="evening-title">{over ? "23:45 になりました" : view.items.length ? "今夜は、もう入る物がありません" : view.done.length ? "今夜の分は、済みました" : "今夜の順番は、ありません"}</h2>
      <p className="evening-sum">
        {view.done.length > 0 && `${view.done.length}件・合わせて ${fmtMinutes(spent)} 進みました。`}
        {over ? "続きは、明日の順番に入れます。" : `23:45 まで ${fmtMinutes(left)}です。`}
      </p>
      <div className="evening-nights" role="img" aria-label={`この7日で、順番の物を済ませた夜は${view.nights.filter((n) => n.done).length}日`}>
        {view.nights.map((n) => (
          <span key={n.day} className={n.done ? "on" : ""}>
            <i />
            {weekday(n.day)}
          </span>
        ))}
      </div>
      <p className="evening-hint">丸は、順番の物を1件でも済ませた夜です</p>
      {!over && fit.length > 0 && (
        <>
          <p className="evening-label">残り時間で返せる、AI からの物</p>
          <ul className="evening-rows evening-replies">
            {fit.map((r) => (
              <li key={r.taskId}>
                <button type="button" className="evening-row" onClick={() => openTask(r.taskId)}>
                  <i>・</i>
                  <span>
                    <b>{r.title}</b>
                  </span>
                  <span className="evening-min">{r.minutes}分</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function Fold({ label, n, children }: { label: string; n: number; children: ReactNode }) {
  if (!n) return null;
  return (
    <details className="evening-fold">
      <summary>
        <span>{label}</span>
        <span className="evening-count">{n}件</span>
      </summary>
      {children}
    </details>
  );
}
const Name = ({ r }: { r: EveningRef }) => (
  <button type="button" className="evening-name" onClick={() => openTask(r.taskId)}>
    {r.title}
  </button>
);

/** 今夜は出していない物と、済んだ物。件数だけを出し、押すと中が見える */
function Hidden({ view, over, act }: { view: EveningView; over: EveningItemView[]; act: Act }) {
  const undo = (id: number) => (
    <button type="button" className="link-btn evening-undo" onClick={() => void act({ act: "undo", id }, () => "元に戻しました")}>
      元に戻す
    </button>
  );
  const any = over.length + view.later.length + view.next.length + view.prepping.length + view.daytime.length > 0;
  return (
    <>
      <Fold label="今夜、済んだ物" n={view.done.length}>
        <ul>
          {view.done.map((d) => (
            <li key={d.id}>
              <Name r={d} />
              <span className="evening-hint">{d.text}</span>
              {d.canUndo && undo(d.id)}
            </li>
          ))}
        </ul>
      </Fold>
      {any && <p className="evening-label">今夜は出していない物</p>}
      <Fold label="時間に入らない" n={over.length}>
        <ul>
          {over.map((it) => (
            <li key={it.id}>
              <Name r={it} />
              <span className="evening-hint">{it.minutes}分</span>
              {view.phase === "on" && (
                <button type="button" className="link-btn evening-first" onClick={() => void act({ act: "first", id: it.id }, () => "順番の一番上に入れました。残り時間に入る時だけ出ます")}>
                  これを先にやる
                </button>
              )}
            </li>
          ))}
        </ul>
      </Fold>
      <Fold label="今夜はやらない" n={view.later.length}>
        <ul>
          {view.later.map((r) => (
            <li key={r.id}>
              <Name r={r} />
              {undo(r.id)}
            </li>
          ))}
        </ul>
      </Fold>
      <Fold label="前のタスクが済むと始められる" n={view.next.length}>
        <ul>
          {view.next.map((r) => (
            <li key={r.taskId}>
              <Name r={r} />
              <span className="evening-hint">「{r.after}」が済むと、始められます</span>
            </li>
          ))}
        </ul>
      </Fold>
      <Fold label="AI が下ごしらえ中" n={view.prepping.length}>
        <ul>
          {view.prepping.map((r) => (
            <li key={r.taskId}>
              <Name r={r} />
              <span className="evening-hint">{r.aiName ? `${r.aiName}に頼みました。` : ""}選ぶだけの形になった夜に、順番に出ます</span>
              {r.canUndo && undo(r.id)}
            </li>
          ))}
        </ul>
      </Fold>
      <Fold label="昼や外でやる物" n={view.daytime.length}>
        <ul>
          {view.daytime.map((r) => (
            <li key={r.taskId}>
              <Name r={r} />
            </li>
          ))}
        </ul>
      </Fold>
    </>
  );
}

/**
 * AI の画面の代わりに出す札。順番が済むまで、AI から届いた物は件数だけにする(押せば開ける)。
 * 急ぎの物(今日までの期限・最優先)だけは、題名ごと出す
 */
export function EveningGate({ evening, waiting, onBack, onPeek }: { evening: Evening; /** AI から届いていて、今夜の順番に入れていない物の数 */ waiting: number; onBack: () => void; onPeek: () => void }) {
  const view = evening.view!;
  const plan = eveningPlan(view, evening.now);
  const head = plan.fit[0];
  const urgent = view.replies.filter((r) => r.urgent);
  const inOrder = view.items.filter((it) => it.waits).length;
  return (
    <div className="evening-gate">
      <section className="evening strip" aria-label="今夜の順番">
        <div>
          <p className="evening-kick">今夜の順番・あと{plan.fit.length}件</p>
          <b>{head?.title}</b>
          <p className="evening-hint">
            {head?.minutes}分・23:45 まで {fmtMinutes(plan.left)}
          </p>
        </div>
        <button type="button" className="btn primary evening-back" onClick={onBack}>
          {head?.running ? "戻る" : "やる"}
        </button>
      </section>
      <section className="evening-quiet" aria-label="AI から届いている物">
        <p>AI から届いている物</p>
        <p className="evening-n">{waiting}件</p>
        {urgent.length > 0 ? (
          <>
            <p className="evening-label">急ぎの物</p>
            <ul className="evening-rows evening-urgent">
              {urgent.map((r) => (
                <li key={r.taskId}>
                  <button type="button" className="evening-row" onClick={() => openTask(r.taskId)}>
                    <i>!</i>
                    <span>
                      <b>{r.title}</b>
                    </span>
                    <span className="evening-min">{r.minutes}分</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="evening-hint">急ぎは、ありません。急ぎの物は、ここに題名ごと出ます</p>
        )}
        <Last rows={view.last.filter((l) => l.task && !l.read)} />
        <p className="evening-hint">今夜の順番が済むと、残り時間で返せる物から出します</p>
        {inOrder > 0 && <p className="evening-hint">AI から届いた物のうち{inOrder}件は、もう今夜の順番に入れてあります</p>}
        <button type="button" className="link-btn evening-peek" onClick={onPeek}>
          それでも、いま開く
        </button>
      </section>
    </div>
  );
}
