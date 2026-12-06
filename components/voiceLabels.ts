/**
 * 聞き取りの画面の見出しと話し手の札(#1131 の続き。12/6 の「続けて依頼する」)。
 * 人間は、Omi の本体で1日録音して「声が識別できてない感じ」「見出しが英語になる」と書いた。
 * - 見出し: Omi の題名・要約・分類は英語で届く事がある(Omi に言葉を決める設定は、説明書に無い)。
 *   日本語の物を先に出す。Omi が英語の時は、聞き取りAIが日本語で付けた題名と要約を出す
 * - 話し手: Omi は、アプリに登録した「自分の声」と比べて、本人の印(is_user)を付ける。登録が無いと、全部が本人でない。
 *   本人の印が1つも無い会話は、全員を「相手」と呼ばず「話し手」と呼び、自分の声の登録を案内する
 * データベースを読まない(画面から読み込むため)
 */

/** 日本語の文字(ひらがな・カタカナ・漢字)を含むか */
export const hasJapanese = (s: string | null | undefined): boolean => !!s && /[\u3040-\u30ff\u3400-\u9fff]/.test(s);

/**
 * 1行の見出し。Omi の題名が日本語ならそれ。英語なら、聞き取りAIの題名を先に出す(絵文字は Omi の物を残す)。
 * どちらも無ければ、Omi の題名(英語のまま)、文の頭、「(題名なし)」の順
 */
export function headline(omi: { title: string | null; emoji: string | null } | undefined, aiTitle: string | null, preview: string | null): string {
  const emoji = omi?.emoji ? `${omi.emoji} ` : "";
  if (omi?.title && hasJapanese(omi.title)) return `${emoji}${omi.title}`;
  if (aiTitle) return `${emoji}${aiTitle}`;
  if (omi?.title) return `${emoji}${omi.title}`;
  return preview || "(題名なし)";
}

/** Omi の要約より、聞き取りAIの要約を先に出すか。Omi の要約が英語で、聞き取りAIの要約がある時 */
export const aiSummaryFirst = (omiOverview: string | null, aiSummary: string | null): boolean => !!aiSummary && !hasJapanese(omiOverview);

/** Omi の分類(英語の決まった言葉)の日本語。Omi のアプリの分類に合わせる */
const CATEGORY_JA: Record<string, string> = {
  personal: "私事",
  education: "学び",
  health: "健康",
  finance: "お金",
  legal: "法律",
  philosophy: "考え方",
  spiritual: "心",
  science: "科学",
  entrepreneurship: "起業",
  parenting: "子育て",
  romance: "恋愛",
  travel: "旅行",
  inspiration: "ひらめき",
  technology: "技術",
  business: "仕事",
  social: "人づきあい",
  work: "仕事",
  sports: "スポーツ",
  politics: "政治",
  literature: "本",
  history: "歴史",
  architecture: "建物",
  music: "音楽",
  weather: "天気",
  news: "ニュース",
  entertainment: "娯楽",
  psychology: "心理",
  design: "デザイン",
  family: "家族",
  economics: "経済",
  environment: "環境",
  other: "その他",
};

/** 分類の札。知っている英語の分類は日本語にし、知らない英語の分類は出さない。日本語ならそのまま */
export function categoryLabel(category: string | null | undefined): string | null {
  if (!category) return null;
  if (hasJapanese(category)) return category;
  return Object.hasOwn(CATEGORY_JA, category.toLowerCase()) ? CATEGORY_JA[category.toLowerCase()] : null;
}

type Seg = { speaker: string | null; isUser: boolean };

/** 会話のどの文にも、本人の印が無いか(Omi に自分の声が登録されていない見込み) */
export const noUserVoice = (segments: Seg[]): boolean => segments.length > 0 && !segments.some((s) => s.isUser);

/**
 * 話し手の札。Omi が名前を付けた人は名前で出す。番号だけの人(SPEAKER_01・Speaker 1)は、
 * 本人の印がある会話では「相手(番号)」、本人の印が1つも無い会話では「話し手(番号)」と出す
 * (本人も番号で届くので、全員を「相手」と呼ぶと、自分の声まで相手に見えた)
 */
export function speakerLabel(s: Seg, conversationHasUser: boolean): string {
  if (s.isUser) return "自分";
  const who = conversationHasUser ? "相手" : "話し手";
  if (!s.speaker) return who;
  const n = /^(?:SPEAKER_0*|Speaker\s*)(\d+)$/i.exec(s.speaker);
  return n ? `${who}(${n[1]})` : s.speaker;
}
