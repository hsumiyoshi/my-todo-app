"use client";

/**
 * 受付のチャット(#1156)を、どの画面からでも開く(#1170)。人間は「受付チャットをアプリのどこからでも使えるようにしてほしい」と書いた。
 *
 * - 窓は1つだけ置く(画面ごとに置くと、同じ話を2つの窓が読み書きする)。AI 画面の PC の「受付」も、この窓を開く
 * - PC: サイドバーの「受付と話す」で開く。開いたままにすると、画面を移っても・読み直しても開いたまま
 * - PC の置き場所(#1178。決まりは components/chatPlace.ts): 幅 1180px 以上は、本文の右の列(今日の予定と同じ所)。
 *   それより狭い PC は、右側に重ねる窓
 * - スマホ: 右下の丸いボタンで、画面いっぱいの窓を開く(× で閉じる)。画面を覆うので、読み直した時は閉じておく
 * - スマホの AI 画面には「受付」のタブがあるので、右下のボタンは出さない
 */
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import ChatPanel from "./ChatPanel";
import { chatPlace, PANE_MQ } from "./chatPlace";
import { PHONE_MQ } from "./phone";
import { KeyboardInset } from "./useKeyboardInset";
import { ChiefAskCount } from "./ChiefAskCount";
import { useSecretaryName } from "./secretaryName";

/** 窓を開く・閉じる知らせ。detail.open が無ければ切り替える */
export const CHAT_TOGGLE_EVENT = "todo:chat-toggle";
/** 窓が開いたか閉じたかの知らせ(AI 画面の「受付」のボタンの押された印に使う) */
export const CHAT_STATE_EVENT = "todo:chat-state";
/** PC で開いたままにする印。前の AI 画面の窓と同じ鍵にして、開いていた人はそのまま開く */
const OPEN_KEY = "todo:ai-chat";

export function toggleChat(open?: boolean) {
  window.dispatchEvent(new CustomEvent(CHAT_TOGGLE_EVENT, { detail: { open } }));
}

const g = globalThis as unknown as { __chatDockOpen?: boolean };

/** 受付の窓が開いているか(AI 画面のボタンの印) */
export function useChatOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    setOpen(!!g.__chatDockOpen);
    const on = (e: Event) => setOpen(!!(e as CustomEvent<{ open: boolean }>).detail?.open);
    window.addEventListener(CHAT_STATE_EVENT, on);
    return () => window.removeEventListener(CHAT_STATE_EVENT, on);
  }, []);
  return open;
}

const isPhone = () => window.matchMedia(PHONE_MQ).matches;

export default function ChatDock() {
  const pathname = usePathname();
  const [phone, setPhone] = useState(false);
  const [roomy, setRoomy] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia(PHONE_MQ);
    const pane = window.matchMedia(PANE_MQ);
    const sync = () => {
      setPhone(mq.matches);
      setRoomy(pane.matches);
    };
    sync();
    mq.addEventListener("change", sync);
    pane.addEventListener("change", sync);
    try {
      if (!mq.matches && localStorage.getItem(OPEN_KEY) === "on") setOpen(true);
    } catch {
      // 覚えていなくても、押せば開く
    }
    return () => {
      mq.removeEventListener("change", sync);
      pane.removeEventListener("change", sync);
    };
  }, []);

  useEffect(() => {
    const on = (e: Event) => {
      const want = (e as CustomEvent<{ open?: boolean }>).detail?.open;
      setOpen((cur) => want ?? !cur);
    };
    window.addEventListener(CHAT_TOGGLE_EVENT, on);
    return () => window.removeEventListener(CHAT_TOGGLE_EVENT, on);
  }, []);

  useEffect(() => {
    g.__chatDockOpen = open;
    window.dispatchEvent(new CustomEvent(CHAT_STATE_EVENT, { detail: { open } }));
    if (isPhone()) return;
    try {
      localStorage.setItem(OPEN_KEY, open ? "on" : "off");
    } catch {
      // 覚えられなくても、開け閉めはできる
    }
  }, [open]);

  // スマホの AI 画面では、タブの秘書を使う(窓を重ねない)
  const onAi = pathname === "/ai";
  // 秘書の呼び名(#1371)
  const secretary = useSecretaryName();
  useEffect(() => {
    if (phone && onAi) setOpen(false);
  }, [phone, onAi]);

  return (
    <>
      {phone && !onAi && !open && (
        <button type="button" className="chat-fab" aria-label={`${secretary}と話す`} onClick={() => toggleChat(true)}>
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 5h16v11h-9l-4 3.5V16H4z" />
            <path d="M8.5 10.5h.01M12 10.5h.01M15.5 10.5h.01" />
          </svg>
          {/* 秘書からの質問(#1336)の、答えていない数 */}
          <ChiefAskCount />
        </button>
      )}
      {open && !(phone && onAi) && (
        <>
          {/* スマホはキーボードの高さだけ窓を縮める(書く欄がキーボードに隠れないように) */}
          {phone && <KeyboardInset />}
          <ChatPanel phone={phone} place={chatPlace(phone, roomy)} onClose={() => toggleChat(false)} />
        </>
      )}
    </>
  );
}
