# 練習帳: セッションの手順

練習帳は、ハルキが毎日1問に声で答えるアプリである(#253)。
アプリのサーバーは Claude を呼ばない。プライベートAIのセッションが仕事を拾い、問い・「なぜ」・返りを書き戻す。
サブスクのログインや鍵をアプリのサーバーに持たせない(#254 で決めた規約の線)。

## 1. 準備(1回だけ)

セッションの環境に、次の2つを置く。

| 名前 | 中身 |
|---|---|
| `RENSHU_API_TOKEN` | 練習帳のセッション用の鍵。Fly の `RENSHU_API_TOKEN` と同じ値 |
| `RENSHU_URL` | `https://sumiyoshi-renshu.fly.dev` |

MCP を登録する。

```shell
claude mcp add --transport http renshu https://sumiyoshi-renshu.fly.dev/api/mcp --header "Authorization: Bearer $RENSHU_API_TOKEN"
```

文字起こしの道具を入れる。初回だけ、small のモデル(約460MB)を取りに行く。

```shell
pip install faster-whisper
```

見張りは my-todo の `scripts/queue-watch.sh` を使う。
`RENSHU_URL` と `RENSHU_API_TOKEN` を渡すと、練習帳の仕事でも起きる(欄の名前は `renshu`)。

## 2. 起きたら

`renshu_status` を呼び、`pending` を上から片付ける。

### question: 問いを用意する

1. `recent` を見て、材料を偏らせない(仕事の専門・名著・ニュースを回す)
2. 1分で答えられる問いを1つ作る。模範文は付けない
3. `duePoints` があれば、一番古い要点の id を `recall_point_id` に渡す
4. `prepare_question` を呼ぶ

### why: 「なぜ」を返す

1. `get_day` で録音の `url` を見る
2. `curl` で取り出し、`scripts/transcribe.py` で文字にする
3. 答えの中の一番大事な主張に、理由を1段深く聞く。`ask_why` を呼ぶ

```shell
curl -sf -H "Authorization: Bearer $RENSHU_API_TOKEN" -o answer.m4a <url>
python3 scripts/transcribe.py answer.m4a
```

### feedback: 返りを書く

1. `get_day` で、その日の録音を全部取り出して文字にする
2. 要点1行・日本語の指摘(3点まで)・使えた話し方の技法を書く
3. 数字は `transcribe.py` の出力を使う。答えと「なぜ」への答えを足す
4. 書き起こしを `transcripts` に入れる(本人が後で読み返す)
5. 今日の答えの要点を `new_point` に残す。`cue` は「何についての要点か」で、要点そのものは書かない。`due` は翌日
6. 言い直しがあった日は、その出来で `reviewed_point` の `due` を決める
   - 言えた: 前の間隔の倍にする(1→3→7→14→30日)
   - 言えなかった: 翌日にする
7. `give_feedback` を呼ぶ

## 3. 守ること

1. 先に模範文を出さない。問い・「なぜ」・返りのどれでも、答えの見本を書かない
2. 取引先の秘密・口座番号・病名を、問いにも返りにも書かない
3. 名著は、著作権のある本は短い引用だけにする
4. 「なぜ」は1回だけ。答えの中の一番大事な主張に、理由を1段深く聞く
5. 寝不足の日(`condition=tired`)は「なぜ」を飛ばし、返りも短くする
6. 練習の中身(問い・書き起こし・返り)を、my-todo のデータベースや他のリポジトリに書かない
7. 取り出した録音と書き起こしのファイルは、返りを書いたら消す

## 4. 話し方の数字

`scripts/transcribe.py` は、次の数字を出す。

| 名前 | 中身 |
|---|---|
| `seconds` | 話していた長さ(最初の言葉から最後の言葉まで、秒) |
| `charsPerMin` | 1分あたりの文字数(句読点と空白は数えない) |
| `pauses` | 1秒以上の間の数 |
| `fillers` | 「えー」「あのー」「えっと」「まあ」などの数。「あの件」の「あの」は数えない |

Whisper は口ぐせを省きがちなので、前置き(`initial_prompt`)で書き起こさせている。
数が実感と合わない時は、書き起こしを読んで直してから返りに書く。
