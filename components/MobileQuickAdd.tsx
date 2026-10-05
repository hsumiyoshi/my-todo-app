"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import AutoTextarea from "./AutoTextarea";
import { ADD_STATUSES, effectiveAddStatus, parsedChips, submitQuickAdd, toastAdded } from "./QuickAdd";
import { STATUS_LABELS } from "./types";
import { useLayer } from "./useLayer";

/** 下書きの退避先。iOS は PWA を裏で落とすので、メモリだけだと電波が戻る前に消える */
const DRAFT_KEY = "todo:draft:quickadd";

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
  const pathname = usePathname();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [open, setOpen] = useState(false);
  // 開いている間は画面の上の層として積む(キーと Escape は一番上の層だけが受ける)
  const isTopLayer = useLayer(open);
  // 閉じても下書きは残す(誤タップで消えないように)
  const [value, setValueRaw] = useState("");
  const setValue = (v: string | ((prev: string) => string)) =>
    setValueRaw((prev) => {
      const next = typeof v === "function" ? v(prev) : v;
      try {
        if (next) localStorage.setItem(DRAFT_KEY, next);
        else localStorage.removeItem(DRAFT_KEY);
      } catch {
        // 保存できない環境では退避しない
      }
      return next;
    });
  // 起動時に、落ちる前の下書きを戻す(描画後に読む。サーバーの描画と食い違わないように)
  useEffect(() => {
    try {
      const saved = localStorage.getItem(DRAFT_KEY);
      if (saved) setValueRaw(saved);
    } catch {
      // 読めなければ空のまま
    }
  }, []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 追加先。null は自動(Inbox / @ai なら Todo)。続けて同じ所へ入れられるよう追加後も保持する
  const [picked, setPicked] = useState<string | null>(null);

  // 本文が空のまま閉じたら、追加先と待ち相手も戻す(次の思いつきに前の他者待ちが付いていた)
  useEffect(() => {
    if (open || value.trim()) return;
    setPicked(null);
    setWho("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isTopLayer()) setOpen(false);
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

  // 追加先が他者待ちなら、誰(何)を待つかを聞く(相手の無い他者待ちは、週次で催促先が分からない)
  const [who, setWho] = useState("");
  // 追加先と待ち相手も下書きと一緒に退避する(再読込で本文だけ戻り、他者待ちの相手が消えていた)
  const skipFirstSave = useRef(true);
  useEffect(() => {
    try {
      const meta = JSON.parse(localStorage.getItem(`${DRAFT_KEY}:meta`) ?? "null") as { picked?: string | null; who?: string } | null;
      // 本文の下書きがある時だけ戻す(本文を消した後の追加先・相手が、数日後の別の追加の既定になっていた)
      if (meta && localStorage.getItem(DRAFT_KEY)) {
        if (meta.picked) setPicked(meta.picked);
        if (meta.who) setWho(meta.who);
      }
    } catch {
      // 読めなければ自動のまま
    }
  }, []);
  useEffect(() => {
    // 最初の1回は復元前の空の値なので書かない(書くと退避した相手を消してしまう)
    if (skipFirstSave.current) {
      skipFirstSave.current = false;
      return;
    }
    try {
      if ((picked || who) && value.trim()) localStorage.setItem(`${DRAFT_KEY}:meta`, JSON.stringify({ picked, who }));
      else localStorage.removeItem(`${DRAFT_KEY}:meta`);
    } catch {
      // 保存できない環境では退避しない
    }
  }, [picked, who, value]);
  const submit = async () => {
    const quick = value.trim();
    if (!quick || saving) return;
    if (effectiveAddStatus(quick, picked) === "waiting_ext" && !who.trim()) {
      setError("他者待ちに入れるには、誰(何)を待つかを書いてください");
      return;
    }
    setSaving(true);
    setError(null);
    const result = await submitQuickAdd(quick, picked, effectiveAddStatus(quick, picked) === "waiting_ext" ? who.trim() : undefined);
    setSaving(false);
    if (result.ok) {
      setValue("");
      setWho("");
      // 手で選んだ追加先はその1件だけに効かせる(次の思いつきは既定どおり Inbox へ)
      setPicked(null);
      setOpen(false);
      toastAdded(result.added);
    } else {
      setError(result.error);
      inputRef.current?.focus();
    }
  };

  // タスク詳細ではコメント入力と重なる。検収・週次・Inbox整理は判断の画面で、操作ボタンと重なる
  if (
    pathname.startsWith("/tasks/") ||
    pathname === "/review" ||
    pathname === "/weekly" ||
    pathname === "/process"
  ) {
    return null;
  }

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
            {/* 長い発注文(@ai … ac: …)も見返せるよう、折り返して全文を出す。改行は入れず、Enter は追加 */}
            <AutoTextarea
              ref={inputRef}
              className="mqa-input"
              value={value}
              // 改行は空白に置き換える。ただし ac: 以降(受け入れ条件)は貼り付けた複数行をそのまま残す
              onChange={(e) => {
                const v = e.target.value;
                const i = v.search(/\sac[::]/);
                setValue(i < 0 ? v.replace(/\n/g, " ") : v.slice(0, i).replace(/\n/g, " ") + v.slice(i));
              }}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                // IME変換確定の Enter で誤登録しない(Safari は確定時に isComposing=false・keyCode 229 を出すことがある)
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                submit();
              }}
              placeholder="タスク名(例: 資料を送る due:tomorrow)"
              enterKeyHint="done"
              minHeight={40}
              disabled={saving}
            />
            {parsedChips(value).length > 0 && (
              <div className="mqa-parsed" aria-label="読み取った内容">
                {parsedChips(value).map((c) => (
                  <span key={c} className="chip">
                    {c}
                  </span>
                ))}
              </div>
            )}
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

            {dest === "waiting_ext" && (
              <label className="mqa-who">
                <span>誰(何)を待つ?</span>
                <input value={who} onChange={(e) => setWho(e.target.value)} placeholder="例: 税理士から決算資料" />
              </label>
            )}
            {error && (
              <p className="mqa-error" role="alert">
                {error}
              </p>
            )}
            <div className="mqa-foot">
              {/* 案内は1つだけ。@ai の時は受け入れ条件を勧め、それ以外は記法だけを示す */}
              <span className="mqa-help">
                {/(^|\s)@ai(\s|$)/.test(value) && !/\sac[::]/.test(value)
                  ? "ac: で受け入れ条件を書くと検収しやすい(任意)"
                  : "ac: 以降は受け入れ条件(最後に書く)"}
              </span>
              <button
                type="submit"
                className="btn primary"
                disabled={saving || !value.trim() || (dest === "waiting_ext" && !who.trim())}
              >
                {saving ? "追加中…" : "追加"}
              </button>
            </div>
          </form>
        </div>
      )}

    </>
  );
}
