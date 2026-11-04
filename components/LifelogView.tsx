"use client";

import { useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import AttentionBell from "./AttentionBell";
import LifelogWeek from "./LifelogWeek";
import { showToast } from "./taskActions";
import {
  HEALTH_FIELD_LABELS,
  KIND_LABELS,
  MOOD_FACES,
  MOOD_LABELS,
  MOOD_SCORES,
  type AppData,
  type HealthData,
  type IntakeStatus,
  type LifelogEvent,
  type LifelogKind,
  type LocationData,
  type PaymentData,
  type WebData,
} from "@/lib/lifelog/model";
import { findGaps, findJumps, findStays, fitTrack, mainMotion, routeUrl, splitLine, toOriginal, type Stay, type TrackGap } from "@/lib/lifelog/trackMap";

/**
 * 記録庫(#406)。iPhone のショートカットと Edge の拡張が送った行動の記録を、1日ごとに新しい順で見返す。
 * 上の欄に、送り手に書く受け口の URL と鍵を出す。日付は日本時間で区切る
 */

const TZ = "Asia/Tokyo";
const todayJst = () => new Date().toLocaleDateString("sv-SE", { timeZone: TZ });
const shiftDay = (d: string, n: number) => new Date(new Date(`${d}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit", timeZone: TZ });
/** 秒まで出す時刻(計測した時刻)。同じ分の点の前後を見分ける(#423) */
const secondsOf = (iso: string) => new Date(iso).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: TZ });
const dayLabel = (d: string) => new Date(`${d}T00:00:00+09:00`).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric", weekday: "short", timeZone: TZ });
const yen = (n: number) => `¥${n.toLocaleString("ja-JP")}`;
const distanceText = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)}km` : `${m}m`);
/** いた長さ(#429)。「4時間9分」「20分」 */
const stayText = (min: number) => (min >= 60 ? `${Math.floor(min / 60)}時間${min % 60 ? `${min % 60}分` : ""}` : `${min}分`);
const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** 見返す時に絞れる種類(健康は1日1件なので上にまとめて出す) */
const FILTERS: LifelogKind[] = ["location", "payment", "app", "web"];

/**
 * その日の健康の1行。値が1つも読めなかった時は、黙って空にせず「値が読めなかった」と出す(#445)。
 * 読めなかった値は、送られた文字を添える(送り手の形を、人間が見て直せるように)
 */
function HealthLine({ health }: { health: HealthData }) {
  const parts = [
    health.steps !== undefined ? `${health.steps.toLocaleString("ja-JP")}歩` : "",
    health.distanceKm !== undefined ? `${health.distanceKm}km` : "",
    health.floors !== undefined ? `${health.floors}階` : "",
  ].filter(Boolean);
  const unread = health.unread ?? [];
  return (
    <>
      <p className={`lifelog-health${parts.length ? "" : " lifelog-health-unread"}`}>{parts.length ? parts.join("・") : "健康: 値が読めなかった"}</p>
      {unread.length > 0 && (
        <p className="lifelog-health-unread">
          読めなかった値: {unread.map((u) => `${HEALTH_FIELD_LABELS[u.field]}「${u.raw}」`).join("・")}
        </p>
      )}
    </>
  );
}

/** 受け口の時刻は日本時間の「10/31 14:41」で出す */
const intakeTime = (iso: string) =>
  new Date(iso).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** 受け口の様子。送りが届いているか、断られているか(理由つき)を、記録を開かずに見分ける */
function Intake({ intake, onReload }: { intake: IntakeStatus | null; onReload: () => void }) {
  const ok = intake?.lastOk ?? null;
  const ng = intake?.lastRefused ?? null;
  return (
    <div className="lifelog-intake">
      <p>
        最後に受けた送り:{" "}
        {ok
          ? `${intakeTime(ok.at)} 新しく${ok.added}件(送り直し${ok.duplicates}件・捨てた${ok.skipped}件${ok.skipReason ? `: ${ok.skipReason}` : ""})`
          : "まだ受けていない"}
      </p>
      <p>最後に断った送り: {ng ? `${intakeTime(ng.at)} ${ng.reason}(${ng.status})` : "無い"}</p>
      <button type="button" className="link-btn" onClick={onReload}>
        様子を読み直す
      </button>
    </div>
  );
}

function Settings() {
  const [key, setKey] = useState<string | null>(null);
  const [intake, setIntake] = useState<IntakeStatus | null>(null);
  const load = useCallback(() => {
    void fetch("/api/lifelog/settings")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { key?: string; intake?: IntakeStatus } | null) => {
        setKey(d?.key ?? null);
        setIntake(d?.intake ?? null);
      })
      .catch(() => {});
  }, []);
  useEffect(() => load(), [load]);
  const url = typeof window === "undefined" ? "" : `${window.location.origin}/api/lifelog/in`;
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast({ text: `${what}をコピーしました` });
    } catch {
      showToast({ text: "コピーできませんでした。欄を長押しして選んでください", tone: "error" });
    }
  };
  const rotate = async () => {
    if (!window.confirm("鍵を作り直しますか。ショートカットと Edge の拡張の鍵も書き直す必要があります")) return;
    const r = await fetch("/api/lifelog/settings", { method: "POST" }).catch(() => null);
    if (r?.ok) setKey(((await r.json()) as { key: string }).key);
  };
  return (
    <details className="lifelog-settings">
      <summary>送り手の設定(受け口と鍵)</summary>
      <p className="lifelog-note">
        ショートカットと Edge の拡張に、この2つを書きます。送り方は docs/LIFELOG.md にあります。鍵は見出し X-Lifelog-Key に入れます。
      </p>
      <div className="lifelog-field">
        <input readOnly value={url} aria-label="受け口の URL" onFocus={(e) => e.currentTarget.select()} />
        <button type="button" className="btn small" onClick={() => void copy(url, "受け口")}>
          コピー
        </button>
      </div>
      <div className="lifelog-field">
        <input readOnly value={key ?? ""} aria-label="記録庫の鍵" onFocus={(e) => e.currentTarget.select()} />
        <button type="button" className="btn small" disabled={!key} onClick={() => void copy(key ?? "", "鍵")}>
          コピー
        </button>
      </div>
      <p className="lifelog-note">鍵はチャットやメモに貼らないでください。漏れたら作り直します。</p>
      <Intake intake={intake} onReload={load} />
      <button type="button" className="link-btn" onClick={() => void rotate()}>
        鍵を作り直す
      </button>
      <details className="lifelog-howto">
        <summary>Overland(iPhone)の設定</summary>
        <ol>
          <li>App Store で Overland(作者 Aaron Parecki)を入れる</li>
          <li>Overland の設定の Receiver Endpoint に、上の受け口の URL を貼る(https で始まる物)</li>
          <li>Access Token に、上の鍵を貼る</li>
          <li>下の Tracker タブの送る間隔(Send Interval)を10分にする(15分は選べない)</li>
          <li>位置の許可を「常に」にする(iPhone の「設定」→「Overland」→「位置情報」)</li>
          <li>Settings タブの Logging Mode は All Data のままにする(ほかにすると記録庫が受けない形で送る)</li>
          <li>
            Settings タブの Min Time Between Points(点と点の最短の間隔)を30秒にする。地図の線が細かくなる。電池はほとんど変わらない(Overland
            の説明による)。点を減らしたい時は1分か5分にする
          </li>
          <li>
            Settings タブの Continuous Tracking Mode を Standard に、Desired Accuracy を10mにする。Significant や100mのままだと点が少なく粗く、道からずれる(#431)
          </li>
          <li>止まっている間は点が増えず、送りも減る。すぐ送りたい時は Tracker タブの Send Now を押す</li>
          <li>
            止まって10分ほどで、iPhone は記録を休ませる。Settings タブの Resume with Geofence を100mにすると、家から100mほど出れば記録が戻る。Min
            Distance Between Points は off か10mにする(前の点から、これより近い点は捨てる)
          </li>
          <li>届いたかは、上の「受け口の様子」で見る(Overland の Last Sent は、送れなかった時も進む)</li>
          <li>記録を始め、10分ほど後にこの画面の「位置」に「位置の点 N件」が出るか見る</li>
        </ol>
      </details>
      <details className="lifelog-howto">
        <summary>Edge の拡張(Windows)の入れ方</summary>
        <ol>
          <li>
            Windows の Edge でこの画面を開き、<a href="/api/lifelog/extension">拡張をダウンロード</a>する。ZIP を展開する
          </li>
          <li>Edge のアドレス欄に edge://extensions と入れる</li>
          <li>左の「開発者モード」をオンにする</li>
          <li>「展開して読み込み」を押し、展開した edge-lifelog のフォルダを選ぶ</li>
          <li>ツールバーの拡張のボタンから「記録庫に送る」を開き、上の受け口の URL と鍵を貼って「保存」を押す</li>
          <li>「今すぐ送る」を押し、「N件を送りました」と出れば、この画面の「閲覧」に出る</li>
        </ol>
      </details>
    </details>
  );
}

