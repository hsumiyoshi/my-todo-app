"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { askLine, dayChoices, dayOf, dayWord, FAVOR_FRESH_HOURS, MARK_WAIT_MIN, MARKS, type Favor, type FavorBox, type FavorIntake, type TalkSetting } from "@/lib/favor/model";
import AttentionBell from "./AttentionBell";
import { copyText } from "./CopyButton";
import { pastePhotos, PhotoButton, PhotoThumbs, postPhotos, usePhotoPicks } from "./PhotoPicks";
import { REFRESH_EVENT } from "./QuickAdd";
import { SendRefused } from "./sendTry";
import { openTask, showToast } from "./taskActions";
import { useDraft } from "./useDraft";
import { usePolling } from "./usePolling";

/** 整えている間、取り直す間隔(ミリ秒) */
const FAST_MS = 2000;

const timeOf = (iso: string) => {
  const d = new Date(iso);
  const time = d.toLocaleTimeString("ja-JP", { hour: "numeric", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : `${d.getMonth() + 1}/${d.getDate()} ${time}`;
};
const dayText = (ymd: string) => new Date(`${ymd}T00:00:00`).toLocaleDateString("ja-JP", { month: "long", day: "numeric", weekday: "short" });

type Act = (url: string, body: unknown) => Promise<(FavorBox & { task?: { id: string; seq: number | null; title: string }; same?: boolean }) | null>;

async function copy(text: string, what: string) {
  if (await copyText(text)) showToast({ text: `${what}をコピーしました` });
  else showToast({ text: "コピーできませんでした。欄を長押しして選んでください", tone: "error" });
}

/** 渡す欄と、「頼まれた」のボタン */
function Give({ act, onBox }: { act: Act; onBox: (b: FavorBox) => void }) {
  const [text, setText] = useDraft("todo:favor-draft");
  const picks = usePhotoPicks("", true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [same, setSame] = useState(false);
  const send = async () => {
    setBusy(true);
    setError("");
    setSame(false);
    const form = new FormData();
    form.set("text", text);
    picks.appendTo(form);
    try {
      const box = (await postPhotos("/api/favors", form)) as unknown as FavorBox & { same?: boolean };
      onBox(box);
      // もう受け取っている物は、書いた文を残す(別の人からの同じ文なら、書き足して渡せるように)
      setSame(!!box.same);
      if (!box.same) {
        setText("");
        picks.clear();
      }
    } catch (e) {
      setError(e instanceof SendRefused ? e.message : "渡せませんでした。電波を確かめて、もう一度押してください");
    }
    setBusy(false);
  };
  const mark = async (m: string) => {
    setBusy(true);
    if (await act("/api/favors", { mark: m })) showToast({ text: `「${m}」と残しました。${MARK_WAIT_MIN}分ほど後に、中身を聞きます` });
    setBusy(false);
  };
  return (
    <section className="favor-give" aria-label="頼み事を渡す">
      <label className="favor-label" htmlFor="favor-text">
        頼まれた文を貼るか、聞いた事を一言で書く
      </label>
      <textarea id="favor-text" rows={3} value={text} disabled={busy} onChange={(e) => (setSame(false), setText(e.target.value))} onPaste={(e) => pastePhotos(e, picks)} placeholder="1通ずつでも、続けて何通でも渡せます" />
      <PhotoThumbs picks={picks} locked={busy} />
      {error && (
        <p className="favor-error" role="alert">
          {error}
        </p>
      )}
      {same && (
        <p className="favor-note" role="status">
          同じ物を、さっき受け取っています。別の頼みなら、だれの事かを書き足して渡してください
        </p>
      )}
      <div className="favor-row">
        <PhotoButton picks={picks} onFiles={(f) => void picks.add(f)} word="写真" label="写真を渡す" disabled={busy} />
        <button type="button" className="btn primary favor-send" disabled={busy || picks.busy || picks.over || (!text.trim() && !picks.count)} onClick={() => void send()}>
          {busy ? "渡しています…" : "渡す"}
        </button>
      </div>
      <p className="favor-label">今は書けない時は、種類だけ残す</p>
      <div className="favor-marks" role="group" aria-label="頼まれた、とだけ残す">
        {MARKS.map((m) => (
          <button key={m} type="button" className="chip-btn" disabled={busy} onClick={() => void mark(m)}>
            {m}
          </button>
        ))}
      </div>
    </section>
  );
}

/** 一言足す欄。足した後は、秘書が札を読み直す */
function AddWord({ id, act, onDone, first }: { id: number; act: Act; onDone: () => void; first: boolean }) {
  const [text, setText] = useDraft(`todo:favor-add-${id}`);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="favor-add"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!text.trim() || busy) return;
        setBusy(true);
        const ok = await act("/api/favors", { text, target: id });
        setBusy(false);
        if (!ok) return;
        setText("");
        onDone();
      }}
    >
      <textarea rows={2} value={text} disabled={busy} autoFocus aria-label="足す一言" placeholder={first ? "例: 電球を土曜までに2つ" : "例: 日曜でもよいそうです"} onChange={(e) => setText(e.target.value)} />
      <div className="favor-row">
        <button type="submit" className="btn primary" disabled={busy || !text.trim()}>
          {busy ? "足しています…" : "足す"}
        </button>
        <button type="button" className="link-btn" onClick={onDone}>
          閉じる
        </button>
      </div>
    </form>
  );
}

