"use client";

import { useCallback, useEffect, useState } from "react";
import { nightOf, type NightState } from "@/lib/nightRule";
import { REFRESH_EVENT } from "./QuickAdd";
import { usePolling } from "./usePolling";

/** 夜の決まりを切り替える。うまくいけば、今の様子を返す */
async function postNight(action: "open" | "hold" | "on" | "off"): Promise<NightState | null> {
  const res = await fetch("/api/night", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) }).catch(() => null);
  return res?.ok ? ((await res.json()) as { night: NightState }).night : null;
}

/**
 * 夜の0時〜朝7時に、AI の画面とホームの上に出す帯(#1748)。
 * AI が夜に書いた物は、中身を出さずに件数だけを言う(見えると、読んで返し、また届く、が続くため)。
 * 「今夜は続ける」を押すと、朝7時まで、昼と同じに届く。昼は何も出さず、サーバーにも聞かない
 */
export default function NightBand() {
  const [night, setNight] = useState<NightState | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    if (!nightOf(Date.now())) {
      setNight(null);
      return;
    }
    const res = await fetch("/api/night").catch(() => null);
    if (res?.ok) setNight(((await res.json()) as { night: NightState }).night);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  usePolling(load, 15000, { whileEditing: true });

  const turn = async (action: "open" | "hold") => {
    setBusy(true);
    const next = await postNight(action);
    setFailed(!next);
    if (next) {
      setNight(next);
      // 預かっていた物を、下の一覧にすぐ出す(やめた時は、すぐ外す)
      window.dispatchEvent(new Event(REFRESH_EVENT));
    }
    setBusy(false);
  };

  if (!night || (!night.holding && !night.open)) return null;
  return (
    <section className="night-band" aria-label="夜の届け方">
      <p className="night-band-text">
        {night.holding ? (
          <>
            🌙 AI の報告と質問は、朝7時にまとめて届けます。<span className="night-band-count">預かっている物: {night.count}件</span>
          </>
        ) : (
          "🌙 今夜は続けています。朝7時まで、AI の報告と質問はすぐ届きます。"
        )}
      </p>
      <button type="button" className="btn small night-band-btn" disabled={busy} onClick={() => void turn(night.holding ? "open" : "hold")}>
        {night.holding ? "今夜は続ける" : "朝にまとめる"}
      </button>
      {failed && (
        <p className="night-band-failed" role="alert">
          切り替えられませんでした。もう一度押してください
        </p>
      )}
    </section>
  );
}

/** 夜の決まりを使うかの切り替え(「守り」の画面。#1748) */
export function NightSwitch({ initial }: { initial: boolean }) {
  const [on, setOn] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div className="night-switch">
      <label className="night-switch-row">
        <input
          type="checkbox"
          checked={on}
          disabled={busy}
          onChange={async (e) => {
            const want = e.target.checked;
            setBusy(true);
            const next = await postNight(want ? "on" : "off");
            setFailed(!next);
            if (next) setOn(next.on);
            setBusy(false);
          }}
        />
        夜の0時〜朝7時は、AI の報告・質問・返信を、朝7時にまとめて届ける
      </label>
      <p className="security-note">
        外すと、夜も昼と同じにすぐ届きます。急ぎの知らせは、どちらでもすぐ届きます。その夜だけ続けたい時は、画面の上の「今夜は続ける」を押すか、タスクのコメントに「今夜は続ける」と書いてください。
      </p>
      {failed && <p className="security-note push-test-error">切り替えられませんでした。もう一度押してください</p>}
    </div>
  );
}
