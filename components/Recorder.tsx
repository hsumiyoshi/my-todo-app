"use client";

import { useEffect, useRef, useState } from "react";

export interface RecordingMeta {
  id: number;
  kind: "recall" | "answer" | "why";
  mime: string;
  durationMs: number | null;
  bytes: number;
  createdAt: string;
}

/** 録音の上限(秒)。答えは1分が目安なので、話しすぎても3分で止める */
const MAX_SEC = 180;

/** 端末が録れる種類を選ぶ(iPhone は mp4、Chrome は webm) */
function pickMime(): string {
  if (typeof MediaRecorder === "undefined") return "";
  for (const t of ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"]) {
    if (MediaRecorder.isTypeSupported(t)) return t;
  }
  return "";
}

const mmss = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

/**
 * 1本の録音。押して話し、もう一度押すと止まって送る(録り直すと置き換わる)。
 * 録った物はその場で聞き返せる
 */
export default function Recorder({
  date,
  kind,
  label,
  targetSec,
  existing,
  disabled,
  onSaved,
}: {
  date: string;
  kind: RecordingMeta["kind"];
  label: string;
  /** 目安の長さ(秒)。過ぎたら色を変えるだけで、止めない */
  targetSec: number;
  existing?: RecordingMeta;
  disabled?: boolean;
  onSaved: () => void;
}) {
  const [state, setState] = useState<"idle" | "recording" | "saving">("idle");
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState("");
  const rec = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const started = useRef(0);
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current) window.clearInterval(timer.current);
      rec.current?.stream.getTracks().forEach((t) => t.stop());
    },
    []
  );

  const upload = async (blob: Blob, durationMs: number) => {
    setState("saving");
    try {
      const res = await fetch(`/api/days/${date}/recordings?kind=${kind}`, {
        method: "POST",
        headers: { "Content-Type": blob.type || "audio/webm", "X-Duration-Ms": String(durationMs) },
        body: blob,
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(typeof data.error === "string" ? data.error : "送れませんでした。もう一度録ってください");
        return;
      }
      onSaved();
    } catch {
      setError("送れませんでした。つながっているか確かめて、もう一度録ってください");
    } finally {
      setState("idle");
    }
  };

  const start = async () => {
    setError("");
    const mime = pickMime();
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("この端末では録音できません");
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError("マイクを使えません。マイクの使用を許可してから、もう一度押してください");
      return;
    }
    const r = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    chunks.current = [];
    r.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.current.push(e.data);
    };
    r.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      if (timer.current) window.clearInterval(timer.current);
      const durationMs = Date.now() - started.current;
      const blob = new Blob(chunks.current, { type: (r.mimeType || mime || "audio/webm").split(";")[0] });
      void upload(blob, durationMs);
    };
    rec.current = r;
    started.current = Date.now();
    setElapsed(0);
    r.start(1000);
    setState("recording");
    timer.current = window.setInterval(() => {
      const sec = (Date.now() - started.current) / 1000;
      setElapsed(sec);
      if (sec >= MAX_SEC) r.stop();
    }, 250);
  };

  const stop = () => {
    if (rec.current?.state === "recording") rec.current.stop();
  };

  return (
    <div className={`recorder ${state}`} data-kind={kind}>
      <div className="recorder-head">
        <span className="recorder-label">{label}</span>
        {existing && state === "idle" && <span className="recorder-done">✓ 録りました({mmss((existing.durationMs ?? 0) / 1000)})</span>}
      </div>
      {state === "recording" ? (
        <button type="button" className="btn rec-btn recording" onClick={stop} aria-label="止めて送る">
          <span className="rec-dot" aria-hidden="true" />
          <span className={elapsed > targetSec ? "over" : ""}>
            {mmss(elapsed)} / 目安 {mmss(targetSec)}
          </span>
          <span className="rec-stop">止める</span>
        </button>
      ) : (
        <button type="button" className="btn rec-btn" onClick={() => void start()} disabled={disabled || state === "saving"}>
          <span className="rec-dot" aria-hidden="true" />
          {state === "saving" ? "送っています…" : existing ? "録り直す" : "押して話す"}
        </button>
      )}
      {existing && state === "idle" && (
        // eslint-disable-next-line jsx-a11y/media-has-caption
        <audio className="rec-play" controls preload="none" src={`/api/recordings/${existing.id}?v=${encodeURIComponent(existing.createdAt)}`} />
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
