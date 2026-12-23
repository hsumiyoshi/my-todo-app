"use client";

import { useCallback, useRef, useState } from "react";
import AutoTextarea from "./AutoTextarea";
import { fetchWithTimeout } from "./taskActions";

/**
 * 会話のあった日に書く、自分だけの日記の一言(#1215。lib/recall.ts)。
 * ホームの「きのうの会話」と、聞き取りの画面の日ごとの欄で同じ物を使う。書かなくてよい
 */

/** 一言の長さの上限(lib/recall.ts の NOTE_MAX と同じ) */
const MAX_CHARS = 1000;

export interface DayNoteState {
  text: string;
  setText: (v: string) => void;
  /** まだ残していない書き換えがある */
  dirty: boolean;
  state: "" | "saving" | "saved" | "failed";
  /** 残す。残せたら true。書き換えが無ければ、何もせず true */
  save: () => Promise<boolean>;
}

export function useDayNote(day: string, initial: string, onSaved?: (day: string, note: string) => void): DayNoteState {
  const [text, setTextState] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [state, setState] = useState<DayNoteState["state"]>("");
  const busy = useRef(false);
  const dirty = text.trim() !== saved;
  const setText = (v: string) => {
    setTextState(v);
    setState("");
  };
  const save = useCallback(async () => {
    if (!dirty) return true;
    if (busy.current) return false;
    busy.current = true;
    setState("saving");
    try {
      const res = await fetchWithTimeout("/api/recall", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ day, note: text }) });
      if (!res.ok) throw new Error(String(res.status));
      const { note } = (await res.json()) as { note: string };
      setSaved(note);
      setState("saved");
      onSaved?.(day, note);
      return true;
    } catch {
      setState("failed");
      return false;
    } finally {
      busy.current = false;
    }
  }, [day, text, dirty, onSaved]);
  return { text, setText, dirty, state, save };
}

export default function DayNoteField({ note, autoFocus }: { note: DayNoteState; autoFocus?: boolean }) {
  return (
    <div className="day-note">
      <AutoTextarea
        className="day-note-text"
        aria-label="自分だけの日記"
        placeholder="思い出した事・思った事(書かなくてよい)"
        value={note.text}
        maxLength={MAX_CHARS}
        autoFocus={autoFocus}
        onChange={(e) => note.setText(e.target.value)}
      />
      <div className="day-note-foot">
        <span className="day-note-hint" role="status">
          {note.state === "failed" ? "残せませんでした。もう一度押してください" : note.state === "saved" && !note.dirty ? "日記に残しました" : "自分だけが読めます。AI も秘書も読みません"}
        </span>
        <button type="button" className="btn" disabled={!note.dirty || note.state === "saving"} onClick={() => void note.save()}>
          残す
        </button>
      </div>
    </div>
  );
}