const LOCATION_EVENTS: Record<string, string> = { arrive: "到着", leave: "出発", hourly: "現在地" };
const MOTION_LABELS: Record<string, string> = { walking: "歩き", running: "走り", cycling: "自転車", driving: "乗り物", stationary: "止まっている" };

/** 場所名も到着・出発も無い位置の点(Overland が細かく送る)。続く物は1行にまとめる */
const isTrackPoint = (e: LifelogEvent) => e.kind === "location" && !(e.data as LocationData).place && !(e.data as LocationData).event;

type Row = { kind: "one"; e: LifelogEvent } | { kind: "track"; points: LifelogEvent[] };

/** 新しい順に並べた記録から、続く位置の点を1行にまとめる。時間が空いても分けず、長くいた所に印を付ける(#429。#425 の30分の区切りはやめた) */
function rowsOf(events: LifelogEvent[]): Row[] {
  const rows: Row[] = [];
  for (const e of events) {
    const last = rows[rows.length - 1];
    if (isTrackPoint(e) && last?.kind === "track") last.points.push(e);
    else if (isTrackPoint(e)) rows.push({ kind: "track", points: [e] });
    else rows.push({ kind: "one", e });
  }
  return rows;
}

/** 線の地図を画面いっぱいに開く(#442)。地図の部品(Leaflet)は、開いた時だけ読む */
const TrackMapLarge = dynamic(() => import("./TrackMapLarge"), { ssr: false });

