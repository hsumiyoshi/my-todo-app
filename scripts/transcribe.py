#!/usr/bin/env python3
"""
録音を文字にして、話し方の数字を出す(セッションが返りを書く前に使う)。
faster-whisper を使う。音声の読み込みは faster-whisper に入っている PyAV がするので、ffmpeg は無くてよい。

  pip install faster-whisper
  python3 scripts/transcribe.py rec.m4a [--model small]

標準出力に1行の JSON:
  text          書き起こし
  seconds       話していた長さ(最初の言葉から最後の言葉まで、秒)
  charsPerMin   1分あたりの文字数(句読点と空白は数えない)
  pauses        1秒以上の間の数(言葉と言葉のすき間)
  fillers       「えー」「あの」などの数
"""
import argparse
import json
import re
import sys

# 口ぐせを消さずに書き起こさせるための前置き(Whisper は口ぐせを省きがち)
PROMPT = "えー、あのー、えっと、まあ、その、うーん、話した言葉をそのまま書き起こします。"
# 「あの件」の「あの」や「その」は数えない。伸ばした形だけを口ぐせとみなす
FILLERS = re.compile(r"(え[ー〜]+と?|えっと|あの[ー〜]+|あ[ー〜]+|その[ー〜]+|まあ|う[ー〜]+ん)")
PAUSE_SEC = 1.0
NOT_COUNTED = re.compile(r"[\s、。,.!?！？「」『』（）()・…ー〜]")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("audio")
    ap.add_argument("--model", default="small")
    args = ap.parse_args()

    from faster_whisper import WhisperModel

    model = WhisperModel(args.model, device="cpu", compute_type="int8")
    segments, _info = model.transcribe(
        args.audio,
        language="ja",
        word_timestamps=True,
        initial_prompt=PROMPT,
        vad_filter=False,
        condition_on_previous_text=False,
    )
    words = []
    texts = []
    for seg in segments:
        texts.append(seg.text.strip())
        words.extend(w for w in (seg.words or []) if w.word.strip())
    text = "".join(texts)
    if words:
        seconds = max(0.0, words[-1].end - words[0].start)
        pauses = sum(1 for a, b in zip(words, words[1:]) if b.start - a.end >= PAUSE_SEC)
    else:
        seconds, pauses = 0.0, 0
    chars = len(NOT_COUNTED.sub("", text))
    out = {
        "text": text,
        "seconds": round(seconds, 1),
        "charsPerMin": round(chars / (seconds / 60), 1) if seconds > 0 else 0,
        "pauses": pauses,
        "fillers": len(FILLERS.findall(text)),
    }
    print(json.dumps(out, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
