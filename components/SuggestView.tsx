"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import AttentionBell from "./AttentionBell";
import { REFRESH_EVENT } from "./QuickAdd";
import { openTask, showToast } from "./taskActions";
import { useMarkSeen } from "./navNews";
import { useHomeFold } from "./useHomeFold";
import { KIND_LABELS, KINDS, type Suggestion } from "@/lib/suggest/model";

/**
 * AIのおすすめ(#401)。AIが選んだ、今あるタスクのリマインドと、まだ無いことの提案に1件ずつ答える。
 * 通知から開くことが多いので、理由と次の一歩を1件ずつ読めば答えられるようにする
 */

const BUTTONS: Record<Suggestion["kind"], { action: string; label: string; primary?: boolean }[]> = {
  remind: [
    { action: "today", label: "今日やる", primary: true },
    { action: "later", label: "後で" },
    { action: "dismiss", label: "要らない" },
  ],
  new: [
    { action: "task", label: "タスクにする", primary: true },
    { action: "dismiss", label: "要らない" },
  ],
};

const DONE_TEXT: Record<string, (s: Suggestion, seq?: number | null) => string> = {
  today: (s) => `${s.task?.seq ? `#${s.task.seq}` : s.title} を今日やる物にしました`,
  later: () => "後でにしました。また出すことがあります",
  dismiss: () => "要らないにしました。しばらく出しません",
  task: (_s, seq) => `タスクにしました${seq ? `(#${seq})` : ""}`,
};

/** おすすめを読み、1件ずつ答える。画面・ホライズン・全体を見渡すで同じ物を使う(#434) */
function useSuggestions(onAnswered?: () => void) {
  const [items, setItems] = useState<Suggestion[] | null>(null);
  const [status, setStatus] = useState<"ok" | "failed" | "login">("ok");
  const [busy, setBusy] = useState<number | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/suggestions").catch(() => null);
    if (res?.status === 401) return setStatus("login");
    const data = res?.ok ? ((await res.json().catch(() => null)) as { suggestions: Suggestion[] } | null) : null;
    if (!data) return setStatus("failed");
    setStatus("ok");
    setItems(data.suggestions);
  }, []);

  useEffect(() => {
    void load();
    window.addEventListener(REFRESH_EVENT, load);
    return () => window.removeEventListener(REFRESH_EVENT, load);
  }, [load]);

  const answer = async (s: Suggestion, action: string) => {
    setBusy(s.id);
    const res = await fetch(`/api/suggestions/${s.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as { error?: string; task?: { seq: number | null } | null } | null;
    setBusy(null);
    if (!res?.ok) {
      showToast({ text: data?.error ?? "答えを送れませんでした。電波を確かめてください", tone: "error" });
      return;
    }
    showToast({ text: DONE_TEXT[action](s, data?.task?.seq) });
    setItems((prev) => (prev ?? []).filter((x) => x.id !== s.id));
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
    onAnswered?.();
  };

  return { items, status, busy, answer };
}

/** おすすめを種類ごとに並べ、理由・次の一歩・答えのボタンを付ける。種類の見出しは、置く画面の見出しの1段下にする */
function SuggestCards({
  items,
  busy,
  onAnswer,
  level,
}: {
  items: Suggestion[];
  busy: number | null;
  onAnswer: (s: Suggestion, action: string) => void;
  level: 2 | 3;
}) {
  const Head = level === 2 ? "h2" : "h3";
  return (
    <>
      {KINDS.map((kind) => {
        const list = items.filter((s) => s.kind === kind);
        if (list.length === 0) return null;
        return (
          <section key={kind} className="suggest-section" aria-label={KIND_LABELS[kind]}>
            <Head className="suggest-head">{KIND_LABELS[kind]}</Head>
            <ul className="suggest-list">
              {list.map((s) => (
                <li key={s.id} className={`suggest-item ${kind}`}>
                  <div className="suggest-title">
                    {s.taskId ? (
                      <button type="button" className="link-btn" onClick={() => openTask(s.taskId!)}>
                        {s.task?.seq ? `#${s.task.seq} ` : ""}
                        {s.title}
                      </button>
                    ) : (
                      s.title
                    )}
                    {s.task?.dueDate && <span className="suggest-due">締切 {s.task.dueDate}</span>}
                  </div>
                  <p className="suggest-reason">{s.reason}</p>
                  {s.step && <p className="suggest-step">次の一歩: {s.step}</p>}
                  <div className="suggest-actions">
                    {BUTTONS[kind].map((b) => (
                      <button
                        key={b.action}
                        type="button"
                        className={`btn small ${b.primary ? "primary" : ""}`}
                        disabled={busy === s.id}
                        onClick={() => onAnswer(s, b.action)}
                      >
                        {b.label}
                      </button>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}

export default function SuggestView() {
  const router = useRouter();
  const { items, status, busy, answer } = useSuggestions();
  // 開いたら、メニューの新着を0にする(#566)
  useMarkSeen("suggest");

  useEffect(() => {
    if (status === "login") router.push("/login");
  }, [status, router]);

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">AIのおすすめ</h1>
        <div className="header-tools">
          <AttentionBell />
        </div>
      </div>
      <p className="suggest-intro">AIが、今あるタスクと、繰り返しの間隔・去年の今ごろから選びました。1件ずつ答えてください。</p>
      {status === "failed" && (
        <p className="suggest-error" role="alert">
          読み込めませんでした。電波を確かめてください
        </p>
      )}
      {items && items.length === 0 && <p className="empty">今はおすすめがありません。AIが毎日、材料を見て選びます</p>}
      {items && <SuggestCards items={items} busy={busy} onAnswer={(s, a) => void answer(s, a)} level={2} />}
    </>
  );
}

/**
 * ホライズンと、今日の始めの「全体を見渡す」に出すおすすめ(#434)。答え待ちがある時だけ出し、その場で答えられる。
 * shown を渡すと、その件数から先はたたんでおく(ホライズンで、今日の一覧を下へ押しやらない)
 */
export function SuggestPanel({ shown, onAnswered, phoneFold = false }: { shown?: number; onAnswered?: () => void; phoneFold?: boolean }) {
  const { items, busy, answer } = useSuggestions(onAnswered);
  const [all, setAll] = useState(false);
  // スマホのホライズンでは、1行にたたむ(#1597 の案A。決まりは lib/homeFold.ts)。今日の始めの画面(phoneFold なし)は前のまま
  const homeFold = useHomeFold("suggest");
  if (!items || items.length === 0) return null;
  if (phoneFold && homeFold.folded)
    return (
      <section className="suggest-panel folded" aria-label="AIのおすすめ">
        <button type="button" className="suggest-panel-fold" aria-expanded={false} onClick={homeFold.toggle}>
          <span className="suggest-panel-title">
            AIのおすすめ<span className="nav-count">{items.length}</span>
          </span>
          <span className="link-btn">見る</span>
        </button>
      </section>
    );
  // 種類の順(リマインド → 提案)に並べてから、たたむ
  const ordered = KINDS.flatMap((k) => items.filter((s) => s.kind === k));
  const hidden = shown && !all ? Math.max(0, ordered.length - shown) : 0;
  return (
    <section className="suggest-panel" aria-label="AIのおすすめ">
      <h2 className="suggest-panel-title">
        AIのおすすめ<span className="nav-count">{items.length}</span>
        {phoneFold && homeFold.phone && (
          /* 「ほかN件を見る」を開いた後の「たたむ」(3件に戻す)と取り違えないよう、文を分ける */
          <button type="button" className="link-btn suggest-panel-unfold" aria-expanded={true} onClick={homeFold.toggle}>
            1行にする
          </button>
        )}
      </h2>
      <SuggestCards items={hidden ? ordered.slice(0, shown) : ordered} busy={busy} onAnswer={(s, a) => void answer(s, a)} level={3} />
      {shown !== undefined && ordered.length > shown && (
        <button type="button" className="link-btn suggest-panel-more" onClick={() => setAll((a) => !a)}>
          {all ? "たたむ" : `ほか${hidden}件を見る`}
        </button>
      )}
    </section>
  );
}
