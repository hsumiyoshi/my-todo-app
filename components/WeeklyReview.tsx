"use client";

import { isWaitingOn } from "@/lib/place";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import CommentBody from "./CommentBody";
import AttentionBell from "./AttentionBell";
import { REFRESH_EVENT } from "./QuickAdd";
import { OPEN_QUESTION_EVENT } from "./TurnInfo";
import StatusIcon from "./StatusIcon";
import { STATUS_LABELS, type ApiTask } from "./types";
import {
  dueFollows,
  fetchWithTimeout,
  getJson,
  isModalOpen,
  flushQueue,
  hasQueued,
  OFFLINE_LOADING,
  patchTask,
  QUEUE_EVENT,
  queuedLabels,
  showToast,
  TOAST_DISMISS_EVENT,
  UNDO_TOAST_MS,
} from "./taskActions";
import { DueChip, SchedChip } from "./RowParts";
import { useSettleGuard } from "./useSettleGuard";
import { addDays, fmtLong, fmtShort, nextMonday, todayLocal, weekEnd } from "./dates";
import { useFixedBarHeight, useKeyboardInset } from "./useKeyboardInset";
import ReferenceHint from "./ReferenceHint";

interface CardAction {
  key: string;
  label: string;
  tone?: "primary" | "danger";
  /** カードの日付欄の値を使う(締切を決め直す) */
  needsDate?: boolean;
  /** null を返すと何もせず次へ(このまま) */
  patch: (t: ApiTask, date: string) => Record<string, unknown> | null;
  /** 併せて残すコメント(催促・締切変更の記録など) */
  comment?: (t: ApiTask, date: string) => string;
}

interface Step {
  id: string;
  title: string;
  description: string;
}

const STEPS: Step[] = [
  { id: "inbox", title: "Inboxを空にする", description: "未整理を1件ずつ次の行動に振り分ける" },
  { id: "overdue", title: "締切超過・持ち越しを決め直す", description: "やる日を決め直す。過ぎた締切は新しいやる日に揃える" },
  { id: "waiting", title: "他者待ちを催促する", description: "待っている相手に連絡したか、届いたかを確かめる" },
  { id: "backlog", title: "Backlogを棚卸しする", description: "触っていない順に、今週やるか寝かすか捨てるかを決める" },
  { id: "retro", title: "今週を振り返る", description: "完了・報告・質問の状況を見て来週に備える" },
];

/** 着手中(doing)はそのまま、それ以外はTodoへ戻してやる日を決める */
const keepDoing = (t: ApiTask) => (t.status === "doing" ? {} : { status: "todo" });

const dueNote = (t: ApiTask, date: string) =>
  t.dueDate && t.dueDate < date ? `📅 週次レビューで締切を ${fmtShort(date)} に変更` : "";

/**
 * 締切超過・持ち越しの決め直しは4つだけ。やる日を決めれば、過ぎた締切もそこに揃える
 * (以前は締切超過と持ち越しで別々の5択×2組だった)
 */
const OVERDUE_ACTIONS: CardAction[] = [
  {
    key: "1",
    label: "今日やる",
    tone: "primary",
    patch: (t) => ({ ...keepDoing(t), scheduledDate: todayLocal(), ...dueFollows(t, todayLocal()) }),
    comment: (t) => dueNote(t, todayLocal()),
  },
  {
    key: "2",
    label: "日付を決め直す",
    needsDate: true,
    patch: (t, date) => ({ ...keepDoing(t), scheduledDate: date, ...dueFollows(t, date) }),
    comment: (t, date) => dueNote(t, date),
  },
  {
    key: "3",
    label: "Backlogへ",
    // 寝かせるなら過ぎた締切は意味を失うので外す
    patch: (t) => ({
      status: "backlog",
      scheduledDate: null,
      ...(t.dueDate && t.dueDate < todayLocal() ? { dueDate: null } : {}),
    }),
    comment: (t) => (t.dueDate && t.dueDate < todayLocal() ? "📅 週次レビューで締切を外してBacklogへ移した" : ""),
  },
  { key: "4", label: "Archiveへ", tone: "danger", patch: () => ({ status: "archived" }) },
];

