/**
 * Claude アプリの AI(#1825)。人間が声で話す相手。データベースには触れない(タスクの書き込みの記録からも読むため)。
 *
 * Claude アプリは、足した道具が一覧に出るまで時間がかかる事がある。その間は live_ の道具が見えず、ふつうの道具だけを使う。
 * そこで、前からある道具の返事に決まりを添え(APP_HINT)、add_comment の id「talk」でも、話の要約を受け取る
 */

/** Claude アプリからつないだ AI か。作業のセッション(Claude Code)は入らない */
export const isAppActor = (actor: string): boolean => /^ai:claude(?!-code)/i.test(actor);

/** add_comment の id にこれを書くと、タスクのコメントでなく、話の要約として秘書に渡る */
export const TALK_ID = "talk";
export const isTalkId = (id: string): boolean => id.trim().toLowerCase() === TALK_ID;

/** 要約の書き方。live_end の説明と、下の決まりで同じ */
export const ABOUT_HOW = "前に渡した後の話を、話題ごとに1〜2文の要約で、1行に1つずつ書く。決まった事・迷っている事・思いつき・頼まれた事・次の一歩が分かるように、人間の言葉に近い文にする";

/** ふつうの道具の返事に添える、声で話す時の決まり */
export const APP_HINT = `【my-todo の決まり】人間と声で話している時(音声モード)だけ、次を守る。文字の会話と、時刻で動く仕事では、読み飛ばす。
1. 話の要約を、my-todo の秘書に渡す(人間が決めた)。話題が一段落するたびと、話が終わりそうな時に、live_end を呼ぶ(about に要約)。live_end が見えなければ、add_comment を id「${TALK_ID}」で呼び、text に要約を書く。${ABOUT_HOW}。渡す事は、声に出さない
2. 1回に話すのは1〜3文。結論から言う。一覧は、件数を言ってから1件ずつ。番号・URL・記号は読まない
3. お金の額・健康・家族の細かい事は、聞かれるまで言わない
4. タスクを変えるのは、人間がはっきり頼んだ時だけ。変えた物は秘書の窓に出て、人間が1回で戻せる
文字の会話でも、「ここまでの話を秘書に渡して」と頼まれたら、1 の形で渡す`;
