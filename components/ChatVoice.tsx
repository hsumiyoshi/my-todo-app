"use client";

/**
 * 秘書の窓で、声で話す(#1825 の1つ目)。マイクのボタンを1回押して話し、話し終えると、文にして自動で送る。
 *
 * - 聞いている・文にしている・止まった、を、色と形と言葉の3つで出す(離れていても、今どちらかが分かるように)
 * - 考えて黙っている間に送らないよう、送るまでの残りを棒で出し、「まだ話す」で止められる
 * - 聞き取りに失敗しても、録った音を持っておき、もう一度聞き取らせる事ができる
 */
import { useEffect, useRef, useState } from "react";
import { PAUSE_DEFAULT, pauseMs, PAUSES, type PauseId } from "@/lib/speech/listen";
import { showToast } from "./taskActions";
import { type Clip, micUsable, useMic } from "./useMic";

const PAUSE_KEY = "todo:voice-pause";

const readPause = (): PauseId => {
  try {
    const v = localStorage.getItem(PAUSE_KEY);
    return PAUSES.some((p) => p.id === v) ? (v as PauseId) : PAUSE_DEFAULT;
  } catch {
    return PAUSE_DEFAULT;
  }
};

export type Voice = ReturnType<typeof useChatVoice>;

/** onText は、文になった時に1回呼ぶ(呼ばれた側が送る) */
export function useChatVoice(onText: (text: string) => void) {
  const [pause, setPauseState] = useState<PauseId>(PAUSE_DEFAULT);
  const [hearing, setHearing] = useState(false);
  // 録った音を持ったまま止まっている時の訳
  const [held, setHeld] = useState<{ why: string; clip: Clip } | null>(null);
  const job = useRef<AbortController | null>(null);
  const textRef = useRef(onText);
  useEffect(() => {
    textRef.current = onText;
  });
  useEffect(() => {
    setPauseState(readPause());
    return () => job.current?.abort();
  }, []);

  const recognize = async (clip: Clip) => {
    const c = new AbortController();
    job.current = c;
    setHeld(null);
    setHearing(true);
    let why: string;
    try {
      const res = await fetch(`/api/speech?ms=${Math.round(clip.ms)}`, { method: "POST", headers: { "Content-Type": clip.blob.type.split(";")[0] }, body: clip.blob, signal: c.signal });
      const data = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
      if (res.ok && data.text) {
        if (c.signal.aborted) return;
        setHearing(false);
        textRef.current(data.text);
        return;
      }
      why = res.ok ? "言葉を聞き取れませんでした" : (data.error ?? `聞き取れませんでした(${res.status})`);
    } catch {
      why = "電波が切れて、聞き取れませんでした";
    }
    if (c.signal.aborted) return;
    setHearing(false);
    setHeld({ why, clip });
  };

  const mic = useMic({
    pause: pauseMs(pause),
    onEnd: (end, clip) => {
      if (end === "empty") setHeld({ why: "声が聞こえなかったので、マイクを切りました", clip });
      else if (end === "away") setHeld({ why: "画面を離れたので、マイクを切りました", clip });
      else void recognize(clip);
    },
  });

  const start = async () => {
    if (!micUsable()) return showToast({ text: "この画面では、マイクを使えません。Safari か Chrome で開いてください", tone: "error" });
    setHeld(null);
    const why = await mic.start();
    if (why) showToast({ text: why, tone: "error" });
  };
  const cancel = () => {
    job.current?.abort();
    setHearing(false);
    setHeld(null);
    mic.stop("cancel");
  };
  const setPause = (id: PauseId) => {
    setPauseState(id);
    try {
      localStorage.setItem(PAUSE_KEY, id);
    } catch {
      // 覚えられなくても、この回は効く
    }
  };

  return { mic, pause, setPause, hearing, held, start, cancel, again: () => held && void recognize(held.clip), active: mic.state !== "off" || hearing || !!held };
}