const WAITING_ACTIONS: CardAction[] = [
  // 「このまま」も判断の記録を残す。残さないと停滞レーダーが翌週も同じ物を蒸し返す
  { key: "1", label: "このまま待つ", patch: () => ({}), comment: () => "📝 週次レビューで「このまま待つ」と判断" },
  { key: "2", label: "催促した", tone: "primary", patch: () => ({}), comment: () => "📣 週次レビューで催促した" },
  { key: "3", label: "届いた→Todo", patch: () => ({ status: "todo", waitingFor: "" }) },
  { key: "4", label: "Archiveへ", tone: "danger", patch: () => ({ status: "archived" }) },
];

const BACKLOG_ACTIONS: CardAction[] = [
  { key: "1", label: "このまま", patch: () => ({}), comment: () => "📝 週次レビューで「このまま」と判断" },
  { key: "2", label: "今週やる", tone: "primary", patch: () => ({ status: "todo", scheduledDate: weekEnd() }) },
  {
    key: "3",
    label: "2週間寝かす",
    // 締切が2週間以内なら、締切の2日前(早くても明日)に浮上させる。締切を過ぎてから浮上しないように
    patch: (t) => {
      const twoWeeks = addDays(todayLocal(), 14);
      if (!t.dueDate || t.dueDate > twoWeeks) return { status: "backlog", scheduledDate: twoWeeks };
      const beforeDue = addDays(t.dueDate, -2);
      const tomorrow = addDays(todayLocal(), 1);
      return { status: "backlog", scheduledDate: beforeDue > tomorrow ? beforeDue : tomorrow };
    },
  },
  { key: "4", label: "Archiveへ", tone: "danger", patch: () => ({ status: "archived" }) },
];

/**
 * 1件ずつ判断するカード。判断前に最新状態を確かめ、裏で変わっていたらスキップする
 * (AIが並行して動かすため、done を todo に巻き戻さない)
 */
