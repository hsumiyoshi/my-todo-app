import { isAppActor } from "../live/app";

/**
 * 枝の地図の写し(#1923)を読み書きできる相手。人間が声で話す Claude アプリの AI と、人間だけにする。
 * 地図のページも、人間の Claude アプリのつながりで呼ぶので、同じ名前で来る。
 * 地図には、まだ誰にも言っていない考えが入る。作業のセッション(Claude Code)には見せない
 */
export const NO_ACCESS = "枝の地図は、人間が話す Claude アプリの AI と、地図のページだけが使えます(#1923)。作業のセッションからは、読み書きできません";

export const canUseMind = (actor: string): boolean => actor === "human" || isAppActor(actor);
