"use client";

/**
 * 受付のチャット(#1156)。AI の画面で、受付の AI(Claude API。モデルは lib/chat/turn.ts の CHAT_MODEL)と話し、話からタスクを切る。
 * 人間は「AIVIEW でタスク起票することが多いけど、チャット形式でぼんぼんタスクきれるといい」と書いた。
 *
 * - 自分の発言は「タスクにする」を1回押すとタスクになる(受付を待たない)
 * - 受付はタスクにしたい事を札で出す。札を押すとタスクになる。要らない札は外す
 * - 受付は、既にあるタスクを直す札も出す(#1161)。押すと人間の操作として直る
 * - 返事は書くそばから出る(Server-Sent Events)。画面を閉じても、受付は最後まで書いて残す
 * - 今月の費用と上限を、上に小さく出す。上限に近いと送れない
 * - スマホの AI 画面では「受付」のタブ(place = tab)
 * - どの画面からも開く窓(#1170。components/ChatDock.tsx)は onClose で閉じる(Esc でも閉じる)。
 *   PC は本文の右の列(pane。#1178)か、狭い PC は右側に重ねる窓(drawer)。スマホは画面いっぱいに重ねる(sheet)
 * - 発言に写真を添えられる(#1177)。頼む欄の写真(#427)と同じく、縮めてから本文と一緒に1回で送る。PC は貼り付けでも添えられる
 * - PDF と文字のファイルも添えられる(#1794)。秘書がその場で読む。動画や zip は、AI へのコメントか依頼に添える
 * - よく頼む事を「頼み」として名前と手順で残す(#1225)。上の「頼み」で足す・直す・消す。
 *   書く欄の上のボタンを押すと、頼みの名前を送る(書きかけの文は残す)。受付が出す頼みの札は、押すと登録する
 * - 受付は、見積もり(分)をまとめて付ける札を出す(#1245)。行ごとに選び、「選んだ物に付ける」で選んだ行だけに付く。
 *   タスクの札と直す札にも、見積もりが1つ載る事がある
 * - 受付は秘書長も兼ねる(#1336)。秘書長の判断の札は「そのとおり」「違う」で答える(「違う」は本当はどうするかを書ける)。
 *   覚える札は、押すとクローンと受付が読む決まりになる。秘書長からの質問は、窓の上にまとめて出す(答える・今は答えない)
 * - 受付・秘書長・クローンは、1人の「秘書」にまとめた(#1371)。名前は人間が変えられる(components/secretaryName.ts)。
 *   質問は1つずつ出し、答えると、秘書がまだ確かめたい事があれば次の質問がすぐ来る。「今日はここまで」で、その日は止まる。
 *   育ちの1行(合った割合が上がった・新しく任された)も、話の中に出す
 * - マイクのボタンを1回押すと、声で話せる(#1825。components/ChatVoice.tsx)。話し終わると文にして送る
 */
import { useCallback, useEffect, useRef, useState } from "react";
import AutoTextarea from "./AutoTextarea";
import { CHAT_WIDE_KEY, chatWide, type ChatPlace } from "./chatPlace";
import CommentBody, { TextWithTaskRefs } from "./CommentBody";
import { AttachButtons, AttachList } from "./AttachBox";
import { FileChips } from "./TaskFiles";
import { askSent, closeTry, sendIdOf, tryFor, type Already } from "./sendTry";
import { useAttach, useDropGuard } from "./useAttach";
import { REFRESH_EVENT } from "./QuickAdd";
import { openTask, showToast } from "./taskActions";
import { MicIcon, SpeechKeyBox, useChatVoice, VoicePanel } from "./ChatVoice";
import { setChiefAskCount } from "./chiefAsks";
import { setSecretaryName, useSecretaryName } from "./secretaryName";
import { textWithSkill } from "@/lib/chat/skillInsert";
import { CHAT_DRAFT_EVENT, CHAT_SYNC_EVENT, readDraft, takeFocusOnOpen, writeDraft } from "./chatOpen";

/** サーバーの ChatItem と同じ形(lib/chat/store.ts) */
interface TaskRef {
  id: string;
  seq: number | null;
  title: string;
}
type ChatItem =
  | { kind: "human"; id: number; text: string; at: string; task: TaskRef | null; images?: { id: string; width: number | null; height: number | null }[]; files?: { id: string; name: string; kind: "pdf" | "text"; bytes: number }[] }
  | { kind: "ai"; id: number; text: string; at: string }
  | {
      kind: "proposal";
      id: number;
      title: string;
      description: string | null;
      assignee: string;
      assigneeLabel: string;
      scheduledDate: string | null;
      dueDate: string | null;
      task: TaskRef | null;
      dismissed: boolean;
      /** 押すとタスクに写す写真の数(#1177) */
      photos?: number;
      /** 押すとタスクに写すファイルの数(#1794) */
      files?: number;
      /** 押すとタスクに付ける見積もり(分。#1245) */
      estimateMin?: number | null;
      /** 押すとタスクに置く時間枠(#1510。YYYY-MM-DDTHH:MM:00) */
      timeStart?: string | null;
      timeEnd?: string | null;
      at: string;
    }
  | {
      kind: "change";
      id: number;
      task: TaskRef | null;
      seq: number | null;
      title: string;
      lines: { field: string; label: string; fromText: string; toText: string }[];
      comment: string | null;
      applied: boolean;
      dismissed: boolean;
      at: string;
    }
  | { kind: "skill"; id: number; name: string; steps: string; oldSteps: string | null; applied: boolean; dismissed: boolean; at: string }
  | { kind: "estimates"; id: number; rows: EstimateRowView[]; applied: boolean; dismissed: boolean; at: string }
  /** 覚える札(#1336) */
  | { kind: "note"; id: number; text: string; why: string; applied: boolean; dismissed: boolean; at: string }
  /** 秘書長の判断の札(#1336)。verdict は人間の答え(答える前は null) */
  | { kind: "judgment"; id: number; what: string; pick: string; why: string; verdict: "agreed" | "differed" | null; answer: string | null; at: string }
  /** 秘書長の振り分けの札(#1348)。outcome は答え(答える前は null) */
  | {
      kind: "route";
      id: number;
      task: TaskRef | null;
      seq: number;
      title: string;
      to: string;
      toLabel: string;
      choices?: { to: string; label: string }[];
      why: string;
      outcome: ChiefOutcome | null;
      appliedTo: string | null;
      answer: string | null;
      /** 「違う」で戻さなかった訳 */
      revertNote?: string | null;
      /** 札を出した後にタスクが変わり、当てなかった訳 */
      stale?: string | null;
      at: string;
    }
  /** 秘書長の順番の札(#1348) */
  /** 育ちの1行(#1371)。押す物は無い */
  | { kind: "growth"; id: number; text: string; at: string }
  | {
      kind: "order";
      id: number;
      rows: { seq: number; title: string; from: number | null; to: number; task: TaskRef | null; result: "set" | "skipped" | null }[];
      why: string;
      outcome: ChiefOutcome | null;
      answer: string | null;
      revertNote?: string | null;
      at: string;
    };
/** 秘書長の振り分けと順番の札の答え(#1348)。direct は任されて秘書長が当てた、wrong はその後に人間が「違う」で戻した */
type ChiefOutcome = "used" | "edited" | "differed" | "direct" | "wrong";
/** 秘書長からの質問(#1336。lib/clone/asks.ts の Ask)。refs は文の中のタスクの番号の題名と ID(#1429) */
interface AskView {
  id: number;
  text: string;
  options: string[];
  why: string;
  createdAt: string;
  refs?: Record<string, { id: string; title: string }>;
}
/** 見積もりの札(#1245)の1行。result は押した後だけ入る */
interface EstimateRowView {
  seq: number;
  title: string;
  minutes: number;
  task: TaskRef | null;
  result: "set" | "unchecked" | "estimated" | "missing" | null;
  had: number | null;
}
interface SkillView {
  id: number;
  name: string;
  steps: string;
}
interface SkillLimits {
  name: number;
  steps: number;
  max: number;
}
interface ChatState {
  conversation: { id: number; startedAt: string; items: ChatItem[] } | null;
  previous: { id: number; startedAt: string; items: ChatItem[] } | null;
  key: { set: boolean; source: "env" | "screen" | null; setAt: string | null };
  spend: { usd: number; cap: number; stopped: boolean; calls: number };
  live: { conversationId: number | null; since: string; text: string; tool: string | null } | null;
  /** 声で話す(#1825)ための OpenAI の鍵の有無と、今月の費用 */
  speech?: { key: { set: boolean }; spend: { usd: number; cap: number; stopped: boolean } };
  /** 登録した頼み(#1225) */
  skills?: SkillView[];
  skillLimits?: SkillLimits;
  /** 秘書からの質問(#1336・#1371): 窓に出す質問・欄の様子・答えの長さの上限 */
  chief?: { asks: AskView[]; box?: AsksBoxState; limits: { askAnswer: number; judgeAnswer: number } };
  /** 秘書の呼び名(#1371) */
  name?: string;
}
/** 質問の欄の様子(#1371。lib/clone/run.ts の asksBox) */
interface AsksBoxState {
  stoppedToday: boolean;
  thinking: boolean;
  done: boolean;
  stop: string | null;
}

