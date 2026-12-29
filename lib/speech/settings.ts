/**
 * 声で話す(#1825)ための OpenAI の鍵。人間が画面で入れる。鍵の文字は、画面にも記録にも返さない。
 * 置き場所は、秘書の鍵と同じ chat_settings。バックアップの写しからは、残す物の名指しに無いので消える(scrubChatSecrets)
 */
import { chatSetting, putChatSetting } from "../chat/settings";
import { ValidationError } from "../tasks";

const KEY = "openai_key";
const KEY_AT = "openai_key_at";

export interface SpeechKeyInfo {
  set: boolean;
  setAt: string | null;
}

export function speechKeyInfo(): SpeechKeyInfo {
  return chatSetting(KEY) ? { set: true, setAt: chatSetting(KEY_AT) } : { set: false, setAt: null };
}

export function speechApiKey(): string | null {
  return chatSetting(KEY);
}

/** 送り先。ふだんは OpenAI。e2e だけ SPEECH_API_BASE で偽の API へ向ける */
export function speechApiBase(): string {
  return process.env.SPEECH_API_BASE?.trim() || "https://api.openai.com";
}

/** 鍵の形を確かめる。OpenAI の鍵は sk- で始まる。秘書(Claude)の鍵と取り違えたら、そう伝える */
export function checkSpeechKey(raw: unknown): string {
  const k = typeof raw === "string" ? raw.trim() : "";
  if (!k) throw new ValidationError("鍵を貼ってください");
  if (k.startsWith("sk-ant-")) throw new ValidationError("これは秘書(Claude)の鍵です。声には、OpenAI の画面で作った鍵を貼ってください");
  if (!/^sk-[\x21-\x7e]{20,300}$/.test(k)) throw new ValidationError("OpenAI の鍵は sk- で始まります。OpenAI の画面で作った鍵を、そのまま貼ってください");
  return k;
}

export function setSpeechKey(raw: unknown, now = new Date()): SpeechKeyInfo {
  const k = checkSpeechKey(raw);
  putChatSetting(KEY, k);
  putChatSetting(KEY_AT, now.toISOString());
  return speechKeyInfo();
}

export function clearSpeechKey(): SpeechKeyInfo {
  putChatSetting(KEY, null);
  putChatSetting(KEY_AT, null);
  return speechKeyInfo();
}
