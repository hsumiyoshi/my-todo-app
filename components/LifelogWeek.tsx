"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { showToast } from "./taskActions";
import { addDays, MOOD_FACES, MOOD_LABELS, weekStartOf, type LifelogPlace, type WeekSummary, type WeeklySettings } from "@/lib/lifelog/model";

/**
 * 記録庫の週の集計(#448)。人間は毎週、記録を見る前に数を予想し、この表と比べる。
 * 名札・副業の印・AIに見せるかは、下の「集計の設定」で選ぶ
 */

const TZ = "Asia/Tokyo";
const todayJst = () => new Date().toLocaleDateString("sv-SE", { timeZone: TZ });
const dayLabel = (d: string) =>
  new Date(`${d}T00:00:00+09:00`).toLocaleDateString("ja-JP", {
    month: "numeric",
    day: "numeric",
    weekday: "short",
    timeZone: TZ,
  });
const weekday = (d: string) =>
  new Date(`${d}T00:00:00+09:00`).toLocaleDateString("ja-JP", {
    weekday: "short",
    timeZone: TZ,
  });
/** 分を「時:分」に */
const hm = (min: number) => `${Math.floor(min / 60)}:${String(Math.round(min % 60)).padStart(2, "0")}`;
const num = (n: number | null, unit = "") => (n === null ? "—" : `${n.toLocaleString("ja-JP")}${unit}`);

/** 名札を地図で付ける(Leaflet は開いた時だけ読む) */
const PlacePicker = dynamic(() => import("./PlacePicker"), { ssr: false });

/**
 * 外で長くいた所の、場所の種類ごとの時間(#822)。AI にも同じ数が渡る。
 * 種類はサーバーの中の地図で当て、座標は外へ送らない。長くいた所が無い週は、そう書く
 */
