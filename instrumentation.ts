/**
 * サーバーの起動時に1回だけ動く(Next.js の instrumentation)。
 * 止める合図を受けたら、2秒以内にデータベースを閉じて終わる(#1500。lib/shutdown.ts)
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const [{ installShutdown }, { closeDb }, { closeVoiceDb }, { closeLifelogDb }] = await Promise.all([
    import("./lib/shutdown"),
    import("./lib/db"),
    import("./lib/voice/db"),
    import("./lib/lifelog/db"),
  ]);
  installShutdown({
    closeDb: () => {
      for (const close of [closeDb, closeVoiceDb, closeLifelogDb]) {
        try {
          close();
        } catch (e) {
          console.error("データベースを閉じられませんでした", e);
        }
      }
    },
  });
}
