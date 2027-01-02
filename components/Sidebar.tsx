"use client";

import TextSizeToggle from "./TextSize";
import PushToggle from "./PushToggle";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";
import { toggleChat, useChatOpen } from "./ChatDock";
import { useChiefAskCount } from "./chiefAsks";
import { MapLink } from "./MapWindow";
import { useSecretaryName } from "./secretaryName";
import { usePolling } from "./usePolling";
import { NEWS_EVENT, newsLabel, type NavNews, type NewsScreen } from "./navNews";
import { DESKTOP_MQ } from "./phone";
import { yourTurnTotal } from "./yourTurn";
import StatusIcon from "./StatusIcon";
import { NAV_STATUSES, STATUS_LABELS, type PinnedItem } from "./types";
import { PinNavList } from "./PinList";
import MenuLinks, { type MenuLink } from "./MenuLinks";

export const ASSIGNEE_KEY = "todo:assignee";

export const ASSIGNEE_OPTIONS = [
  { value: "all", label: "全部" },
  { value: "human", label: "自分" },
  { value: "ai", label: "AI" },
];

export default function Sidebar() {
  const pathname = usePathname();
  // タスク一覧の行は、Inbox 以外の状態の画面(札で絞った一覧)でも選んだ印にする
  const listActive = pathname === "/tasks" || NAV_STATUSES.some((st) => st !== "inbox" && pathname === `/${st}`);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [turnCount, setTurnCount] = useState(0);
  const [tags, setTags] = useState<{ tag: string; count: number }[]>([]);
  // ピン留め(#705)。件数と同じ取得で受け取る
  const [pins, setPins] = useState<PinnedItem[]>([]);
  const [assignee, setAssignee] = useState("all");
  const chatOpen = useChatOpen();
  // 秘書からの質問(#1336)の、答えていない数。「秘書と話す」に小さく出す
  const askCount = useChiefAskCount();
  // 秘書の呼び名(#1371)。人間が秘書の画面で変えられる
  const secretary = useSecretaryName();
  // おすすめ・聞き取りの新着(#566)
  const [news, setNews] = useState<NavNews>({ suggest: 0, voice: 0 });
  // 言葉の表の承認待ちの案(#766)
  const [glossaryDrafts, setGlossaryDrafts] = useState(0);
  // 待っている頼み事(#1826)
  const [favors, setFavors] = useState(0);
  const [links, setLinks] = useState<MenuLink[]>([]);

  const load = async () => {
    // スマホでは非表示(右下のメニューに置き換え)。見えない件数・タグを取りに行かない(#457)
    if (!window.matchMedia(DESKTOP_MQ).matches) return;
    try {
      // 件数もリストと同じ担当者フィルターで数える
      let filter = "all";
      try {
        filter = localStorage.getItem(ASSIGNEE_KEY) ?? "all";
      } catch {
        // ストレージ不可なら全部
      }
      // 滞留の数は使わないので、サーバーに数えさせない(#457・#1781)
      const params = filter !== "all" ? `?assignee_type=${filter}&stale=0` : "?stale=0";
      const res = await fetch(`/api/counts${params}`);
      if (res.ok) {
        const data = await res.json();
        setCounts(data.counts);
        setTurnCount(yourTurnTotal(data));
        if (data.news) setNews(data.news);
        setPins(data.pins ?? []);
        setGlossaryDrafts(data.glossaryDrafts ?? 0);
        setFavors(data.favors ?? 0);
        setLinks(data.links ?? []);
      }
      const tagRes = await fetch("/api/tags");
      if (tagRes.ok) setTags((await tagRes.json()).tags.slice(0, 6));
    } catch {
      // 件数はベストエフォート表示
    }
  };

  useEffect(() => {
    try {
      setAssignee(localStorage.getItem(ASSIGNEE_KEY) ?? "all");
    } catch {
      // 保存不可環境では常に全部
    }
    load();
    // 開いた印を付けたら、その画面の数をすぐ消してから取り直す
    const onSeen = (e: Event) => {
      const screen = (e as CustomEvent<NewsScreen>).detail;
      setNews((n) => ({ ...n, [screen]: 0 }));
      load();
    };
    window.addEventListener(REFRESH_EVENT, load);
    window.addEventListener(NEWS_EVENT, onSeen);
    return () => {
      window.removeEventListener(REFRESH_EVENT, load);
      window.removeEventListener(NEWS_EVENT, onSeen);
    };
  }, []);

  usePolling(load);

  const changeAssignee = (value: string) => {
    setAssignee(value);
    try {
      localStorage.setItem(ASSIGNEE_KEY, value);
    } catch {
      // 保存できなくてもこのセッション中は効かせる
    }
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-brand">
        <span className="brand-mark">
          <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 8.5 6.5 12 13 4.5" />
          </svg>
        </span>
        <span className="brand-name">my-todo</span>
      </div>
      <nav className="sidebar-nav">
        <Link href="/" className={`nav-item ${pathname === "/" ? "active" : ""}`}>
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
            <path d="M2 11.5c2-4.5 4-7 6-7s4 2.5 6 7" />
            <path d="M2 13.5h12" />
          </svg>
          <span className="nav-label">ホライズン</span>
        </Link>
        <Link href="/ai" className={`nav-item ${pathname === "/ai" ? "active" : ""}`}>
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" />
            <path d="M5.5 7h.01M8 7h.01M10.5 7h.01" />
          </svg>
          <span className="nav-label">AI</span>
          {/* あなたの番(質問と報告)の数。検収の画面は AI の画面にまとめた(#268) */}
          {turnCount > 0 && (
            <span className="nav-count review" title={`あなたの番: 質問と報告 ${turnCount}件`}>
              {turnCount}
            </span>
          )}
        </Link>
        {/* 秘書の窓(#1170 の受付のチャット。#1371 で秘書にまとめた)。どの画面からも、右側に重ねる窓で開く。スマホは右下の丸いボタンから */}
        <button type="button" className="nav-item nav-button" aria-pressed={chatOpen} onClick={() => toggleChat()}>
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M2.5 3h11v7.5h-6.5l-3 2.5v-2.5h-1.5z" />
            <path d="M6 6.5h4M6 8.5h2.5" />
          </svg>
          <span className="nav-label">{secretary}と話す</span>
          {askCount > 0 && (
            <span className="nav-count chief" title={`${secretary}からの質問 ${askCount}件`}>
              {askCount}
            </span>
          )}
        </button>
        {/* 写真から取り込む(#239)。スマホは左下の＋の上のボタンから入る */}
        <Link href="/capture" className={`nav-item ${pathname === "/capture" ? "active" : ""}`}>
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M2.5 5.5h2l1.3-2h4.4l1.3 2h2v7.5h-11z" />
            <circle cx="8" cy="9" r="2.3" />
          </svg>
          <span className="nav-label">写真から取り込む</span>
        </Link>
        {/* ピン留め(#705)。一時の作業台。どの画面からも1回で開ける */}
        {pins.length > 0 && (
          <>
            <div className="nav-sep" />
            <div className="nav-section-label">ピン留め</div>
            <PinNavList pins={pins} itemClass="nav-item" labelClass="nav-label" />
          </>
        )}
        <div className="nav-sep" />
        {/* #906 の A3: 状態の7行(Inbox〜Archived)が上に並び、ほかの画面を下へ押していた。
            Inbox と「タスク一覧」の2行にまとめる。状態ごとの絞り込みは、タスク一覧の上の札で選ぶ(#644) */}
        <Link href="/inbox" className={`nav-item ${pathname === "/inbox" ? "active" : ""}`}>
          <StatusIcon status="inbox" size={14} />
          <span className="nav-label">{STATUS_LABELS.inbox}</span>
          {counts.inbox !== undefined && counts.inbox > 0 && <span className="nav-count">{counts.inbox}</span>}
        </Link>
        <Link
          href="/tasks"
          className={`nav-item ${listActive ? "active" : ""}`}
          title="Backlog・Todo・Doing・待ち・Done・Archived は、この画面の上の札で切り替える"
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
            <path d="M5.5 4h8M5.5 8h8M5.5 12h8" />
            <circle cx="2.5" cy="4" r=".6" fill="currentColor" />
            <circle cx="2.5" cy="8" r=".6" fill="currentColor" />
            <circle cx="2.5" cy="12" r=".6" fill="currentColor" />
          </svg>
          <span className="nav-label">タスク一覧</span>
        </Link>
        <div className="nav-sep" />
        <Link
          href="/start"
          className={`nav-item ${pathname === "/start" ? "active" : ""}`}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="8" cy="9" r="3" />
            <path d="M8 2.5v1.5M3 9H1.8M14.2 9H13M4.4 5.4l-.9-.9M11.6 5.4l.9-.9M2 13.5h12" />
          </svg>
          <span className="nav-label">今日の始め</span>
        </Link>
        <Link
          href="/weekly"
          className={`nav-item ${pathname === "/weekly" ? "active" : ""}`}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <rect x="2" y="3" width="12" height="11" rx="2" />
            <path d="M2 6.5h12M5.5 3V1.8M10.5 3V1.8" />
          </svg>
          <span className="nav-label">週次レビュー</span>
        </Link>
        <Link
          href="/timeline"
          className={`nav-item ${pathname === "/timeline" ? "active" : ""}`}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
            <path d="M3 2.5v11M3 5h8M3 9h10M3 12.5h6" />
          </svg>
          <span className="nav-label">タイムライン</span>
        </Link>
        <Link
          href="/gantt"
          className={`nav-item ${pathname === "/gantt" ? "active" : ""}`}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
            <path d="M2 3.5h6M5 8h7M8 12.5h6" />
          </svg>
          <span className="nav-label">ガント</span>
        </Link>
        <Link
          href="/deps"
          className={`nav-item ${pathname === "/deps" ? "active" : ""}`}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <rect x="1.5" y="2" width="5" height="4" rx="1" />
            <rect x="9.5" y="10" width="5" height="4" rx="1" />
            <path d="M6.5 4h2.5a1.5 1.5 0 0 1 1.5 1.5V10" />
          </svg>
          <span className="nav-label">依存図</span>
        </Link>
        <MapLink
          className={`nav-item ${/^\/(themes|paths)/.test(pathname) ? "active" : ""}`}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <rect x="1.5" y="2" width="13" height="3.5" rx="1" /><rect x="1.5" y="7" width="8" height="3" rx="1" /><rect x="1.5" y="11.5" width="10.5" height="3" rx="1" />
          </svg>
          <span className="nav-label">頭の地図</span>
        </MapLink>
        {/* メニューに出すと決めたブックマーク(#1936)。人間の枝の地図など、my-todo の外のページへの入口 */}
        <MenuLinks links={links} itemClass="nav-item" labelClass="nav-label" />
        <Link
          href="/reference"
          className={`nav-item ${pathname === "/reference" ? "active" : ""}`}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 2.5h7.5a2 2 0 0 1 2 2v9H5a2 2 0 0 1-2-2z" /><path d="M3 11.5a2 2 0 0 1 2-2h7.5M6 5.5h4" />
          </svg>
          <span className="nav-label">リファレンス</span>
        </Link>
        <Link
          href="/glossary"
          className={`nav-item ${pathname === "/glossary" ? "active" : ""}`}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M2.5 3h4.5v10H2.5zM9 3h4.5v10H9z" /><path d="M4 5.5h1.5M4 8h1.5M10.5 5.5h1.5M10.5 8h1.5" />
          </svg>
          <span className="nav-label">言葉の表</span>
          {glossaryDrafts > 0 && (
            <span className="nav-count news" title={`AI が出した案のうち、承認待ち ${glossaryDrafts}件`}>
              承認待ち {glossaryDrafts}
            </span>
          )}
        </Link>
        <Link
          href="/bookmarks"
          className={`nav-item ${pathname === "/bookmarks" ? "active" : ""}`}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 1.5h8v13L8 11.5l-4 3z" />
          </svg>
          <span className="nav-label">ブックマーク</span>
        </Link>
        <Link
          href="/items"
          className={`nav-item ${pathname.startsWith("/items") ? "active" : ""}`}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="5" cy="5" r="2.2" /><path d="M1.5 13.5c0-2.2 1.6-3.8 3.5-3.8s3.5 1.6 3.5 3.8M10 3h4.5M10 6.5h4.5M10 10h4.5" />
          </svg>
          <span className="nav-label">もの・こと・人</span>
        </Link>
        <Link
          href="/trade"
          className={`nav-item ${pathname === "/trade" ? "active" : ""}`}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M1.5 13.5h13M2.5 11l3.5-4 3 2.5 4.5-6" />
          </svg>
          <span className="nav-label">トレード</span>
        </Link>
        {/* 頼み事(#1826)。人から受けた1通を渡し、秘書が札にまとめる */}
        <Link href="/favors" className={`nav-item ${pathname === "/favors" ? "active" : ""}`}>
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M2 3.5h12v8H7l-3 2.5v-2.5H2z" /><path d="M5 7.5l2 2 4-4" />
          </svg>
          <span className="nav-label">頼み事</span>
          {favors > 0 && <span className="nav-count" title={`待っている頼み事 ${favors}件`}>{favors}</span>}
        </Link>
        <Link
          href="/okaeshi"
          className={`nav-item ${pathname === "/okaeshi" ? "active" : ""}`}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <rect x="2" y="6.5" width="12" height="7.5" rx="1" /><path d="M1.5 6.5h13M8 6.5V14M8 6.5C6.8 4 4 3.6 4 5s2.6 1.5 4 1.5zM8 6.5C9.2 4 12 3.6 12 5s-2.6 1.5-4 1.5z" />
          </svg>
          <span className="nav-label">お返し帳</span>
        </Link>
        <Link
          href="/lifeplan"
          className={`nav-item ${pathname === "/lifeplan" ? "active" : ""}`}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M1.5 8h13M4 5.5v5M8 4v8M12 5.5v5" />
          </svg>
          <span className="nav-label">ライフプラン</span>
        </Link>
        <Link
          href="/suggest"
          className={`nav-item ${pathname === "/suggest" ? "active" : ""}`}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M8 1.5a4.5 4.5 0 0 0-2.5 8.2V11.5h5V9.7A4.5 4.5 0 0 0 8 1.5zM6 13.5h4" />
          </svg>
          <span className="nav-label">AIのおすすめ</span>
          {news.suggest > 0 && pathname !== "/suggest" && (
            <span className="nav-count news" title={`前に開いた後に来た物 ${news.suggest}件`}>{newsLabel(news.suggest)}</span>
          )}
        </Link>
        {/* 秘書の画面(#1261 のクローン。#1371 で秘書にまとめた)。育ちの記録・やりたい事の表・下書き・任せる種類。スマホは AI の画面の上の「秘書」から */}
        <Link href="/clone" className={`nav-item ${pathname === "/clone" ? "active" : ""}`}>
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="6" cy="5" r="2.2" />
            <path d="M2 13c0-2.4 1.8-4 4-4s4 1.6 4 4" />
            <path d="M10.5 3.2a2.2 2.2 0 0 1 0 3.6M12 9.4c1.2.6 2 1.8 2 3.6" strokeDasharray="1.6 1.4" />
          </svg>
          <span className="nav-label">{secretary}</span>
        </Link>
        <Link
          href="/voice"
          className={`nav-item ${pathname === "/voice" ? "active" : ""}`}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <rect x="5.5" y="1.5" width="5" height="8" rx="2.5" /><path d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2" />
          </svg>
          <span className="nav-label">聞き取り</span>
          {news.voice > 0 && pathname !== "/voice" && (
            <span className="nav-count news" title={`前に開いた後に来た物 ${news.voice}件`}>{newsLabel(news.voice)}</span>
          )}
        </Link>
        <Link
          href="/lifelog"
          className={`nav-item ${pathname === "/lifelog" ? "active" : ""}`}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <rect x="2" y="2.5" width="12" height="11" rx="1.5" /><path d="M2 6h12M5.5 1.5v2M10.5 1.5v2M5 9h2M9 9h2M5 11.5h2" />
          </svg>
          <span className="nav-label">記録庫</span>
        </Link>
        <Link
          href="/stats"
          className={`nav-item stats-link ${pathname === "/stats" ? "active" : ""}`}
        >
          <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4">
            <path d="M2.5 13.5v-4M6.5 13.5v-8M10.5 13.5v-5.5M14 13.5V2.5" strokeLinecap="round" />
          </svg>
          <span className="nav-label">統計</span>
        </Link>
        <Link href="/security" className={`nav-item ${pathname === "/security" ? "active" : ""}`}>
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M8 1.5 13 3.5v4c0 3.2-2.2 5.6-5 7-2.8-1.4-5-3.8-5-7v-4z" />
            <path d="M5.8 8.1 7.4 9.7 10.4 6.4" />
          </svg>
          <span className="nav-label">守り</span>
        </Link>
        {tags.length > 0 && (
          <>
            <div className="nav-sep" />
            <div className="nav-section-label">タグ</div>
            {tags.map(({ tag, count }) => (
              <Link
                key={tag}
                href={`/tags/${encodeURIComponent(tag)}`}
                className={`nav-item nav-tag ${pathname === `/tags/${encodeURIComponent(tag)}` ? "active" : ""}`}
              >
                <span className="nav-tag-hash">#</span>
                <span className="nav-label">{tag}</span>
                <span className="nav-count">{count}</span>
              </Link>
            ))}
          </>
        )}
      </nav>
      <div className="sidebar-push">
        <PushToggle />
        <TextSizeToggle />
      </div>
      <div className="assignee-filter">
        <span className="assignee-label">担当</span>
        <div className="seg-control">
          {ASSIGNEE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              className={assignee === opt.value ? "on" : ""}
              onClick={() => changeAssignee(opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>
      <div
        className="sidebar-foot"
        title="g+h/i/b/t/d/w/e/o/a/s/r/y でビュー移動(h=ホライズン r=AI y=週次)、Cmd/Ctrl+K パレット、j/k 選択、x 完了、s ステータス(Shift+Sで逆)、1 優先度フラグ、e 詳細、c コピー"
      >
        {/* キーと説明をひとまとまりで折り返す(1文字ずつ縦に割れないように) */}
        <span className="foot-key">
          <span className="keycap">N</span> 追加
        </span>
        <span className="foot-key">
          <span className="keycap">F</span> 検索
        </span>
        <span className="foot-key">
          <span className="keycap">G</span>+<span className="keycap">T</span> 移動
        </span>
      </div>
    </aside>
  );
}
