/**
 * 止める合図(SIGINT・SIGTERM)を受けたら、少しだけ待ち、データベースを閉じて終わる(#1500)。
 *
 * Next.js も合図を受けて止まるが、開いている要求が全部終わるまで待つ。終わらないと、Fly は10秒でマシンごと急に止める。
 * その時はボリュームを外さないまま落ち、マシンの記憶の中にあった書き込みが消えた(12/17 の反映。次の起動でファイルの記録を直していた)。
 * ここで待つ長さに上限を付ける。Fly は SIGINT の5秒後に SIGTERM、さらに5秒後に急に止めるので、それより前に終わる
 */
export const SHUTDOWN_GRACE_MS = 2000;

type Signal = "SIGINT" | "SIGTERM" | "exit";
export type ShutdownProc = { once(event: Signal, fn: () => void): unknown };

export function installShutdown(opts: {
  /** 開いているデータベースを閉じる。何度呼ばれてもよい */
  closeDb: () => void;
  proc?: ShutdownProc;
  exit?: (code: number) => void;
  graceMs?: number;
  later?: (fn: () => void, ms: number) => void;
}): void {
  const proc = opts.proc ?? process;
  const exit = opts.exit ?? ((code: number) => process.exit(code));
  const graceMs = opts.graceMs ?? SHUTDOWN_GRACE_MS;
  const later =
    opts.later ??
    ((fn: () => void, ms: number) => {
      // この時計だけでは終わりを引き延ばさない(ほかに待つ物が無ければ、その場で終わる)
      setTimeout(fn, ms).unref();
    });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    try {
      opts.closeDb();
    } catch (e) {
      console.error("データベースを閉じられませんでした", e);
    }
  };
  let started = false;
  const onSignal = () => {
    if (started) return;
    started = true;
    // 待つ間に、Next.js が今の要求を返し終える。終わらなくても、時間が来たら閉じて終わる
    later(() => {
      close();
      exit(0);
    }, graceMs);
  };
  proc.once("SIGINT", onSignal);
  proc.once("SIGTERM", onSignal);
  // Next.js が先に終わる時も、閉じてから終わる(閉じると WAL を本体へ書き戻す)
  proc.once("exit", close);
}