/** 開いた時に出す明細の数。10秒ごとの点では1時間で数百件になり、画面が何千 px にも伸びた(28回目) */
const POINTS_SHOWN = 30;

/** 地図の枠の大きさ(px)。画面では幅いっぱいに伸ばし、縦横の比を保つ */
const MAP_W = 320;
const MAP_H = 200;
const pct = (n: number, of: number) => `${(n / of) * 100}%`;

/**
 * 位置の点を古い順に結んだ線を、OpenStreetMap の地図の上に描く(#422)。
 * 地図の画像は、まとまりを開いた時だけ読む。OpenStreetMap には、見ている辺りの画像の番号と、このアプリの所在(パスを除く)だけが届く
 */
function TrackMap({ points, skipped, stays, gaps }: { points: LocationData[]; skipped: number; stays: Stay[]; gaps: Set<number> }) {
  const v = fitTrack(points, MAP_W, MAP_H);
  // 点の無い間(#470)は点線で結び、ほかは実線で結ぶ。白い縁取りは全体に引く
  const parts = splitLine(v.line.length, gaps);
  const xy = (from: number, to: number) => v.line.slice(from, to + 1).map((p) => p.join(",")).join(" ");
  const first = v.line[0];
  const last = v.line[v.line.length - 1];
  // 押すと、ずらす・拡大縮小できる大きな地図で開く(#442)
  const [big, setBig] = useState(false);
  return (
    <figure className="lifelog-map">
      {big && <TrackMapLarge points={points} stays={stays} gaps={gaps} onClose={() => setBig(false)} />}
      <div className="lifelog-map-frame" role="button" tabIndex={0} aria-label="線の地図を大きく開く" onClick={() => setBig(true)} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && setBig(true)}>
        {v.tiles.map((t) => (
          // eslint-disable-next-line @next/next/no-img-element -- 地図の画像は変換しない(画像の変換の入口は閉じている)
          <img key={`${t.left},${t.top}`} src={t.url} alt="" loading="lazy" referrerPolicy="strict-origin" style={{ left: pct(t.left, MAP_W), top: pct(t.top, MAP_H), width: pct(256, MAP_W), height: pct(256, MAP_H) }} />
        ))}
        <svg viewBox={`0 0 ${MAP_W} ${MAP_H}`} role="img" aria-label={`${points.length}点を古い順に結んだ線`}>
          {v.line.length > 1 && <polyline className="lifelog-map-halo" points={v.line.map((p) => p.join(",")).join(" ")} />}
          {parts.solid.map(([a, b]) => (
            <polyline key={a} className="lifelog-map-line" points={xy(a, b)} />
          ))}
          {parts.dashed.map(([a, b]) => (
            <polyline key={a} className="lifelog-map-gap" points={xy(a, b)} />
          ))}
          {first && v.line.length > 1 && <circle className="lifelog-map-start" cx={first[0]} cy={first[1]} r={5} />}
          {last && <circle className="lifelog-map-end" cx={last[0]} cy={last[1]} r={6} />}
          {/* 長くいた所の印(#429)。番号は下の「長くいた所」の番号と同じ */}
          {stays.map((s, k) => {
            const at = v.line[s.from];
            return at ? (
              <g key={s.from} className="lifelog-map-stay">
                <circle cx={at[0]} cy={at[1]} r={9} />
                <text x={at[0]} y={at[1]} textAnchor="middle" dominantBaseline="central">
                  {k + 1}
                </text>
              </g>
            ) : null;
          })}
        </svg>
      </div>
      <figcaption>
        <button type="button" className="link-btn lifelog-map-open" onClick={() => setBig(true)}>
          地図を大きく開く
        </button>{" "}
        白い丸が最初、色の丸が最後の点。{stays.length > 0 ? "番号は長くいた所。" : ""}{skipped > 0 ? `位置ずれの点${skipped}件は線に入れていない。` : ""}
        {gaps.size > 0 ? `点線は点の無い間(${gaps.size}か所)で、まっすぐ結んだだけ。` : ""}地図 ©{" "}
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
          OpenStreetMap
        </a>
      </figcaption>
    </figure>
  );
}

