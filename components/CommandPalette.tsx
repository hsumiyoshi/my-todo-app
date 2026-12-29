"use client";

import { useReference } from "./referenceData";
import { openTask } from "./taskActions";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { flushSync } from "react-dom";
import StatusIcon from "./StatusIcon";
import { NAV_STATUSES, STATUS_LABELS, type ApiTask } from "./types";
import { useLayer } from "./useLayer";

interface NavItem {
  kind: "nav";
  label: string;
  path: string;
  status?: string;
  /** 逆引きリファレンスの型(「場面3」などを添えて出す) */
  scene?: number;
}

interface TaskItem {
  kind: "task";
  task: ApiTask;
}

type Item = NavItem | TaskItem;

/** このイベントをdispatchするとパレットが開く(モバイルシートの「検索」など) */
export const PALETTE_EVENT = "todo:palette";

const NAV_ITEMS: NavItem[] = [
  { kind: "nav", label: "ホライズン", path: "/" },
  ...NAV_STATUSES.map((s) => ({
    kind: "nav" as const,
    label: STATUS_LABELS[s],
    path: `/${s}`,
    status: s,
  })),
  { kind: "nav", label: "AI(頼む・返事を読む・報告を完了にする)", path: "/ai" },
  { kind: "nav", label: "写真から取り込む", path: "/capture" },
  { kind: "nav", label: "今日の始め(締切超過・今日やる物・Inbox を片付ける)", path: "/start" },
  { kind: "nav", label: "週次レビュー", path: "/weekly" },
  { kind: "nav", label: "統計", path: "/stats" },
  { kind: "nav", label: "ガント", path: "/gantt" },
  { kind: "nav", label: "依存図", path: "/deps" },
  { kind: "nav", label: "リファレンス", path: "/reference" },
  { kind: "nav", label: "言葉の表(AI が同じ意味で使う言葉・案の承認)", path: "/glossary" },
  { kind: "nav", label: "ブックマーク(資料のリンク)", path: "/bookmarks" },
  { kind: "nav", label: "もの・こと・人(暮らしの項目と計画)", path: "/items" },
  { kind: "nav", label: "トレード(売買の記録と振り返り・相場の様子)", path: "/trade" },
  { kind: "nav", label: "頼み事(人から受けた頼み事を秘書に渡す)", path: "/favors" },
  { kind: "nav", label: "お返し帳(もらった物・してもらったこと)", path: "/okaeshi" },
  { kind: "nav", label: "ライフプラン(家族の年齢・節目と世の中の年表)", path: "/lifeplan" },
  { kind: "nav", label: "AIのおすすめ(リマインドと提案)", path: "/suggest" },
  { kind: "nav", label: "聞き取り(Omi から届いた会話)", path: "/voice" },
  { kind: "nav", label: "記録庫(位置・決済・アプリ・健康・閲覧)", path: "/lifelog" },
];

