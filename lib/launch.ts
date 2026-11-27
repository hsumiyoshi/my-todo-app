/**
 * ホーム画面アプリを開いた時に、ホーム(ホライズン)から始めるかの決まり(#359・#906 の A1・A2)。
 * iPhone はアプリを開き直すと、前に開いていた画面(Todo など)を出し、マニフェストの start_url(/)を使わない。
 *
 * #906 の A1: 前は、部品(LaunchHome)が画面を描いた後に移していたので、Todo の画面が一瞬出てからホームへ移った。
 * 頭の短いスクリプト(LAUNCH_BOOT)で、描く前に決めて移す。
 * #906 の A2: AI 画面で閉じても、30分後に開くとホームへ戻った。AI 画面は、その日の最初に開いた時だけホームへ移す。
 *
 * 決まり(launchGoesHome):
 * - そのままにする: 30分以内の開き直し・通知から開いた時(src)・ホーム・今日の始め・写真の取り込み・ログイン・タスクの画面
 * - AI 画面: その日(日本の日付)の最初に開いた時だけ、ホームへ移す
 * - ほかの画面: ホームへ移す
 * 端末の部品とサーバーの部品の両方から読むので、DB を読む物は import しない
 */

/** 1回の利用の続きとみなす間(components/visit.ts と同じ) */
export const NEW_VISIT_MS = 30 * 60_000;
/** 今の画面と1回の利用の印(components/visit.ts がタブの中に持つ) */
export const VISIT_STATE_KEY = "pagelog-state";
/** 最後にアプリを開いた日(日本の日付 YYYY-MM-DD)。端末に持つ */
export const LAUNCH_DAY_KEY = "launch-day";
/** 開いた時に、その画面のままにする道 */
export const LAUNCH_KEEP = /^\/($|start$|capture$|login$|tasks\/)/;

export interface LaunchInput {
  path: string;
  /** 通知から開いた(URL に src がある) */
  hasSrc: boolean;
  /** 30分以内の開き直し */
  resumed: boolean;
  /** 前に開いた日(無ければ null) */
  lastDay: string | null;
  /** 今日(日本の日付) */
  today: string;
}

export function launchGoesHome(o: LaunchInput): boolean {
  if (LAUNCH_KEEP.test(o.path) || o.hasSrc || o.resumed) return false;
  if (o.path === "/ai") return o.lastDay !== o.today;
  return true;
}

/**
 * 頭で動かす短いスクリプト。ホーム画面アプリ(standalone)の時だけ、launchGoesHome と同じ決まりで、描く前にホームへ移す。
 * 移す時は、移り終わるまでの間に何か描かれても見えないよう、画面を隠す(移った先は新しい画面なので、隠したままにならない)。
 * 開いた日を端末に残す。失敗しても、何もしない(画面はそのまま出る)。tests/launch906.test.ts が、launchGoesHome と同じ答えかを確かめる
 */
export const LAUNCH_BOOT = `try{(function(){
var w=window,n=w.navigator,l=w.location;
if(!(w.matchMedia("(display-mode: standalone)").matches||n.standalone===true))return;
var now=Date.now(),today=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Tokyo"}).format(now);
var last=null;try{last=w.localStorage.getItem("${LAUNCH_DAY_KEY}");w.localStorage.setItem("${LAUNCH_DAY_KEY}",today)}catch(e){}
var st=null;try{st=JSON.parse(w.sessionStorage.getItem("${VISIT_STATE_KEY}")||"null")}catch(e){}
var resumed=!!(st&&typeof st.seen==="number"&&now-st.seen<=${NEW_VISIT_MS});
var path=l.pathname.replace(/\\/+$/,"")||"/";
var hasSrc=new URLSearchParams(l.search).has("src");
var keep=new RegExp(${JSON.stringify(LAUNCH_KEEP.source)});
var home=!(keep.test(path)||hasSrc||resumed)&&(path!=="/ai"||last!==today);
if(home){var d=w.document;if(d&&d.documentElement)d.documentElement.style.visibility="hidden";l.replace("/")}
})()}catch(e){}`;