const TOOL_LABEL: Record<string, string> = {
  search_tasks: "タスクを探しています…",
  get_task: "タスクを読んでいます…",
  propose_task: "札を書いています…",
  get_skill: "頼みを読んでいます…",
  propose_skill: "頼みの札を書いています…",
  propose_estimates: "見積もりの札を書いています…",
  get_mind: "物差しを読んでいます…",
  propose_note: "覚える札を書いています…",
  propose_judgment: "判断の札を書いています…",
  propose_route: "振り分けの札を書いています…",
  propose_order: "順番の札を書いています…",
};
/** 字の数(サーバーと同じく、絵文字も1字に数える) */
const chars = (s: string) => Array.from(s.trim()).length;

const pad = (n: number) => String(n).padStart(2, "0");
function when(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === today.toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}
const md = (s: string) => `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`;


async function postJson(url: string, body: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : `失敗しました(${res.status})`);
  return data;
}

/** Server-Sent Events を1件ずつ読む */
async function readEvents(res: Response, on: (type: string, data: Record<string, unknown>) => void): Promise<void> {
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      let type = "message";
      let data = "";
      for (const line of block.split("\n")) {
        if (line.startsWith("event: ")) type = line.slice(7);
        else if (line.startsWith("data: ")) data += line.slice(6);
      }
      if (!data) continue;
      try {
        on(type, JSON.parse(data) as Record<string, unknown>);
      } catch {
        // 読めない行は飛ばす
      }
    }
  }
}

/** 送っている間の印と、送りの番号の鍵(components/sendingNow.ts・components/sendTry.ts)。秘書の話は1つなので、どの置き場所の窓も同じ */
const CHAT_KEY = "chat";

/** 置き場所ごとの見た目の印(app/globals.css)。sheet は重ねる窓の決まりを使い、画面いっぱいに広げる */
const PLACE_CLASS: Record<ChatPlace | "tab", string> = { tab: "phone", pane: "pane", drawer: "drawer", sheet: "drawer sheet" };

