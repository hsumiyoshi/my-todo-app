"use client";

import React, { useEffect, useRef, type Ref } from "react";
import { AttachButtons, AttachList } from "./AttachBox";
import { sendingLabel, type Attach } from "./useAttach";

/**
 * 1行の書く欄に、写真とファイルを添える形(#1811)。タスクの窓の「続けて依頼する」・質問の答え・質問箱が使う。
 * 欄ごとに書くと、1つに付けた時にほかを落とす(#1794 で、同じ名前の欄を落とした)
 */
export default function AttachForm({
  attach,
  what,
  after,
  value,
  onChange,
  onSubmit,
  ready = false,
  busy,
  placeholder,
  follow = false,
  id,
  inputRef,
  autoFocus,
  onFocus,
  onBlur,
}: {
  attach: Attach;
  /** 何に添えるか(「質問の答え」など。読み上げに使う) */
  what: string;
  /** 前の画面が送っている物が終わるとどうなるか */
  after: string;
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  /** 文も添えた物も無くても送れる(選択肢を選んでいる時) */
  ready?: boolean;
  busy: boolean;
  placeholder: string;
  /** 押して開いた欄。開いた時に「送る」の行まで見せる。書きかけが残っていて出した欄は、画面を動かさない */
  follow?: boolean;
  id?: string;
  inputRef?: Ref<HTMLInputElement>;
  autoFocus?: boolean;
  onFocus?: () => void;
  onBlur?: () => void;
}) {
  // 添えた物や断りで欄が伸びると、低い画面では「送る」が下に隠れる。伸びたら、見える所まで送る
  const foot = useRef<HTMLDivElement>(null);
  const said = [attach.picks.error, attach.files.error, attach.error].join("");
  const added = attach.picks.items.length + attach.files.items.length;
  useEffect(() => {
    if (follow || added || said) foot.current?.scrollIntoView({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [added, said]);
  // キーボードが出ると、欄の入った箱が低くなる。書いている間は、低くなった後も「送る」を見せる
  useEffect(() => {
    const box = foot.current?.closest(".reply-dock-body, .bell-panel");
    if (!box) return;
    const ro = new ResizeObserver(() => {
      if (foot.current?.parentElement?.contains(document.activeElement)) foot.current.scrollIntoView({ block: "nearest" });
    });
    ro.observe(box);
    return () => ro.disconnect();
  }, []);
  const can = !busy && !attach.locked && !attach.blocked && (ready || attach.any || !!value.trim());
  return (
    <form
      className={`question-free attachable${attach.dropping ? " dropping" : ""}`}
      {...attach.drop}
      onSubmit={(e) => {
        e.preventDefault();
        if (can) onSubmit();
      }}
    >
      <input
        id={id}
        ref={inputRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        readOnly={attach.locked}
        onPaste={attach.paste}
        placeholder={placeholder}
        enterKeyHint="send"
        autoFocus={autoFocus}
        onFocus={onFocus}
        onBlur={onBlur}
        onKeyDown={(e) => {
          // IME の変換を決める Enter で送らない(Safari は、決めた時に isComposing=false・keyCode 229 を出す事がある)
          if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault();
        }}
      />
      <AttachList attach={attach} after={after} />
      <div className="question-free-foot" ref={foot}>
        <AttachButtons attach={attach} what={what} disabled={busy} />
        {/* スマホのキーボードは Enter が「改行」に見えて、送れると気づきにくい。送る操作を目に見える所に置く */}
        <button className="btn primary" type="submit" disabled={!can}>
          {attach.locked ? sendingLabel(attach.sending) : "送る"}
        </button>
      </div>
    </form>
  );
}

/**
 * 選択肢を1回押した時の、次に何が起きるかの1行。添えた物があれば、一緒に送る事も出す(#1811)。
 * 選択肢だけを送って添えた物を黙って落とさない
 */
export function OptionConfirm({ write, attach }: { write: boolean; attach: Attach }) {
  const too = attach.any ? `(${attach.words()}も一緒に送る)` : "";
  return <span className={`option-confirm ${write ? "writein" : too ? "too" : ""}`}>{write ? `下の欄に書いて送る。書かずに送る時は、もう一度押す${too}` : `もう一度押して確定${too}`}</span>;
}