/** 位置の点のまとまり(新しい順)。何件・いつからいつまで・主な動きを出し、開くと線の地図と1点ずつの明細が出る */
function Track({ points, startOpen }: { points: LifelogEvent[]; startOpen: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const newest = points[0];
  const oldest = points[points.length - 1];
  const last = newest.data as LocationData;
  const [all, setAll] = useState(false);
  // 主な動きは、印の付いた点の過半数がそろった時だけ出す(1点だけの「乗り物」で、自転車の道順が車になった。#425)
  const main = mainMotion(points.map((p) => (p.data as LocationData).motion));
  // 線は計測した時刻の古い順に結ぶ。位置ずれの点は線に入れず、明細に印を付ける(#423)
  const ordered = [...points].reverse().map((p) => ({ ...(p.data as LocationData), at: p.at }));
  const jumps = open ? findJumps(ordered) : new Map<number, TrackGap>();
  const kept = ordered.filter((_, i) => !jumps.has(i));
  // 点の無い間(#470)。動き出しで記録が戻るのが遅れた所などは、線を点線にし、明細に印を付ける
  const gaps = open ? findGaps(kept) : new Map<number, TrackGap>();
  const gapAt = toOriginal(gaps, ordered.length, jumps);
  // 長くいた所(#429)。地図に番号の印を付け、道順はここを先に通る
  const stays = open ? findStays(kept) : [];
  const route = open ? routeUrl(kept, main, stays) : null;
  return (
    <li className="lifelog-item kind-track">
      <span className="lifelog-time">{timeOf(newest.at)}</span>
      <span className="lifelog-kind">{KIND_LABELS.location}</span>
      <span className="lifelog-body">
        <span className="lifelog-main">
          位置の点 {points.length}件({timeOf(oldest.at)}〜{timeOf(newest.at)})
          {main ? `・${MOTION_LABELS[main] ?? main}` : ""}
        </span>
        <a className="lifelog-sub" href={`https://maps.apple.com/?q=${last.lat},${last.lon}`} target="_blank" rel="noopener noreferrer">
          最後の点の地図
        </a>
        {open && (
          <>
            <TrackMap points={kept} skipped={jumps.size} stays={stays} gaps={new Set(gaps.keys())} />
            {stays.length > 0 && (
              <ol className="lifelog-stays" aria-label="長くいた所">
                {stays.map((s, k) => {
                  const p = kept[s.from];
                  return (
                    <li key={s.from}>
                      <span className="lifelog-stay-no">{k + 1}</span> {timeOf(p.at)}〜{timeOf(kept[s.to].at)}({stayText(s.minutes)}){" "}
                      <a href={`https://maps.apple.com/?q=${p.lat},${p.lon}`} target="_blank" rel="noopener noreferrer">
                        地図
                      </a>
                    </li>
                  );
                })}
              </ol>
            )}
            {route && (
              <a className="lifelog-sub lifelog-route" href={route} target="_blank" rel="noopener noreferrer">
                Google マップで道順を開く(道に沿って引き直す)
              </a>
            )}
            <ol className="lifelog-points">
              {(all ? points : points.slice(0, POINTS_SHOWN)).map((p, j) => {
                const d = p.data as LocationData;
                const jump = jumps.get(points.length - 1 - j);
                const hole = gapAt.get(points.length - 1 - j);
                return (
                  <li key={p.id} className={jump !== undefined ? "lifelog-jump" : hole !== undefined ? "lifelog-gap" : undefined}>
                    {secondsOf(p.at)}
                    {d.motion?.[0] ? ` ${MOTION_LABELS[d.motion[0]] ?? d.motion[0]}` : ""}
                    {d.accuracy !== undefined ? ` ±${d.accuracy}m` : ""}{" "}
                    <a href={`https://maps.apple.com/?q=${d.lat},${d.lon}`} target="_blank" rel="noopener noreferrer">
                      {d.lat.toFixed(4)}, {d.lon.toFixed(4)}
                    </a>
                    {jump !== undefined && ` 位置ずれ(前の点から${jump.seconds}秒で${distanceText(jump.meters)})。線に入れていない`}
                    {hole !== undefined && ` 点の無い間(前の点から${stayText(Math.round(hole.seconds / 60))}で${distanceText(hole.meters)})。点線で結んだ`}
                  </li>
                );
              })}
            </ol>
            {!all && points.length > POINTS_SHOWN && (
              <button type="button" className="link-btn lifelog-more" onClick={() => setAll(true)}>
                残り {points.length - POINTS_SHOWN}件の点を出す
              </button>
            )}
          </>
        )}
      </span>
      <button type="button" className="link-btn lifelog-del" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "閉じる" : "開く"}
      </button>
    </li>
  );
}