export default function ChatPanel({ phone, place = "tab", onClose }: { phone: boolean; place?: ChatPlace | "tab"; onClose?: () => void }) {
  const [state, setState] = useState<ChatState | null>(null);
  const [failed, setFailed] = useState(false);
  const [text, setText] = useState("");
  // 送ってから、受付が書き終えるまで。pendingText は、まだ記録に載っていない自分の発言
  const [sending, setSending] = useState(false);
  const [pendingText, setPendingText] = useState<string | null>(null);
  const [liveText, setLiveText] = useState("");
  const [tool, setTool] = useState<string | null>(null);
  const [notices, setNotices] = useState<string[]>([]);
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [showKey, setShowKey] = useState(false);
  const [showSkills, setShowSkills] = useState(false);
  // 発言に添える写真とファイル(#1177・#1794)。ファイルは、秘書が読める PDF と文字だけ
  const attach = useAttach(CHAT_KEY, {
    chat: true,
    button: "送る",
    lost: "",
    lostUnsure: "",
    // 閉じる前の窓が送った発言も出す(読み直さないと、話の欄に出なかった)
    onSentElsewhere: () => {
      setText(readDraft());
      void load();
    },
  });
  useDropGuard();
  // 秘書の呼び名(#1371)。読んだ state の名前で置き換える
  const name = useSecretaryName();
  const logRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  // スマホの AI 画面の秘書のタブで、上の欄をしまって話の欄を広げる(#1590。決まりは components/chatPlace.ts の chatWide)。
  // この窓は、スマホの幅が分かってから描くので、端末に覚えた値を最初から読める
  const [wideStored, setWideStored] = useState<string | null>(() => {
    try {
      return localStorage.getItem(CHAT_WIDE_KEY);
    } catch {
      return null;
    }
  });
  const wide = chatWide(place, wideStored);
  const toggleWide = () => {
    const next = wide ? "0" : "1";
    setWideStored(next);
    try {
      localStorage.setItem(CHAT_WIDE_KEY, next);
    } catch {
      // 覚えられなくても、この画面では切り替わる
    }
  };

  const changeText = (v: string) => {
    setText(v);
    writeDraft(v);
  };
  // 頼みのボタン(#1547)。書く欄の頭に名前を入れて止まる。続けて中身を貼って送る(lib/chat/skillInsert.ts)
  const composeRef = useRef<HTMLTextAreaElement>(null);
  // 書く欄に移り、文の終わりに置く(タスクの窓の「秘書に聞く」で開いた時。#1564)
  const focusCompose = () => {
    const el = composeRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    const end = el.value.length;
    el.setSelectionRange(end, end);
  };
  useEffect(() => {
    setText(readDraft());
    if (takeFocusOnOpen()) requestAnimationFrame(focusCompose);
    // 外から下書きが変わったら読み直す(開いたままの窓で「秘書に聞く」を押した時。#1564)
    const onDraft = () => {
      setText(readDraft());
      if (takeFocusOnOpen()) requestAnimationFrame(focusCompose);
    };
    window.addEventListener(CHAT_DRAFT_EVENT, onDraft);
    return () => window.removeEventListener(CHAT_DRAFT_EVENT, onDraft);
  }, []);
  const putSkill = (skillName: string) => {
    const next = textWithSkill(text, skillName, (state?.skills ?? []).map((s) => s.name));
    // 書く欄に移るのは、押したその場で(iPhone は、押した時の中でないとキーボードを出さない)
    composeRef.current?.focus({ preventScroll: true });
    changeText(next);
    // 文の終わりに置くのは、欄に文が入った後(押した時の長さでなく、今の欄の終わり。押してすぐ書き始めても、文が入れ替わらない)
    requestAnimationFrame(() => {
      const el = composeRef.current;
      if (!el) return;
      const end = el.value.length;
      el.setSelectionRange(end, end);
    });
  };

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/chat", { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as ChatState;
      setState(data);
      // 窓を開くボタンの数も、ここで合わせる(秘書からの質問。#1336)
      if (data.chief) setChiefAskCount(data.chief.asks.length);
      if (data.name) setSecretaryName(data.name);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  // 2つ目の窓を閉じたら、残った窓が読み直す(#1564。スマホの AI 画面のタブと、タスクの窓の上の窓)
  useEffect(() => {
    let alive = true;
    const onSync = () => {
      if (alive) void load();
    };
    window.addEventListener(CHAT_SYNC_EVENT, onSync);
    return () => {
      alive = false;
      window.removeEventListener(CHAT_SYNC_EVENT, onSync);
      window.dispatchEvent(new CustomEvent(CHAT_SYNC_EVENT));
    };
  }, [load]);
  // ほかの端末か、閉じる前の画面で書いている途中なら、書き終えるまで読み直す
  const elsewhere = !sending && !!state?.live;
  // 次の質問を考えている間(#1371。答えた後に続けて聞く回)も、出来るまで読み直す
  const thinking = !!state?.chief?.box?.thinking;
  useEffect(() => {
    if (!elsewhere && !thinking) return;
    const t = setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [elsewhere, thinking, load]);

  // 下にいる間は、新しい発言と書いている文に合わせて下へ送る
  const items = state?.conversation?.items ?? [];
  useEffect(() => {
    const el = logRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items.length, liveText, pendingText, notices.length, state?.previous?.id, tool]);
  const onScroll = () => {
    const el = logRef.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };
  // 話の欄の高さが変わった時も、下にいれば下へ送る(上の欄をしまう・出す時。#1590。出すと欄が縮み、最後の返事が下に隠れた)
  useEffect(() => {
    const el = logRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 声で話して文になった分(#1825)。送り直しでも、声の発言だと秘書に伝える
  const spoken = useRef<string | null>(null);
  const send = async (given?: string) => {
    const t = (given ?? text).trim();
    const bySpeech = !!t && t === spoken.current;
    const attached = attach.any;
    if ((!t && !attached) || sending || attach.locked || attach.blocked) return;
    setSending(true);
    // 受付が受け取るまで、文も添えた物も変えられなくする(PDF は、長さを確かめるのに何秒もかかる。その間に足した物は届かない)
    attach.hold(true);
    attach.fail("");
    setPendingText([t, attached ? `(${attach.words()})` : ""].filter(Boolean).join("\n"));
    setLiveText("");
    setTool(null);
    setNotices([]);
    stick.current = true;
    const tried = tryFor(CHAT_KEY, JSON.stringify([t, attach.sig()]));
    let stream: Response | null = null;
    const accept = () => {
      closeTry(CHAT_KEY);
      changeText("");
      attach.clear();
      attach.hold(false);
      return null;
    };
    /** 前に届いていた時。直す前の発言が届いていたなら、今の物を残す */
    const settle = (before: Already) => {
      if (before.same) return accept();
      closeTry(CHAT_KEY);
      return "直す前の発言が、先に届いていました。今の物は、まだ送っていません。もう一度「送る」を押すと、続けて送ります";
    };
    /** 送る。受け付けられたら null、受け付けられなければ訳を返す */
    const post = async (): Promise<string | null> => {
      try {
        let init: RequestInit;
        if (attached) {
          // 写真とファイルは、本文と一緒に1回で送る(#1177・#1794。写真だけ届いて本文が届かない、を作らない)
          const form = new FormData();
          form.append("text", t);
          form.append("sendId", sendIdOf(tried));
          if (bySpeech) form.append("voice", "1");
          attach.picks.appendTo(form);
          attach.files.appendTo(form);
          init = { method: "POST", body: form };
        } else init = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: t, sendId: sendIdOf(tried), ...(bySpeech ? { voice: true } : {}) }) };
        const res = await fetch("/api/chat", init);
        if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
          stream = res;
          return accept();
        }
        const data = (await res.json().catch(() => ({}))) as Already & { error?: string };
        if (data.already) return settle(data);
        if (data.error || res.status < 500) return data.error ?? `送れませんでした(${res.status})`;
      } catch {
        // 返事が切れた。下で確かめる
      }
      // 届いた後に切れたのかもしれない(「もう一度押してください」とだけ出すと、同じ発言が2つになった)
      attach.checking();
      const got = await askSent(tried);
      if (got === "unknown") return "返事が無く、届いたか分かりません。電波の良い所で、もう一度「送る」を押してください。届いていれば、同じ発言は2つになりません";
      return got ? settle(got) : "電波が切れて、届いていませんでした。もう一度「送る」を押してください";
    };
    try {
      const why = await post();
      if (why) {
        attach.hold(false);
        // 添えた物を断られた訳は、直すまで見えるように、欄の中に出す
        if (attached) attach.fail(why);
        else showToast({ text: why, tone: "error" });
      }
      if (stream) {
        await readEvents(stream, (type, d) => {
          if (type === "delta") {
            setLiveText((s) => s + String(d.text ?? ""));
            setTool(null);
          } else if (type === "tool") setTool(String(d.name ?? ""));
          else if (type === "proposal") void load();
          else if (type === "notice") setNotices((n) => [...n, String(d.text ?? "")]);
          else if (type === "error") setNotices((n) => [...n, String(d.message ?? "返事を受け取れませんでした")]);
        });
      }
    } catch {
      // 受け付けた後に切れた時は、受付が続けて書いている。読み直しで続きを出す
    } finally {
      await load();
      setSending(false);
      setPendingText(null);
      setLiveText("");
      setTool(null);
    }
  };

  // 声で話す(#1825)。文になったら、書きかけの文の後ろに足して、そのまま送る(送れなければ、書く欄に残る)
  const voice = useChatVoice((heard) => {
    const t = [text.trim(), heard].filter(Boolean).join("\n");
    spoken.current = t;
    changeText(t);
    void send(t);
  });
  const [showSpeechKey, setShowSpeechKey] = useState(false);

  const mark = (key: string, on: boolean) =>
    setBusyIds((s) => {
      const n = new Set(s);
      if (on) n.add(key);
      else n.delete(key);
      return n;
    });

  const act = async (key: string, url: string, body: unknown, done: (data: Record<string, unknown>) => string | null) => {
    if (busyIds.has(key)) return;
    mark(key, true);
    try {
      const data = await postJson(url, body);
      const msg = done(data);
      if (msg) showToast({ text: msg });
      window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
      await load();
    } catch (e) {
      showToast({ text: e instanceof Error ? e.message : "できませんでした", tone: "error" });
      // 断られた札に、断った訳が残る事がある(秘書長の振り分けの札が古くなった時。#1348)。読み直して出す
      void load();
    } finally {
      mark(key, false);
    }
  };
  const seqMsg = (data: Record<string, unknown>) => {
    const t = data.task as { seq?: number } | undefined;
    return t?.seq ? `#${t.seq} を作りました` : "タスクを作りました";
  };
  const lineToTask = (id: number) => act(`line-${id}`, `/api/chat/lines/${id}`, {}, seqMsg);
  const cardToTask = (id: number) => act(`card-${id}`, `/api/chat/proposals/${id}`, { action: "task" }, seqMsg);
  const applyCard = (id: number) =>
    act(`card-${id}`, `/api/chat/proposals/${id}`, { action: "apply" }, (data) => {
      const t = data.task as { seq?: number } | undefined;
      return t?.seq ? `#${t.seq} を直しました` : "直しました";
    });
  const dismiss = (id: number) => act(`card-${id}`, `/api/chat/proposals/${id}`, { action: "dismiss" }, () => null);
  const saveSkill = (id: number) =>
    act(`card-${id}`, `/api/chat/proposals/${id}`, { action: "save" }, (data) => {
      const s = data.skill as { name?: string } | undefined;
      return s?.name ? `頼み『${s.name}』を登録しました` : "頼みを登録しました";
    });
  const fillEstimates = (id: number, seqs: number[]) =>
    act(`card-${id}`, `/api/chat/proposals/${id}`, { action: "estimates", seqs }, (data) => {
      const rows = (data.estimates as { result?: string }[] | undefined) ?? [];
      const set = rows.filter((r) => r.result === "set").length;
      const skipped = rows.filter((r) => r.result === "estimated" || r.result === "missing").length;
      return `見積もりを${set}件に付けました${skipped ? `。${skipped}件は飛ばしました` : ""}`;
    });
  const newTalk = () => act("new", "/api/chat/new", {}, () => "新しい話にしました");
  // 秘書長(#1336): 覚える札・判断の札・秘書長からの質問
  const saveNote = (id: number) => act(`card-${id}`, `/api/chat/proposals/${id}`, { action: "note" }, () => `覚えました。${name}が次から読みます`);
  const judge = (id: number, verdict: "agree" | "differ", note?: string) =>
    act(`card-${id}`, `/api/chat/proposals/${id}`, { action: verdict, text: note ?? "" }, (data) => {
      const j = data.judgment as { note?: unknown } | undefined;
      return verdict === "agree" ? "「そのとおり」と伝えました" : j?.note ? "「違う」と伝え、本当はどうするかを覚えました" : "「違う」と伝えました";
    });
  // 秘書長の振り分けと順番の札(#1348)。「このとおりにする」と「違う」
  const chiefCard = (id: number, action: "apply" | "differ", opts: { to?: string; text?: string } = {}) =>
    act(`card-${id}`, `/api/chat/proposals/${id}`, { action, ...opts }, (data) => {
      const c = data.chief as { outcome?: string; reverted?: boolean; why?: string | null; note?: unknown } | undefined;
      if (action === "apply") return "このとおりにしました";
      if (c?.outcome === "wrong") return c.reverted ? "元に戻し、任せるのをやめました" : `任せるのをやめました。元には戻していません(${c.why ?? "その後に変わっています"})`;
      return c?.note ? "「違う」と伝え、本当はどうするかを覚えました" : "「違う」と伝えました";
    });
  const answerAsk = (id: number, answer: string) =>
    act(`ask-${id}`, `/api/clone/asks/${id}`, { action: "answer", answer }, (data) =>
      data.thinking ? `答えました。${name}が次の質問を考えています` : `答えました。${name}が次から読みます`
    );
  const dismissAsk = (id: number) => act(`ask-${id}`, `/api/clone/asks/${id}`, { action: "dismiss" }, () => null);
  // 「今日はここまで」(#1371)。日本時間の次の日まで、新しい質問を作らない。押し間違えた時は「やっぱり続ける」
  const stopAsks = (stop: boolean) =>
    act("asks-stop", "/api/clone/asks/stop", { stop }, () => (stop ? "今日の質問は、ここまでにしました。明日また聞きます" : "質問を続けます"));

  const keyMissing = state && !state.key.set;
  const stopped = !!state?.spend.stopped;
  const canTalk = !sending && !elsewhere && !keyMissing && !stopped;
  const canSend = (!!text.trim() || attach.any) && !attach.locked && !attach.blocked && canTalk;
  const skills = state?.skills ?? [];
  const live = sending ? liveText : (state?.live?.text ?? "");
  const liveTool = sending ? tool : (state?.live?.tool ?? null);
  const writing = sending || elsewhere;

  return (
    <section
      className={`ai-col ai-chat ${PLACE_CLASS[place]}${wide ? " wide" : ""}`}
      aria-label={name}
      onKeyDown={(e) => {
        // PDF を画面いっぱいに開いた面は、この窓の外に描く。そこで押した Escape では、窓を閉じない
        if (e.key === "Escape" && onClose && e.currentTarget.contains(e.target as Node)) onClose();
      }}
    >
      <div className="ai-chat-head">
        {/* 題と今月の費用は縦に重ねる(#1225 で「頼み」を足し、スマホの幅で × が2行目へ落ちたため) */}
        <div className="ai-chat-titles">
          <h2 className="ai-col-title">{name}</h2>
          {state && (
            <span className={`ai-chat-spend${stopped ? " over" : ""}`} title={`今月 ${state.spend.calls}回`}>
              今月 {state.spend.usd.toFixed(2)} / {state.spend.cap} ドル
            </span>
          )}
        </div>
        {place === "tab" && (
          <button
            type="button"
            className="btn small ai-chat-wide-btn"
            onClick={toggleWide}
            title={wide ? "今日やる・今日・目標の欄を出す" : "上の欄をしまって、話の欄を広げる"}
          >
            {wide ? "上を出す" : "広げる"}
          </button>
        )}
        <button type="button" className="btn small" onClick={() => void newTalk()} disabled={writing || busyIds.has("new") || !state?.conversation}>
          新しい話
        </button>
        {state && (
          <button type="button" className="btn small" aria-expanded={showSkills} onClick={() => setShowSkills((v) => !v)}>
            頼み
          </button>
        )}
        {((state?.key.set && state.key.source === "screen") || state?.speech?.key.set) && (
          <button type="button" className="btn small" aria-expanded={showKey} onClick={() => setShowKey((v) => !v)}>
            鍵
          </button>
        )}
        {onClose && (
          <button type="button" className="btn small" aria-label={`${name}の窓を閉じる`} onClick={onClose}>
            ×
          </button>
        )}
      </div>
      {failed && !state && <div className="ai-empty">読み込めませんでした。電波の良い所で開き直してください</div>}
      {(keyMissing || (showKey && state?.key.source !== "env")) && <KeyBox onDone={() => (setShowKey(false), void load())} hasKey={!!state?.key.set} />}
      {state?.speech && (showSpeechKey || (showKey && state.speech.key.set)) && (
        <SpeechKeyBox info={state.speech} onDone={() => (setShowKey(false), setShowSpeechKey(false), void load())} />
      )}
      {showSkills && state && (
        <SkillBox skills={skills} limits={state.skillLimits ?? { name: 20, steps: 1000, max: 20 }} onChanged={() => void load()} onClose={() => setShowSkills(false)} />
      )}
      {state?.chief && (
        <AsksBox
          asks={state.chief.asks}
          box={state.chief.box && keyMissing ? { ...state.chief.box, stop: null } : state.chief.box}
          max={state.chief.limits.askAnswer}
          busy={busyIds}
          onAnswer={answerAsk}
          onDismiss={dismissAsk}
          onStop={stopAsks}
        />
      )}
      <div ref={logRef} className="ai-chat-log" onScroll={onScroll} aria-live="polite">
        {state?.previous && state.previous.items.length > 0 && (
          <div className="ai-chat-prev">
            <div className="ai-chat-divider">前の話({when(state.previous.startedAt)}〜)</div>
            {state.previous.items.map((it) => (
              <Item
                key={`p-${it.kind}-${it.id}`}
                it={it}
                busy={busyIds}
                onLine={lineToTask}
                onCard={cardToTask}
                onApply={applyCard}
                onSave={saveSkill}
                onEstimates={fillEstimates}
                onDismiss={dismiss}
                onNote={saveNote}
                onJudge={judge}
                onChief={chiefCard}
                judgeMax={state.chief?.limits.judgeAnswer ?? 300}
              />
            ))}
            <div className="ai-chat-divider">ここから新しい話</div>
          </div>
        )}
        {!state?.previous && items.length === 0 && !pendingText && state?.key.set && (
          <div className="ai-empty">
            思いついた事を、そのまま書いてください。{name}がタスクの札を出します。自分の発言も「タスクにする」で1回でタスクになります
          </div>
        )}
        {items.map((it) => (
          <Item
            key={`${it.kind}-${it.id}`}
            it={it}
            busy={busyIds}
            onLine={lineToTask}
            onCard={cardToTask}
            onApply={applyCard}
            onSave={saveSkill}
            onEstimates={fillEstimates}
            onDismiss={dismiss}
            onNote={saveNote}
            onJudge={judge}
            onChief={chiefCard}
            judgeMax={state?.chief?.limits.judgeAnswer ?? 300}
          />
        ))}
        {pendingText && (
          <div className="ai-msg me ai-chat-msg">
            <div className="ai-msg-head">
              <span className="ai-msg-who">あなた</span>
            </div>
            <div className="ai-msg-body">{pendingText}</div>
          </div>
        )}
        {writing && (
          <div className="ai-msg ai ai-chat-msg live">
            <div className="ai-msg-head">
              <span className="ai-msg-who">{name}</span>
            </div>
            {live ? (
              <div className="ai-msg-body">
                <CommentBody text={live} />
              </div>
            ) : null}
            <div className="ai-chat-typing" role="status">
              {liveTool ? (TOOL_LABEL[liveTool] ?? "調べています…") : live ? "" : "考えています…"}
            </div>
          </div>
        )}
        {notices.map((n, i) => (
          <div key={i} className="ai-chat-notice" role="status">
            {n}
          </div>
        ))}
      </div>
      <div className={`ai-chat-compose${attach.dropping ? " dropping" : ""}${voice.active ? " talking" : ""}`} {...(keyMissing || stopped ? {} : attach.drop)}>
        {stopped && <div className="ai-chat-notice">今月の上限({state?.spend.cap}ドル)に近いので止めています。来月の1日に戻ります。自分の発言をタスクにする事はできます</div>}
        {skills.length > 0 && (
          <div className="ai-chat-skill-chips" role="group" aria-label="登録した頼み(押すと書く欄に名前を入れる)">
            {skills.map((sk) => (
              <button
                key={sk.id}
                type="button"
                className="ai-chat-skill-chip"
                disabled={!canTalk}
                title={sk.steps}
                onClick={() => putSkill(sk.name)}
                onPointerDown={(e) => e.preventDefault()}
              >
                {sk.name}
              </button>
            ))}
          </div>
        )}
        <AttachList attach={attach} />
        {voice.active && <VoicePanel voice={voice} />}
        <AutoTextarea
          ref={composeRef}
          value={text}
          onChange={(e) => changeText(e.target.value)}
          onPaste={attach.paste}
          readOnly={attach.locked}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder={keyMissing ? "鍵を入れると話せます" : `${name}に話す(思いついた事をそのまま)`}
          aria-label={`${name}に話す`}
          disabled={!!keyMissing || stopped}
          minHeight={phone ? 44 : 56}
        />
        <div className="ai-chat-send">
          {!keyMissing && !stopped && <AttachButtons attach={attach} what={`${name}への発言`} />}
          <span className="ai-hint">{phone ? "札を押すとタスクになります" : "⌘/Ctrl+Enter で送る。札を押すとタスクになります"}</span>
          {!keyMissing && !stopped && state?.speech && (
            <button
              type="button"
              className="mic-btn"
              aria-label="声で話す"
              title="声で話す(話し終わると送ります)"
              disabled={!canTalk || attach.locked}
              onClick={() => (state.speech?.key.set ? void voice.start() : setShowSpeechKey((v) => !v))}
            >
              <MicIcon />
            </button>
          )}
          <button type="button" className="btn small primary" disabled={!canSend} onClick={() => void send()} onPointerDown={(e) => e.preventDefault()}>
            {attach.locked ? "送信中…" : sending ? "返事を待っています…" : "送る"}
          </button>
        </div>
      </div>
    </section>
  );
}

