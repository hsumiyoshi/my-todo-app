"use client";

/**
 * 秘書の窓を開く知らせと、書く欄の下書き(#1170・#1564)。
 * 窓の置き場(ChatDock)と窓の中身(ChatPanel)の両方が使う。
 * タスクの窓(TaskDetail)から、窓の部品を読み込まずに開けるよう、ここに分ける
 */
import { draftAbout } from "@/lib/chat/askAbout";

/** 窓を開く・閉じる知らせ。detail.open が無ければ切り替える */
export const CHAT_TOGGLE_EVENT = "todo:chat-toggle";

export function toggleChat(open?: boolean) {
  window.dispatchEvent(new CustomEvent(CHAT_TOGGLE_EVENT, { detail: { open } }));
}

/** 書く欄の下書き。閉じても・読み直しても残す */
const DRAFT_KEY = "todo:chat-draft";

export function readDraft(): string {
  try {
    return localStorage.getItem(DRAFT_KEY) ?? "";
  } catch {
    return "";
  }
}
export function writeDraft(v: string) {
  try {
    if (v) localStorage.setItem(DRAFT_KEY, v);
    else localStorage.removeItem(DRAFT_KEY);
  } catch {
    // 下書きを覚えられなくても送れる
  }
}

/** 下書きを外から変えた知らせ。開いている窓は、書く欄を読み直す */
export const CHAT_DRAFT_EVENT = "todo:chat-draft";
/**
 * 窓の中身を読み直す知らせ。窓を閉じる時に出す。
 * スマホの AI 画面では、タブの秘書と、タスクの窓の上に開いた秘書の2つが同時にある事がある(#1564)。
 * 上の窓で話した物を、閉じた後にタブの方でも見えるようにする
 */
export const CHAT_SYNC_EVENT = "todo:chat-sync";

let focusOnOpen = false;
/** 「秘書に聞く」で開いた時だけ、書く欄に移る(開く度に移ると、読みたいだけの時にキーボードが出る) */
export function takeFocusOnOpen(): boolean {
  const f = focusOnOpen;
  focusOnOpen = false;
  return f;
}

/** タスクの窓の「秘書に聞く」(#1564)。書く欄が空ならタスクの番号を入れて、窓を開く */
export function askAboutTask(seq: number | null) {
  const before = readDraft();
  const next = draftAbout(before, seq);
  if (next !== before) writeDraft(next);
  focusOnOpen = true;
  window.dispatchEvent(new CustomEvent(CHAT_DRAFT_EVENT));
  toggleChat(true);
}
