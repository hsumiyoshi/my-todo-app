"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { parseQuickInput } from "@/lib/quickparse";
import AutoTextarea from "./AutoTextarea";
import MiniTimeline, { useDayBlocks } from "./MiniTimeline";
import { ADD_STATUSES, QUICKADD_AT_EVENT, parsedChips, submitQuickAdd, toastAdded } from "./QuickAdd";
import { formatTime, shiftDate, toLocalDatetime, todayLocal } from "./TimelinePane";
import { openTask } from "./taskActions";
import { STATUS_LABELS, clientAliases } from "./types";
import { useAiSessions, aiOptionLabel } from "./useAiSessions";
import { useLayer } from "./useLayer";

/** 下書きの退避先。iOS は PWA を裏で落とすので、メモリだけだと電波が戻る前に消える */
const DRAFT_KEY = "todo:draft:quickadd";
/** 続けて入れる時に引き継ぐプロジェクトとタグ。画面を移ると部品が作り直されるので端末に覚える */
const LAST_KEY = "todo:quickadd:last";
const LAST_TTL_MS = 30 * 60_000;



/** 選んで決める欄(題名の記法でも同じ物が入る。両方ある時は記法が勝つ) */
interface Picks {
  day: string | null;
  time: number | null;
  duration: number;
  /** "human" / "ai"(どのAIでも)/ "ai:<セッション名>" */
  who: string;
  acceptance: string;
  due: string | null;
  priority: number | null;
  project: string | null;
  tags: string[];
  /** 詳細(説明)。あとで読むリンクやメモを、追加と同時に入れる(#281) */
  description: string;
  /** 置き場。null は自動(日付か締切かAIなら Todo、それ以外は Inbox) */
  place: string | null;
  waitFor: string;
}

const EMPTY: Picks = {
  day: null,
  time: null,
  duration: 60,
  who: "human",
  acceptance: "",
  due: null,
  priority: null,
  project: null,
  tags: [],
  description: "",
  place: null,
  waitFor: "",
};

type Panel = "due" | "priority" | "project" | "tags" | "place" | null;

const PRIORITY_LABELS: Record<number, string> = { 0: "P0 緊急", 1: "P1 高", 2: "P2 中", 3: "P3 低" };
const WEEKDAY = ["日", "月", "火", "水", "木", "金", "土"];

/** 「10/9(金)」の短い日付 */
function md(date: string): string {
  const d = new Date(`${date}T00:00:00`);
  return `${d.getMonth() + 1}/${d.getDate()}(${WEEKDAY[d.getDay()]})`;
}

/** AI画面で開いているAI(AiView が書く)。AI画面の＋は、そのAIへ頼む形で開く */
export const AI_ACTIVE_KEY = "todo:ai-active";
function aiPagePick(): Partial<Picks> | undefined {
  try {
    const id = sessionStorage.getItem(AI_ACTIVE_KEY);
    return id ? { who: `ai:${id}` } : undefined;
  } catch {
    return undefined;
  }
}

/** 置き場の自動の決め方(記法の @ai・日付も含めてサーバーと同じ順で決める) */
function autoPlace(p: Picks, text: string): string {
  if (p.place) return p.place;
  if (p.who !== "human" || p.day || p.due) return "todo";
  // 記法を直接読む(「@事業」のチップは「事業AIへ」になり、「AIへ」との一致では受信箱へ落ちていた)
  if (!text.trim()) return "inbox";
  const q = parseQuickInput(text, todayLocal(), clientAliases());
  return q.assigneeType === "ai" || q.scheduledDate || q.dueDate || q.timeBlockStart ? "todo" : "inbox";
}

/**
 * モバイル専用: 左下の＋ボタンと追加の画面(親指が届く下端に、キーボードの直上に出す)。
 * 登録した後に詳細を開いて直さずに済むよう、いつ・何時・だれ・そのほかを、その場で選んで入れる。
 * 日付を選ぶと、上の空きにその日のタイムラインを出し、他の予定との重なりを見せる。
 * デスクトップは各一覧上部の入力欄(QuickAdd)を使うので、この部品はCSSで隠れる
 */