function Item({
  it,
  busy,
  onLine,
  onCard,
  onApply,
  onSave,
  onEstimates,
  onDismiss,
  onNote,
  onJudge,
  onChief,
  judgeMax,
}: {
  it: ChatItem;
  busy: Set<string>;
  onLine: (id: number) => void;
  onCard: (id: number) => void;
  onApply: (id: number) => void;
  onSave: (id: number) => void;
  onEstimates: (id: number, seqs: number[]) => void;
  onDismiss: (id: number) => void;
  onNote: (id: number) => void;
  onJudge: (id: number, verdict: "agree" | "differ", note?: string) => void;
  onChief: (id: number, action: "apply" | "differ", opts?: { to?: string; text?: string }) => void;
  judgeMax: number;
}) {
  if (it.kind === "route" || it.kind === "order") return <ChiefCard it={it} busy={busy} max={judgeMax} onChief={onChief} />;
  if (it.kind === "growth") return <GrowthLine it={it} />;
  if (it.kind === "ai") return <AiItem it={it} />;
  if (it.kind === "human")
    return (
      <div className="ai-msg me ai-chat-msg">
        <div className="ai-msg-head">
          <span className="ai-msg-who">あなた</span>
          <time dateTime={it.at}>{when(it.at)}</time>
        </div>
        {it.images && it.images.length > 0 && <ChatPhotos images={it.images} />}
        {it.files && it.files.length > 0 && <FileChips files={it.files.map((f, i) => ({ ...f, position: i + 1, url: `/api/chat/files/${f.id}` }))} />}
        {it.text && <div className="ai-msg-body">{it.text}</div>}
        <div className="ai-chat-actions">
          {it.task ? (
            <button type="button" className="ai-link" onClick={() => openTask(it.task!.id)}>
              #{it.task.seq} にしました
            </button>
          ) : it.text.trim() ? (
            <button type="button" className="btn small" disabled={busy.has(`line-${it.id}`)} onClick={() => onLine(it.id)}>
              タスクにする
            </button>
          ) : null}
        </div>
      </div>
    );
  if (it.kind === "estimates") return <EstimatesCard it={it} busy={busy} onApply={onEstimates} onDismiss={onDismiss} />;
  if (it.kind === "judgment") return <JudgmentCard it={it} busy={busy} max={judgeMax} onJudge={onJudge} />;
  if (it.kind === "note") return <NoteCard it={it} busy={busy} onNote={onNote} onDismiss={onDismiss} />;
  if (it.kind === "skill") {
    // 頼みの札(#1225)。同じ名前があれば、手順を「前 → 後」で見比べてから押す
    const key = `card-${it.id}`;
    const fix = it.oldSteps !== null;
    return (
      <div className={`ai-chat-card skill${it.applied ? " done" : ""}${it.dismissed ? " dismissed" : ""}`}>
        <div className="ai-chat-card-head">
          <span className="ai-chat-card-tag">頼みの札</span>
          <span className="ai-chat-card-who">『{it.name}』</span>
        </div>
        <div className="ai-chat-card-title">{fix ? "頼みを直しますか" : "頼みに登録しますか"}</div>
        {fix ? (
          <div className="ai-chat-skill-diff" aria-label="変わる手順">
            <div className="ai-chat-change-label">前の手順</div>
            <div className="ai-chat-skill-steps old">{it.oldSteps}</div>
            <div className="ai-chat-change-label">新しい手順</div>
            <div className="ai-chat-skill-steps">{it.steps}</div>
          </div>
        ) : (
          <div className="ai-chat-skill-steps">{it.steps}</div>
        )}
        <div className="ai-chat-actions">
          {it.applied ? (
            <span className="ai-hint">{fix ? "直しました" : "登録しました"}</span>
          ) : it.dismissed ? (
            <span className="ai-hint">外しました</span>
          ) : (
            <>
              <button type="button" className="btn small primary" disabled={busy.has(key)} onClick={() => onSave(it.id)}>
                {fix ? "直す" : "登録する"}
              </button>
              <button type="button" className="btn small" disabled={busy.has(key)} onClick={() => onDismiss(it.id)}>
                外す
              </button>
            </>
          )}
        </div>
      </div>
    );
  }
  if (it.kind === "change") {
    const key = `card-${it.id}`;
    // 現況の札(#1531)。直す札の形で残すが、押すと今日やるの行に1行出るだけなので、呼び名を分ける
    const status = it.lines.length > 0 && it.lines.every((l) => l.field === "today_status");
    return (
      <div className={`ai-chat-card change${it.applied ? " done" : ""}${it.dismissed ? " dismissed" : ""}`}>
        <div className="ai-chat-card-head">
          <span className="ai-chat-card-tag">{status ? "現況の札" : "直す札"}</span>
          <span className="ai-chat-card-who">#{it.seq}</span>
        </div>
        <div className="ai-chat-card-title">{it.title}</div>
        {it.lines.length > 0 && (
          <ul className="ai-chat-change" aria-label="変わる所">
            {it.lines.map((l) => (
              <li key={l.field}>
                <span className="ai-chat-change-label">{l.label}</span> {l.fromText} → <b>{l.toText}</b>
              </li>
            ))}
          </ul>
        )}
        {it.comment && (
          <details className="ai-chat-card-desc">
            <summary>足すコメント</summary>
            <CommentBody text={it.comment} />
          </details>
        )}
        <div className="ai-chat-actions">
          {it.applied ? (
            it.task ? (
              <button type="button" className="ai-link" onClick={() => openTask(it.task!.id)}>
                {status ? `#${it.seq} の現況を書きました` : `#${it.seq} を直しました`}
              </button>
            ) : (
              <span className="ai-hint">{status ? "書きました" : "直しました"}</span>
            )
          ) : it.dismissed ? (
            <span className="ai-hint">外しました</span>
          ) : (
            <>
              <button type="button" className="btn small primary" disabled={busy.has(key)} onClick={() => onApply(it.id)}>
                {status ? "書く" : "直す"}
              </button>
              <button type="button" className="btn small" disabled={busy.has(key)} onClick={() => onDismiss(it.id)}>
                外す
              </button>
            </>
          )}
        </div>
      </div>
    );
  }
  // 時刻(#1510)があれば、やる日に時刻を足して出す
  const doDay = it.timeStart
    ? `${md(it.timeStart.slice(0, 10))} ${it.timeStart.slice(11, 16)}〜${it.timeEnd ? it.timeEnd.slice(11, 16) : ""} にやる`
    : it.scheduledDate && `${md(it.scheduledDate)} にやる`;
  const dates = [doDay, it.dueDate && `${md(it.dueDate)} まで`, it.estimateMin && `見積もり ${it.estimateMin}分`]
    .filter(Boolean)
    .join("・");
  const key = `card-${it.id}`;
  return (
    <div className={`ai-chat-card${it.task ? " done" : ""}${it.dismissed ? " dismissed" : ""}`}>
      <div className="ai-chat-card-head">
        <span className="ai-chat-card-tag">札</span>
        <span className="ai-chat-card-who">{it.assigneeLabel}</span>
        {dates && <span className="ai-chat-card-when">{dates}</span>}
      </div>
      <div className="ai-chat-card-title">{it.title}</div>
      {it.description && (
        <details className="ai-chat-card-desc">
          <summary>説明</summary>
          <CommentBody text={it.description} />
        </details>
      )}
      {!!(it.photos || it.files) && !it.dismissed && (
        <div className="ai-chat-card-photos">
          {it.task ? `${attachedWords(it.photos, it.files)}を付けました` : `押すと、${attachedWords(it.photos, it.files)}も付けます`}
        </div>
      )}
      <div className="ai-chat-actions">
        {it.task ? (
          <button type="button" className="ai-link" onClick={() => openTask(it.task!.id)}>
            #{it.task.seq} にしました
          </button>
        ) : it.dismissed ? (
          <span className="ai-hint">外しました</span>
        ) : (
          <>
            <button type="button" className="btn small primary" disabled={busy.has(key)} onClick={() => onCard(it.id)}>
              タスクにする
            </button>
            <button type="button" className="btn small" disabled={busy.has(key)} onClick={() => onDismiss(it.id)}>
              外す
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** 秘書の返事(#1371。前の受付の返事)。名前は呼び名 */
function AiItem({ it }: { it: Extract<ChatItem, { kind: "ai" }> }) {
  const name = useSecretaryName();
  return (
    <div className="ai-msg ai ai-chat-msg">
      <div className="ai-msg-head">
        <span className="ai-msg-who">{name}</span>
        <time dateTime={it.at}>{when(it.at)}</time>
      </div>
      <div className="ai-msg-body">
        <CommentBody text={it.text} />
      </div>
    </div>
  );
}

/** 育ちの1行(#1371)。合った割合が上がった週と、新しく任された種類。押す物は無い。通知は送らない */
function GrowthLine({ it }: { it: Extract<ChatItem, { kind: "growth" }> }) {
  const name = useSecretaryName();
  return (
    <div className="ai-chat-growth" role="note" data-growth={it.id}>
      <span className="ai-chat-growth-tag">{name}の育ち</span>
      <span className="ai-chat-growth-text">{it.text}</span>
      <time dateTime={it.at}>{when(it.at)}</time>
    </div>
  );
}

/** 覚える札(#1336)。押すと、人間の言葉として、秘書が窓でも窓の外でも読む決まりになる */
function NoteCard({
  it,
  busy,
  onNote,
  onDismiss,
}: {
  it: Extract<ChatItem, { kind: "note" }>;
  busy: Set<string>;
  onNote: (id: number) => void;
  onDismiss: (id: number) => void;
}) {
  const name = useSecretaryName();
  const key = `card-${it.id}`;
  return (
    <div className={`ai-chat-card note${it.applied ? " done" : ""}${it.dismissed ? " dismissed" : ""}`}>
      <div className="ai-chat-card-head">
        <span className="ai-chat-card-tag">覚える札</span>
      </div>
      <div className="ai-chat-card-title">{it.text}</div>
      <div className="ai-chat-card-why">訳: {it.why}</div>
      <div className="ai-chat-actions">
        {it.applied ? (
          <span className="ai-hint">覚えました。{name}の画面の「採った決まり」に出ます</span>
        ) : it.dismissed ? (
          <span className="ai-hint">外しました</span>
        ) : (
          <>
            <button type="button" className="btn small primary" disabled={busy.has(key)} onClick={() => onNote(it.id)}>
              覚える
            </button>
            <button type="button" className="btn small" disabled={busy.has(key)} onClick={() => onDismiss(it.id)}>
              外す
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * 秘書の判断の札(#1336)。人間ならどう決めるかを、秘書が示す。札は何も変えない。
 * 「そのとおり」で確かめる。「違う」は「本当はどうしますか」の欄を開き、書いて(書かなくても)送る。書いた文は決まりになる
 */
function JudgmentCard({
  it,
  busy,
  max,
  onJudge,
}: {
  it: Extract<ChatItem, { kind: "judgment" }>;
  busy: Set<string>;
  max: number;
  onJudge: (id: number, verdict: "agree" | "differ", note?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const name = useSecretaryName();
  const key = `card-${it.id}`;
  const over = chars(text) > max;
  return (
    <div className={`ai-chat-card judgment${it.verdict ? " done" : ""}`}>
      <div className="ai-chat-card-head">
        <span className="ai-chat-card-tag chief">{name}の判断</span>
        <span className="ai-chat-card-who">{it.what}</span>
      </div>
      <div className="ai-chat-card-title">{it.pick}</div>
      <div className="ai-chat-card-why">訳: {it.why}</div>
      {it.verdict ? (
        <div className="ai-chat-actions">
          <span className="ai-hint">
            {it.verdict === "agreed" ? "「そのとおり」と答えました" : it.answer ? `「違う」と答えました。本当は: ${it.answer}` : "「違う」と答えました"}
          </span>
        </div>
      ) : open ? (
        <div className="ai-chat-judge-form">
          <label className="ai-chat-skill-field" htmlFor={`judge-${it.id}`}>
            <span>本当はどうしますか(書かなくても送れます)</span>
            <span className={`ai-chat-skill-count${over ? " over" : ""}`}>
              {chars(text)}/{max}
            </span>
          </label>
          <AutoTextarea id={`judge-${it.id}`} value={text} onChange={(e) => setText(e.target.value)} placeholder="例: 土曜の午前は家の用事を先にする" minHeight={44} />
          <div className="ai-chat-actions">
            <button type="button" className="btn small primary" disabled={busy.has(key) || over} onClick={() => onJudge(it.id, "differ", text)}>
              「違う」と送る
            </button>
            <button type="button" className="btn small" disabled={busy.has(key)} onClick={() => setOpen(false)}>
              やめる
            </button>
          </div>
        </div>
      ) : (
        <div className="ai-chat-actions">
          <button type="button" className="btn small primary" disabled={busy.has(key)} onClick={() => onJudge(it.id, "agree")}>
            そのとおり
          </button>
          <button type="button" className="btn small" disabled={busy.has(key)} onClick={() => setOpen(true)}>
            違う
          </button>
        </div>
      )}
    </div>
  );
}

const CHIEF_DONE: Record<ChiefOutcome, (name: string) => string> = {
  used: () => "このとおりにしました",
  edited: () => "変えて当てました",
  differed: () => "「違う」と答えました(変えていません)",
  direct: (name) => `任されているので、${name}が当てました`,
  wrong: () => "「違う」で戻し、任せるのをやめました",
};

/**
 * 秘書長の振り分けと順番の札(#1348)。「秘書長が決めた」の印を出す。「このとおりにする」は人間の操作。
 * 「違う」は「本当はどうしますか」の欄を開く(書かなくても送れる。書いた文は決まりになる)。
 * 任されて秘書長が当てた札にも「違う」を出す。押すと元に戻し、その種類を任せるのをやめる
 */
function ChiefCard({
  it,
  busy,
  max,
  onChief,
}: {
  it: Extract<ChatItem, { kind: "route" | "order" }>;
  busy: Set<string>;
  max: number;
  onChief: (id: number, action: "apply" | "differ", opts?: { to?: string; text?: string }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [to, setTo] = useState(it.kind === "route" ? it.to : "");
  const name = useSecretaryName();
  const key = `card-${it.id}`;
  const over = chars(text) > max;
  const pending = it.outcome === null;
  const canDiffer = pending || it.outcome === "direct";
  // 札を出した後にタスクが変わり、押しても渡せない振り分けの札。訳を出し、「このとおりにする」は出さない
  const stale = pending && it.kind === "route" ? it.stale : null;
  return (
    <div className={`ai-chat-card chief-card ${it.kind}${pending || it.outcome === "direct" ? "" : " done"}`}>
      <div className="ai-chat-card-head">
        <span className="ai-chat-card-tag chief">{name}が決めた</span>
        <span className="ai-chat-card-who">{it.kind === "route" ? `振り分け #${it.seq}` : "順番"}</span>
      </div>
      {it.kind === "route" ? (
        <>
          <div className="ai-chat-card-title">{it.title}</div>
          {pending && it.choices && it.choices.length > 1 ? (
            <label className="ai-chat-route-to">
              渡す先
              <select value={to} onChange={(e) => setTo(e.target.value)} disabled={busy.has(key)}>
                {it.choices.map((c) => (
                  <option key={c.to} value={c.to}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <div className="ai-chat-route-to">渡す先: {it.choices?.find((c) => c.to === (it.appliedTo ?? it.to))?.label ?? it.toLabel}</div>
          )}
        </>
      ) : (
        <ul className="ai-chat-change" aria-label="変わる優先度">
          {it.rows.map((r) => (
            <li key={r.seq}>
              #{r.seq} {r.title}: {r.from === null ? "なし" : `P${r.from}`} → <b>P{r.to}</b>
              {r.result === "skipped" && <span className="ai-hint">(AI の担当でなくなったので飛ばした)</span>}
            </li>
          ))}
        </ul>
      )}
      <div className="ai-chat-card-why">訳: {it.why}</div>
      {open ? (
        <div className="ai-chat-judge-form">
          <label className="ai-chat-skill-field" htmlFor={`chief-${it.id}`}>
            <span>本当はどうしますか(書かなくても送れます)</span>
            <span className={`ai-chat-skill-count${over ? " over" : ""}`}>
              {chars(text)}/{max}
            </span>
          </label>
          <AutoTextarea id={`chief-${it.id}`} value={text} onChange={(e) => setText(e.target.value)} placeholder="例: 調べ物は事業AI に渡す" minHeight={44} />
          <div className="ai-chat-actions">
            <button type="button" className="btn small primary" disabled={busy.has(key) || over} onClick={() => onChief(it.id, "differ", { text })}>
              「違う」と送る
            </button>
            <button type="button" className="btn small" disabled={busy.has(key)} onClick={() => setOpen(false)}>
              やめる
            </button>
          </div>
        </div>
      ) : (
        <div className="ai-chat-actions">
          {!pending && (
            <span className="ai-hint">
              {it.outcome === "wrong" && it.revertNote ? `「違う」と答え、任せるのをやめました。元には戻していません(${it.revertNote})` : CHIEF_DONE[it.outcome!](name)}
              {it.answer ? `。本当は: ${it.answer}` : ""}
            </span>
          )}
          {stale && <span className="ai-hint">渡せません: {stale}。札を出した後に、タスクが変わりました。閉じる時は「違う」を押します</span>}
          {pending && !stale && (
            <button
              type="button"
              className="btn small primary"
              disabled={busy.has(key)}
              onClick={() => onChief(it.id, "apply", it.kind === "route" && to !== it.to ? { to } : {})}
            >
              このとおりにする
            </button>
          )}
          {canDiffer && (
            <button type="button" className="btn small" disabled={busy.has(key)} onClick={() => setOpen(true)}>
              {it.outcome === "direct" ? "違う(戻す)" : "違う"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** 秘書からの質問の欄を開いたままにするか(端末に覚える。#1342) */
const ASKS_OPEN_KEY = "chief-asks-open";

/**
 * 秘書からの質問(#1336・#1371)。秘書が、あなたの決め方で分からない所を聞く。窓の上に出す。
 * 選択肢を押すか、書いて答える。答えは決まりになり、秘書が次から読む。「今は答えない」で閉じる(決まりは作らない)。
 * はじめは1行にたたむ。開くと、1つずつ出す(#1342)。前は全部を並べて欄の中を動かしたので、スマホでは欄が画面の半分を取り、
 * 選択肢が途中で切れて「見づらすぎる」と言われた。
 * 1日の数は決めない(#1371)。答えると、秘書がまだ確かめたい事があれば、次の質問がすぐ来る(来るまで「考えています」)。
 * 「今日はここまで」で、日本時間の次の日まで止まる(押し間違えた時は「やっぱり続ける」)。費用の上限で止めている時は、その事を出す
 */
function AsksBox({
  asks,
  box,
  max,
  busy,
  onAnswer,
  onDismiss,
  onStop,
}: {
  asks: AskView[];
  box?: AsksBoxState;
  max: number;
  busy: Set<string>;
  onAnswer: (id: number, answer: string) => void;
  onDismiss: (id: number) => void;
  onStop: (stop: boolean) => void;
}) {
  const name = useSecretaryName();
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  // この窓で答えたか。続けて聞いた後の「今はこれで十分」は、答えた時だけ出す(1日じゅう出さない)
  const [answered, setAnswered] = useState(false);
  useEffect(() => {
    try {
      setOpen(localStorage.getItem(ASKS_OPEN_KEY) === "1");
    } catch {
      // 覚えられない端末は、たたんだまま
    }
  }, []);
  const toggle = (v: boolean) => {
    setOpen(v);
    try {
      if (v) localStorage.setItem(ASKS_OPEN_KEY, "1");
      else localStorage.removeItem(ASKS_OPEN_KEY);
    } catch {
      // 覚えられなくても、その場は開け閉めできる
    }
  };
  const answer = (id: number, text: string) => {
    setAnswered(true);
    onAnswer(id, text);
  };
  const title = `${name}からの質問`;
  const stopBusy = busy.has("asks-stop");
  if (box?.stoppedToday) {
    return (
      <section className="ai-chat-asks folded line" aria-label={title} data-asks="stopped">
        <span className="ai-chat-asks-note">今日の質問は、ここまでにしました。明日また聞きます</span>
        <button type="button" className="btn small ghost" disabled={stopBusy} onClick={() => onStop(false)}>
          やっぱり続ける
        </button>
      </section>
    );
  }
  if (asks.length === 0) {
    if (box?.thinking) {
      return (
        <section className="ai-chat-asks folded line" aria-label={title} data-asks="thinking">
          <span className="ai-chat-asks-note" role="status">
            {name}が次の質問を考えています…
          </span>
          <button type="button" className="btn small ghost" disabled={stopBusy} onClick={() => onStop(true)}>
            今日はここまで
          </button>
        </section>
      );
    }
    if (box?.stop) {
      return (
        <section className="ai-chat-asks folded line" aria-label={title} data-asks="stop">
          <span className="ai-chat-asks-note">{name}は質問を止めています: {box.stop}</span>
        </section>
      );
    }
    if (box?.done && answered) {
      return (
        <section className="ai-chat-asks folded line" aria-label={title} data-asks="done">
          <span className="ai-chat-asks-note" role="status">
            {name}は、今はこれで十分です。聞きたい事ができたら、また聞きます
          </span>
        </section>
      );
    }
    return null;
  }
  const i = Math.min(at, asks.length - 1);
  const ask = asks[i];
  if (!open) {
    return (
      <section className="ai-chat-asks folded" aria-label={title}>
        <button type="button" className="ai-chat-asks-bar" aria-expanded={false} onClick={() => toggle(true)}>
          <span className="ai-chat-asks-title">
            {title}({asks.length})
          </span>
          <span className="ai-chat-asks-open">開く</span>
        </button>
      </section>
    );
  }
  return (
    <section className="ai-chat-asks" aria-label={title}>
      <div className="ai-chat-asks-head">
        <h3 className="ai-chat-asks-title">
          {title}({asks.length})
        </h3>
        {asks.length > 1 && (
          <span className="ai-chat-asks-pager">
            <button type="button" className="btn small ghost" aria-label="前の質問" disabled={i === 0} onClick={() => setAt(i - 1)}>
              ‹
            </button>
            <span className="ai-chat-asks-pos">
              {i + 1}/{asks.length}
            </span>
            <button type="button" className="btn small ghost" aria-label="次の質問" disabled={i >= asks.length - 1} onClick={() => setAt(i + 1)}>
              ›
            </button>
          </span>
        )}
        <button type="button" className="btn small ghost" aria-expanded onClick={() => toggle(false)}>
          たたむ
        </button>
      </div>
      <ul className="ai-chat-asks-list">
        <AskItem key={ask.id} ask={ask} max={max} busy={busy.has(`ask-${ask.id}`)} onAnswer={answer} onDismiss={onDismiss} onStop={stopBusy ? undefined : () => onStop(true)} />
      </ul>
    </section>
  );
}

function AskItem({
  ask,
  max,
  busy,
  onAnswer,
  onDismiss,
  onStop,
}: {
  ask: AskView;
  max: number;
  busy: boolean;
  onAnswer: (id: number, answer: string) => void;
  onDismiss: (id: number) => void;
  /** 「今日はここまで」(#1371)。押している間は無い */
  onStop?: () => void;
}) {
  const [text, setText] = useState("");
  const over = chars(text) > max;
  return (
    <li className="ai-chat-ask" data-ask={ask.id}>
      {/* 文の中のタスクの番号は、押すとそのタスクが開く。横に短い題名も出す(#1429) */}
      <div className="ai-chat-ask-text">
        <TextWithTaskRefs text={ask.text} refs={ask.refs} />
      </div>
      <div className="ai-chat-ask-why">
        聞く訳: <TextWithTaskRefs text={ask.why} refs={ask.refs} />
      </div>
      {ask.options.length > 0 && (
        <div className="ai-chat-ask-options" role="group" aria-label="選択肢">
          {ask.options.map((o) => (
            <button key={o} type="button" className="btn small" disabled={busy} onClick={() => onAnswer(ask.id, o)}>
              {o}
            </button>
          ))}
        </div>
      )}
      <div className="ai-chat-ask-free">
        <input
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={ask.options.length ? "ほかの答えを書く" : "答えを書く"}
          aria-label={`「${ask.text.slice(0, 20)}」への答え`}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing && !busy && text.trim() && !over) onAnswer(ask.id, text);
          }}
        />
        <button type="button" className="btn small primary" disabled={busy || !text.trim() || over} onClick={() => onAnswer(ask.id, text)}>
          答える
        </button>
      </div>
      <div className="ai-chat-actions">
        {over && <span className="ai-hint">{max}字までです</span>}
        <button type="button" className="btn small ghost" disabled={busy} onClick={() => onDismiss(ask.id)}>
          今は答えない
        </button>
        <button type="button" className="btn small ghost ai-chat-asks-stop" disabled={busy || !onStop} onClick={() => onStop?.()}>
          今日はここまで
        </button>
      </div>
    </li>
  );
}

/** 見積もりの札(#1245)の行の、押した後の結果 */
function estimateNote(r: EstimateRowView): string {
  if (r.result === "set") return "付けました";
  if (r.result === "unchecked") return "選ばなかったので、付けていません";
  if (r.result === "estimated") return `もう ${r.had}分 があったので、そのままです`;
  if (r.result === "missing") return "タスクが見つからず、飛ばしました";
  return "";
}

/**
 * 見積もりの札(#1245)。行ごとに選べる(はじめは全部を選んである)。「選んだ物に付ける」で、選んだ行だけに付く。
 * 押した後は、行ごとにどうなったかを出す
 */
function EstimatesCard({
  it,
  busy,
  onApply,
  onDismiss,
}: {
  it: Extract<ChatItem, { kind: "estimates" }>;
  busy: Set<string>;
  onApply: (id: number, seqs: number[]) => void;
  onDismiss: (id: number) => void;
}) {
  const [off, setOff] = useState<Set<number>>(new Set());
  const key = `card-${it.id}`;
  const open = !it.applied && !it.dismissed;
  const picked = it.rows.filter((r) => !off.has(r.seq)).map((r) => r.seq);
  const toggle = (seq: number) =>
    setOff((s) => {
      const n = new Set(s);
      if (n.has(seq)) n.delete(seq);
      else n.add(seq);
      return n;
    });
  const set = it.rows.filter((r) => r.result === "set").length;
  return (
    <div className={`ai-chat-card estimates${it.applied ? " done" : ""}${it.dismissed ? " dismissed" : ""}`}>
      <div className="ai-chat-card-head">
        <span className="ai-chat-card-tag">見積もりの札</span>
        <span className="ai-chat-card-who">{it.rows.length}件</span>
      </div>
      <div className="ai-chat-card-title">見積もりをまとめて付けますか</div>
      <ul className="ai-chat-est" aria-label="付ける見積もり">
        {it.rows.map((r) => {
          const body = (
            <span className="ai-chat-est-text">
              #{r.seq} {r.title}: <b>{r.minutes}分</b>
            </span>
          );
          return (
            <li key={r.seq} className={r.result ? `ai-chat-est-row ${r.result}` : "ai-chat-est-row"}>
              {open ? (
                <label>
                  <input type="checkbox" checked={!off.has(r.seq)} disabled={busy.has(key)} onChange={() => toggle(r.seq)} />
                  {body}
                </label>
              ) : (
                <>
                  {body}
                  {r.result && <span className="ai-chat-est-note">{estimateNote(r)}</span>}
                </>
              )}
            </li>
          );
        })}
      </ul>
      <div className="ai-chat-actions">
        {it.applied ? (
          <span className="ai-hint">{set}件に付けました</span>
        ) : it.dismissed ? (
          <span className="ai-hint">外しました</span>
        ) : (
          <>
            <button type="button" className="btn small primary" disabled={busy.has(key) || picked.length === 0} onClick={() => onApply(it.id, picked)}>
              選んだ物に付ける
            </button>
            <button type="button" className="btn small" disabled={busy.has(key)} onClick={() => onDismiss(it.id)}>
              外す
            </button>
          </>
        )}
      </div>
    </div>
  );
}

const attachedWords = (photos = 0, files = 0) => [photos ? `写真 ${photos}枚` : "", files ? `ファイル ${files}個` : ""].filter(Boolean).join("と");

/** 発言に添えた写真(#1177)。押すと、大きく開く */
function ChatPhotos({ images }: { images: { id: string; width: number | null; height: number | null }[] }) {
  return (
    <ul className="ai-chat-photos" aria-label={`添えた写真 ${images.length}枚`}>
      {images.map((img, i) => (
        <li key={img.id}>
          <a href={`/api/chat/images/${img.id}`} target="_blank" rel="noopener">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/api/chat/images/${img.id}`} alt={`添えた写真 ${i + 1}`} loading="lazy" width={img.width ?? undefined} height={img.height ?? undefined} />
          </a>
        </li>
      ))}
    </ul>
  );
}

/**
 * API の鍵を入れる欄。鍵は Claude Console(console.anthropic.com)で人間が作る。
 * 入れた鍵の文字は、二度と画面に出さない
 */
function KeyBox({ onDone, hasKey }: { onDone: () => void; hasKey: boolean }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async (value: string | null) => {
    setBusy(true);
    try {
      const data = await postJson("/api/chat/key", { key: value });
      setKey("");
      showToast({ text: typeof data.warning === "string" ? data.warning : value ? "鍵を入れました" : "鍵を外しました" });
      onDone();
    } catch (e) {
      showToast({ text: e instanceof Error ? e.message : "入れられませんでした", tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="ai-chat-key">
      {!hasKey && (
        <ol>
          <li>パソコンかスマホで、Claude Console(console.anthropic.com)を開く</li>
          <li>API Keys で鍵を1本作る。Workspace は「Default」など1つを選ぶ。出た鍵(sk-ant- で始まる)をコピーする</li>
          <li>下の欄に貼って「入れる」を押す。鍵が使えるかを、その場で確かめます</li>
        </ol>
      )}
      <div className="ai-chat-key-row">
        <input
          type="password"
          autoComplete="off"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder={hasKey ? "新しい鍵を貼る" : "sk-ant-..."}
          aria-label="Claude の API の鍵"
        />
        <button type="button" className="btn small primary" disabled={!key.trim() || busy} onClick={() => void save(key)}>
          入れる
        </button>
        {hasKey && (
          <button type="button" className="btn small" disabled={busy} onClick={() => void save(null)}>
            外す
          </button>
        )}
      </div>
      <div className="ai-hint">鍵の文字は、ここに二度と出しません。チャットやタスクにも書かないでください</div>
    </div>
  );
}

/** 名前と手順の欄(足す・直すで同じ形)。字の数と上限を出し、越えたら目立たせる */
function SkillFields({
  name,
  steps,
  limits,
  onName,
  onSteps,
  idPrefix,
}: {
  name: string;
  steps: string;
  limits: SkillLimits;
  onName: (v: string) => void;
  onSteps: (v: string) => void;
  idPrefix: string;
}) {
  const n = chars(name);
  const st = chars(steps);
  return (
    <>
      <label className="ai-chat-skill-field" htmlFor={`${idPrefix}-name`}>
        <span>名前(送る言葉)</span>
        <span className={`ai-chat-skill-count${n > limits.name ? " over" : ""}`}>
          {n}/{limits.name}
        </span>
      </label>
      <input id={`${idPrefix}-name`} type="text" value={name} onChange={(e) => onName(e.target.value)} placeholder="例: 夜の部" autoComplete="off" />
      <label className="ai-chat-skill-field" htmlFor={`${idPrefix}-steps`}>
        <span>手順(秘書がこのとおりに動く)</span>
        <span className={`ai-chat-skill-count${st > limits.steps ? " over" : ""}`}>
          {st}/{limits.steps}
        </span>
      </label>
      <AutoTextarea
        id={`${idPrefix}-steps`}
        value={steps}
        onChange={(e) => onSteps(e.target.value)}
        placeholder="例: 今日と明日の予定と期限を読む。期限が近い物か、すぐ終わる物を3〜4個選ぶ。重い物は後の日へ動かす案を出す"
        minHeight={72}
      />
    </>
  );
}

const fits = (name: string, steps: string, limits: SkillLimits) => chars(name) > 0 && chars(name) <= limits.name && chars(steps) > 0 && chars(steps) <= limits.steps;

/**
 * 頼みの欄(#1225)。登録した頼みの一覧(直す・消す)と、足す欄。
 * 消す時は、この欄の中で確かめる(このアプリでは window.confirm が出ない)
 */
function SkillBox({ skills, limits, onChanged, onClose }: { skills: SkillView[]; limits: SkillLimits; onChanged: () => void; onClose: () => void }) {
  const [name, setName] = useState("");
  const [steps, setSteps] = useState("");
  const [editing, setEditing] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const [editSteps, setEditSteps] = useState("");
  const [confirming, setConfirming] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const call = async (url: string, method: string, body: unknown, done: string): Promise<boolean> => {
    setBusy(true);
    try {
      const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `できませんでした(${res.status})`);
      showToast({ text: done });
      onChanged();
      return true;
    } catch (e) {
      showToast({ text: e instanceof Error ? e.message : "できませんでした", tone: "error" });
      return false;
    } finally {
      setBusy(false);
    }
  };
  const add = async () => {
    if (await call("/api/chat/skills", "POST", { name, steps }, `頼み『${name.trim()}』を足しました`)) {
      setName("");
      setSteps("");
    }
  };
  const startEdit = (s: SkillView) => {
    setConfirming(null);
    setEditing(s.id);
    setEditName(s.name);
    setEditSteps(s.steps);
  };
  const saveEdit = async (id: number) => {
    if (await call(`/api/chat/skills/${id}`, "PATCH", { name: editName, steps: editSteps }, `頼み『${editName.trim()}』を直しました`)) setEditing(null);
  };
  const remove = async (s: SkillView) => {
    if (await call(`/api/chat/skills/${s.id}`, "DELETE", undefined, `頼み『${s.name}』を消しました`)) setConfirming(null);
  };
  const full = skills.length >= limits.max;
  return (
    <div className="ai-chat-skills" role="region" aria-label="頼み">
      <div className="ai-chat-skills-head">
        <span className="ai-hint">よく頼む事を、名前と手順で残します。名前を送るか、書く欄の上のボタンを押すと、秘書が手順どおりに動きます。言い換えでも通じます</span>
        <button type="button" className="btn small" onClick={onClose}>
          閉じる
        </button>
      </div>
      {skills.length > 0 && (
        <ul className="ai-chat-skill-list">
          {skills.map((s) => (
            <li key={s.id} className="ai-chat-skill-item">
              {editing === s.id ? (
                <div className="ai-chat-skill-form">
                  <SkillFields name={editName} steps={editSteps} limits={limits} onName={setEditName} onSteps={setEditSteps} idPrefix={`skill-${s.id}`} />
                  <div className="ai-chat-skill-btns">
                    <button type="button" className="btn small primary" disabled={busy || !fits(editName, editSteps, limits)} onClick={() => void saveEdit(s.id)}>
                      直す
                    </button>
                    <button type="button" className="btn small" disabled={busy} onClick={() => setEditing(null)}>
                      やめる
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="ai-chat-skill-name">{s.name}</div>
                  <div className="ai-chat-skill-steps">{s.steps}</div>
                  {confirming === s.id ? (
                    <div className="ai-confirm" role="group" aria-label={`『${s.name}』を消すかの確かめ`}>
                      <span>『{s.name}』を消しますか。元には戻せません</span>
                      <span className="ai-chat-skill-btns">
                        <button type="button" className="btn small danger" disabled={busy} onClick={() => void remove(s)}>
                          消す
                        </button>
                        <button type="button" className="btn small" disabled={busy} onClick={() => setConfirming(null)}>
                          やめる
                        </button>
                      </span>
                    </div>
                  ) : (
                    <div className="ai-chat-skill-btns">
                      <button type="button" className="btn small" disabled={busy} onClick={() => startEdit(s)}>
                        直す
                      </button>
                      <button type="button" className="btn small" disabled={busy} onClick={() => (setEditing(null), setConfirming(s.id))}>
                        消す
                      </button>
                    </div>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {full ? (
        <div className="ai-hint">頼みは{limits.max}個まで登録できます。足すには、使わない頼みを消してください</div>
      ) : (
        <div className="ai-chat-skill-form add">
          <SkillFields name={name} steps={steps} limits={limits} onName={setName} onSteps={setSteps} idPrefix="skill-new" />
          <div className="ai-chat-skill-btns">
            <span className="ai-hint">
              {skills.length}/{limits.max}個
            </span>
            <button type="button" className="btn small primary" disabled={busy || !fits(name, steps, limits)} onClick={() => void add()}>
              足す
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