function StayKinds({ week }: { week: WeekSummary }) {
  const kinds = Object.keys(week.total.stayKindMin);
  return (
    <>
      <h3>外で長くいた所(種類ごと)</h3>
      <p className="lifelog-note">{week.stayKindMethod}</p>
      {kinds.length === 0 ? (
        <p className="lifelog-note">この週は、名札の外で15分以上いた所がありません</p>
      ) : (
        <div className="lifelog-week-scroll">
          <table className="lifelog-week-table" aria-label="外で長くいた所の、場所の種類ごとの時間">
            <thead>
              <tr>
                <th>日</th>
                {kinds.map((k) => (
                  <th key={k}>{k}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {week.days.map((d) => (
                <tr key={d.day} className={d.future ? "future" : undefined}>
                  <th>{dayLabel(d.day)}</th>
                  {kinds.map((k) => (
                    <td key={k}>{d.future ? "" : d.stayKindMin[k] ? hm(d.stayKindMin[k]) : "—"}</td>
                  ))}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th>合計</th>
                {kinds.map((k) => (
                  <td key={k}>{hm(week.total.stayKindMin[k])}</td>
                ))}
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </>
  );
}

/** 分類を「仕事 3・家族 2」の形に */
const kindsText = (k: Record<string, number>) =>
  Object.entries(k)
    .map(([name, n]) => `${name} ${n}`)
    .join("・");

/**
 * その週の聞き取り(#1203)。人間が案 C(数と、記録庫に渡す週の要点)を選んだ。
 * AI に渡すのと同じ物を出す。要点は聞き取りAIの言葉なので、たたんで出す(AI の言葉を先に読まない。#380)
 */
function VoiceWeekSection({ week }: { week: WeekSummary }) {
  const v = week.voice;
  if (!v) return null;
  return (
    <>
      <h3>聞き取り</h3>
      <p className="lifelog-note">{v.method}</p>
      {v.total.conversations === 0 ? (
        <p className="lifelog-note">この週の聞き取りはありません</p>
      ) : (
        <div className="lifelog-week-scroll">
          <table className="lifelog-week-table lifelog-voice-table" aria-label="聞き取りの会話の数・録った時間・分類・作ったタスク">
            <thead>
              <tr>
                <th>日</th>
                <th>会話</th>
                <th>録った時間</th>
                <th>分類(Omi)</th>
                <th>作ったタスク</th>
              </tr>
            </thead>
            <tbody>
              {v.days.map((d, i) => {
                const future = week.days[i]?.future;
                return (
                  <tr key={d.day} className={future ? "future" : undefined}>
                    <th>{dayLabel(d.day)}</th>
                    <td>{future ? "" : d.conversations}</td>
                    <td>{future ? "" : hm(d.minutes)}</td>
                    <td className="lifelog-voice-kinds">{future ? "" : kindsText(d.kinds) || "—"}</td>
                    <td className="lifelog-voice-taskcell">
                      {future ? "" : d.tasks.length === 0 ? "—" : (
                        <span className="lifelog-voice-tasks">
                          {d.tasks.map((t) => (
                            <a key={t.id} href={`/tasks/${t.id}`}>
                              #{t.seq}
                            </a>
                          ))}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th>合計</th>
                <td>{v.total.conversations}</td>
                <td>{hm(v.total.minutes)}</td>
                <td className="lifelog-voice-kinds">{kindsText(v.total.kinds)}</td>
                <td>{v.total.tasks.length}件</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <details className="lifelog-voice-points">
        <summary>記録庫に渡す週の要点(聞き取りAI が書いた)</summary>
        {v.points ? (
          <p className="lifelog-voice-points-text">{v.points.text}</p>
        ) : (
          <p className="lifelog-note">まだありません。聞き取りAI が、週が明けた月曜の朝に書きます。</p>
        )}
        <p className="lifelog-note">人の名前・取引先の名前・金額・番号・家族の言葉は書かない決まりです。聞き違いもあるので、決まった事と言い切りません。</p>
      </details>
    </>
  );
}

function WeekTables({ week }: { week: WeekSummary }) {
  const days = week.days;
  const apps = Object.keys(week.total.appOpens);
  return (
    <>
      <p className="lifelog-note lifelog-week-method">{week.method}</p>
      <h3>時間(時:分)</h3>
      <div className="lifelog-week-scroll">
        <table className="lifelog-week-table" aria-label="名札ごとの時間と副業の時間">
          <thead>
            <tr>
              <th>日</th>
              {week.placeNames.map((n) => (
                <th key={n}>{n}</th>
              ))}
              <th>副業</th>
            </tr>
          </thead>
          <tbody>
            {days.map((d) => (
              <tr key={d.day} className={d.future ? "future" : undefined}>
                <th>{dayLabel(d.day)}</th>
                {week.placeNames.map((n) => (
                  <td key={n}>{d.future ? "" : hm(d.placeMin[n] ?? 0)}</td>
                ))}
                <td>{d.future ? "" : hm(d.sideJobMin)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th>合計</th>
              {week.placeNames.map((n) => (
                <td key={n}>{hm(week.total.placeMin[n] ?? 0)}</td>
              ))}
              <td>{hm(week.total.sideJobMin)}</td>
            </tr>
            <tr>
              <th>平均({week.averageOver.time}日)</th>
              {week.placeNames.map((n) => (
                <td key={n}>{hm(week.average.placeMin[n] ?? 0)}</td>
              ))}
              <td>{hm(week.average.sideJobMin)}</td>
            </tr>
          </tfoot>
        </table>
      </div>

      {week.stayKindMethod && <StayKinds week={week} />}

      <h3>健康</h3>
      <div className="lifelog-week-scroll">
        <table className="lifelog-week-table" aria-label="歩数・距離・階数">
          <thead>
            <tr>
              <th>日</th>
              <th>歩数</th>
              <th>距離</th>
              <th>階数</th>
            </tr>
          </thead>
          <tbody>
            {days.map((d) => (
              <tr key={d.day} className={d.future ? "future" : undefined}>
                <th>{dayLabel(d.day)}</th>
                <td>{num(d.steps)}</td>
                <td>{num(d.distanceKm, "km")}</td>
                <td>{num(d.floors)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th>合計</th>
              <td>{num(week.total.steps)}</td>
              <td>{num(week.total.distanceKm, "km")}</td>
              <td>{num(week.total.floors)}</td>
            </tr>
            <tr>
              <th>平均({week.averageOver.steps}日)</th>
              <td>{num(week.average.steps)}</td>
              <td>{num(week.average.distanceKm, "km")}</td>
              <td>{num(week.average.floors)}</td>
            </tr>
          </tfoot>
        </table>
      </div>

      <h3>睡眠・気分・天気</h3>
      <div className="lifelog-week-scroll">
        <table className="lifelog-week-table" aria-label="睡眠・気分・天気">
          <thead>
            <tr>
              <th>日</th>
              <th>睡眠</th>
              <th>寝た〜起きた</th>
              <th>気分</th>
              <th>天気</th>
              <th>気温</th>
            </tr>
          </thead>
          <tbody>
            {days.map((d) => (
              <tr key={d.day} className={d.future ? "future" : undefined}>
                <th>{dayLabel(d.day)}</th>
                <td>{d.sleep ? hm(d.sleep.min) : d.future ? "" : "—"}</td>
                <td>{d.sleep ? `${d.sleep.bed}〜${d.sleep.wake}` : ""}</td>
                <td title={d.mood !== null ? MOOD_LABELS[d.mood] : undefined}>{d.mood !== null ? `${MOOD_FACES[d.mood]} ${d.mood}` : d.future ? "" : "—"}</td>
                <td>{d.weather ? `${d.weather.label}${d.weather.precipMm ? ` ${d.weather.precipMm}mm` : ""}` : d.future ? "" : "—"}</td>
                <td>{d.weather && d.weather.tmax !== null && d.weather.tmin !== null ? `${Math.round(d.weather.tmax)}/${Math.round(d.weather.tmin)}℃` : ""}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th>平均</th>
              <td>{week.average.sleepMin !== null ? `${hm(week.average.sleepMin)}(${week.averageOver.sleep}日)` : "—"}</td>
              <td></td>
              <td>{week.average.mood !== null ? `${week.average.mood}(${week.averageOver.mood}日)` : "—"}</td>
              <td></td>
              <td></td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="lifelog-note">
        睡眠は、夜に最後にスマホやPCを触った時刻から、朝に最初に触った時刻までの目安です。記録するアプリが少ないと粗くなります。気分を押していない日は、平均に入れません。
      </p>

      <h3>アプリを開いた回数</h3>
      {apps.length === 0 ? (
        <p className="lifelog-note">この週のアプリの記録はありません</p>
      ) : (
        <div className="lifelog-week-scroll">
          <table className="lifelog-week-table" aria-label="アプリ別の開いた回数">
            <thead>
              <tr>
                <th>アプリ</th>
                <th>合計</th>
                <th>平均</th>
                {days.map((d) => (
                  <th key={d.day}>{weekday(d.day)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {apps.map((a) => (
                <tr key={a}>
                  <th>{a}</th>
                  <td>{week.total.appOpens[a]}</td>
                  <td>{week.average.appOpens[a]}</td>
                  {days.map((d) => (
                    <td key={d.day}>{d.future ? "" : (d.appOpens[a] ?? 0)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <VoiceWeekSection week={week} />
    </>
  );
}

type Candidates = {
  hosts: { host: string; n: number }[];
  apps: { app: string; n: number }[];
};

/** 印の一覧。選んだ物と、記録に出てきた物(多い順)を並べ、押して付け外しする */
function Marks({
  label,
  chosen,
  seen,
  placeholder,
  onChange,
}: {
  label: string;
  chosen: string[];
  seen: { name: string; n: number }[];
  placeholder: string;
  onChange: (next: string[]) => void;
}) {
  const [draft, setDraft] = useState("");
  const names = [...chosen, ...seen.map((s) => s.name).filter((n) => !chosen.includes(n))];
  const count = new Map(seen.map((s) => [s.name, s.n]));
  return (
    <fieldset className="lifelog-marks">
      <legend>{label}</legend>
      {names.map((n) => (
        <label key={n}>
          <input
            type="checkbox"
            checked={chosen.includes(n)}
            onChange={(e) => onChange(e.target.checked ? [...chosen, n] : chosen.filter((c) => c !== n))}
          />
          {n}
          {count.has(n) ? <span className="lifelog-marks-n">{count.get(n)}</span> : null}
        </label>
      ))}
      <form
        className="lifelog-field"
        onSubmit={(e) => {
          e.preventDefault();
          if (draft.trim()) onChange([...chosen, draft.trim()]);
          setDraft("");
        }}
      >
        <input value={draft} placeholder={placeholder} aria-label={`${label}を書いて足す`} onChange={(e) => setDraft(e.target.value)} />
        <button type="submit" className="btn small" disabled={!draft.trim()}>
          足す
        </button>
      </form>
    </fieldset>
  );
}

/** 集計の設定。名札・副業の印・AIに見せるか */
function TallySettings({ onChanged }: { onChanged: () => void }) {
  const [settings, setSettings] = useState<WeeklySettings | null>(null);
  const [candidates, setCandidates] = useState<Candidates>({
    hosts: [],
    apps: [],
  });
  const [center, setCenter] = useState<{ lat: number; lon: number } | null>(null);
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    void fetch("/api/lifelog/week/settings")
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          d: {
            settings: WeeklySettings;
            candidates: Candidates;
            lastPoint: { lat: number; lon: number } | null;
          } | null,
        ) => {
          if (!d) return;
          setSettings(d.settings);
          setCandidates(d.candidates);
          setCenter(d.lastPoint);
        },
      )
      .catch(() => {});
  }, []);

  // 押した印はすぐ画面に映し、保存は1つずつ順に送る(続けて押しても、前の保存の答えで戻らないように)
  const queue = useRef(Promise.resolve(true));
  const latest = useRef(0);
  const save = (patch: Partial<WeeklySettings>) => {
    const prev = settings;
    setSettings((s) => (s ? { ...s, ...patch } : s));
    const n = ++latest.current;
    const run = queue.current.then(async () => {
      const r = await fetch("/api/lifelog/week/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      }).catch(() => null);
      const d = (await r?.json().catch(() => null)) as { settings?: WeeklySettings; error?: string } | null;
      if (!r?.ok || !d?.settings) {
        if (n === latest.current) setSettings(prev);
        showToast({ text: d?.error ?? "保存できませんでした", tone: "error" });
        return false;
      }
      if (n === latest.current) setSettings(d.settings);
      showToast({ text: "集計の設定を保存しました" });
      onChanged();
      return true;
    });
    queue.current = run.catch(() => false);
    return run;
  };

  const addPlace = async (p: LifelogPlace) => {
    if (!settings) return false;
    return save({
      places: [...settings.places.filter((x) => x.name !== p.name), p],
    });
  };

  if (!settings) return null;
  return (
    <details className="lifelog-settings lifelog-tally">
      <summary>集計の設定(名札・副業・AIに見せる)</summary>
      <h4>名札</h4>
      <p className="lifelog-note">
        位置の点が名札の範囲(半径)の中なら、その名札の場所にいたと数えます。どの名札にも入らない点は「外」です。
      </p>
      {settings.places.length > 0 && (
        <ul className="lifelog-places">
          {settings.places.map((p) => (
            <li key={p.name}>
              <span>
                {p.name}(半径 {p.radiusM}m)
              </span>
              <button
                type="button"
                className="link-btn"
                aria-label={`名札「${p.name}」を外す`}
                onClick={() => {
                  if (window.confirm(`名札「${p.name}」を外しますか`))
                    void save({
                      places: settings.places.filter((x) => x.name !== p.name),
                    });
                }}
              >
                外す
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="lifelog-tally-actions">
        <button type="button" className="btn small" onClick={() => setPicking(true)}>
          地図で名札を付ける
        </button>
      </div>

      <h4>副業</h4>
      <p className="lifelog-note">
        印を付けたサイトの閲覧と、アプリを開いていた時間を「副業」として数えます。数字は28日の記録に出てきた回数です。
      </p>
      <Marks
        label="サイト"
        chosen={settings.sideJob.hosts}
        seen={candidates.hosts.map((h) => ({ name: h.host, n: h.n }))}
        placeholder="claude.ai"
        onChange={(hosts) => void save({ sideJob: { ...settings.sideJob, hosts } })}
      />
      <Marks
        label="アプリ"
        chosen={settings.sideJob.apps}
        seen={candidates.apps.map((a) => ({ name: a.app, n: a.n }))}
        placeholder="Claude"
        onChange={(apps) => void save({ sideJob: { ...settings.sideJob, apps } })}
      />

      <h4>AIに見せる</h4>
      <label className="lifelog-ai-read">
        <input type="checkbox" checked={settings.aiRead} onChange={(e) => void save({ aiRead: e.target.checked })} />
        AIに週の集計の数を見せる(MCP の lifelog_week)
      </label>
      <p className="lifelog-note">
        見せるのは上の表の数と、名札の名前・アプリ名だけです。位置・URL・題名・場所名・決済・気分は見せません。外すと、AIが読もうとしても断ります。
      </p>
      <label className="lifelog-ai-read">
        <input type="checkbox" checked={settings.voiceShare} onChange={(e) => void save({ voiceShare: e.target.checked })} />
        聞き取りの数と、記録庫に渡す週の要点も見せる
      </label>
      <p className="lifelog-note">
        見せるのは「聞き取り」の表と、たたんだ要点だけです。会話の全文・題名・要約・話し手は見せません。外すと、AIには聞き取りの分だけ渡しません。
      </p>

      <h4>天気</h4>
      <label className="lifelog-ai-read">
        <input type="checkbox" checked={settings.weather} onChange={(e) => void save({ weather: e.target.checked })} />
        その日の天気を残す(Open-Meteo に聞く)
      </label>
      <p className="lifelog-note">
        その日いた場所を約10kmの粗さに丸めて、天気のサービスに聞きます。細かい位置は送りません。外すと、新しく聞くのを止めます。
      </p>

      {picking && (
        <PlacePicker
          center={center}
          places={settings.places}
          suggestName={settings.places.some((p) => p.name === "家") ? "" : "家"}
          onSave={async (p) => {
            if (await addPlace(p)) setPicking(false);
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </details>
  );
}

export default function LifelogWeek() {
  const [start, setStart] = useState(() => weekStartOf(todayJst()));
  const [week, setWeek] = useState<WeekSummary | null>(null);
  const [failed, setFailed] = useState(false);
  // 週を切り替えた後に、前の週の答えが遅れて届いても使わない
  const asked = useRef(0);
  const load = useCallback(async () => {
    const n = ++asked.current;
    const r = await fetch(`/api/lifelog/week?start=${start}`).catch(() => null);
    if (n !== asked.current) return;
    if (!r?.ok) return setFailed(true);
    const w = (await r.json()) as WeekSummary;
    if (n !== asked.current) return;
    setFailed(false);
    setWeek(w);
  }, [start]);
  useEffect(() => {
    void load();
  }, [load]);
  // 設定を保存した後は、その時に見ている週を読み直す
  const reload = useRef(load);
  reload.current = load;
  const thisWeek = weekStartOf(todayJst());
  return (
    <section className="lifelog-week" aria-label="週の集計">
      <nav className="lifelog-days" aria-label="週">
        <button type="button" className="btn small" onClick={() => setStart(addDays(start, -7))}>
          前の週
        </button>
        <input
          type="date"
          value={start}
          max={todayJst()}
          aria-label="見る週(その日を含む週)"
          onChange={(e) => e.target.value && setStart(weekStartOf(e.target.value))}
        />
        <button type="button" className="btn small" disabled={start >= thisWeek} onClick={() => setStart(addDays(start, 7))}>
          次の週
        </button>
      </nav>
      <h2 className="lifelog-week-range">
        {dayLabel(start)}〜{dayLabel(addDays(start, 6))}
      </h2>
      {failed && (
        <p className="lifelog-error" role="alert">
          読み込めませんでした。電波を確かめてください
        </p>
      )}
      {week && week.weekStart === start && <WeekTables week={week} />}
      <TallySettings onChanged={() => void reload.current()} />
    </section>
  );
}
