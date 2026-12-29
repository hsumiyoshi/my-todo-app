"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { MARK_WAIT_MIN, MARKS, type Favor, type FavorBox, type FavorIntake } from "@/lib/favor/model";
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
const dayOf = (ymd: string) => new Date(`${ymd}T00:00:00`).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric", weekday: "short" });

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

function Card({ f, others, act, focus }: { f: Favor; others: Favor[]; act: Act; focus: boolean }) {
  const empty = f.items.length === 0;
  const [adding, setAdding] = useState(focus && empty);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (focus) ref.current?.scrollIntoView({ block: "center" });
  }, [focus]);
  const url = `/api/favors/${f.id}`;
  const run = async (action: "task" | "like" | "drop") => {
    if (action === "drop" && !window.confirm(`「${f.what}」を消しますか。元の文も消えます`)) return;
    if (action !== "drop" && f.secret && !window.confirm("元の文に、パスワードか番号らしき物があります。タスクに写すと、ほかの AI も読めます。このまま写しますか")) return;
    setBusy(true);
    const r = await act(url, { action });
    setBusy(false);
    if (!r?.task) return;
    const task = r.task;
    showToast({ text: action === "task" ? `#${task.seq} 「${task.title}」を作りました` : `#${task.seq} に足しました`, action: { label: "開く", run: () => openTask(task.id) } });
    window.dispatchEvent(new Event(REFRESH_EVENT));
  };
  return (
    <li ref={ref} className={`favor-card${focus ? " focus" : ""}`}>
      <div className="favor-head">
        {f.isAsk === "unsure" && !f.plain && <span className="favor-tag">頼み事か、確かめてください</span>}
        {f.mark && !empty && <span className="favor-tag quiet">{f.mark}</span>}
        <span className="favor-time">{timeOf(f.updatedAt)}</span>
      </div>
      <h2 className="favor-what">{f.what}</h2>
      {empty && !f.plain && <p className="favor-note">中身はまだありません。一言足すと、秘書が整えます</p>}
      {f.plain && (
        <p className="favor-note">
          {f.plain}
          {!f.secret && !empty && (
            <>
              {" "}
              <button type="button" className="link-btn" disabled={busy} onClick={() => void act(url, { action: "redo" })}>
                もう一度読んでもらう
              </button>
            </>
          )}
        </p>
      )}
      <dl className="favor-facts">
        {(f.when || f.due) && (
          <div>
            <dt>いつまで</dt>
            <dd>
              {f.when || dayOf(f.due!)}
              {f.when && f.due && <span className="favor-due">{dayOf(f.due)}</span>}
            </dd>
          </div>
        )}
        {f.lack.length > 0 && (
          <div>
            <dt>確認する事</dt>
            <dd>
              <ul>
                {f.lack.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            </dd>
          </div>
        )}
        {f.say && (
          <div>
            <dt>返す一言</dt>
            <dd className="favor-say">
              <span>{f.say}</span>
              <button type="button" className="btn small" onClick={() => void copy(f.say, "返す一言")}>
                コピー
              </button>
            </dd>
          </div>
        )}
      </dl>
      {f.like && (
        <p className="favor-like">
          同じ用事のタスクがあります:{" "}
          <button type="button" className="link-btn" onClick={() => openTask(f.like!.id)}>
            #{f.like.seq} {f.like.title}
          </button>
        </p>
      )}
      {adding ? (
        <AddWord id={f.id} act={act} first={empty} onDone={() => setAdding(false)} />
      ) : (
        <div className="favor-row">
          {f.like && (
            <button type="button" className="btn primary" disabled={busy} onClick={() => void run("like")}>
              #{f.like.seq} に足す
            </button>
          )}
          {!empty && (
            <button type="button" className={`btn${f.like ? "" : " primary"}`} disabled={busy} onClick={() => void run("task")}>
              {f.like ? "新しいタスクにする" : "タスクにする"}
            </button>
          )}
          <button type="button" className={`btn${empty ? " primary" : ""}`} disabled={busy} onClick={() => setAdding(true)}>
            一言足す
          </button>
          <button type="button" className="link-btn favor-drop" disabled={busy} onClick={() => void run("drop")}>
            いらない
          </button>
        </div>
      )}
      <Origin f={f} others={others} act={act} />
    </li>
  );
}

/** iPhone のショートカットに書く、送り先と鍵。作り方の全文は docs/FAVORS.md */
function Phone() {
  const [data, setData] = useState<{ key: string; intake: FavorIntake } | null>(null);
  const load = useCallback((method = "GET") => {
    void fetch("/api/favors/settings", { method })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setData(d as { key: string; intake: FavorIntake }))
      .catch(() => {});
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
      <p className="favor-note">アクションボタンは、音量ボタンの上にあります(iPhone 15 Pro から後の機種)。無い機種は、「設定」→「アクセシビリティ」→「タッチ」→「背面タップ」→「トリプルタップ」で選ぶと、背中を3回たたいて渡せます。</p>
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

/** 頼み事(#1826)。渡した1通を秘書が札にまとめ、人間が押した時だけタスクになる */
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
  const tasked = favors.filter((f) => f.state === "tasked" && f.task);
  const card = (f: Favor) => <Card key={`${f.id}-${focus === f.id}`} f={f} others={open.filter((o) => o.id !== f.id && o.items.length > 0)} act={act} focus={focus === f.id} />;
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
        {box && !open.length && !waiting && <div className="empty">待っている頼み事はありません</div>}
        <ul className="favor-list">{open.map(card)}</ul>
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
