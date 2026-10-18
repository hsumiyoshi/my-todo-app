"use client";

import { useEffect, useRef } from "react";
import { isModalOpen } from "./taskActions";
import { useRouter } from "next/navigation";
import { PALETTE_EVENT } from "./CommandPalette";
import { shortcutKey } from "./keys";
import { QUICKADD_OPEN_EVENT } from "./QuickAddDialog";

/**
 * g + キーでのビュー移動(Gmail/Linear方式)。
 * g→i: Inbox, g→b: Backlog, g→t: Todo, g→d: Doing,
 * g→w: 判断待ち, g→e: 待ち(判断待ち+他者待ち), g→o: Done, g→a: Archived, g→s: 統計, g→p: Inbox整理, g→l: タイムライン, g→c: ガント
 */
const TARGETS: Record<string, string> = {
  h: "/",
  i: "/inbox",
  b: "/backlog",
  t: "/todo",
  d: "/doing",
  w: "/waiting",
  e: "/waiting_ext",
  o: "/done",
  a: "/archived",
  s: "/stats",
  // 検収の画面は AI の画面にまとめた(#268)。r は AI の画面(あなたの番の質問と報告)へ
  r: "/ai",
  y: "/weekly",
  p: "/process",
  l: "/timeline",
  m: "/deps",
  c: "/gantt",
};

const CHORD_TIMEOUT_MS = 900;

export default function KeyNav() {
  const router = useRouter();
  const pendingG = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // モーダルを開いている間は、画面の移動のキーも止める(一番上の層だけがキーを受ける)
      if (isModalOpen()) return;
      const el = document.activeElement;
      if (el && ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      // 日本語入力がオンでも効くよう、押した位置から文字を決める(#213)
      const key = shortcutKey(event);

      if (pendingG.current) {
        pendingG.current = false;
        if (timer.current) clearTimeout(timer.current);
        const target = TARGETS[key];
        if (target) {
          event.preventDefault();
          event.stopPropagation();
          router.push(target);
        }
        return;
      }

      if (key === "g") {
        event.preventDefault();
        pendingG.current = true;
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          pendingG.current = false;
        }, CHORD_TIMEOUT_MS);
        return;
      }

      // f = 検索。検索ボックスのないページ(ホライズン・週次・タグ)ではパレットを開く
      if (key === "f" && !document.querySelector(".search-box input")) {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent(PALETTE_EVENT));
      }

      // n = 追加。上部の追加欄がある画面はそこへ、無い画面(AI・ガントなど)は追加の窓を開く(#213)
      if (key === "n") {
        event.preventDefault();
        const input = document.querySelector<HTMLInputElement>(".quick-add-wrap .quick-add input");
        if (input && input.offsetParent !== null) input.focus();
        else window.dispatchEvent(new CustomEvent(QUICKADD_OPEN_EVENT));
      }
    };
    // TaskListのハンドラより先に拾ってe等の衝突を防ぐ(capture)
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => {
      window.removeEventListener("keydown", onKeyDown, { capture: true });
      if (timer.current) clearTimeout(timer.current);
    };
  }, [router]);

  return null;
}
