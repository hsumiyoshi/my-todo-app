"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { fetchWithTimeout, jaError, openTask, showToast } from "./taskActions";
import { SECRETARY_DEFAULT, setSecretaryName } from "./secretaryName";
import { toggleChat } from "./ChatDock";

/** サーバーの形(lib/clone/store.ts・lib/clone/state.ts)と同じ */
type Weight = "high" | "mid" | "low";
interface Want {
  id: number;
  text: string;
  reason: string;
  weight: Weight;
  status: "proposed" | "decided" | "dropped";
  edited: boolean;
  replacesId: number | null;
  replacesText: string | null;
}
interface Note {
  id: number;
  text: string;
  why: string;
  /** 出どころ(#1336)。clone は秘書の案。chat・answer・judgment は、あなたが自分で言った事 */
  source?: "clone" | "chat" | "answer" | "judgment" | "reply";
}
/** 秘書からの質問(#1336。lib/clone/asks.ts の Ask) */
interface Ask {
  id: number;
  text: string;
  status: "open" | "answered" | "dismissed";
  answer: string | null;
  createdAt: string;
}
interface WantStats {
  proposed: number;
  asIs: number;
  edited: number;
  dropped: number;
  pending: number;
  asIsRate: number | null;
}
interface ReviewStats {
  week: WantStats;
  all: WantStats;
  weekUsd: number;
}
interface Run {
  id: number;
  kind: "wants" | "review" | "drafts" | "asks" | "propose" | "triage";
  trigger: "weekly" | "button" | "hourly" | "chain";
  status: "running" | "ok" | "failed" | "skipped";
  startedAt: string;
  usd: number;
  summary: string | null;
  error: string | null;
}
/** 段2・段3の種類ごとの数(lib/clone/drafts.ts の KindStat) */
interface KindStat {
  key: string;
  aiLabel: string;
  target: "question" | "report";
  enabled: boolean;
  drafts: number;
  used: number;
  edited: number;
  other: number;
  answered: number;
  pending: number;
  rate: number | null;
  recent: { judged: number; used: number };
  offer: boolean;
}
/** 秘書が答えた物(lib/clone/drafts.ts の CloneAnswer) */
interface CloneAnswer {
  id: number;
  at: string;
  taskId: string;
  seq: number | null;
  title: string | null;
  question: string | null;
  aiLabel: string;
  option: string;
  reason: string;
  /** あなたが「違う」を押した時刻(#1336) */
  wrongAt?: string | null;
}
/** 秘書がした事(#1348。lib/chief/cards.ts・lib/chief/log.ts) */
interface ChiefKindStat {
  kind: "route" | "order";
  label: string;
  enabled: boolean;
  cards: number;
  direct: number;
  recent: { judged: number; used: number };
  offer: boolean;
}
interface ChiefLogItem {
  key: string;
  kind: "nudge" | "propose" | "route" | "order";
  id: number;
  at: string;
  task: { id: string; seq: number | null; title: string } | null;
  text: string;
  state: string;
  canWrong: boolean;
}
interface ChiefState {
  kinds: ChiefKindStat[];
  offers: ChiefKindStat[];
  nudges: { total: number; ai: number; human: number; week: number };
  cards: { propose: number; route: number; order: number };
  log: ChiefLogItem[];
}
/** 秘書がした事(代わりに答えた物と、つつき・提案・振り分け・順番)の、はじめに出す数(#1486) */
const DONE_SHOWN = 5;
/** 秘書がした事の1行。どちらか1つが入る */
interface Done {
  key: string;
  at: string;
  answer?: CloneAnswer;
  chief?: ChiefLogItem;
}
/** 畳んだ欄のうち、開いた物(#1486)。この端末で覚える */
const FOLD_KEY = "todo:clone:open";
const CHIEF_LOG_LABEL: Record<ChiefLogItem["kind"], string> = { nudge: "つついた", propose: "提案", route: "振り分け", order: "順番" };

/** 合った・合わなかった数(lib/clone/growth.ts) */
interface Tally {
  hit: number;
  total: number;
}
/** 育ちの記録の1週(#1371。lib/clone/growth.ts の GrowthWeek) */
interface GrowthWeek {
  from: string;
  label: string;
  current: boolean;
  rules: { human: number; adopted: number };
  agree: Tally & { rate: number | null; judgment: Tally; drafts: Tally; cards: Tally; answers: Tally };
  delta: number | null;
  entrusted: number;
  learned: string[];
}

interface State {
  /** 秘書の呼び名(#1371)と、長さの上限 */
  name?: string;
  nameMax?: number;
  /** 育ちの記録(#1371)。新しい週から */
  growth?: GrowthWeek[];
  wants: { proposed: Want[]; decided: Want[]; dropped: Want[] };
  notes: { proposed: Note[]; adopted: Note[] };
  lastReview: { at: string; summary: string | null; stats: ReviewStats | null } | null;
  runs: Run[];
  running: boolean;
  nextWeeklyAt: string;
  keySet: boolean;
  kinds: KindStat[];
  offers: KindStat[];
  pendingDrafts: number;
  answers: CloneAnswer[];
  /** 秘書からの質問(#1336・#1371)。1日の数は決めない。答えていない物は openMax まで */
  asks?: { open: number; made24h: number; room: number; openMax: number; stoppedToday: boolean; chain: boolean; recent: Ask[] };
  /** 秘書がした事(#1348) */
  chief?: ChiefState;
  /** 秘書の今週(#1486)。今週(育ちの記録の先頭の週)に秘書がした事の数 */
  week?: { drafts: number; answers: number; asks: number; nudges: number; cards: number; triage: number };
  /** 日付なしの仕分けの下書き(#1485)で、答えていない行の数 */
  triagePending?: number;
  spend: { usd: number; cloneUsd: number; cap: number; cloneCap: number; stopped: boolean };
  limits: { text: number };
}

