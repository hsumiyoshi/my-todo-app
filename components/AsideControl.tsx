"use client";

import { useEffect, useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";
import { showToast } from "./taskActions";
import { backAtLabel, canAside } from "@/lib/asideRule";
import type { ApiTask } from "./types";

/**
 * タスクの窓の「あとで」(#1138)。人間が「窓にも付ける」を選んだ。
 * しまい方・戻り方は AI の画面の「あとで」(#998)と同じ。しまった後に AI か人間が書くか、次の朝7時に戻る。
 * しまえる物(lib/asideRule.ts の canAside)を開いた時だけ出す。しまっている間は「💤 〜に戻る」と「戻す」を出す
 * #1497: 窓(モーダル・一覧の展開)では、しまえた後に onAside で窓を閉じ、元の一覧に戻す。
 * しまった事は、閉じた後もトースト(「取り消す」付き)で分かる。ページ(/tasks・/work)は閉じる先が無いので onAside を渡さない
 */
export default function AsideControl({ task, onAside }: { task: ApiTask; onAside?: () => void }) {
  // undefined: まだ読んでいない / null: しまっていない / 文字: 戻る時刻
  const [until, setUntil] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const can = canAside(task);

  // タスクが動いた(誰かが書いた)ら読み直す。書くと「あとで」から戻るため
  useEffect(() => {
    if (!can) return;
    let alive = true;
    void fetch(`/api/tasks/${task.id}/aside`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { aside?: { until: string } | null } | null) => alive && setUntil(d?.aside?.until ?? null))
      .catch(() => alive && setUntil(null));
    return () => {
      alive = false;
    };
  }, [task.id, task.updatedAt, can]);

  if (!can || until === undefined) return null;

  const call = async (method: "POST" | "DELETE") => {
    const res = await fetch(`/api/tasks/${task.id}/aside`, { method, headers: { "Content-Type": "application/json" }, body: "{}" });
    const data = (await res.json().catch(() => null)) as { until?: string; error?: string } | null;
    if (!res.ok) throw new Error(data?.error ?? String(res.status));
    return data;
  };
  const refresh = () => window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
  const fail = (e: unknown) => showToast({ text: e instanceof Error ? e.message : "通信できませんでした", tone: "error" });

  const putAside = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const d = await call("POST");
      setUntil(d?.until ?? null);
      refresh();
      showToast({
        text: `#${task.seq} を「あとで」にしまいました。AIが書くか、${backAtLabel(d?.until)}に戻ります`,
        action: {
          label: "取り消す",
          run: () => {
            void call("DELETE")
              .then(() => {
                setUntil(null);
                refresh();
                showToast({ text: `#${task.seq} を元に戻しました` });
              })
              .catch(fail);
          },
        },
      });
      // しまえた時だけ閉じる(失敗した時は窓を開いたまま、エラーのトーストを出す)
      onAside?.();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const takeBack = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await call("DELETE");
      setUntil(null);
      refresh();
      showToast({ text: `#${task.seq} を元の欄に戻しました` });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  if (until) {
    return (
      <span className="modal-aside on" role="note" title={`「あとで」にしまっています。AIが書くか、${backAtLabel(until)}に戻ります`}>
        <span className="modal-aside-note">💤 {backAtLabel(until)}に戻る</span>
        <button type="button" className="btn small" disabled={busy} onClick={() => void takeBack()}>
          戻す
        </button>
      </span>
    );
  }
  return (
    <button
      type="button"
      className="btn small modal-aside"
      disabled={busy}
      title="待つしかない時に、AI の画面の「あとで」にしまいます。AIが書くか、次の朝に戻ります"
      onClick={() => void putAside()}
    >
      あとで
    </button>
  );
}