function Line({ e }: { e: LifelogEvent }) {
  if (e.kind === "location") {
    const d = e.data as LocationData;
    const where = d.place ?? `${d.lat.toFixed(4)}, ${d.lon.toFixed(4)}`;
    return (
      <>
        <span className="lifelog-main">
          {LOCATION_EVENTS[d.event ?? "hourly"]} {where}
        </span>
        <a className="lifelog-sub" href={`https://maps.apple.com/?q=${d.lat},${d.lon}`} target="_blank" rel="noopener noreferrer">
          地図
        </a>
      </>
    );
  }
  if (e.kind === "payment") {
    const d = e.data as PaymentData;
    return (
      <>
        <span className="lifelog-main">
          {/* 店名が空で届いた決済(#439)。空だったことが分かるように出す */}
          {d.merchant ?? <span className="lifelog-no-merchant">店名なし</span>}
          {d.amount !== undefined && <span className="lifelog-amount"> {yen(d.amount)}</span>}
        </span>
        {d.card && <span className="lifelog-sub">{d.card}</span>}
      </>
    );
  }
  if (e.kind === "app") {
    const d = e.data as AppData;
    return (
      <span className="lifelog-main">
        {d.app} を{d.action === "open" ? "開いた" : "閉じた"}
      </span>
    );
  }
  const d = e.data as WebData;
  return (
    <>
      <a className="lifelog-main" href={d.url} target="_blank" rel="noopener noreferrer">
        {d.title || hostOf(d.url)}
      </a>
      <span className="lifelog-sub">
        {hostOf(d.url)}
        {d.local === false ? "・別の端末" : ""}
      </span>
    </>
  );
}