const WEIGHTS: Weight[] = ["high", "mid", "low"];
const WEIGHT_LABEL: Record<Weight, string> = { high: "高", mid: "中", low: "低" };
const KIND_LABEL: Record<Run["kind"], string> = { wants: "表を見直す", review: "週のふり返り", drafts: "下書き", asks: "質問", propose: "今の詰まりへの提案", triage: "日付なしの仕分け" };
/** 決まりの出どころ(#1336)。あなたが自分で言った事には「あなたの言葉」を付ける */
const SOURCE_LABEL: Record<string, string> = { chat: "窓で覚えた", answer: "質問への答え", judgment: "判断を直した", reply: "返事に添えた訳" };
const ASK_STATUS: Record<Ask["status"], string> = { open: "まだ答えていません", answered: "答えた", dismissed: "今は答えない" };
const TRIGGER_LABEL: Record<Run["trigger"], string> = { weekly: "週の回", button: "ボタン", hourly: "毎時", chain: "続けて" };
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const STATUS_LABEL: Record<Run["status"], string> = { running: "動いています", ok: "済んだ", failed: "失敗", skipped: "止めた" };
/** 日本時間の「12/9 21:30」 */
function jst(iso: string): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(iso))
      .map((x) => [x.type, x.value])
  );
  return `${p.month}/${p.day} ${p.hour}:${p.minute}`;
}
const pct = (r: number | null) => (r === null ? "—" : `${Math.round(r * 100)}%`);
/** 前の週との差(ポイント)。上がった時は +、下がった時は −、無い時は — */
const diff = (d: number | null) => (d === null ? "—" : d > 0 ? `+${d}` : d < 0 ? `−${-d}` : "±0");
const usd = (n: number) => `${n.toFixed(2)}ドル`;
/** 動いている間に読み直す間隔 */
const RUNNING_POLL_MS = 3000;

/**
 * 秘書の画面(#1261 のクローンの画面。#1371 で受付・秘書長・クローンを1人の「秘書」にまとめた)。
 * 一番上に育ちの記録(週ごとの、覚えた決まり・合った割合と前の週との差・任された種類・今週わかった事)。呼び名はここで変える。
 * 案は「決める・直す・外す」、決めた物は「直す・外す」、外した物は「戻す」。週のふり返りの決まりの案は「採る・外す」。
 * 下書きの数(種類ごと)・任せる種類(入れる・やめる・「任せますか」)・秘書が答えた物・秘書がした事・月の費用
 */