export default function MobileQuickAdd() {
  const pathname = usePathname();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [open, setOpen] = useState(false);
  // 開いている間は画面の上の層として積む(キーと Escape は一番上の層だけが受ける)
  const isTopLayer = useLayer(open);
  // 閉じても下書きは残す(誤タップで消えないように)
  const [value, setValueRaw] = useState("");
  const setValue = (v: string | ((prev: string) => string)) =>
    setValueRaw((prev) => {
      const next = typeof v === "function" ? v(prev) : v;
      try {
        if (next) localStorage.setItem(DRAFT_KEY, next);
        else localStorage.removeItem(DRAFT_KEY);
      } catch {
        // 保存できない環境では退避しない
      }
      return next;
    });
  const [picks, setPicksRaw] = useState<Picks>(EMPTY);
  // AI画面の＋で入れた名指し。そのまま閉じたら外す(ほかの画面の＋まで、そのAIへ頼む形で開いた)
  const aiPrefill = useRef<string | null>(null);
  useEffect(() => {
    if (open || !aiPrefill.current) return;
    const who = aiPrefill.current;
    aiPrefill.current = null;
    setPicksRaw((p) => (p.who === who ? { ...p, who: "human" } : p));
  }, [open]);
  const setPicks = (patch: Partial<Picks>) => setPicksRaw((p) => ({ ...p, ...patch }));
  const [panel, setPanel] = useState<Panel>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const today = todayLocal();
  const { sessions, others: otherAi } = useAiSessions();
  // 呼び名の無いAIは「ほかのAI」を押した時だけ並べる
  const [showOtherAi, setShowOtherAi] = useState(false);
  const { blocks, allDay } = useDayBlocks(open ? picks.day : null);

  // 起動時に、落ちる前の下書きを戻す(描画後に読む。サーバーの描画と食い違わないように)
  const restored = useRef(false);
  useEffect(() => {
    try {
      const saved = localStorage.getItem(DRAFT_KEY);
      const meta = JSON.parse(localStorage.getItem(`${DRAFT_KEY}:meta`) ?? "null") as Partial<Picks> | null;
      // 詳細だけ先に貼った下書きも戻す(リンクを貼ってから題名を考えることがある)
      if (saved || meta?.description) {
        if (saved) setValueRaw(saved);
        if (meta) setPicksRaw({ ...EMPTY, ...meta });
      } else {
        // 30分以内に追加していれば、そのプロジェクトとタグを引き継ぐ
        const last = JSON.parse(localStorage.getItem(LAST_KEY) ?? "null") as { project?: string | null; tags?: string[]; at?: number } | null;
        if (last?.at && Date.now() - last.at < LAST_TTL_MS) setPicksRaw({ ...EMPTY, project: last.project ?? null, tags: last.tags ?? [] });
      }
    } catch {
      // 読めなければ空のまま
    }
    restored.current = true;
  }, []);
  // 選んだ欄も本文と一緒に退避する。本文も詳細も無ければ消す(数日後の別の追加の既定にしない)
  useEffect(() => {
    if (!restored.current) return;
    try {
      if (value.trim() || picks.description.trim()) localStorage.setItem(`${DRAFT_KEY}:meta`, JSON.stringify(picks));
      else localStorage.removeItem(`${DRAFT_KEY}:meta`);
    } catch {
      // 保存できない環境では退避しない
    }
  }, [picks, value]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isTopLayer()) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  // 下端に置くため、開いている間はキーボードの高さを追う。
  // iOSとAndroid Chromeはキーボードで表示領域(visualViewport)だけが縮み、fixedの下端は隠れる
  const [kb, setKb] = useState(0);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!open || !vv) return;
    const update = () => setKb(Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)));
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      setKb(0);
    };
  }, [open]);

  // 画面遷移したら閉じる
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  const openModal = useCallback((prefill?: Partial<Picks>) => {
    // iOSはタップ処理の中で同期的にfocusしないとキーボードが出ない。
    // 先に描画を確定させてから、同じハンドラ内でfocusする
    flushSync(() => {
      if (prefill) setPicksRaw((p) => ({ ...p, ...prefill }));
      setOpen(true);
      setError(null);
      setPanel(null);
    });
    inputRef.current?.focus();
  }, []);

  // タイムラインの空いた所を押した時は、その日・時刻を入れて開く
  useEffect(() => {
    const onAt = (e: Event) => {
      const d = (e as CustomEvent<{ date: string; startMin: number }>).detail;
      if (d?.date) openModal({ day: d.date, time: d.startMin ?? null });
    };
    window.addEventListener(QUICKADD_AT_EVENT, onAt);
    return () => window.removeEventListener(QUICKADD_AT_EVENT, onAt);
  }, [openModal]);

  const place = autoPlace(picks, value);

  // 題名に書いた日時(記法「今日 10:00 30m」)を、いつ・上のタイムラインに写す。
  // 写さないと、重なりの警告が出ず、見えている日時と保存される日時が食い違った
  const parsedWhen = (() => {
    if (!value.trim()) return null;
    const p = parseQuickInput(value, today);
    if (p.timeBlockStart) {
      const t = Number(p.timeBlockStart.slice(11, 13)) * 60 + Number(p.timeBlockStart.slice(14, 16));
      const e = p.timeBlockEnd ? Number(p.timeBlockEnd.slice(11, 13)) * 60 + Number(p.timeBlockEnd.slice(14, 16)) : t + 60;
      return { day: p.timeBlockStart.slice(0, 10), time: t as number | null, duration: Math.max(15, (e || 24 * 60) - t) };
    }
    if (p.scheduledDate) return { day: p.scheduledDate, time: null as number | null, duration: picks.duration };
    return null;
  })();
  const whenKey = parsedWhen ? `${parsedWhen.day}|${parsedWhen.time}|${parsedWhen.duration}` : "";
  const syncedKey = useRef("");
  useEffect(() => {
    if (!whenKey || whenKey === syncedKey.current || !parsedWhen) return;
    syncedKey.current = whenKey;
    setPicks({ day: parsedWhen.day, time: parsedWhen.time ?? picks.time, duration: parsedWhen.duration });
  }, [whenKey]);
  // 写した後にタイムラインで選び直したら、選んだ日時を記法より優先して送る
  const pickedOverText =
    !!parsedWhen && (picks.day !== parsedWhen.day || (parsedWhen.time !== null && (picks.time !== parsedWhen.time || picks.duration !== parsedWhen.duration)));

  const submit = async (thenOpen = false) => {
    const quick = value.trim();
    if (!quick || saving) return;
    if (place === "waiting_ext" && !picks.waitFor.trim()) {
      setError("他者待ちに入れるには、誰(何)を待つかを書いてください");
      setPanel("place");
      return;
    }
    const extra: Record<string, unknown> = {};
    if (picks.day) extra.scheduledDate = picks.day;
    if (picks.day && picks.time !== null) {
      const end = Math.min(picks.time + picks.duration, 24 * 60);
      extra.timeBlockStart = toLocalDatetime(picks.day, picks.time);
      extra.timeBlockEnd = toLocalDatetime(picks.day, end);
      extra.estimateMin = end - picks.time;
    }
    if (picks.who !== "human") {
      extra.assigneeType = "ai";
      if (picks.who.startsWith("ai:")) extra.assigneeId = picks.who.slice(3);
      if (picks.acceptance.trim()) extra.acceptance = picks.acceptance.trim();
    }
    if (picks.due) extra.dueDate = picks.due;
    if (picks.priority !== null) extra.priority = picks.priority;
    if (picks.project) extra.project = picks.project;
    if (picks.tags.length) extra.tags = picks.tags;
    if (picks.description.trim()) extra.description = picks.description.trim();
    if (pickedOverText) extra.preferFields = true;
    setSaving(true);
    setError(null);
    // 置き場は選んだ時と、選んだ欄から Todo と決まる時だけ送る(それ以外は記法を読んだサーバーが決める)
    const status = picks.place ?? (picks.who !== "human" || picks.day || picks.due ? "todo" : null);
    const result = await submitQuickAdd(quick, status, place === "waiting_ext" ? picks.waitFor.trim() : undefined, extra);
    setSaving(false);
    if (result.ok) {
      setValue("");
      // プロジェクトとタグは、続けて入れる時のために残す(押せば外せる。30分で忘れる)
      setPicksRaw((p) => ({ ...EMPTY, project: p.project, tags: p.tags }));
      try {
        localStorage.setItem(LAST_KEY, JSON.stringify({ project: picks.project, tags: picks.tags, at: Date.now() }));
      } catch {
        // 覚えられない端末では、画面を移ると引き継がない
      }
      setPanel(null);
      setOpen(false);
      toastAdded(result.added);
      if (thenOpen && result.added) openTask(result.added.id);
    } else {
      setError(result.error);
      inputRef.current?.focus();
    }
  };

  // タスク詳細ではコメント入力と重なる。週次・今日の始め・Inbox整理は判断の画面で、操作ボタンと重なる
  if (pathname.startsWith("/tasks/") || pathname === "/weekly" || pathname === "/start" || pathname === "/process") {
    return null;
  }

  // ボタンを押してもキーボードを閉じない(題名の入力中に選べるように)
  const keep = { onPointerDown: (e: React.PointerEvent) => e.preventDefault() };
  const chip = (on: boolean) => `mqa-chip ${on ? "on" : ""}`;

  const aiChoices = sessions.slice(0, 4);

  return (
    <>
      <button
        className="add-fab"
        onClick={() => {
          const pick = pathname === "/ai" ? aiPagePick() : undefined;
          aiPrefill.current = pick?.who ?? null;
          openModal(pick);
        }}
        aria-label="タスクを追加"
      >
        <svg viewBox="0 0 16 16" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M8 2.5v11M2.5 8h11" />
        </svg>
      </button>

      {open && (
        <div
          className={`mqa-overlay ${kb > 0 ? "kb-open" : ""} ${picks.day ? "with-tl" : ""}`}
          style={{ "--kb": `${kb}px` } as React.CSSProperties}
          onClick={() => setOpen(false)}
        >
          {/* 日付を選ぶと、上の空きにその日のタイムラインを出す(他の予定との重なりを見ながら時刻を選ぶ) */}
          {picks.day && (
            <MiniTimeline
              date={picks.day}
              start={picks.time}
              duration={picks.duration}
              blocks={blocks}
              allDay={allDay}
              onChange={(t, d) => setPicks({ time: t, duration: d })}
              onDateChange={(day) => setPicks({ day, time: picks.time })}
              onTimeClear={() => setPicks({ time: null })}
            />
          )}
          <form
            className="mqa-modal"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <div className="mqa-head">
              <span className="mqa-title">タスクを追加</span>
              <button type="button" className="mqa-close" aria-label="閉じる" onClick={() => setOpen(false)}>
                ×
              </button>
            </div>
            {/* 長い発注文も見返せるよう、折り返して全文を出す。改行は入れず、Enter は追加 */}
            <AutoTextarea
              ref={inputRef}
              className="mqa-input"
              value={value}
              // 改行は空白に置き換える。ただし ac: 以降(受け入れ条件)は貼り付けた複数行をそのまま残す
              onChange={(e) => {
                const v = e.target.value;
                const i = v.search(/\sac[::]/);
                setValue(i < 0 ? v.replace(/\n/g, " ") : v.slice(0, i).replace(/\n/g, " ") + v.slice(i));
              }}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                // IME変換確定の Enter で誤登録しない(Safari は確定時に isComposing=false・keyCode 229 を出すことがある)
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                void submit();
              }}
              placeholder="タスク名"
              enterKeyHint="done"
              minHeight={40}
              disabled={saving}
            />
            {/* 題名に書いた記法(明日15:00 など)を読んだ結果。下の選択と両方ある時は記法が勝つ */}
            {parsedChips(value).length > 0 && (
              <div className="mqa-parsed" aria-label="題名から読み取った内容">
                {parsedChips(value).map((c) => (
                  <span key={c} className="chip">
                    {c}
                  </span>
                ))}
              </div>
            )}
            {/* 詳細はその場で入れる(あとで読むリンクを貼るのに、追加して詳細を開く手間がかかった。#281)。Enter は改行 */}
            <AutoTextarea
              className="mqa-field mqa-desc"
              aria-label="詳細"
              value={picks.description}
              onChange={(e) => setPicks({ description: e.target.value })}
              placeholder="詳細(リンク・メモ。任意)"
              minHeight={36}
              disabled={saving}
              style={{ resize: "none" }}
            />

            {/* いつ: 日付と時刻は上のタイムラインで、予定を見ながら決める。ここは入り口と、決めた値の表示だけ */}
            <div className="mqa-row" role="group" aria-label="いつ">
              <span className="mqa-label">いつ</span>
              {picks.day ? (
                <>
                  <button
                    type="button"
                    className="mqa-chip on"
                    title="上のタイムラインで変えられます"
                    onClick={() => inputRef.current?.blur()}
                  >
                    {md(picks.day)}
                    {picks.time !== null && ` ${formatTime(picks.time)}–${formatTime(Math.min(picks.time + picks.duration, 24 * 60))}`}
                  </button>
                  <button type="button" {...keep} className="mqa-chip" aria-label="日時を外す" onClick={() => setPicks({ day: null, time: null })}>
                    ×
                  </button>
                </>
              ) : (
                <>
                  <button type="button" {...keep} className="mqa-chip" onClick={() => setPicks({ day: today })}>
                    今日
                  </button>
                  <button
                    type="button"
                    className="mqa-chip"
                    // キーボードを閉じ、上のタイムラインを広く使って選ぶ
                    onClick={() => {
                      inputRef.current?.blur();
                      setPicks({ day: today });
                    }}
                  >
                    📅 日時を入れる
                  </button>
                </>
              )}
            </div>

            <div className="mqa-row" role="group" aria-label="だれ">
              <span className="mqa-label">だれ</span>
              <button type="button" {...keep} className={chip(picks.who === "human")} onClick={() => setPicks({ who: "human" })}>
                自分
              </button>
              <button type="button" {...keep} className={chip(picks.who === "ai")} onClick={() => setPicks({ who: "ai" })} title="どのAIでも拾える">
                AI
              </button>
              {aiChoices.map((id) => (
                <button key={id} type="button" {...keep} className={chip(picks.who === `ai:${id}`)} onClick={() => setPicks({ who: `ai:${id}` })}>
                  {aiOptionLabel(id)}
                </button>
              ))}
              {otherAi.length > 0 && (
                <button
                  type="button"
                  {...keep}
                  className={chip(showOtherAi || otherAi.some((id) => picks.who === `ai:${id}`))}
                  onClick={() => setShowOtherAi((v) => !v)}
                >
                  {otherAi.find((id) => picks.who === `ai:${id}`) ? aiOptionLabel(otherAi.find((id) => picks.who === `ai:${id}`)!) : "ほかのAI…"}
                </button>
              )}
            </div>
            {showOtherAi && (
              <div className="mqa-row mqa-subrow" role="group" aria-label="ほかのAI">
                {otherAi.map((id) => (
                  <button
                    key={id}
                    type="button"
                    {...keep}
                    className={chip(picks.who === `ai:${id}`)}
                    onClick={() => {
                      setPicks({ who: `ai:${id}` });
                      setShowOtherAi(false);
                    }}
                  >
                    {aiOptionLabel(id)}
                  </button>
                ))}
              </div>
            )}
            {picks.who !== "human" && (
              <input
                className="mqa-field"
                value={picks.acceptance}
                onChange={(e) => setPicks({ acceptance: e.target.value })}
                placeholder="受け入れ条件(何ができたら完了か・任意)"
              />
            )}

            <div className="mqa-row" role="group" aria-label="そのほか">
              <span className="mqa-label">ほか</span>
              <button type="button" {...keep} className={chip(!!picks.due || panel === "due")} onClick={() => setPanel(panel === "due" ? null : "due")}>
                {picks.due ? `締切 ${md(picks.due)}` : "締切"}
              </button>
              <button
                type="button"
                {...keep}
                className={chip(picks.priority !== null || panel === "priority")}
                onClick={() => setPanel(panel === "priority" ? null : "priority")}
              >
                {picks.priority !== null ? PRIORITY_LABELS[picks.priority] : "優先度"}
              </button>
              <button
                type="button"
                {...keep}
                className={chip(!!picks.project || panel === "project")}
                onClick={() => setPanel(panel === "project" ? null : "project")}
              >
                {picks.project ?? "プロジェクト"}
              </button>
              <button
                type="button"
                {...keep}
                className={chip(picks.tags.length > 0 || panel === "tags")}
                onClick={() => setPanel(panel === "tags" ? null : "tags")}
              >
                {picks.tags.length ? picks.tags.map((t) => `#${t}`).join(" ") : "#タグ"}
              </button>
              <button
                type="button"
                {...keep}
                className={chip(!!picks.place || panel === "place")}
                onClick={() => setPanel(panel === "place" ? null : "place")}
              >
                {picks.place ? STATUS_LABELS[picks.place] : `置き場: 自動(${STATUS_LABELS[place]})`}
              </button>
            </div>
            {panel && <MorePanel panel={panel} picks={picks} setPicks={setPicks} today={today} keep={keep} chip={chip} />}

            {error && (
              <p className="mqa-error" role="alert">
                {error}
              </p>
            )}
            <div className="mqa-foot">
              <button type="button" className="btn ghost" {...keep} disabled={saving || !value.trim()} onClick={() => void submit(true)}>
                追加して詳細を開く
              </button>
              {/* 他者待ちは、誰(何)を待つかを書くまで送れない(相手の無い他者待ちは、週次で催促先が分からない) */}
              <button type="submit" className="btn primary" disabled={saving || !value.trim() || (place === "waiting_ext" && !picks.waitFor.trim())}>
                {saving ? "追加中…" : "追加"}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}

