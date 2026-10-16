# 練習帳(my-renshu)

毎日1問に声で答え、考える力・日本語・話し方を鍛える個人用アプリ(my-todo #253)。
使うのはハルキだけ。問い・「なぜ」・返りは、ハルキのサブスクの Claude Code のセッションが書く。

## しくみ

1. 前の晩までに、セッションが翌日の問いを用意する
2. ハルキが調子を選び、前の要点を言い直し、今日の問いに答える(録音1分)
3. セッションが録音を文字にして、「なぜ」を1回問い返す(通知が届く)
4. 「なぜ」に答えると、返り(要点1行・日本語の指摘・使えた技法・話し方の数字)が届く
5. 寝不足の日は、言い直しの1分だけで終わる

アプリのサーバーは Claude を呼ばない。録音・問い・返りをためるだけにした。
サブスクのログインや鍵をサーバーに持たせないためである(#254)。
セッションの手順は [docs/AI.md](docs/AI.md) にある。

## 手元で動かす

```shell
npm install
npm test
npm run build && bash scripts/e2e.sh
```

E2E は Chromium の偽のマイクで、1日の流れを通す。

## 反映(Fly.io)

家計アプリと同じ形にした。初めの1回だけ、次を行う。

1. `fly apps create sumiyoshi-renshu`
2. `fly volumes create renshu_data -r nrt -s 1 -a sumiyoshi-renshu`
3. 秘密の値を入れる(下の表)
4. `fly deploy`

| 名前 | 中身 |
|---|---|
| `APP_PASSWORD` | ログインの合言葉。ハルキが決める。無い間は誰も入れない |
| `RENSHU_API_TOKEN` | セッション用の鍵。無い間は MCP も取り出し口も使えない |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | 通知の鍵。無い間は通知を出さない |
| `APP_URL` | 録音を取り出す道の頭(既定 `https://sumiyoshi-renshu.fly.dev`) |
