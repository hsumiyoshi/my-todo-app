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
 * - タスクの窓(モーダル)を開いている間も話せる(#1564。決まりは components/chatPlace.ts の chatOverModal)。
 *   PC は秘書の窓をタスクの窓の上に出し、タスクの窓を左へ寄せて並べる。
 *   スマホは、後から開いた方を上にする(タスクの窓の「秘書に聞く」で開いた秘書は上、秘書から開いたタスクは上)。
 *   スマホの AI 画面でも、タスクの窓から開いた時だけ、この窓を重ねる(タブの秘書は、タスクの窓の下に隠れるため)
 */
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import ChatPanel from "./ChatPanel";
import { CHAT_TOGGLE_EVENT, toggleChat } from "./chatOpen";
import { chatOverModal, chatPlace, PANE_MQ, showDock } from "./chatPlace";
import { MODAL_STATE_EVENT, modalLayer } from "./taskActions";
import { PHONE_MQ } from "./phone";
import { KeyboardInset } from "./useKeyboardInset";
import { ChiefAskCount } from "./ChiefAskCount";
import { useSecretaryName } from "./secretaryName";

/** 窓を開く・閉じる知らせ(components/chatOpen.ts に移した。前からの読み込み先のために、ここからも出す) */
export { CHAT_TOGGLE_EVENT, toggleChat };
/** 窓が開いたか閉じたかの知らせ(AI 画面の「受付」のボタンの押された印に使う) */
export const CHAT_STATE_EVENT = "todo:chat-state";
/** PC で開いたままにする印。前の AI 画面の窓と同じ鍵にして、開いていた人はそのまま開く */
const OPEN_KEY = "todo:ai-chat";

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
  // 開いているタスクの窓の数と、秘書の窓をタスクの窓の後から開いたか(#1564。スマホは後から開いた方を上にする)
  const [modals, setModals] = useState(0);
  const [openedOver, setOpenedOver] = useState(false);
  const modalsRef = useRef(0);

  useEffect(() => {
    const sync = (count: number) => {
      // タスクの窓が増えたら、その窓が上(秘書から開いたタスク)
      if (count > modalsRef.current) setOpenedOver(false);
      modalsRef.current = count;
      setModals(count);
    };
    sync(modalLayer.count());
    const on = (e: Event) => sync((e as CustomEvent<{ count: number }>).detail?.count ?? modalLayer.count());
    window.addEventListener(MODAL_STATE_EVENT, on);
    return () => window.removeEventListener(MODAL_STATE_EVENT, on);
  }, []);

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
      // 開く時に、タスクの窓が開いていれば、秘書の窓が上(タスクの窓の「秘書に聞く」で開いた)
      if (want !== false) setOpenedOver(modalLayer.count() > 0);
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
  // スマホの AI 画面で、タスクの窓から開いた秘書は、タスクの窓を全部閉じたら閉じる(ふだんはタブの秘書を使う)
  useEffect(() => {
    if (phone && onAi && modals === 0) setOpen(false);
  }, [phone, onAi, modals]);

  const place = chatPlace(phone, roomy);
  const over = chatOverModal(place, modals > 0, openedOver);
  const shown = showDock(open, phone, onAi, over);
  // タスクの窓の上に出す印と、PC でタスクの窓を寄せる幅(右の端から秘書の窓の左の端まで)
  useEffect(() => {
    const root = document.documentElement;
    if (!shown || !over) {
      delete root.dataset.chatOver;
      root.style.removeProperty("--chat-cover");
      return;
    }
    root.dataset.chatOver = place;
    if (place === "sheet") return;
    const measure = () => {
      const el = document.querySelector(".ai-col.ai-chat.pane, .ai-col.ai-chat.drawer");
      const left = el?.getBoundingClientRect().left;
      if (left === undefined) return;
      root.style.setProperty("--chat-cover", `${Math.max(0, Math.round(window.innerWidth - left))}px`);
    };
    measure();
    const frame = requestAnimationFrame(measure);
    window.addEventListener("resize", measure);
    // 秘書の窓を開くと、今日の予定の列がたたまれて、秘書の窓が右へ動く(1600px より狭い画面)。
    // 窓の大きさは変わらないので、本文と秘書の窓の大きさが変わるたびに測り直す
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    for (const el of [document.querySelector("main.content"), document.querySelector(".ai-col.ai-chat")]) if (el) ro?.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", measure);
      ro?.disconnect();
      delete root.dataset.chatOver;
      root.style.removeProperty("--chat-cover");
    };
  }, [shown, over, place]);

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
      {shown && (
        <>
          {/* スマホはキーボードの高さだけ窓を縮める(書く欄がキーボードに隠れないように) */}
          {phone && <KeyboardInset />}
          <ChatPanel phone={phone} place={place} onClose={() => toggleChat(false)} />
        </>
      )}
    </>
  );
}