/** Cmd/Ctrl+K のコマンドパレット: ビュー移動 + タスク横断検索(タイトル・説明・コメント) */
export default function CommandPalette() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  // 開いている間は画面の上の層として積む(キーと Escape は一番上の層だけが受ける)
  const isTopLayer = useLayer(open);
  const [query, setQuery] = useState("");
  const [taskResults, setTaskResults] = useState<ApiTask[]>([]);
  const [cursor, setCursor] = useState(0);
  // 逆引きリファレンス(型を文字で引く)
  const refScenes = useReference();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // iOS はタップ処理の中で同期的に focus しないとキーボードを出さない。
    // メニューシートの「検索」はタップ処理の中でイベントを投げるので、描画を確定させてからその場で focus する
    const openPalette = () => {
      flushSync(() => {
        setOpen(true);
        setQuery("");
        setTaskResults([]);
        setCursor(0);
      });
      inputRef.current?.focus();
    };
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        if (open) setOpen(false);
        else openPalette();
      } else if (e.key === "Escape" && isTopLayer()) {
        setOpen(false);
      }
    };
    // モバイルのシート等からも開けるようにイベントでも起動できるようにする
    const onOpenEvent = () => openPalette();
    window.addEventListener("keydown", onKey);
    window.addEventListener(PALETTE_EVENT, onOpenEvent);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(PALETTE_EVENT, onOpenEvent);
    };
  }, [open]);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 30);
  }, [open]);

  // タスク検索(デバウンス)
  useEffect(() => {
    if (!open || !query.trim()) {
      setTaskResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/tasks?q=${encodeURIComponent(query.trim())}`);
        if (res.ok) setTaskResults(((await res.json()).tasks as ApiTask[]).slice(0, 8));
      } catch {
        // 検索失敗は無視
      }
    }, 200);
    return () => clearTimeout(timer);
  }, [query, open]);

  if (!open) return null;

  const q = query.trim().toLowerCase();
  const navMatches = q
    ? NAV_ITEMS.filter((n) => n.label.toLowerCase().includes(q))
    : NAV_ITEMS;
  // 逆引きリファレンスの型も引ける(型・一言・場面の名前に含む物。多すぎないよう6件まで)
  const refMatches: NavItem[] = q
    ? (refScenes ?? [])
        .flatMap((sc) =>
          sc.items
            .filter((it) => [it.pattern, it.note, sc.title, sc.when ?? ""].some((t) => t.toLowerCase().includes(q)))
            .map((it) => ({ kind: "nav" as const, label: it.pattern, path: `/reference#scene-${sc.no}`, scene: sc.no }))
        )
        .slice(0, 6)
    : [];
  const items: Item[] = [...navMatches, ...refMatches, ...taskResults.map((task) => ({ kind: "task" as const, task }))];
  const active = Math.min(cursor, Math.max(items.length - 1, 0));

  const choose = (item: Item) => {
    setOpen(false);
    if (item.kind === "nav") router.push(item.path);
    // タスクは今の画面の上にモーダルで開く(PWAで別ページから戻れなくなるのを防ぐ)
    else openTask(item.task.id);
  };

  return (
    <div className="palette-overlay" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="palette">
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setCursor(0);
          }}
          placeholder="ビュー名 / #12 / キーワード(コメントも検索)"
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setCursor((c) => Math.min(c + 1, items.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setCursor((c) => Math.max(c - 1, 0));
            } else if (e.key === "Enter" && items[active]) {
              e.preventDefault();
              choose(items[active]);
            }
          }}
        />
        <div className="palette-list">
          {items.length === 0 && <div className="empty">該当なし</div>}
          {items.map((item, i) => (
            <button
              key={item.kind === "nav" ? `${item.path}|${item.label}` : item.task.id}
              className={`palette-item ${i === active ? "active" : ""}`}
              onMouseEnter={() => setCursor(i)}
              onClick={() => choose(item)}
            >
              {item.kind === "nav" ? (
                <>
                  {item.status ? (
                    <StatusIcon status={item.status} size={14} />
                  ) : (
                    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4">
                      <path d="M2.5 8h11M8 2.5v11" strokeLinecap="round" />
                    </svg>
                  )}
                  <span className={item.scene ? "palette-task-title" : undefined}>{item.label}</span>
                  <span className="palette-kind">{item.scene ? `型・場面${item.scene}` : "ビュー"}</span>
                </>
              ) : (
                <>
                  <StatusIcon status={item.task.status} size={14} />
                  <span className="palette-task-title">
                    <span className="task-id">#{item.task.seq}</span> {item.task.title}
                  </span>
                  <span className="palette-kind">{STATUS_LABELS[item.task.status]}</span>
                </>
              )}
            </button>
          ))}
        </div>
        <div className="palette-foot">
          <span className="keycap">↑↓</span> 選択 <span className="keycap">Enter</span> 開く{" "}
          <span className="keycap">Esc</span> 閉じる
        </div>
      </div>
    </div>
  );
}