/** 気分を1つ押す(#497)。押した顔をもう一度押すと消す。先の日には出さない */
function MoodLine({ day, mood, onChange }: { day: string; mood: number | null; onChange: (m: number | null) => void }) {
  const [busy, setBusy] = useState(false);
  const press = async (score: number) => {
    const next = mood === score ? null : score;
    setBusy(true);
    const res = await fetch("/api/lifelog/mood", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ day, score: next }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      showToast({ text: "気分を残せませんでした。電波を確かめてください", tone: "error" });
      return;
    }
    onChange(next);
  };
  return (
    <div className="lifelog-mood" role="group" aria-label="この日の気分">
      <span className="lifelog-mood-label">気分</span>
      {MOOD_SCORES.map((n) => (
        <button
          key={n}
          type="button"
          className={`lifelog-mood-btn ${mood === n ? "active" : ""}`}
          aria-pressed={mood === n}
          aria-label={`気分 ${n} ${MOOD_LABELS[n]}`}
          title={MOOD_LABELS[n]}
          disabled={busy}
          onClick={() => press(n)}
        >
          {MOOD_FACES[n]}
        </button>
      ))}
      {mood === null && <span className="lifelog-mood-none">押していない日は、比べる対象から外します</span>}
    </div>
  );
}

export default function LifelogView() {
  const router = useRouter();
  const [day, setDay] = useState(todayJst);
  const [events, setEvents] = useState<LifelogEvent[] | null>(null);
  const [health, setHealth] = useState<HealthData | null>(null);
  const [mood, setMood] = useState<number | null>(null);
  // 気分を読んだ日。日を替えた直後は前の日の気分が残っているので、読み終えるまで気分の行を出さない
  const [moodDay, setMoodDay] = useState<string | null>(null);
  const [hiddenCloses, setHiddenCloses] = useState(0);
  const [recent, setRecent] = useState<{ day: string; counts: Partial<Record<LifelogKind, number>> }[]>([]);
  const [only, setOnly] = useState<LifelogKind | null>(null);
  // 1日の記録か、週の集計か(#448)
  const [mode, setMode] = useState<"day" | "week">("day");
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/lifelog?day=${day}`).catch(() => null);
    if (res?.status === 401) return router.push("/login");
    if (!res?.ok) return setFailed(true);
    setFailed(false);
    const d = (await res.json()) as { day: string; events: LifelogEvent[]; health: HealthData | null; mood?: number | null; hiddenCloses: number };
    setEvents(d.events);
    setHealth(d.health);
    setMood(d.mood ?? null);
    setMoodDay(d.day);
    setHiddenCloses(d.hiddenCloses ?? 0);
  }, [day, router]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    void fetch("/api/lifelog/days")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setRecent(d?.days ?? []))
      .catch(() => {});
  }, []);

  const remove = async (e: LifelogEvent) => {
    if (!window.confirm("この記録を消しますか。元には戻せません")) return;
    const r = await fetch(`/api/lifelog/${e.id}`, { method: "DELETE" }).catch(() => null);
    if (r?.ok) {
      showToast({ text: "記録を消しました" });
      void load();
    }
  };

  const count = (k: LifelogKind) => events?.filter((e) => e.kind === k).length ?? 0;
  const spent = events?.reduce((s, e) => s + (e.kind === "payment" ? ((e.data as PaymentData).amount ?? 0) : 0), 0) ?? 0;
  // 新しい順に出す(#414)。サーバーは古い順(時刻・id)で返すので、裏返す
  const shown = events?.filter((e) => !only || e.kind === only).reverse() ?? [];
  const today = todayJst();

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">記録庫</h1>
        <div className="header-tools">
          <AttentionBell />
        </div>
      </div>
      <Settings />
      <div className="lifelog-modes" role="group" aria-label="見方">
        <button type="button" className={`lifelog-chip ${mode === "day" ? "active" : ""}`} aria-pressed={mode === "day"} onClick={() => setMode("day")}>
          1日
        </button>
        <button type="button" className={`lifelog-chip ${mode === "week" ? "active" : ""}`} aria-pressed={mode === "week"} onClick={() => setMode("week")}>
          週の集計
        </button>
      </div>
      {mode === "week" ? (
        <LifelogWeek />
      ) : (
        <>
          <nav className="lifelog-days" aria-label="日付">
            <button type="button" className="btn small" onClick={() => setDay(shiftDay(day, -1))}>
              前の日
            </button>
            <input type="date" value={day} max={today} aria-label="見る日" onChange={(e) => e.target.value && setDay(e.target.value)} />
            <button type="button" className="btn small" disabled={day >= today} onClick={() => setDay(shiftDay(day, 1))}>
              次の日
            </button>
          </nav>
          {recent.length > 0 && (
            <div className="lifelog-recent" aria-label="記録のある日">
              {recent.slice(0, 10).map((r) => (
                <button key={r.day} type="button" className={`lifelog-chip ${r.day === day ? "active" : ""}`} onClick={() => setDay(r.day)}>
                  {dayLabel(r.day)}
                </button>
              ))}
            </div>
          )}
          {failed && (
            <p className="lifelog-error" role="alert">
              読み込めませんでした。電波を確かめてください
            </p>
          )}
          {events && (
            <section className="lifelog-summary" aria-label={`${dayLabel(day)}のまとめ`}>
              <h2>{dayLabel(day)}</h2>
              {health && <HealthLine health={health} />}
              {day <= today && moodDay === day && <MoodLine key={day} day={day} mood={mood} onChange={setMood} />}
              <div className="lifelog-filters">
                <button type="button" className={`lifelog-chip ${only === null ? "active" : ""}`} onClick={() => setOnly(null)}>
                  すべて {events.length}
                </button>
                {FILTERS.map((k) => (
                  <button key={k} type="button" className={`lifelog-chip ${only === k ? "active" : ""}`} onClick={() => setOnly(only === k ? null : k)}>
                    {KIND_LABELS[k]} {count(k)}
                  </button>
                ))}
              </div>
              {count("payment") > 0 && <p className="lifelog-spent">決済の合計 {yen(spent)}</p>}
              {/* アプリで絞った時だけ、除いた「閉じた」の数を出す(#446) */}
              {only === "app" && hiddenCloses > 0 && <p className="lifelog-hidden-closes">続けて届いた「閉じた」{hiddenCloses}件は出していません</p>}
            </section>
          )}
          {events && shown.length === 0 && <p className="empty">この日の記録はありません</p>}
          {shown.length > 0 && (
            <ol className="lifelog-list">
              {rowsOf(shown).map((r) =>
                r.kind === "track" ? (
                  // 「位置」で絞った時は、まとまりを開いて1点ずつ出す(#422)
                  <Track key={`t${only ?? ""}${r.points[r.points.length - 1].id}`} points={r.points} startOpen={only === "location"} />
                ) : (
                  <li key={r.e.id} className={`lifelog-item kind-${r.e.kind}`}>
                    <span className="lifelog-time">{timeOf(r.e.at)}</span>
                    <span className="lifelog-kind">{KIND_LABELS[r.e.kind]}</span>
                    <span className="lifelog-body">
                      <Line e={r.e} />
                    </span>
                    <button type="button" className="link-btn lifelog-del" aria-label="この記録を消す" onClick={() => void remove(r.e)}>
                      消す
                    </button>
                  </li>
                )
              )}
            </ol>
          )}
        </>
      )}
    </>
  );
}