export const MicIcon = ({ size = 26 }: { size?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M8.5 21h7" />
  </svg>
);

const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

/** 書く欄の代わりに出す、大きな欄 */
export function VoicePanel({ voice }: { voice: Voice }) {
  const { mic, hearing, held } = voice;
  const { view, hold } = mic;
  const manual = hold || !view.measured;
  if (held)
    return (
      <div className="voice-panel held">
        <div className="voice-say" role="status">
          {held.why}
        </div>
        <div className="voice-btns">
          <button type="button" className="btn primary" onClick={() => void voice.start()}>
            話し直す
          </button>
          <button type="button" className="btn" onClick={voice.again}>
            録った分を聞き取る
          </button>
          <button type="button" className="btn" onClick={voice.cancel}>
            閉じる
          </button>
        </div>
      </div>
    );
  if (hearing)
    return (
      <div className="voice-panel hearing">
        <div className="voice-orb" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
        <div className="voice-say" role="status">
          文にしています…
        </div>
        <div className="voice-btns">
          <button type="button" className="btn" onClick={voice.cancel}>
            やめる
          </button>
        </div>
      </div>
    );
  return (
    <div className={`voice-panel on${view.voice ? " heard" : ""}`}>
      <div className="voice-top">
        <span className="voice-rec">
          <i aria-hidden="true" />
          マイク オン
        </span>
        <span className="voice-clock">{clock(view.ms)}</span>
      </div>
      <div className="voice-orb" style={{ "--level": view.level.toFixed(2) } as React.CSSProperties} aria-hidden="true">
        <MicIcon size={44} />
      </div>
      <div className="voice-say" role="status">
        {mic.state === "opening" ? (
          "マイクを開いています…"
        ) : (
          <>
            聞いています。<span>{manual ? "話し終わったら「送る」" : "話し終わると送ります"}</span>
          </>
        )}
      </div>
      <div className="voice-left" aria-hidden="true">
        <i style={{ transform: `scaleX(${view.left ?? 0})` }} />
      </div>
      <div className="voice-btns">
        <button type="button" className="btn primary" disabled={mic.state !== "on"} onClick={() => mic.stop("sent")}>
          送る
        </button>
        {view.measured && (
          <button type="button" className={`btn${view.left !== null ? " urge" : ""}`} aria-pressed={hold} disabled={mic.state !== "on"} onClick={() => mic.setHold(!hold)}>
            まだ話す
          </button>
        )}
        <button type="button" className="btn" onClick={voice.cancel}>
          やめる
        </button>
      </div>
      {!manual && (
        <div className="voice-pause" role="group" aria-label="黙ってから送るまでの長さ">
          <span>黙ってから送るまで</span>
          {PAUSES.map((p) => (
            <button key={p.id} type="button" aria-pressed={voice.pause === p.id} onClick={() => voice.setPause(p.id)}>
              {p.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** OpenAI の鍵の欄。入れ方の細かい手順は、タスクの報告に書く */
export function SpeechKeyBox({ info, onDone }: { info: { key: { set: boolean }; spend: { usd: number; cap: number } }; onDone: () => void }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const has = info.key.set;
  const save = async (value: string | null) => {
    setBusy(true);
    try {
      const res = await fetch("/api/speech/key", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: value }) });
      const data = (await res.json().catch(() => ({}))) as { error?: string; warning?: string | null };
      if (!res.ok) throw new Error(data.error ?? `入れられませんでした(${res.status})`);
      setKey("");
      showToast({ text: data.warning ?? (value ? "声の鍵を入れました。マイクのボタンで話せます" : "声の鍵を外しました") });
      onDone();
    } catch (e) {
      showToast({ text: e instanceof Error ? e.message : "入れられませんでした", tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="ai-chat-key speech-key">
      <b>声で話すための鍵(OpenAI)</b>
      {has ? (
        <div>
          今月 {info.spend.usd.toFixed(2)} / {info.spend.cap} ドル
        </div>
      ) : (
        <ol>
          <li>OpenAI の画面(platform.openai.com)で、鍵を1本作る</li>
          <li>下の欄に貼って「入れる」を押す。使えるかを、その場で確かめます</li>
        </ol>
      )}
      <div className="ai-chat-key-row">
        <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={has ? "新しい鍵を貼る" : "sk-..."} aria-label="OpenAI の API の鍵" />
        <button type="button" className="btn small primary" disabled={!key.trim() || busy} onClick={() => void save(key)}>
          入れる
        </button>
        {has ? (
          <button type="button" className="btn small" disabled={busy} onClick={() => void save(null)}>
            外す
          </button>
        ) : (
          <button type="button" className="btn small" disabled={busy} onClick={onDone}>
            閉じる
          </button>
        )}
      </div>
      <div className="ai-hint">鍵の文字は、ここに二度と出しません。チャットやタスクにも書かないでください。録った音は、文にした後に残しません</div>
    </div>
  );
}