export default function CloneView() {
  const router = useRouter();
  const [state, setState] = useState<State | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  // 直している行と、その下書き
  const [editing, setEditing] = useState<number | null>(null);
  // 秘書がした事(#1348・#1486)は、はじめは新しい5件だけ(スマホで長くしない)
  const [doneAll, setDoneAll] = useState(false);
  // 畳んだ欄(#1486)。はじめは閉じ、開いた欄はこの端末で覚える
  const [folds, setFolds] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem(FOLD_KEY) ?? "[]");
      if (Array.isArray(v)) setFolds(new Set(v.map(String)));
    } catch {
      // 覚えられない端末では、閉じたまま
    }
  }, []);
  const toggleFold = (id: string, open: boolean) =>
    setFolds((prev) => {
      if (prev.has(id) === open) return prev;
      const next = new Set(prev);
      if (open) next.add(id);
      else next.delete(id);
      try {
        localStorage.setItem(FOLD_KEY, JSON.stringify([...next]));
      } catch {
        // 覚えられなくても、開け閉めはできる
      }
      return next;
    });
  // 呼び名を変える欄(#1371)
  const [naming, setNaming] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ text: string; weight: Weight }>({ text: "", weight: "mid" });

  const load = useCallback(async () => {
    try {
      const res = await fetchWithTimeout("/api/clone");
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as State;
      setState(data);
      if (data.name) setSecretaryName(data.name);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [router]);
  useEffect(() => {
    void load();
  }, [load]);
  // 秘書の呼び名(#1371)
  const nm = state?.name ?? SECRETARY_DEFAULT;
  // 動いている間は、終わるまで読み直す
  const running = !!state?.running;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void load(), RUNNING_POLL_MS);
    return () => clearInterval(t);
  }, [running, load]);

  /** 送って、返った state で画面を替える。断られたら知らせる */
  const send = async (key: string, url: string, body: unknown): Promise<{ run?: Run } | null> => {
    setBusy(key);
    try {
      const res = await fetchWithTimeout(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = (await res.json().catch(() => null)) as { state?: State; run?: Run; error?: string } | null;
      if (!res.ok) {
        showToast({ text: `できませんでした: ${jaError(data?.error ?? String(res.status))}`, tone: "error" });
        if (res.status === 409) void load();
        return null;
      }
      if (data?.state) setState(data.state);
      return data;
    } catch {
      showToast({ text: "つながらないため送れませんでした。電波の良い所でもう一度押してください", tone: "error" });
      return null;
    } finally {
      setBusy(null);
    }
  };

  const review = async () => {
    const r = await send("run", "/api/clone/run", { kind: "wants" });
    if (r?.run?.status === "skipped") showToast({ text: r.run.error ?? "動かせませんでした", tone: "error" });
    else if (r?.run) showToast({ text: `${nm}が表を見直しています。終わると案が出ます` });
  };
  const makeDrafts = async () => {
    const r = await send("drafts", "/api/clone/run", { kind: "drafts" });
    if (r?.run?.status === "skipped") showToast({ text: r.run.error ?? "動かせませんでした", tone: "error" });
    else if (r?.run) showToast({ text: `${nm}が下書きを作っています。終わると、質問と報告のカードに出ます` });
  };
  const makeAsks = async () => {
    const r = await send("asks", "/api/clone/run", { kind: "asks" });
    if (r?.run?.status === "skipped") showToast({ text: r.run.error ?? "動かせませんでした", tone: "error" });
    else if (r?.run) showToast({ text: `${nm}が質問を作っています。出来ると、${nm}の窓の上に出ます` });
  };
  /** 呼び名を変える(#1371)。決まり文が変わるので、次に話す時から新しい話になる */
  const rename = async () => {
    if (naming === null) return;
    setBusy("name");
    try {
      const res = await fetchWithTimeout("/api/chat/name", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: naming }) });
      const data = (await res.json().catch(() => null)) as { name?: string; error?: string } | null;
      if (!res.ok || !data?.name) {
        showToast({ text: `変えられませんでした: ${jaError(data?.error ?? String(res.status))}`, tone: "error" });
        return;
      }
      setSecretaryName(data.name);
      setNaming(null);
      showToast({ text: `呼び名を「${data.name}」にしました。次に話す時から、窓でも使います` });
      await load();
    } catch {
      showToast({ text: "つながらないため変えられませんでした。電波の良い所でもう一度押してください", tone: "error" });
    } finally {
      setBusy(null);
    }
  };
  /** 秘書の答えに「違う」(#1336)。その種類を任せるのをやめ、AI にもう一度聞くよう、タスクにコメントする */
  const wrong = async (a: CloneAnswer) => {
    const r = await send(`a${a.id}`, `/api/clone/answers/${a.id}`, { action: "wrong" });
    if (r) showToast({ text: `${a.aiLabel}の質問を任せるのをやめ、もう一度聞くよう、タスクにコメントしました` });
  };
  /** 秘書の振り分け・順番決めを任せる・やめる・「まだ」と返す(#1348)。入れるのは人間だけ */
  const chiefKind = async (k: ChiefKindStat, action: "enable" | "disable" | "decline") => {
    const r = await send(`ck${k.kind}`, "/api/chief/kinds", { kind: k.kind, action });
    if (!r) return;
    showToast({
      text: action === "enable" ? `${k.label}を、${nm}に任せました` : action === "disable" ? `${k.label}は、札で聞く形に戻しました` : "まだ任せません。また10件たまったら聞きます",
    });
  };
  /** 秘書がした事に「違う」(#1348)。つつきは、その詰まりをもうつつかない。当てた札は元に戻し、任せるのをやめる */
  const chiefWrong = async (it: ChiefLogItem) => {
    const r =
      it.kind === "nudge"
        ? await send(`cw${it.key}`, `/api/chief/nudges/${it.id}`, { action: "wrong" })
        : await send(`cw${it.key}`, `/api/chat/proposals/${it.id}`, { action: "differ", text: "" });
    if (!r) return;
    if (it.kind !== "nudge") void load();
    // 戻せなかった時(AI が作業を始めた・状態が動いた など)は、その訳を出す。任せるのは、どちらでもやめる
    const c = (r as { chief?: { reverted?: boolean; why?: string | null } }).chief;
    const text =
      it.kind === "nudge"
        ? "この詰まりは、もうつつきません"
        : c && !c.reverted
          ? `任せるのをやめました。元には戻していません(${c.why ?? "その後に変わっています"})`
          : "元に戻し、任せるのをやめました";
    showToast({ text });
  };
  /** 種類を任せる・やめる・「まだ」と返す(段3)。入れるのは人間だけ */
  const kind = async (k: KindStat, action: "enable" | "disable" | "decline") => {
    const r = await send(`k${k.key}`, "/api/clone/kinds", { kind: k.key, action });
    if (!r) return;
    showToast({
      text:
        action === "enable"
          ? `${k.aiLabel}の質問を、${nm}に任せました`
          : action === "disable"
            ? `${k.aiLabel}の質問は、あなたが答える形に戻しました`
            : "まだ任せません。また10件たまったら聞きます",
    });
  };
  const want = (w: Want, action: string, extra: Record<string, unknown> = {}) => send(`w${w.id}`, `/api/clone/wants/${w.id}`, { action, ...extra });
  const note = (n: Note, action: "adopt" | "drop") => send(`n${n.id}`, `/api/clone/notes/${n.id}`, { action });
  const startEdit = (w: Want) => {
    setDraft({ text: w.text, weight: w.weight });
    setEditing(w.id);
  };
  const saveEdit = async (w: Want) => {
    const r = await want(w, "edit", { text: draft.text, weight: draft.weight });
    if (r) setEditing(null);
  };

  if (!state) {
    return (
      <div className="clone-page">
        <div className="page-header">
          <h1 className="view-title">{nm}</h1>
        </div>
        {failed ? (
          <div className="ai-stale" role="status">
            読み込めませんでした
            <button type="button" className="btn small" onClick={() => void load()}>
              読み直す
            </button>
          </div>
        ) : (
          <div className="empty">読み込み中…</div>
        )}
      </div>
    );
  }

  const max = state.limits.text;
  /** 1行。案・決めた物・外した物で、出すボタンを変える */
  const row = (w: Want, place: "proposed" | "decided" | "dropped") => (
    <li key={w.id} className={`clone-row${place === "dropped" ? " dropped" : ""}`} data-id={w.id}>
      <div className="clone-row-main">
        <span className={`clone-weight ${w.weight}`} aria-label={`重み ${WEIGHT_LABEL[w.weight]}`}>
          {WEIGHT_LABEL[w.weight]}
        </span>
        <span className="clone-text">{w.text}</span>
        {w.edited && place !== "proposed" && <span className="clone-tag">直した</span>}
      </div>
      {w.replacesText && place === "proposed" && <div className="clone-sub">「{w.replacesText}」の言い直しです。決めると、元の物は外れます</div>}
      <div className="clone-reason">訳: {w.reason}</div>
      {editing === w.id ? (
        <div className="clone-edit">
          <textarea
            className="clone-textarea"
            aria-label="やりたい事"
            rows={2}
            maxLength={max}
            value={draft.text}
            onChange={(e) => setDraft((d) => ({ ...d, text: e.target.value }))}
          />
          <div className="clone-actions">
            <span className="clone-weights" role="group" aria-label="重み">
              {WEIGHTS.map((k) => (
                <button key={k} type="button" className="btn small" aria-pressed={draft.weight === k} onClick={() => setDraft((d) => ({ ...d, weight: k }))}>
                  {WEIGHT_LABEL[k]}
                </button>
              ))}
            </span>
            <span className="clone-count">
              {draft.text.length}/{max}
            </span>
          </div>
          <div className="clone-actions">
            <button type="button" className="btn small primary" disabled={busy === `w${w.id}` || !draft.text.trim()} onClick={() => void saveEdit(w)}>
              直して決める
            </button>
            <button type="button" className="btn small" onClick={() => setEditing(null)}>
              やめる
            </button>
          </div>
        </div>
      ) : (
        <div className="clone-actions">
          {place === "proposed" && (
            <button type="button" className="btn small primary" disabled={busy === `w${w.id}`} onClick={() => void want(w, "decide")}>
              決める
            </button>
          )}
          {place !== "dropped" && (
            <button type="button" className="btn small" disabled={busy === `w${w.id}`} onClick={() => startEdit(w)}>
              直す
            </button>
          )}
          {place !== "dropped" ? (
            <button type="button" className="btn small" disabled={busy === `w${w.id}`} onClick={() => void want(w, "drop")}>
              外す
            </button>
          ) : (
            <button type="button" className="btn small" disabled={busy === `w${w.id}`} onClick={() => void want(w, "undrop")}>
              戻す
            </button>
          )}
        </div>
      )}
    </li>
  );

  const { proposed, decided, dropped } = state.wants;
  const stats = state.lastReview?.stats ?? null;
  const statRows: [string, keyof WantStats][] = [
    ["出した案", "proposed"],
    ["そのまま決めた", "asIs"],
    ["直して決めた", "edited"],
    ["外した", "dropped"],
    ["まだ見ていない", "pending"],
  ];

  // 呼び名の字の数は、サーバーと同じく NFKC にそろえて前後の空白を除き、絵文字も1字に数える(#1371)
  const nameMax = state.nameMax ?? 12;
  const nameLen = naming === null ? 0 : Array.from(naming.normalize("NFKC").trim()).length;
  const nameOver = nameLen > nameMax;
  const growth = state.growth ?? [];
  const thisWeek = growth[0] ?? null;
  // 今週わかった事は、今週の物。まだ無ければ、いちばん新しい週の物
  const learnedWeek = growth.find((w) => w.learned.length > 0) ?? null;
  /** 代わりに答えた物の1行(#1336)。取り消せないので「違う」だけを出す */
  const answerRow = (a: CloneAnswer) => (
    <li key={`a${a.id}`} className="clone-row clone-answer" data-answer={a.id}>
      <div className="clone-row-main">
        <time dateTime={a.at}>{jst(a.at)}</time>
        <span className="clone-tag">代わりに答えた・{a.aiLabel}</span>
      </div>
      <button type="button" className="link-btn clone-answer-task" onClick={() => openTask(a.taskId)}>
        #{a.seq ?? "?"} {a.title ?? "(消えたタスク)"}
      </button>
      {a.question && <div className="clone-sub">質問: {short(a.question.replace(/\s+/g, " "), 80)}</div>}
      <div className="clone-text">選んだ答え: {a.option}</div>
      <div className="clone-reason">訳: {a.reason}</div>
      <div className="clone-actions">
        {a.wrongAt ? (
          <span className="clone-tag wrong">「違う」と伝えた({jst(a.wrongAt)})</span>
        ) : (
          <>
            <span className="clone-sub">取り消せません。「違う」で、その種類を任せるのをやめ、AI にもう一度聞くようコメントします</span>
            <button type="button" className="btn small clone-wrong" disabled={busy === `a${a.id}`} onClick={() => void wrong(a)}>
              違う
            </button>
          </>
        )}
      </div>
    </li>
  );
  /** つつき・提案・振り分け・順番の1行(#1348) */
  const chiefRow = (it: ChiefLogItem) => (
    <li key={`c${it.key}`} className="clone-row clone-chief" data-chief={it.key}>
      <div className="clone-row-main">
        <time dateTime={it.at}>{jst(it.at)}</time>
        <span className="clone-tag">{CHIEF_LOG_LABEL[it.kind]}</span>
        {it.task && (
          <button type="button" className="link-btn clone-answer-task" onClick={() => openTask(it.task!.id)}>
            #{it.task.seq ?? "?"} {short(it.task.title, 40)}
          </button>
        )}
      </div>
      <div className="clone-text">{it.text}</div>
      <div className="clone-actions">
        <span className="clone-sub">{it.state}</span>
        {it.canWrong && (
          <button type="button" className="btn small clone-wrong" disabled={busy === `cw${it.key}`} onClick={() => void chiefWrong(it)}>
            違う
          </button>
        )}
      </div>
    </li>
  );
  // あなたの番(#1486)。秘書が、あなたの答えを待っている物
  const offerCount = state.offers.length + (state.chief?.offers.length ?? 0);
  const asks = state.asks;
  // 「今日はここまで」の日は、窓に質問を出さない(lib/clone/run.ts の asksBox)ので、ここにも出さない
  const askOpen = asks && !asks.stoppedToday ? asks.open : 0;
  const triagePending = state.triagePending ?? 0;
  const turnCount = offerCount + proposed.length + state.notes.proposed.length + askOpen + triagePending;
  // 秘書がした事(#1486)。代わりに答えた物と、つつき・提案・振り分け・順番を、新しい順に1つに並べる
  const done: Done[] = [
    ...state.answers.map((a) => ({ key: `a${a.id}`, at: a.at, answer: a })),
    ...(state.chief?.log ?? []).map((it) => ({ key: `c${it.key}`, at: it.at, chief: it })),
  ].sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0));
  const week = state.week;
  const weekDone: [string, number][] = week
    ? [
        ["下書き", week.drafts],
        ["代わりに答えた", week.answers],
        ["質問", week.asks],
        ["つついた", week.nudges],
        ["札", week.cards],
        ["仕分けの下書き", week.triage],
      ]
    : [];
  const questionKinds = state.kinds.filter((k) => k.target === "question");
  const entrusted = questionKinds.filter((k) => k.enabled).length + (state.chief?.kinds.filter((k) => k.enabled).length ?? 0);
  return (
    <div className="clone-page">
      <div className="page-header">
        <h1 className="view-title">{nm}</h1>
        <div className="clone-actions">
          <button type="button" className="btn small clone-name-edit" aria-expanded={naming !== null} onClick={() => setNaming((v) => (v === null ? nm : null))}>
            名前
          </button>
          <button type="button" className="btn small primary clone-run" disabled={state.running || busy === "run"} onClick={() => void review()}>
            {state.running ? "動いています…" : "表を見直す"}
          </button>
        </div>
      </div>
      {naming !== null && (
        <div className="clone-name-form" role="group" aria-label="呼び名を変える">
          <label htmlFor="clone-name-input">呼び名(窓・画面・札に出る名前。{nameMax}字まで)</label>
          <div className="clone-actions">
            <input
              id="clone-name-input"
              type="text"
              value={naming}
              onChange={(e) => setNaming(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing && naming.trim() && !nameOver) void rename();
              }}
            />
            <span className={`clone-count${nameOver ? " over" : ""}`}>
              {nameLen}/{nameMax}
            </span>
            <button type="button" className="btn small primary" disabled={busy === "name" || !naming.trim() || nameOver} onClick={() => void rename()}>
              変える
            </button>
            <button type="button" className="btn small" onClick={() => setNaming(null)}>
              やめる
            </button>
          </div>
          <div className="clone-sub">変えると、次に話す時から新しい話になります。前の話は残ります。</div>
        </div>
      )}
      <p className="clone-lead">
        {nm}は、あなたの代わりに窓で話し、窓の外でも動く AI です。決めるのは、あなたです。下の「あなたの番」に答えると、{nm}が次に進めます。
        <Link href="/ai" className="link-btn">
          AI の画面へ
        </Link>
      </p>
      {state.running && (
        <div className="clone-status" role="status">
          {nm}が動いています。終わると、ここに案が出ます。
        </div>
      )}
      {!state.keySet && (
        <div className="clone-status" role="status">
          API の鍵がまだありません。{nm}の窓の上の欄で鍵を入れると動きます。
        </div>
      )}
      {state.spend.stopped && (
        <div className="clone-status" role="status">
          今月の上限に近いので、窓の外の{nm}を止めています。下書き・答え・質問も止まります。来月の1日に戻ります。
        </div>
      )}
      {failed && (
        <div className="ai-stale" role="status">
          読み直せませんでした
          <button type="button" className="btn small" onClick={() => void load()}>
            読み直す
          </button>
        </div>
      )}

      <section className="clone-sec clone-turn" aria-label="あなたの番">
        <h2 className="clone-h">
          あなたの番{turnCount > 0 && <span className="clone-turn-n">{turnCount}件</span>}
        </h2>
        <p className="clone-sub">{nm}が、あなたの答えを待っている物です。答えると、{nm}が次に進めます。</p>
        {turnCount === 0 && <div className="clone-empty">今は、ありません。「表を見直す」を押すと、{nm}がやりたい事の案を出します。</div>}
        {offerCount > 0 && (
          <section className="clone-part clone-offers" aria-label="任せますか">
            {state.chief?.offers.map((k) => (
              <div key={k.kind} className="clone-offer" data-chief-kind={k.kind}>
                <div className="clone-offer-q">
                  {nm}に{k.label}を任せますか
                </div>
                <div className="clone-sub">
                  直近{k.recent.judged}件のうち{k.recent.used}件を、あなたは札のまま当てました。任せると、{nm}が札をそのまま当てます。当てた物には印が付き、「違う」で戻せます。
                </div>
                <div className="clone-actions">
                  <button type="button" className="btn small primary" disabled={busy === `ck${k.kind}`} onClick={() => void chiefKind(k, "enable")}>
                    任せる
                  </button>
                  <button type="button" className="btn small" disabled={busy === `ck${k.kind}`} onClick={() => void chiefKind(k, "decline")}>
                    まだ
                  </button>
                </div>
              </div>
            ))}
            {state.offers.map((k) => (
              <div key={k.key} className="clone-offer" data-kind={k.key}>
                <div className="clone-offer-q">{k.aiLabel}の質問を任せますか</div>
                <div className="clone-sub">
                  直近{k.recent.judged}件のうち{k.recent.used}件を、あなたは下書きのまま送りました。任せると、{nm}が選択肢から1つ選んで答えます。
                </div>
                <div className="clone-actions">
                  <button type="button" className="btn small primary" disabled={busy === `k${k.key}`} onClick={() => void kind(k, "enable")}>
                    任せる
                  </button>
                  <button type="button" className="btn small" disabled={busy === `k${k.key}`} onClick={() => void kind(k, "decline")}>
                    まだ
                  </button>
                </div>
              </div>
            ))}
          </section>
        )}
        {proposed.length > 0 && (
          <section className="clone-part" aria-label="案">
            <h3 className="clone-group-h">やりたい事の案({proposed.length})</h3>
            <ul className="clone-list">{proposed.map((w) => row(w, "proposed"))}</ul>
          </section>
        )}
        {state.notes.proposed.length > 0 && (
          <section className="clone-part" aria-label="決まりの案">
            <h3 className="clone-group-h">決まりの案({state.notes.proposed.length})</h3>
            <div className="clone-sub">週のふり返りで{nm}が出した、次から使う決まりの案です。採ると、{nm}が毎回読みます。</div>
            <ul className="clone-list">
              {state.notes.proposed.map((n) => (
                <li key={n.id} className="clone-row" data-note={n.id}>
                  <div className="clone-text">{n.text}</div>
                  <div className="clone-reason">訳: {n.why}</div>
                  <div className="clone-actions">
                    <button type="button" className="btn small primary" disabled={busy === `n${n.id}`} onClick={() => void note(n, "adopt")}>
                      採る
                    </button>
                    <button type="button" className="btn small" disabled={busy === `n${n.id}`} onClick={() => void note(n, "drop")}>
                      外す
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
        {askOpen > 0 && (
          <div className="clone-part clone-turn-line" data-turn="asks">
            <span>
              {nm}からの質問 {askOpen}件。答えるのは、{nm}の窓です
            </span>
            <button type="button" className="btn small primary" onClick={() => toggleChat(true)}>
              窓で答える
            </button>
          </div>
        )}
        {triagePending > 0 && (
          <div className="clone-part clone-turn-line" data-turn="triage">
            <span>日付なしの仕分けの下書き {triagePending}件。答えるのは、ホームの「日付なし」です</span>
            <Link href="/" className="btn small primary">
              ホームで答える
            </Link>
          </div>
        )}
      </section>

      <section className="clone-sec clone-growth" aria-label={`${nm}の今週`}>
        <h2 className="clone-h">
          {nm}の今週{thisWeek && <span className="clone-h-sub">{thisWeek.label}</span>}
        </h2>
        <p className="clone-sub">{nm}が自分でした事です。違う物は「違う」を押してください。{nm}は、その種類を任されるのをやめるか、その詰まりをつつくのをやめます。</p>
        {thisWeek && (
          <div className="clone-growth-now" data-week={thisWeek.from.slice(0, 10)}>
            <div className="clone-growth-big">
              <span className="clone-growth-label">あなたと合った割合</span>
              <strong className="clone-growth-rate" title={`${thisWeek.agree.hit}/${thisWeek.agree.total}`}>
                {pct(thisWeek.agree.rate)}
              </strong>
              <span className={`clone-growth-delta${thisWeek.delta !== null && thisWeek.delta > 0 ? " up" : thisWeek.delta !== null && thisWeek.delta < 0 ? " down" : ""}`}>
                先週から {diff(thisWeek.delta)}
              </span>
            </div>
            {weekDone.length > 0 && (
              <ul className="clone-week-done" aria-label="今週した事の数">
                {weekDone.map(([label, n]) => (
                  <li key={label}>
                    {label} <strong>{n}</strong>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <h3 className="clone-group-h">今週わかった事</h3>
        {learnedWeek ? (
          <>
            {!learnedWeek.current && <div className="clone-sub">{learnedWeek.label}の週の物です。今週の分は、週の見直しの後に出ます。</div>}
            <ul className="clone-learned">
              {learnedWeek.learned.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          </>
        ) : (
          <div className="clone-empty">まだありません。週に1回、表を見直す時に、{nm}が1〜3行で書きます。</div>
        )}
        <section className="clone-part" aria-label={`${nm}がした事`}>
          <h3 className="clone-group-h">した事(新しい順)</h3>
          {done.length === 0 ? (
            <div className="clone-empty">まだありません。任せた種類の質問に答えた物と、「今の詰まり」へのつつき・提案・札が、ここに並びます。</div>
          ) : (
            <ul className="clone-list">
              {(doneAll ? done : done.slice(0, DONE_SHOWN)).map((d) => (d.answer ? answerRow(d.answer) : chiefRow(d.chief!)))}
              {done.length > DONE_SHOWN && (
                <li className="clone-row">
                  <button type="button" className="link-btn" aria-expanded={doneAll} onClick={() => setDoneAll((v) => !v)}>
                    {doneAll ? "たたむ" : `ほか ${done.length - DONE_SHOWN}件を見る`}
                  </button>
                </li>
              )}
            </ul>
          )}
        </section>
      </section>

      <section className="clone-sec" aria-label={`${nm}の動き方`}>
        <h2 className="clone-h">{nm}の動き方</h2>
        <p className="clone-sub">いつ・何をするかです。押すと、時を待たずに今すぐ動きます。</p>
        <ul className="clone-how">
          <li className="clone-how-row" data-how="drafts">
            <div className="clone-how-when">AI の質問・報告が来たら</div>
            <div className="clone-how-what">
              1時間の内に、答えの下書きを付けます。下書きは、質問と報告のカードに出ます。任せた種類の質問には、選択肢から1つ選んで答えます。
            </div>
            <div className="clone-how-foot">
              <span className="clone-sub">選ぶ前の下書き {state.pendingDrafts}件</span>
              <button type="button" className="btn small clone-drafts-run" disabled={state.running || busy === "drafts"} onClick={() => void makeDrafts()}>
                下書きを作る
              </button>
            </div>
          </li>
          {asks && (
            <li className="clone-how-row" data-how="asks">
              <div className="clone-how-when">毎日</div>
              <div className="clone-how-what">
                あなたの決め方で分からない所を、{nm}の窓で1つずつ聞きます。答えると、まだ確かめたい事があれば続けて聞きます。「今日はここまで」で、その日は止まります。
              </div>
              <div className="clone-how-foot">
                <span className="clone-sub clone-asks-count">
                  答えていない {asks.open}件・この24時間に作った {asks.made24h}件
                  {asks.stoppedToday ? "・今日はここまで(明日また聞きます)" : asks.chain ? "・答えると、続けて聞きます" : ""}
                </span>
                <button type="button" className="btn small clone-asks-run" disabled={state.running || busy === "asks"} onClick={() => void makeAsks()}>
                  質問を作る
                </button>
              </div>
            </li>
          )}
          {state.chief && (
            <li className="clone-how-row" data-how="nudge">
              <div className="clone-how-when">毎時</div>
              <div className="clone-how-what">
                ホームの計画の行で決めた「今の詰まり」が24時間動いていない時、AI の番ならコメントでつつきます。2回つついても動かなければ、次の一手の札を窓に出します。あなたの番なら、計画の行に止まった日数を出します。
              </div>
              <div className="clone-how-foot">
                <span className="clone-sub">この7日につついた {state.chief.nudges.week}回</span>
              </div>
            </li>
          )}
          <li className="clone-how-row" data-how="triage">
            <div className="clone-how-when">毎日</div>
            <div className="clone-how-what">日付の無いタスクの行き先(今週やる・いつか・AI に下調べ・やめる候補)を下書きします。答えるのは、ホームの「日付なし」です。</div>
            <div className="clone-how-foot">
              <span className="clone-sub">答えていない仕分けの下書き {triagePending}件</span>
            </div>
          </li>
          <li className="clone-how-row" data-how="weekly">
            <div className="clone-how-when">週に1回</div>
            <div className="clone-how-what">自分の案の出し方をふり返り、やりたい事の表の案と、決まりの案を出します。今週わかった事も書きます。</div>
            <div className="clone-how-foot">
              <span className="clone-sub">次の週の回: {jst(state.nextWeeklyAt)}ごろ</span>
            </div>
          </li>
          <li className="clone-how-row" data-how="chat">
            <div className="clone-how-when">窓で話した時</div>
            <div className="clone-how-what">振り分け(どの AI に渡すか)と順番の札を出します。任せた種類は、札をそのまま当てます。</div>
          </li>
        </ul>
        <h3 className="clone-group-h">{nm}がしない事</h3>
        <ul className="clone-how-not">
          <li>本番・送る・払う・予約・消す・片付け・取り下げ・「自分でやる」の質問と、選択肢の無い質問・本人だけの質問には、代わりに答えません</li>
          <li>AI の報告は、代わりに選びません。報告は、いつもあなたが選びます</li>
          <li>家族と決める事は、代わりに決めません。「家族に聞く」の札だけを出します</li>
          <li>趣味の計画の詰まりは、つつきません</li>
          <li>日付なしの仕分けは、下書きだけです。行き先を当てるのは、あなたです</li>
          <li>あなたに通知は送りません</li>
        </ul>
      </section>

      <Fold id="memory" label={`${nm}が覚えている事`} count={`やりたい事 ${decided.length}・決まり ${state.notes.adopted.length}`} open={folds.has("memory")} onOpen={(o) => toggleFold("memory", o)}>
        <p className="clone-sub">{nm}が判断に使う物です。直すと、次から変わります。</p>
        <section className="clone-part" aria-label="やりたい事">
          <h3 className="clone-group-h">やりたい事({decided.length})</h3>
          {decided.length === 0 ? (
            <div className="clone-empty">まだ決めた物はありません。案を「決める」と、ここに並びます。</div>
          ) : (
            WEIGHTS.map((k) => {
              const list = decided.filter((w) => w.weight === k);
              return list.length ? (
                <div key={k} className="clone-group" data-weight={k}>
                  <h4 className="clone-group-h">重み {WEIGHT_LABEL[k]}</h4>
                  <ul className="clone-list">{list.map((w) => row(w, "decided"))}</ul>
                </div>
              ) : null;
            })
          )}
        </section>
        <section className="clone-part" aria-label="採った決まり">
          <h3 className="clone-group-h">採った決まり({state.notes.adopted.length})</h3>
          {state.notes.adopted.length === 0 ? (
            <div className="clone-empty">
              採った決まりはありません。採った決まりは、{nm}が毎回読みます(新しい20件。あなたの言葉は別に新しい40件)。
            </div>
          ) : (
            <ul className="clone-list">
              {state.notes.adopted.map((n) => (
                <li key={n.id} className="clone-row" data-note={n.id}>
                  {n.source && SOURCE_LABEL[n.source] && (
                    <div className="clone-row-main">
                      <span className="clone-tag on">あなたの言葉</span>
                      <span className="clone-sub">{SOURCE_LABEL[n.source]}</span>
                    </div>
                  )}
                  <div className="clone-text">{n.text}</div>
                  <div className="clone-reason">訳: {n.why}</div>
                  <div className="clone-actions">
                    <button type="button" className="btn small" disabled={busy === `n${n.id}`} onClick={() => void note(n, "drop")}>
                      外す
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
        {asks && (
          <section className="clone-part" aria-label={`${nm}からの質問`}>
            <h3 className="clone-group-h">{nm}からの質問</h3>
            <div className="clone-sub">{nm}が聞いた事と、あなたの答えです。答えは「採った決まり」に入り、{nm}が次から読みます。</div>
            {asks.recent.length === 0 ? (
              <div className="clone-empty">まだ質問はありません。「{nm}の動き方」の「質問を作る」を押すと、{nm}が作ります。</div>
            ) : (
              <ul className="clone-list">
                {asks.recent.map((a) => (
                  <li key={a.id} className={`clone-row clone-ask ${a.status}`} data-ask={a.id}>
                    <div className="clone-row-main">
                      <time dateTime={a.createdAt}>{jst(a.createdAt)}</time>
                      <span className="clone-tag">{ASK_STATUS[a.status]}</span>
                    </div>
                    <div className="clone-text">{a.text}</div>
                    {a.status === "answered" && a.answer && <div className="clone-reason">答え: {a.answer}</div>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
        <section className="clone-part" aria-label="外した物">
          <details className="clone-fold">
            <summary className="clone-group-h">外した物({dropped.length})</summary>
            {dropped.length === 0 ? <div className="clone-empty">外した物はありません。</div> : <ul className="clone-list">{dropped.map((w) => row(w, "dropped"))}</ul>}
          </details>
        </section>
      </Fold>

      <Fold id="kinds" label="任せる種類と費用" count={`任せている ${entrusted}種類・今月 ${usd(state.spend.cloneUsd)}`} open={folds.has("kinds")} onOpen={(o) => toggleFold("kinds", o)}>
        <section className="clone-part" aria-label="任せる種類">
          <h3 className="clone-group-h">任せる種類</h3>
          <p className="clone-sub">
            任せた種類の質問には、{nm}が選択肢から1つ選んで答えます。任せた種類の札は、{nm}がそのまま当てます。答えない物は「{nm}の動き方」の「しない事」にあります。
          </p>
          {questionKinds.length === 0 && (state.chief?.kinds.length ?? 0) === 0 ? (
            <div className="clone-empty">まだ質問の下書きがありません。</div>
          ) : (
            <ul className="clone-list">
              {questionKinds.map((k) => (
                <li key={k.key} className="clone-row clone-kind" data-kind={k.key}>
                  <div className="clone-row-main">
                    <span className="clone-text">{k.aiLabel}の質問</span>
                    {k.enabled && <span className="clone-tag on">任せている</span>}
                  </div>
                  <div className="clone-sub">
                    直近{k.recent.judged}件のうち、そのまま{k.recent.used}件{k.answered ? `・${nm}が答えた ${k.answered}件` : ""}
                  </div>
                  <div className="clone-actions">
                    {k.enabled ? (
                      <button type="button" className="btn small" disabled={busy === `k${k.key}`} onClick={() => void kind(k, "disable")}>
                        任せるのをやめる
                      </button>
                    ) : (
                      <button type="button" className="btn small" disabled={busy === `k${k.key}`} onClick={() => void kind(k, "enable")}>
                        任せる
                      </button>
                    )}
                  </div>
                </li>
              ))}
              {state.chief?.kinds.map((k) => (
                <li key={k.kind} className="clone-row clone-kind" data-chief-kind={k.kind}>
                  <div className="clone-row-main">
                    <span className="clone-text">{k.label}の札</span>
                    {k.enabled && <span className="clone-tag on">任せている</span>}
                  </div>
                  <div className="clone-sub">
                    直近{k.recent.judged}件のうち、そのまま{k.recent.used}件{k.direct ? `・${nm}が当てた ${k.direct}件` : ""}
                  </div>
                  <div className="clone-actions">
                    {k.enabled ? (
                      <button type="button" className="btn small" disabled={busy === `ck${k.kind}`} onClick={() => void chiefKind(k, "disable")}>
                        任せるのをやめる
                      </button>
                    ) : (
                      <button type="button" className="btn small" disabled={busy === `ck${k.kind}` || k.cards === 0} onClick={() => void chiefKind(k, "enable")}>
                        任せる
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="clone-part" aria-label="下書き">
          <h3 className="clone-group-h">種類ごとの下書き</h3>
          {state.kinds.length === 0 ? (
            <div className="clone-empty">まだ下書きはありません。「{nm}の動き方」の「下書きを作る」を押すと、{nm}が作ります。</div>
          ) : (
            <table className="clone-stats clone-kind-stats">
              <thead>
                <tr>
                  <th scope="col">種類</th>
                  <th scope="col">下書き</th>
                  <th scope="col">そのまま</th>
                  <th scope="col">割合</th>
                </tr>
              </thead>
              <tbody>
                {state.kinds.map((k) => (
                  <tr key={k.key} data-kind={k.key}>
                    <th scope="row">
                      {k.aiLabel}・{k.target === "question" ? "質問" : "報告"}
                    </th>
                    <td>{k.drafts}</td>
                    <td>{k.used}</td>
                    <td>{pct(k.rate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="clone-sub">割合 = そのまま ÷(そのまま + 直した + ほかの答え)。{nm}が答えた物・あなたが消した案・ほかの形で閉じた物は数えません。</div>
        </section>
        <section className="clone-part" aria-label="動いた記録">
          <h3 className="clone-group-h">動いた記録</h3>
          <div className="clone-sub clone-spend">
            今月の費用: 窓の外の回 {usd(state.spend.cloneUsd)} / 上限 {state.spend.cloneCap}ドル(窓で話した分と合わせて {usd(state.spend.usd)} / 上限 {state.spend.cap}ドル)
          </div>
          {state.runs.length === 0 ? (
            <div className="clone-empty">まだ動いていません。</div>
          ) : (
            <ul className="clone-list clone-runs">
              {state.runs.map((r) => (
                <li key={r.id} className={`clone-run-row ${r.status}`} data-run={r.id}>
                  <div className="clone-row-main">
                    <time dateTime={r.startedAt}>{jst(r.startedAt)}</time>
                    <span>{KIND_LABEL[r.kind]}</span>
                    <span className="clone-tag">{TRIGGER_LABEL[r.trigger]}</span>
                    <span className="clone-run-status">{STATUS_LABEL[r.status]}</span>
                    <span className="clone-cost">{usd(r.usd)}</span>
                  </div>
                  {(r.kind === "wants" || r.kind === "drafts" || r.kind === "asks" || r.kind === "triage") && r.summary && <div className="clone-sub">{r.summary}</div>}
                  {r.error && <div className="clone-sub">{r.error}</div>}
                </li>
              ))}
            </ul>
          )}
        </section>
      </Fold>

      <Fold id="numbers" label="数とふり返り" count="週ごとの合った割合・週のふり返り" open={folds.has("numbers")} onOpen={(o) => toggleFold("numbers", o)}>
        <section className="clone-part" aria-label="育ちの記録">
          <h3 className="clone-group-h">週ごとの数</h3>
          {growth.length > 0 && (
            <table className="clone-stats clone-growth-table">
              <thead>
                <tr>
                  <th scope="col">週</th>
                  <th scope="col">覚えた</th>
                  <th scope="col">合った</th>
                  <th scope="col">差</th>
                  <th scope="col">任された</th>
                </tr>
              </thead>
              <tbody>
                {growth.map((w) => (
                  <tr key={w.from} data-week={w.from.slice(0, 10)} className={w.current ? "current" : undefined}>
                    <th scope="row">{w.current ? "今週" : w.label}</th>
                    <td title={`あなたの言葉 ${w.rules.human}・採った案 ${w.rules.adopted}`}>
                      {w.rules.human + w.rules.adopted}({w.rules.human}・{w.rules.adopted})
                    </td>
                    <td title={`${w.agree.hit}/${w.agree.total}`}>{pct(w.agree.rate)}</td>
                    <td>{diff(w.delta)}</td>
                    <td>{w.entrusted}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="clone-sub">
            覚えた = あなたの言葉・採った案。合った割合 = 判断の札の「そのとおり」・下書きのまま送った・振り分けと順番の札のまま当てた(任されて当てた物も)・任された答えに「違う」が無い物 ÷
            それぞれの全部。差は前の週とのポイント。割合が上がった週と、新しく任された時は、窓に1行を出します(通知は送りません)。
          </div>
          {state.chief && (
            <div className="clone-sub clone-chief-counts">
              これまで: つついた {state.chief.nudges.total}回・提案 {state.chief.cards.propose}・振り分け {state.chief.cards.route}・順番 {state.chief.cards.order}
            </div>
          )}
        </section>
        <section className="clone-part" aria-label="週のふり返り">
          <h3 className="clone-group-h">週のふり返り</h3>
          {state.lastReview ? (
            <div className="clone-review">
              <div className="clone-sub">{jst(state.lastReview.at)} のふり返り</div>
              {state.lastReview.summary && <p className="clone-summary">{state.lastReview.summary}</p>}
              {stats && (
                <>
                  <div className="clone-rate">
                    そのまま決めた割合: この週 <strong>{pct(stats.week.asIsRate)}</strong>・これまで {pct(stats.all.asIsRate)}
                  </div>
                  <table className="clone-stats">
                    <thead>
                      <tr>
                        <th scope="col">数</th>
                        <th scope="col">この週</th>
                        <th scope="col">これまで</th>
                      </tr>
                    </thead>
                    <tbody>
                      {statRows.map(([label, k]) => (
                        <tr key={k}>
                          <th scope="row">{label}</th>
                          <td>{stats.week[k]}</td>
                          <td>{stats.all[k]}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="clone-sub">この週の窓の外の回の費用: {usd(stats.weekUsd)}</div>
                </>
              )}
            </div>
          ) : (
            <div className="clone-empty">まだふり返りはありません。週に1回、{nm}が自分の案の出し方をふり返ります。</div>
          )}
        </section>
      </Fold>
    </div>
  );
}

/** 畳んだ欄(#1486)。題と件数だけを出し、押すと開く */
function Fold({ id, label, count, open, onOpen, children }: { id: string; label: string; count: string; open: boolean; onOpen: (open: boolean) => void; children: ReactNode }) {
  return (
    <section className="clone-sec clone-big" aria-label={label} data-fold={id}>
      <details className="clone-big-fold" open={open} onToggle={(e) => onOpen(e.currentTarget.open)}>
        <summary>
          <span className="clone-h">{label}</span>
          <span className="clone-big-count">{count}</span>
        </summary>
        <div className="clone-big-body">{children}</div>
      </details>
    </section>
  );
}