function CardQueue({
  tasks,
  actionsFor,
  onFinish,
}: {
  tasks: ApiTask[];
  actionsFor: (t: ApiTask) => CardAction[];
  onFinish: (moved: number) => void;
}) {
  const [idx, setIdx] = useState(0);
  const [moved, setMoved] = useState(0);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  // 1秒を超えたら送信中と出す(ボタンが薄くなるだけだと、固まったように見えた)
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!busy) {
      setSlow(false);
      return;
    }
    const timer = setTimeout(() => setSlow(true), 1000);
    return () => clearTimeout(timer);
  }, [busy]);
  // 送信待ちで「後で見る」にしたカードは、手順の最後にもう一度出す(1回だけ。戻ってこなかった)
  const [revisit, setRevisit] = useState<ApiTask[]>([]);
  // 送信待ちを送った後に読み直した値(カードが古いまま、次の判断が送ったばかりの予定を上書きしていた)
  const [fresh, setFresh] = useState<Record<string, ApiTask>>({});
  const cards = [...tasks, ...revisit].map((t) => fresh[t.id] ?? t);
  const current = cards[idx] ?? null;
  // 次のカードが上がった直後の押下は捨てる。続けて押すと、読んでいないカードまで動かしていた(26回目)
  const settled = useSettleGuard(current ? `${idx}:${current.id}` : "");
  // 手順に載せた時の値。状態の照合はこちらと比べる(読み直した値どうしで比べると、送った完了を「今日やる」が Todo に戻した)
  const base = [...tasks, ...revisit][idx] ?? null;
  // 「今すぐ送る」で送れなかったカード。カードが替わるか送信待ちが無くなれば出さない(次のカードにも残っていた)
  const [stuckId, setStuckId] = useState<string | null>(null);
  // 押し直した時刻(押し直しても表示が変わらず、押せたかが分からなかった)
  const [stuckAt, setStuckAt] = useState("");
  // 送信待ちの間に判断のキーを押したカード(案内をそのカード・その間だけ出す)
  const [keyBlockedId, setKeyBlockedId] = useState<string | null>(null);
  const actions = current ? actionsFor(current) : [];
  // 送信待ちが残るカードは、押す前に判断できないと分かるようにする(押して初めて「スキップしました」と出ていた)
  const [, setQueueTick] = useState(0);
  useEffect(() => {
    const onQueue = () => setQueueTick((v) => v + 1);
    window.addEventListener(QUEUE_EVENT, onQueue);
    return () => window.removeEventListener(QUEUE_EVENT, onQueue);
  }, []);
  const queued = current ? hasQueued(current.id) : false;
  // 日付を決め直す時の日付(既定は今週の日曜)
  // 日付は選ぶまで空(既定を今週の日曜にすると「今週中へ」と同じ結果のボタンが2つ並ぶ)
  const [date, setDate] = useState("");
  // カードが変わったら日付を空に戻す(前のカードで選んだ日が次のカードに残り、キー「2」で揃ってしまう)
  useEffect(() => setDate(""), [idx]);
  // 最後のカードを取り消せる間(トーストの間)は次の手順へ進まない。進むと取り消しても画面と件数が戻らない
  const undoUntil = useRef(0);
  const movedRef = useRef(0);
  movedRef.current = moved;

  useEffect(() => {
    if (current) return;
    const wait = Math.max(0, undoUntil.current - Date.now());
    const timer = setTimeout(() => onFinish(movedRef.current), wait);
    return () => clearTimeout(timer);
  }, [current]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (action: CardAction, dateOverride?: string) => {
    if (!current || busy || !settled()) return;
    // 押した時のカードの位置。結果が返るまでに位置が変わっていたら(前のカードの取り消しなど)進めない
    // (取り消して戻ったカードを、後ろのカードの完了が飛ばして消していた)
    const pressedAt = idx;
    setNotice("");
    const chosen = dateOverride ?? date;
    if (action.needsDate && !chosen) {
      setNotice("新しいやる日を選んでください(「今週中へ」「来週へ」なら1手で移せます)");
      return;
    }
    const patch = action.patch(current, chosen);
    if (patch === null) {
      setIdx((v) => (v === pressedAt ? v + 1 : v));
      return;
    }
    setBusy(true);
    try {
      // 同じタスクの送信待ちが残っていれば先に送る(後の再送が週次の判断を上書きしないように)
      if (hasQueued(current.id)) await flushQueue();
      // 送り切れなければ、この判断も後回しにする(先に送ると、届いた古い更新が週次の判断を上書きした)
      if (hasQueued(current.id)) {
        // 「後で見る」と同じく最後にもう一度出す(黙って手順から外れていた)。出し直したカードは今回は飛ばす
        if (idx < tasks.length) {
          setNotice(`#${current.seq} は送信待ちの更新が残っているため後回しにしました。手順の最後にもう一度出します`);
          setRevisit((r) => [...r, current]);
        } else {
          setNotice(`#${current.seq} は送信待ちの更新が残っているため、今回は飛ばしました`);
        }
        setIdx((v) => (v === pressedAt ? v + 1 : v));
        return;
      }
      const check = await getJson(`/api/tasks/${current.id}`);
      if (check?.notFound) {
        setNotice(`#${current.seq} は削除されていたので飛ばしました`);
        setIdx((v) => (v === pressedAt ? v + 1 : v));
        return;
      }
      // 読み直せなかった時は何も送っていない(「届いている可能性」と出て、ホームまで確かめに行かせていた)
      if (!check?.task) {
        setNotice(`#${current.seq} を読み直せませんでした。何も送っていません。電波の良い所でもう一度押してください`);
        return;
      }
      if (check.task.status !== (base ?? current).status) {
        setNotice(
          `#${current.seq} は棚卸し中に状態が変わっていたためスキップしました(現在: ${
            STATUS_LABELS[check?.task.status] ?? "不明"
          })`
        );
        setIdx((v) => (v === pressedAt ? v + 1 : v));
        return;
      }
      // 予定日・締切が棚卸しの間に変わっていたら、見えている値と違うので判断を止めて見せ直す
      if (check.task.scheduledDate !== current.scheduledDate || check.task.dueDate !== current.dueDate) {
        setFresh((f) => ({ ...f, [current.id]: check.task }));
        setNotice(`#${current.seq} は予定・締切が変わっていました。新しい値で見直してください`);
        return;
      }
      let ok = true;
      if (Object.keys(patch).length > 0) {
        const res = await fetchWithTimeout(`/api/tasks/${current.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        });
        ok = res.ok;
      }
      const note = action.comment?.(current, chosen);
      if (ok && note) {
        const res = await fetchWithTimeout(`/api/tasks/${current.id}/comments`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // 定型の記録(催促・締切変更・「このまま」)は会話と区別する
          body: JSON.stringify({ text: note, kind: "note" }),
        });
        ok = res.ok;
      }
      if (ok) {
        setMoved((v) => v + 1);
        // 何をどこへ動かしたかを出し、押し間違いを戻せるようにする(1手で移すので、取り消しが無いと戻せない)
        const done = current;
        const at = idx;
        const changed = Object.keys(patch);
        if (changed.length > 0) undoUntil.current = Date.now() + UNDO_TOAST_MS;
        const md = (d: string) => d.slice(5).replace("-", "/");
        const what =
          patch.status === "archived"
            ? "Archive へ移しました"
            : patch.status === "backlog"
              ? "Backlog へ移しました"
              : patch.status === "todo" && action.label.includes("届いた")
                ? "Todo へ戻しました"
                : typeof patch.scheduledDate === "string"
                  ? `やる日を ${md(patch.scheduledDate)} にしました${"dueDate" in patch ? "(締切も揃えた)" : ""}`
                  : `「${action.label}」と記録しました`;
        showToast({
          id: "weekly",
          text: `#${done.seq} の${what}`,
          ...(changed.length > 0
            ? {
                action: {
                  label: "取り消す",
                  run: () => {
                    const back: Record<string, unknown> = {};
                    for (const k of changed) back[k] = (done as unknown as Record<string, unknown>)[k] ?? null;
                    // 取り消しの記録は戻す更新に同梱する(送信待ちに回っても記録だけ欠けない。鍵で再送の重複も防ぐ)
                    void patchTask(done.id, {
                      ...back,
                      ...(note
                        ? { note: "↩ 週次レビューの判断を取り消した", noteKey: `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}` }
                        : {}),
                    }, { label: `#${done.seq} の週次の判断の取り消し` });
                    setMoved((v) => Math.max(0, v - 1));
                    undoUntil.current = 0;
                    setIdx(at);
                  },
                },
              }
            : {}),
        });
      } else setNotice(`#${current.seq} の更新に失敗しました(スキップします)`);
      window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
      setIdx((v) => (v === pressedAt ? v + 1 : v));
    } catch (err) {
      // 打ち切りは台帳に届いているかもしれない。押し直す前に確かめてもらう(📅 の記録が重なる)
      setNotice(
        err instanceof DOMException && err.name === "AbortError"
          ? `#${current.seq} の応答がありません。届いている可能性があるので、ホームで確かめてから必要なら押し直してください`
          : "通信できませんでした。電波の良い所でもう一度押してください"
      );
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // モーダルを開いている間は、裏の画面のキー操作を止める(一番上の層だけがキーを受ける)
      if (isModalOpen()) return;
      const el = document.activeElement;
      if (el && ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const hit = actions.find((a) => a.key === e.key);
      if (hit) {
        e.preventDefault();
        // 送信待ちの間はボタンと同じくキーも受け付けず、送り方を案内する(キーだけが通り、カードが手順から消えた)
        if (queued) {
          // この案内はそのカードの送信待ちが残る間だけ出す(送れた後もカードが替わった後も残っていた)
          setKeyBlockedId(current?.id ?? null);
          return;
        }
        act(hit);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, busy, date, queued]);

  if (!current) {
    // 最後のカードの後: 取り消しの猶予の間だけ待ち、すぐ進みたい時はボタンで進む
    return tasks.length > 0 && undoUntil.current > Date.now() ? (
      <div className="weekly-card weekly-card-done">
        <p>この手順のカードは終わりました。取り消すならトーストから(数秒で次の手順へ進みます)</p>
        <button
          className="btn primary"
          onClick={() => {
            // 進んだ後の取り消しは画面に戻せないので、取り消しのトーストも閉じる
            window.dispatchEvent(new CustomEvent(TOAST_DISMISS_EVENT, { detail: { id: "weekly" } }));
            undoUntil.current = 0;
            onFinish(movedRef.current);
          }}
        >
          次の手順へ
        </button>
      </div>
    ) : null;
  }
  const today = todayLocal();
  return (
    <>
      {notice && <div className="review-notice">{notice}</div>}
      <div className="weekly-card">

        <div className="weekly-status">
          <StatusIcon status={current.status} size={14} />
          {STATUS_LABELS[current.status]}
          {current.waitingFor && <span className="weekly-waiting">{current.waitingFor}</span>}
          {/* 送信中の印は件数の左に置く(カードの上に差し込むと内容が下がり、右上に重ねると件数を隠した) */}
          {slow && (
            <span className="weekly-sending" role="status">
              送信中…
            </span>
          )}
          <span className="weekly-count">
            {idx + 1} / {cards.length}
          </span>
        </div>
        <h2 className="weekly-title">
          <span className="task-id">#{current.seq}</span> {current.title}
        </h2>
        {current.description && (
          <div className="weekly-desc">
            <CommentBody text={current.description} />
          </div>
        )}
        <div className="weekly-meta">
          {current.scheduledDate && <SchedChip date={current.scheduledDate} today={today} long />}
          {current.dueDate && <DueChip date={current.dueDate} today={today} long />}
          {current.tags.map((t) => (
            <span key={t} className="chip">
              #{t}
            </span>
          ))}
          <span className="weekly-age">
            最終更新: {fmtLong(current.updatedAt.slice(0, 10))}
          </span>
        </div>
        {actions.some((a) => a.needsDate) && (
          <div className="weekly-date">
            <label>
              新しいやる日
              <input type="date" value={date} min={today} disabled={queued} onChange={(e) => setDate(e.target.value)} />
            </label>
            {/* よく使う2つは押した時点で移して次のカードへ進める(日付を選んでからバーで確定、の2段にしない)。
                日曜は今週の日曜=今日なので「今週中へ」は出さない(「今日やる」と同じになる) */}
            {weekEnd() > today && (
            <button
              className="btn"
              title={`やる日を ${weekEnd()} にして次へ`}
              disabled={busy || queued}
              onClick={() => act(actions.find((a) => a.needsDate)!, weekEnd())}
            >
              今週中へ
            </button>
            )}
            <button
              className="btn"
              title={`やる日を ${nextMonday()} にして次へ`}
              disabled={busy || queued}
              onClick={() => act(actions.find((a) => a.needsDate)!, nextMonday())}
            >
              来週へ
            </button>
          </div>
        )}
        {queued && (
          <div className="review-notice" role="status">
            このタスクには送信待ちの変更があります({queuedLabels(current.id)})。送れたら判断できます
{" "}
            {/* 帯まで戻らずにその場で送れるようにする。送れなければ一度だけ知らせる */}
            <button
              className="btn"
              disabled={busy}
              onClick={async () => {
                // 読み直しが返るまで判断を受け付けない。押した時のカードの位置で進める
                // (送り終えた直後に判断を押すと、読み直しと判断の両方が進めて次のカードが黙って飛んだ)
                const at = idx;
                setBusy(true);
                try {
                  await flushQueue();
                  if (hasQueued(current.id)) {
                    setStuckId(current.id);
                    setStuckAt(new Date().toTimeString().slice(0, 5));
                    return;
                  }
                  // 送れたら読み直し、カードを新しい値で出し直す(送れた知らせはトーストに任せる。2つ重なっていた)
                  const latest = await getJson(`/api/tasks/${current.id}`);
                  if (latest?.notFound) {
                    setNotice(`#${current.seq} は削除されていたので飛ばしました`);
                    setIdx((v) => (v === at ? v + 1 : v));
                    return;
                  }
                  // 送った結果、置き場が変わった(完了など)カードは手順の対象ではないので飛ばす
                  if (latest?.task && base && latest.task.status !== base.status) {
                    setNotice(`#${current.seq} は${STATUS_LABELS[latest.task.status] ?? latest.task.status}になったので飛ばしました`);
                    setIdx((v) => (v === at ? v + 1 : v));
                    return;
                  }
                  if (latest?.task) setFresh((f) => ({ ...f, [current.id]: latest.task }));
                } finally {
                  setBusy(false);
                }
              }}
            >
              今すぐ送る
            </button>{" "}
            <button
              className="btn"
              // 送信中は進めない(読み直しと「後で見る」の両方が進め、次のカードが黙って飛んだ)
              disabled={busy}
              onClick={() => {
                if (idx < tasks.length) setRevisit((r) => [...r, current]);
                setIdx((v) => v + 1);
              }}
            >
              {idx < tasks.length ? "後で見る" : "今回は飛ばす"}
            </button>
            {/* 送れなかったことは、押し直すボタンの下の別の行にエラーの色で出す
                (ボタンの上に出すと、375px でボタンが判断バーの裏へ押し出された) */}
            {stuckId === current.id && (
              <span className="weekly-stuck" role="alert">
                {stuckAt} に送り直しましたが、#{current.seq} はまだ送れません。電波の良い所でもう一度押してください
              </span>
            )}
            {/* 判断のキーを押した時の案内も、この帯の中に出す(送れた後・カードが替わった後は帯ごと消える) */}
            {keyBlockedId === current.id && (
              <span className="weekly-hint" role="status">
                判断のキーは、送れてから使えます
              </span>
            )}
          </div>
        )}
        {/* 送信待ちの間は判断バーを出さない(押せないうえ、375px で送れない知らせと「後で見る」を隠していた) */}
        {!queued && (
          <div className="weekly-actions">
            {actions.map((a) => (
              <button key={a.key} className={`btn ${a.tone ?? ""}`} disabled={busy} onClick={() => act(a)}>
                <span className="keycap">{a.key}</span> {a.label}
                {/* 日付を使う判断は、選んでいる日をボタンに出す(何日にするのかを押す前に見せる) */}
                {a.needsDate && date ? `(${date.slice(5).replace("-", "/")})` : ""}
              </button>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

interface Retro {
  completedThisWeek: number;
  completedPrevWeek: number;
  aiShare30d: number | null;
  unreviewedCount: number;
  openQuestions: number;
  reviewRejected30d: number;
}

/**
 * 週次レビュー: GTDの手順(Inbox → 締切超過・持ち越し → 他者待ち → Backlog → 振り返り)を順に進める。
 * 各段階は対象が無ければ飛ばせる。月曜の朝プッシュから開く想定
 */
export default function WeeklyReview() {
  const router = useRouter();
  useKeyboardInset();
  useFixedBarHeight(".weekly-card .weekly-actions");
  const [stepIdx, setStepIdxState] = useState(0);
  // 手順はURL(?step=)に持つ。Inbox整理へ行って戻っても途中から続けられる
  useEffect(() => {
    const n = Number(new URLSearchParams(window.location.search).get("step"));
    if (n > 0 && n < STEPS.length) setStepIdxState(n);
  }, []);
  const setStepIdx = (next: number | ((v: number) => number)) => {
    setStepIdxState((v) => {
      const n = typeof next === "function" ? next(v) : next;
      window.history.replaceState(null, "", `/weekly?step=${n}`);
      return n;
    });
  };
  const [data, setData] = useState<{
    inbox: number;
    overdue: ApiTask[];
    waiting: ApiTask[];
    backlog: ApiTask[];
    /** 未定義は読み込み中、null は読み込めなかった */
    retro?: Retro | null;
  } | null>(null);
  const [summary, setSummary] = useState<Record<string, number>>({});

  // 電波が無いと fetch が失敗する。「読み込み中…」のまま止めず、取れなかったことを出す
  const [offline, setOffline] = useState(false);
  const load = useCallback(async () => {
    let res: Response;
    try {
      // 電波の弱い所で応答が返らないまま「読み込み中…」で止まらないよう、打ち切る
      res = await fetchWithTimeout("/api/tasks?status=inbox,backlog,todo,doing");
    } catch {
      setOffline(true);
      return;
    }
    setOffline(false);
    if (res.status === 401) {
      router.push("/login");
      return;
    }
    if (!res.ok) return;
    const all = (await res.json()).tasks as ApiTask[];
    const today = todayLocal();
    const byUpdated = (a: ApiTask, b: ApiTask) => a.updatedAt.localeCompare(b.updatedAt);
    const overdue = all
      .filter(
        (t) =>
          // 他者待ちは手順3(催促)で扱う。ここでは自分が動く物だけ。
          // AI委任は停滞レーダーとAIの画面で扱うので、人間の決め直しに混ぜない
          ["todo", "doing", "backlog"].includes(t.status) &&
          !isWaitingOn(t) &&
          t.assigneeType !== "ai" &&
          ((t.dueDate !== null && t.dueDate < today) ||
            ((t.status === "todo" || t.status === "doing") && t.scheduledDate !== null && t.scheduledDate < today))
      )
      .sort((a, b) => (a.dueDate ?? a.scheduledDate ?? "").localeCompare(b.dueDate ?? b.scheduledDate ?? ""));
    const overdueIds = new Set(overdue.map((t) => t.id));
    // 他者待ちは「Todo + 待ち相手」で持つ(lib/place.ts)
    const waiting = all.filter((t) => isWaitingOn(t) && !overdueIds.has(t.id)).sort(byUpdated);
    // 浮上待ち(予定日が未来)は既に判断済みなので毎週蒸し返さない
    const backlog = all
      .filter((t) => t.status === "backlog" && !overdueIds.has(t.id) && !(t.scheduledDate && t.scheduledDate > today))
      .sort(byUpdated);
    setData({ inbox: all.filter((t) => t.status === "inbox").length, overdue, waiting, backlog });
    // 振り返りの数字はおまけなので、待たずに手順を出し、届いたら足す(統計の応答待ちで手順が出なかった)
    void fetchWithTimeout("/api/stats")
      .then(async (s) => (s.ok ? ((await s.json()).kpis as Retro) : null))
      .catch(() => null)
      .then((retro) => setData((d) => (d ? { ...d, retro } : d)));
  }, [router]);

  // 読み込めていない間だけ、つながった時・画面に戻った時に読み直す(オフライン表示のまま止まっていた)。
  // 読み込めた後は読み直さない(手順の途中でカードの並びが変わる)
  const loadedRef = useRef(false);
  loadedRef.current = data !== null;
  useEffect(() => {
    load();
    const reload = () => {
      if (!loadedRef.current) void load();
    };
    const onVisible = () => {
      if (!document.hidden) reload();
    };
    window.addEventListener("online", reload);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", reload);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  const step = STEPS[stepIdx];
  const next = (moved?: number) => {
    if (moved !== undefined) setSummary((s) => ({ ...s, [step.id]: moved }));
    setStepIdx((v) => Math.min(v + 1, STEPS.length - 1));
  };

  const countOf = (id: string): number | null => {
    if (!data) return null;
    if (id === "inbox") return data.inbox;
    if (id === "overdue") return data.overdue.length;
    if (id === "waiting") return data.waiting.length;
    if (id === "backlog") return data.backlog.length;
    return null;
  };

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">週次レビュー</h1>
        <div className="header-tools">
          <AttentionBell />
        </div>
      </div>
      <ol className="weekly-steps">
        {STEPS.map((s, i) => {
          const n = countOf(s.id);
          return (
            <li key={s.id} className={i === stepIdx ? "current" : i < stepIdx ? "done" : ""}>
              <button onClick={() => setStepIdx(i)}>
                <span className="weekly-step-no">{i < stepIdx ? "✓" : i + 1}</span>
                <span className="weekly-step-title">{s.title}</span>
                {n !== null && n > 0 && i >= stepIdx && <span className="nav-count">{n}</span>}
              </button>
            </li>
          );
        })}
      </ol>
      <p className="weekly-step-desc">{step.description}</p>
      {/* 週の見直しの最初に、週と長い計画の型を出す(場面9の【週】【長期】【共通】) */}
      {stepIdx === 0 && <ReferenceHint scene={9} lead="週と先の計画を立てる時の型(場面9)" tags={["週", "長期", "共通"]} />}
      {data === null ? (
        <div className="empty">{offline ? OFFLINE_LOADING : "読み込み中…"}</div>
      ) : step.id === "inbox" ? (
        <div className="weekly-card">
          {data.inbox > 0 ? (
            <>
              <p>
                Inbox に未整理が <b>{data.inbox}件</b> あります。
              </p>
              <div className="weekly-actions">
                <Link href={`/process?return=${encodeURIComponent("/weekly?step=1")}`} className="btn primary">
                  Inbox整理を開く
                </Link>
                <button className="btn" onClick={() => next()}>
                  後回しにして次へ
                </button>
              </div>
            </>
          ) : (
            <>
              <p>Inboxは空です 🎉</p>
              <button className="btn primary" onClick={() => next()}>
                次へ
              </button>
            </>
          )}
        </div>
      ) : step.id === "retro" ? (
        <div className="weekly-card">
          {data.retro ? (
            <ul className="weekly-retro">
              <li>
                今週の完了 <b>{data.retro.completedThisWeek}件</b>(先週 {data.retro.completedPrevWeek}件)
              </li>
              {data.retro.aiShare30d !== null && (
                <li>直近30日のAI処理比率 {Math.round(data.retro.aiShare30d * 100)}%</li>
              )}
              <li>
                完了にするか選ぶ報告 {data.retro.unreviewedCount}件
                {data.retro.unreviewedCount > 0 && (
                  <>
                    {" "}
                    → <Link href="/ai" className="link-btn">AIの画面で選ぶ</Link>
                  </>
                )}
              </li>
              <li>
                未回答の質問 {data.retro.openQuestions}件
                {data.retro.openQuestions > 0 && (
                  <>
                    {" "}
                    →{" "}
                    <button
                      className="link-btn"
                      onClick={() => window.dispatchEvent(new CustomEvent(OPEN_QUESTION_EVENT, { detail: {} }))}
                    >
                      回答する
                    </button>
                  </>
                )}
              </li>
              <li>直近30日の「続けて依頼する」 {data.retro.reviewRejected30d}件</li>
            </ul>
          ) : (
            <p>{data.retro === undefined ? "統計を読み込み中…" : "統計を読み込めませんでした"}</p>
          )}
          <p className="weekly-summary">
            このレビューで動かした件数: 締切超過・持ち越し {summary.overdue ?? 0} / 他者待ち {summary.waiting ?? 0} / Backlog{" "}
            {summary.backlog ?? 0}
          </p>
          <button className="btn primary" onClick={() => router.push("/")}>
            レビュー完了 → ホライズンへ
          </button>
        </div>
      ) : (
        (() => {
          const list = step.id === "overdue" ? data.overdue : step.id === "waiting" ? data.waiting : data.backlog;
          const actionsFor =
            step.id === "overdue"
              ? () => OVERDUE_ACTIONS
              : step.id === "waiting"
                ? () => WAITING_ACTIONS
                : () => BACKLOG_ACTIONS;
          if (list.length === 0) {
            return (
              <div className="weekly-card">
                <p>対象はありません 🎉</p>
                <button className="btn primary" onClick={() => next(0)}>
                  次へ
                </button>
              </div>
            );
          }
          return <CardQueue key={step.id} tasks={list} actionsFor={actionsFor} onFinish={(moved) => next(moved)} />;
        })()
      )}
    </>
  );
}

