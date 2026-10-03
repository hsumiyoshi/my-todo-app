"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ADD_STATUSES, effectiveAddStatus, submitQuickAdd, type AddedInfo } from "./QuickAdd";
import { STATUS_LABELS } from "./types";

/** 入力欄の末尾に足せる記法(打ちにくい記号をスマホで1タップにする) */
const TOKENS: { label: string; text: string }[] = [
  // やる日は予定日で決める(ホームの軸)。締切は外部の期限がある時だけ
  { label: "予定 今日", text: "sched:today" },
  { label: "予定 明日", text: "sched:tomorrow" },
  { label: "締切 明日", text: "due:tomorrow" },
  { label: "@ai", text: "@ai" },
  { label: "p1", text: "p1" },
  { label: "#タグ", text: "#" },
];

/**
 * モバイル専用: 右下の＋ボタンと追加モーダル(親指が届く下端に、キーボードの直上に出す)。
 * デスクトップは各一覧上部の入力欄(QuickAdd)を使うので、この部品はCSSで隠れる
 */
export default function MobileQuickAdd() {
  const router = useRouter();
  const pathname = usePathname();
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  // 閉じても下書きは残す(誤タップで消えないように)
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<AddedInfo | null>(null);
  // 追加先。null は自動(Inbox / @ai なら Todo)。続けて同じ所へ入れられるよう追加後も保持する
  const [picked, setPicked] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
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

  // 画面遷移したらモーダルは閉じる
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  const openModal = () => {
    // iOSはタップ処理の中で同期的にfocusしないとキーボードが出ない。
    // 先に描画を確定させてから、同じハンドラ内でfocusする
    flushSync(() => {
      setOpen(true);
      setError(null);
    });
    inputRef.current?.focus();
  };

  const appendToken = (text: string) => {
    setValue((v) => {
      const base = v.replace(/\s+$/, "");
      return base ? `${base} ${text}${text === "#" ? "" : " "}` : `${text}${text === "#" ? "" : " "}`;
    });
    inputRef.current?.focus();
  };

  const submit = async () => {
    const quick = value.trim();
    if (!quick || saving) return;
    setSaving(true);
    setError(null);
    setAdded(null);
    const result = await submitQuickAdd(quick, picked);
    setSaving(false);
    if (result.ok) {
      setValue("");
      setOpen(false);
      setAdded(result.added);
      if (toastTimer.current) clearTimeout(toastTimer.current);
      toastTimer.current = setTimeout(() => setAdded(null), 5000);
    } else {
      setError(result.error);
      inputRef.current?.focus();
    }
  };

  // タスク詳細ではコメント入力と重なる。検収・週次は判断の画面で、末尾の操作ボタンと重なる
  if (pathname.startsWith("/tasks/") || pathname === "/review" || pathname === "/weekly") return null;

  const dest = effectiveAddStatus(value, picked);

  return (
    <>
      <button className="add-fab" onClick={openModal} aria-label="タスクを追加">
        <svg viewBox="0 0 16 16" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M8 2.5v11M2.5 8h11" />
        </svg>
      </button>

      {open && (
        <div
          className={`mqa-overlay ${kb > 0 ? "kb-open" : ""}`}
          style={{ "--kb": `${kb}px` } as React.CSSProperties}
          onClick={() => setOpen(false)}
        >
          <form
            className="mqa-modal"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <div className="mqa-head">
              <span className="mqa-title">タスクを追加</span>
              <button type="button" className="mqa-close" aria-label="閉じる" onClick={() => setOpen(false)}>
                ×
              </button>
            </div>
            <input
              ref={inputRef}
              className="mqa-input"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                // IME変換確定のEnterで誤登録しない
                if (e.key === "Enter" && e.nativeEvent.isComposing) e.preventDefault();
              }}
              placeholder="タスク名(例: 資料を送る due:tomorrow)"
              enterKeyHint="done"
              disabled={saving}
            />
            <div className="mqa-tokens">
              {TOKENS.map((t) => (
                <button
                  key={t.text}
                  type="button"
                  className="mqa-token"
                  // タップでinputのフォーカスが外れるとキーボードが閉じるので防ぐ
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => appendToken(t.text)}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <div className="mqa-dest" role="radiogroup" aria-label="追加先">
              <span className="mqa-dest-label">追加先</span>
              {ADD_STATUSES.map((s) => (
                <button
                  key={s}
                  type="button"
                  role="radio"
                  aria-checked={dest === s}
                  className={`mqa-dest-chip ${dest === s ? "on" : ""}`}
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setPicked(s);
                    inputRef.current?.focus();
                  }}
                >
                  {STATUS_LABELS[s]}
                </button>
              ))}
            </div>
            {/(^|\s)@ai(\s|$)/.test(value) && !/\sac[::]/.test(value) && (
              <p className="mqa-help">ac: で受け入れ条件を書くと、検収で判断しやすくなります(任意)</p>
            )}
            {error && (
              <p className="mqa-error" role="alert">
                {error}
              </p>
            )}
            <div className="mqa-foot">
              <span className="mqa-help">ac: 以降は受け入れ条件(最後に書く)</span>
              <button type="submit" className="btn primary" disabled={saving || !value.trim()}>
                {saving ? "追加中…" : "追加"}
              </button>
            </div>
          </form>
        </div>
      )}

      {added && !open && (
        <div className="mqa-toast" role="status">
          <span>
            #{added.seq} を{STATUS_LABELS[added.status] ?? added.status}に追加しました
          </span>
          <button className="ghost-btn" onClick={() => router.push(`/tasks/${added.id}`)}>
            開く
          </button>
          <button className="qa-toast-close" aria-label="閉じる" onClick={() => setAdded(null)}>
            ×
          </button>
        </div>
      )}
    </>
  );
}