/** 「ほか」の行で押した項目の、その場の選択 */
function MorePanel({
  panel,
  picks,
  setPicks,
  today,
  keep,
  chip,
}: {
  panel: Exclude<Panel, null>;
  picks: Picks;
  setPicks: (p: Partial<Picks>) => void;
  today: string;
  keep: { onPointerDown: (e: React.PointerEvent) => void };
  chip: (on: boolean) => string;
}) {
  const [projects, setProjects] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [text, setText] = useState("");
  useEffect(() => {
    setText("");
    if (panel === "project") {
      fetch("/api/projects")
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { projects?: { project: string }[] } | null) => setProjects(d?.projects?.map((p) => p.project) ?? []))
        .catch(() => {});
    }
    if (panel === "tags") {
      fetch("/api/tags")
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { tags?: { tag: string }[] } | null) => setTags(d?.tags?.map((t) => t.tag) ?? []))
        .catch(() => {});
    }
  }, [panel]);

  if (panel === "due") {
    const fri = (() => {
      const dow = new Date(`${today}T00:00:00`).getDay();
      return shiftDate(today, (5 - dow + 7) % 7);
    })();
    return (
      <div className="mqa-panel">
        {(
          [
            ["今日", today],
            ["明日", shiftDate(today, 1)],
            ["金曜", fri],
            ["1週間後", shiftDate(today, 7)],
          ] as [string, string][]
        ).map(([label, d]) => (
          <button key={label} type="button" {...keep} className={chip(picks.due === d)} onClick={() => setPicks({ due: picks.due === d ? null : d })}>
            {label}
          </button>
        ))}
        <input type="date" className="mqa-field small" aria-label="締切の日付" value={picks.due ?? ""} onChange={(e) => setPicks({ due: e.target.value || null })} />
        {picks.due && (
          <button type="button" {...keep} className="mqa-chip" onClick={() => setPicks({ due: null })}>
            外す
          </button>
        )}
      </div>
    );
  }
  if (panel === "priority") {
    return (
      <div className="mqa-panel">
        <button type="button" {...keep} className={chip(picks.priority === null)} onClick={() => setPicks({ priority: null })}>
          なし
        </button>
        {[0, 1, 2, 3].map((p) => (
          <button key={p} type="button" {...keep} className={chip(picks.priority === p)} onClick={() => setPicks({ priority: p })}>
            {PRIORITY_LABELS[p]}
          </button>
        ))}
      </div>
    );
  }
  if (panel === "project") {
    return (
      <div className="mqa-panel">
        {picks.project && (
          <button type="button" {...keep} className="mqa-chip" onClick={() => setPicks({ project: null })}>
            外す
          </button>
        )}
        {projects.map((p) => (
          <button key={p} type="button" {...keep} className={chip(picks.project === p)} onClick={() => setPicks({ project: p })}>
            {p}
          </button>
        ))}
        <input
          className="mqa-field small"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="新しいプロジェクト"
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              if (text.trim()) setPicks({ project: text.trim() });
            }
          }}
          onBlur={() => text.trim() && setPicks({ project: text.trim() })}
        />
      </div>
    );
  }
  if (panel === "tags") {
    const toggle = (t: string) => setPicks({ tags: picks.tags.includes(t) ? picks.tags.filter((x) => x !== t) : [...picks.tags, t] });
    const choices = [...new Set([...picks.tags, ...tags])];
    return (
      <div className="mqa-panel">
        {choices.map((t) => (
          <button key={t} type="button" {...keep} className={chip(picks.tags.includes(t))} onClick={() => toggle(t)}>
            #{t}
          </button>
        ))}
        <input
          className="mqa-field small"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="新しいタグ"
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              const t = text.trim().replace(/^#/, "");
              if (t && !picks.tags.includes(t)) setPicks({ tags: [...picks.tags, t] });
              setText("");
            }
          }}
        />
      </div>
    );
  }
  // 置き場
  return (
    <div className="mqa-panel">
      <button type="button" {...keep} className={chip(picks.place === null)} onClick={() => setPicks({ place: null })}>
        自動
      </button>
      {ADD_STATUSES.filter((s) => s !== "doing").map((s) => (
        <button key={s} type="button" {...keep} className={chip(picks.place === s)} onClick={() => setPicks({ place: s })}>
          {STATUS_LABELS[s]}
        </button>
      ))}
      {picks.place === "waiting_ext" && (
        <input
          className="mqa-field"
          value={picks.waitFor}
          onChange={(e) => setPicks({ waitFor: e.target.value })}
          placeholder="誰(何)を待つ?(例: 税理士から決算資料)"
        />
      )}
    </div>
  );
}