/** 渡した物そのもの。分ける・まとめる・整え直すも、ここに置く(ふだんは使わないので、たたんでおく) */
function Origin({ f, others, act }: { f: Favor; others: Favor[]; act: Act }) {
  const url = `/api/favors/${f.id}`;
  if (!f.items.length) return null;
  return (
    <details className="favor-origin">
      <summary>元の文({f.items.length}つ)・直す</summary>
      <ul>
        {f.items.map((i) => (
          <li key={i.id}>
            <span className="favor-time">{timeOf(i.at)}</span>
            {i.photo ? (
              <a href={`/api/favors/photo/${i.id}`} target="_blank" rel="noreferrer">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/favors/photo/${i.id}`} alt={i.screen ? "渡した画面の写し" : "渡した写真"} loading="lazy" />
              </a>
            ) : (
              <p>
                {i.text}
                {i.screen && <small className="favor-from">画面の写しから書き写した文(写しは消しました)</small>}
                {i.talk && <small className="favor-from">会話から書き写した文</small>}
              </p>
            )}
            {f.items.length > 1 && (
              <button type="button" className="link-btn" onClick={() => void act(url, { action: "split", item: i.id })}>
                別の頼み事に分ける
              </button>
            )}
          </li>
        ))}
      </ul>
      {others.length > 0 && (
        <label className="favor-merge">
          ほかの頼み事とまとめる
          <select value="" onChange={(e) => e.target.value && void act(url, { action: "merge", into: Number(e.target.value) })}>
            <option value="">選ぶ</option>
            {others.map((o) => (
              <option key={o.id} value={o.id}>
                {o.what}
              </option>
            ))}
          </select>
        </label>
      )}
      <button type="button" className="link-btn" onClick={() => void act(url, { action: "redo" })}>
        秘書に整え直してもらう
      </button>
    </details>
  );
}

/** 札の並びと見せ方。上から、あなたが動く物 → 返事を待つ物 → 済んだ物 */
type Look = "ask" | "ready" | "wait" | "made" | "off";
const ORDER: Look[] = ["ask", "ready", "wait", "made", "off"];
const lookOf = (f: Favor): Look => (f.state === "tasked" ? "made" : f.held ? "off" : f.plain || !f.lack.length ? "ready" : f.asked ? "wait" : "ask");

const TAG: Record<Look, (f: Favor) => string> = {
  ask: (f) => `聞く事が${f.lack.length}つ`,
  ready: (f) => (f.like ? "同じ用事のタスクがあります" : f.isAsk === "unsure" && !f.plain ? "頼み事か、確かめてください" : ""),
  wait: () => "返事待ち",
  made: () => "タスクにしました",
  off: () => "戻しました",
};

/** 日を選び直す。今日・明日・次の土日のほかは、日付の欄で選ぶ */
function Days({ f, busy, onPick }: { f: Favor; busy: boolean; onPick: (day: string | null) => void }) {
  const today = dayOf(new Date());
  return (
    <div className="favor-days" role="group" aria-label="やる日を選ぶ">
      {dayChoices(today).map((d) => (
        <button key={d} type="button" className={`chip-btn${f.day === d ? " on" : ""}`} aria-pressed={f.day === d} disabled={busy} onClick={() => onPick(d)}>
          {dayWord(d, today)}
        </button>
      ))}
      <button type="button" className={`chip-btn${f.day ? "" : " on"}`} aria-pressed={!f.day} disabled={busy} onClick={() => onPick(null)}>
        日を決めない
      </button>
      <label>
        ほかの日
        <input type="date" min={today} disabled={busy} onChange={(e) => e.target.value >= today && onPick(e.target.value)} />
      </label>
    </div>
  );
}

/** 1枚の札。大きなボタンは1つだけにし、ほかの操作は小さく並べる */
function Card({ f, others, act, focus }: { f: Favor; others: Favor[]; act: Act; focus: boolean }) {
  const empty = f.items.length === 0;
  const look = lookOf(f);
  const [adding, setAdding] = useState(focus && empty && !f.plain && look === "ready");
  const [days, setDays] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (focus) ref.current?.scrollIntoView({ block: "center" });
  }, [focus]);
  const url = `/api/favors/${f.id}`;
  const send = async (body: { action: string; day?: string | null }) => {
    setBusy(true);
    const r = await act(url, body);
    setBusy(false);
    if (r) window.dispatchEvent(new Event(REFRESH_EVENT));
    return r;
  };
  const run = async (action: "task" | "like" | "drop") => {
    if (action === "drop" && !window.confirm(`「${f.what}」を消しますか。元の文も消えます`)) return;
    if (action !== "drop" && f.secret && !window.confirm("元の文に、パスワードか番号らしき物があります。タスクに写すと、ほかの AI も読めます。このまま写しますか")) return;
    const task = (await send({ action }))?.task;
    if (task) showToast({ text: action === "task" ? `#${task.seq} 「${task.title}」を作りました` : `#${task.seq} に足しました`, action: { label: "開く", run: () => openTask(task.id) } });
  };
  const askCopy = async () => {
    await copy(askLine(f), "聞く文");
    if (!f.asked) await send({ action: "asked" });
  };
  const link = (label: string, onClick: () => void) => (
    <button key={label} type="button" className="link-btn" disabled={busy} onClick={onClick}>
      {label}
    </button>
  );
  const drop = link("いらない", () => void run("drop"));
  const big = (label: string, onClick: () => void) => (
    <button type="button" className="btn primary favor-big" disabled={busy} onClick={onClick}>
      {label}
    </button>
  );
  const parts: Record<Look, () => React.ReactNode> = {
    ask: () => (
      <>
        <p className="favor-note">聞く事: {f.lack.join("、")}</p>
        <p className="favor-quote">{askLine(f)}</p>
        {big("聞く文をコピー", () => void askCopy())}
        <div className="favor-links">
          {link("分かっている(一言足す)", () => setAdding(true))}
          {link("分からないままタスクにする", () => void run("task"))}
          {drop}
        </div>
      </>
    ),
    wait: () => (
      <>
        <p className="favor-note">聞いた事: {f.lack.join("、")}</p>
        <p className="favor-note">返事が来たら、その画面でもう一度、横のボタンを押します。秘書が続きとして足します</p>
        <div className="favor-links">
          {link("口で聞いた(一言足す)", () => setAdding(true))}
          {link("聞く文をもう一度コピー", () => void askCopy())}
          {link("分からないままタスクにする", () => void run("task"))}
          {drop}
        </div>
      </>
    ),
    ready: () => (
      <>
        {!empty && <Facts f={f} />}
        {f.like && (
          <p className="favor-note">
            <button type="button" className="link-btn" onClick={() => openTask(f.like!.id)}>
              #{f.like.seq} {f.like.title}
            </button>
          </p>
        )}
        {empty ? !f.plain && big("一言足す", () => setAdding(true)) : f.like ? big(`#${f.like.seq} に足す`, () => void run("like")) : big("タスクにする", () => void run("task"))}
        <div className="favor-links">
          {f.like && link("新しいタスクにする", () => void run("task"))}
          {!empty && link("一言足す", () => setAdding(true))}
          {drop}
        </div>
      </>
    ),
    made: () => (
      <>
        <Facts f={f} />
        {f.task && !f.task.done ? (
          <div className="favor-links">
            {link("日を変える", () => setDays(!days))}
            {link("戻す(タスクにしない)", () => void send({ action: "undo" }).then((r) => r && showToast({ text: "タスクを消して、頼み事に戻しました" })))}
            {link(`#${f.task.seq} を開く`, () => openTask(f.task!.id))}
          </div>
        ) : (
          <p className="favor-note">{f.task ? "このタスクは、もう終わっています" : "このタスクは、もう消えています"}</p>
        )}
        {days && f.task && !f.task.done && <Days f={f} busy={busy} onPick={(day) => void send({ action: "day", day })} />}
      </>
    ),
    off: () => (
      <div className="favor-links">
        {link("やっぱりタスクにする", () => void run("task"))}
        {drop}
      </div>
    ),
  };
  const tag = TAG[look](f);
  return (
    <li ref={ref} className={`favor-card${focus ? " focus" : ""}`} data-look={look}>
      <div className="favor-head">
        {tag && <span className={`favor-tag ${look}`}>{tag}</span>}
        {f.mark && !empty && <span className="favor-tag quiet">{f.mark}</span>}
        <span className="favor-time">{timeOf(f.updatedAt)}</span>
      </div>
      <h2 className="favor-what">{f.what}</h2>
      {empty && !f.plain && look === "ready" && <p className="favor-note">中身はまだありません。一言足すと、秘書が整えます</p>}
      {f.plain && (
        <p className={`favor-note${look === "made" ? " warn" : ""}`}>
          {f.plain}
          {!f.secret && !empty && look !== "made" && (
            <>
              {" "}
              <button type="button" className="link-btn" disabled={busy} onClick={() => void act(url, { action: "redo" })}>
                もう一度読んでもらう
              </button>
            </>
          )}
        </p>
      )}
      {adding ? <AddWord id={f.id} act={act} first={empty} onDone={() => setAdding(false)} /> : parts[look]()}
      {look !== "made" && <Origin f={f} others={others} act={act} />}
    </li>
  );
}

/** いつ・手順・元の文。書く事が無い行は出さない */
function Facts({ f }: { f: Favor }) {
  const until = [f.when, f.due && !f.when ? dayText(f.due) : ""].filter(Boolean).join("");
  const texts = f.items.map((i) => i.text).filter(Boolean);
  const made = f.state === "tasked";
  return (
    <>
      <dl className="favor-facts">
        {(made || f.day) && (
          <div>
            <dt>いつ</dt>
            <dd>{f.day ? `${dayText(f.day)}${f.part ? ` ${f.part}` : ""}` : "日は決めていません(Inbox に入れました)"}</dd>
          </div>
        )}
        {until && (
          <div>
            <dt>いつまで</dt>
            <dd>
              {until}
              {f.when && f.due && <span className="favor-due">{dayText(f.due)}</span>}
            </dd>
          </div>
        )}
        {f.steps.length > 0 && (
          <div>
            <dt>手順</dt>
            <dd>
              <ol>
                {f.steps.map((l, i) => (
                  <li key={i}>{l}</li>
                ))}
              </ol>
            </dd>
          </div>
        )}
        {made && texts.length > 0 && (
          <div>
            <dt>元の文</dt>
            <dd className="favor-words">{texts.join("\n")}</dd>
          </div>
        )}
      </dl>
      {f.day && f.why && <p className="favor-note">{f.why}</p>}
      {made && f.items.some((i) => i.talk) && <p className="favor-note">会話から写したのは、この文だけです</p>}
    </>
  );
}

interface Settings {
  key: string;
  intake: FavorIntake;
  talk: TalkSetting;
}

/** 会話の中の頼み事を拾う設定。家族の声を使うので、初めは切ってある */
function Talk({ talk, onSet }: { talk: TalkSetting; onSet: (on: boolean) => void }) {
  const turn = () => {
    if (!talk.on && !window.confirm("家族の声の文字も Claude へ送るので、先に家族の了解をもらってください。了解はもらいましたか")) return;
    onSet(!talk.on);
  };
  return (
    <section className="favor-talk" aria-label="会話の中の頼み事を拾う">
      <h3>会話の中の頼み事を拾う(今は{talk.on ? "入れています" : "切っています"})</h3>
      <p className="favor-note">目の前で頼まれた時に、話を続けたまま、合図だけで渡せます。秘書は、合図の前の5分と後の30秒の会話(Omi の文字)を読み、頼まれた文だけを書き写します。合図の無い会話は読みません。</p>
      <ul>
        <li>iPhone で合図する: ホーム画面かロック画面のまま、横のアクションボタンを長く押す(「画面を秘書に渡す」のまま使えます)</li>
        <li>Omi で合図する: 本体のボタンを2回押して、会話を終える</li>
      </ul>
      <p className="favor-note">
        {talk.last
          ? `最後に Omi の会話が届いた時(${timeOf(talk.last.at)}): 話し終わりから${talk.last.gapSec}秒でした。${talk.last.cue ? "ボタンで終えたと見ました" : "静かになって終わったと見ました"}`
          : "Omi の会話が届くと、ボタンで終えたと見分けられたかが、ここに出ます。切っている間も確かめられます"}
      </p>
      <button type="button" className="btn small" onClick={turn}>
        {talk.on ? "切る" : "入れる"}
      </button>
    </section>
  );
}

/** iPhone のショートカットに書く、送り先と鍵。作り方の全文は docs/FAVORS.md */
function Phone() {
  const [data, setData] = useState<Settings | null>(null);
  const load = useCallback((method = "GET", body?: { talk: boolean }) => {
    void fetch("/api/favors/settings", { method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => (d ? setData(d as Settings) : showToast({ text: "設定を読めませんでした。電波を確かめて、もう一度押してください", tone: "error" })))
      .catch(() => showToast({ text: "設定を読めませんでした。電波を確かめて、もう一度押してください", tone: "error" }));
  }, []);
  // サーバーが描く時は、自分の住所が分からない。設定を読んだ後に入れる(初めから入れると、コピーのボタンが押せないまま残る)
  const url = data ? `${window.location.origin}/api/favors/in` : "";
  const fields: [string, string][] = [
    ["画面の写しの送り先", url && `${url}?as=screen`],
    ["文・写真の送り先", url],
    ["見出しの名前", "X-Favor-Key"],
    ["鍵", data?.key ?? ""],
  ];
  return (
    <details className="favor-phone" onToggle={(e) => e.currentTarget.open && !data && load()}>
      <summary>iPhone から渡す設定</summary>
      <p className="favor-note">ショートカット(iPhone に初めから入っているアプリ)に、次の物を写します。この鍵では、渡す事だけができます。</p>
      {fields.map(([name, value]) => (
        <div key={name} className="favor-field">
          <label>
            {name}
            <input readOnly value={value} onFocus={(e) => e.currentTarget.select()} />
          </label>
          <button type="button" className="btn small" disabled={!value} onClick={() => void copy(value, name)}>
            コピー
          </button>
        </div>
      ))}
      <h3>「画面を秘書に渡す」の作り方(いちばん速い)</h3>
      <p className="favor-note">チャットを開いたまま、iPhone の横のアクションボタンを長く押すと、画面を撮って秘書に送ります。秘書は頼み事の文だけを書き写し、写しは消します。写っている前後の会話も、読むために Claude へ送ります。</p>
      <ol>
        <li>新しいショートカットを作り、名前を「画面を秘書に渡す」にする</li>
        <li>「スクリーンショットを撮る」を足す</li>
        <li>「イメージを変換」を足し、JPEG を選ぶ</li>
        <li>「URLの内容を取得」を足し、「画面の写しの送り先」を貼る。方法は POST にする</li>
        <li>ヘッダに、見出しの名前と鍵を貼る。本文を要求は「ファイル」にする</li>
        <li>「ファイル」の欄を押し、「変数を選択」を押す。「イメージを変換」の下に出る青い文字を選ぶ</li>
        <li>「通知を表示」を足し、「URLの内容」を選ぶ</li>
        <li>iPhone の「設定」→「アクションボタン」を開き、「ショートカット」が出るまで横にめくる。下の「ショートカットを選択」から「画面を秘書に渡す」を選ぶ</li>
        <li>頼み事の写った画面で、アクションボタンを長く押す。初めの1回は、送ってよいかを聞かれたら「常に許可」を選ぶ。「渡しました」と出れば成功</li>
      </ol>
      <p className="favor-note">アクションボタンは、音量ボタンの上にあります(iPhone 15 Pro から後の機種)。無い機種は、「設定」→「アクセシビリティ」→「タッチ」→「背面タップ」→「ダブルタップ」で選ぶと、背中を2回たたいて渡せます。</p>
      <h3>「頼まれ事を話す」の作り方(離れてから、一言話して渡す)</h3>
      <p className="favor-note">目の前で頼まれた後、その場を離れてから、iPhone の背中を3回たたいて一言話します。例「明日、荷物を出す。玄関の箱」。録音の道具は使わないので、家族の声は送りません。</p>
      <ol>
        <li>新しいショートカットを作り、名前を「頼まれ事を話す」にする</li>
        <li>「テキストを音声入力」を足す。言語は日本語、聞き取りの停止は「一時停止後」にする</li>
        <li>「URLの内容を取得」を足し、「文・写真の送り先」を貼る。方法は POST にする</li>
        <li>ヘッダに、見出しの名前と鍵を貼る。本文を要求は「ファイル」にし、「音声入力されたテキスト」を選ぶ</li>
        <li>「通知を表示」を足し、「URLの内容」を選ぶ</li>
        <li>iPhone の「設定」→「アクセシビリティ」→「タッチ」→「背面タップ」→「トリプルタップ」で、「頼まれ事を話す」を選ぶ</li>
      </ol>
      <h3>「秘書に渡す」の作り方(選んだ文だけを渡す)</h3>
      <ol>
        <li>新しいショートカットを作り、名前を「秘書に渡す」にする</li>
        <li>詳細(ⓘ)で「共有シートに表示」を入れる。受け取る種類は「テキスト」だけにする</li>
        <li>入力がない場合は「クリップボードを取得」にする</li>
        <li>「URLの内容を取得」を足し、「文・写真の送り先」を貼る。方法は POST にする</li>
        <li>ヘッダに、見出しの名前と鍵を貼る。本文を要求は「ファイル」にし、「ショートカットの入力」を選ぶ</li>
        <li>「通知を表示」を足し、「URLの内容」を選ぶ。「渡しました」と出れば成功</li>
      </ol>
      <h3>「写真を秘書に渡す」の作り方</h3>
      <ol>
        <li>「秘書に渡す」を複製し、名前を「写真を秘書に渡す」にする</li>
        <li>受け取る種類を「イメージ」だけにする</li>
        <li>いちばん上に「イメージのサイズを変更」を足し、幅を 1600 にする</li>
        <li>その下に「イメージを変換」を足し、JPEG を選ぶ</li>
        <li>「URLの内容を取得」の「ファイル」の欄を押し、「変数を選択」から、「イメージを変換」の下に出る青い文字に選び直す</li>
      </ol>
      <h3>「頼まれた」の作り方</h3>
      <ol>
        <li>新しいショートカットに「リスト」を足し、{MARKS.join("・")} を1行ずつ書く</li>
        <li>「リストから選択」を足す</li>
        <li>「URLの内容を取得」を足す。URL・POST・ヘッダは「秘書に渡す」と同じにする</li>
        <li>本文を要求は「JSON」にし、テキストの欄を1つ足す。キーは mark、値は「選択した項目」にする</li>
        <li>「通知を表示」を足し、「URLの内容」を選ぶ</li>
      </ol>
      {data && <Talk talk={data.talk} onSet={(on) => load("POST", { talk: on })} />}
      {data && (
        <div className="favor-intake">
          <p>最後に受けた送り: {data.intake.lastOk ? timeOf(data.intake.lastOk) : "まだありません"}</p>
          <p>最後に断った送り: {data.intake.lastRefused ? `${timeOf(data.intake.lastRefused.at)} ${data.intake.lastRefused.reason}` : "ありません"}</p>
          <button type="button" className="link-btn" onClick={() => load()}>
            様子を読み直す
          </button>
          <button type="button" className="link-btn" onClick={() => window.confirm("鍵を作り直しますか。ショートカットの鍵も書き直す必要があります") && load("POST")}>
            鍵を作り直す
          </button>
        </div>
      )}
    </details>
  );
}

/** 頼み事(#1826)。渡した1通を秘書が札にまとめる。足りない事が無ければ、そのままタスクになる(後から戻せる) */
export default function FavorView() {
  const [box, setBox] = useState<FavorBox | null>(null);
  const [failed, setFailed] = useState(false);
  // 通知から開いた時は、その札を目の前に出す
  const focus = Number(useSearchParams().get("id")) || null;
  const load = useCallback(async () => {
    const r = await fetch("/api/favors").catch(() => null);
    setFailed(!r?.ok);
    if (r?.ok) setBox((await r.json()) as FavorBox);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  usePolling(() => void load(), 15000, { whileEditing: true });
  const waiting = box?.waiting ?? 0;
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => !document.hidden && void load(), FAST_MS);
    return () => clearInterval(t);
  }, [waiting, load]);

  const act: Act = async (url, body) => {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    const data = (await r?.json().catch(() => null)) as (FavorBox & { error?: string }) | null;
    if (!r?.ok || !data) {
      showToast({ text: data?.error ?? "送れませんでした。電波を確かめて、もう一度押してください", tone: "error" });
      void load();
      return null;
    }
    setBox(data);
    return data;
  };

  const favors = box?.favors ?? [];
  const open = favors.filter((f) => f.state === "open" && f.isAsk !== "no");
  const not = favors.filter((f) => f.state === "open" && f.isAsk === "no");
  // タスクにした物は、1日はそのまま出し、その後はたたむ(通知から開いた物は、いつでも出す)
  const freshFrom = new Date(Date.now() - FAVOR_FRESH_HOURS * 3_600_000).toISOString();
  const fresh = favors.filter((f) => f.made && (f.updatedAt >= freshFrom || f.id === focus));
  const tasked = favors.filter((f) => f.state === "tasked" && !fresh.includes(f) && f.task);
  const shown = [...open, ...fresh].sort((a, b) => ORDER.indexOf(lookOf(a)) - ORDER.indexOf(lookOf(b)));
  const card = (f: Favor) => <Card key={`${f.id}-${focus === f.id}`} f={f} others={open.filter((o) => o.id !== f.id && o.items.length > 0 && !o.held)} act={act} focus={focus === f.id} />;
  return (
    <>
      <div className="page-header">
        <h1 className="view-title">頼み事</h1>
        <div className="header-tools">
          <AttentionBell />
        </div>
      </div>
      <div className="favor-page">
        <Give act={act} onBox={setBox} />
        {waiting > 0 && (
          <p className="favor-waiting" role="status">
            秘書が読んでいます…(続けて渡しても大丈夫です)
          </p>
        )}
        {box?.spend.near && (
          <p className="favor-note" role="status">
            今月の費用は {box.spend.usd.toFixed(1)}ドルです。上限の {box.spend.cap}ドルに届くと、渡した物を整えずに、文のまま残します。
          </p>
        )}
        {failed && <p className="favor-error">読み込めませんでした。電波を確かめてください</p>}
        {!box && !failed && <div className="empty">読み込み中…</div>}
        {box && !shown.length && !waiting && <div className="empty">待っている頼み事はありません</div>}
        <ul className="favor-list">{shown.map(card)}</ul>
        {not.length > 0 && (
          <details className="favor-more" open={not.some((f) => f.id === focus) || undefined}>
            <summary>頼み事ではないと読んだ物({not.length}つ)</summary>
            <ul className="favor-list">{not.map(card)}</ul>
          </details>
        )}
        {tasked.length > 0 && (
          <details className="favor-more">
            <summary>タスクにした物({tasked.length}つ)</summary>
            <ul className="favor-done">
              {tasked.map((f) => (
                <li key={f.id}>
                  <button type="button" className="link-btn" onClick={() => openTask(f.task!.id)}>
                    #{f.task!.seq} {f.task!.title}
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
        <Phone />
      </div>
    </>
  );
}
