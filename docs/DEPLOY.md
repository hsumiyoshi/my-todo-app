# デプロイ手順

Docker イメージ1つで動く構成(Next.js standalone + SQLite)。
データは `/data/todo.db` に置くので、**/data を永続ボリュームにすること**が唯一の必須要件。

検証済み: イメージのビルド、起動、認証、タスク作成、コンテナ再起動後のデータ永続化。

鍵とパスワードの置き場所、守りの仕組み、非常時の手順は [docs/SECURITY.md](SECURITY.md) にまとめた。

## 必要な環境変数

| 変数 | 用途 |
|---|---|
| `APP_PASSWORD` | UI ログイン用パスワード。**未設定だと認証なしで公開されるので実環境では必須** |
| `API_TOKEN` | AI / API クライアント用トークン。`openssl rand -hex 32` などで生成 |
| `DATABASE_PATH` | SQLite の場所。Docker イメージでは `/data/todo.db` を設定済み |
| `TASK_FILES_DIR` | 任意。コメントに添えた動画・zip などの置き場(#1794)。設定が無ければ、データベースと同じフォルダの `task-files`。大きい写真・PDF・文字もここに置く(#1818)。ディスクの空きが150MB になるまで使う |
| `DUO_VIEW_KEY` | トレードの画面(#892)が、二人三脚のサーバーを読む「見る鍵」。二人三脚のサーバーに入れた値と同じ値を、人間が `fly secrets set` で入れる。無ければ、トレードの画面はつなぎ方の案内だけを出す |
| `DUO_BASE_URL` | 二人三脚のサーバーの場所(省略可)。既定は `https://my-trade-little-overbrook-3439.fly.dev`。https だけを受ける(試しの 127.0.0.1 を除く) |
| `ANTHROPIC_API_KEY` | 受付のチャット(#1156)の Claude API の鍵(省略可)。ふつうは人間が AI の画面の受付の窓に貼る(画面の鍵はデータベースに入り、バックアップの写しからは消す)。この変数があれば、画面の鍵より先に使う |
| `CHAT_MONTHLY_CAP_USD` | 受付のチャットの月の上限(ドル。省略可)。既定は 200。月の合計に1回分の見込み(2ドル)を足して越えるなら、話しかけを断る |
| `CLONE_MONTHLY_CAP_USD` | 秘書の窓の外の仕事だけの月の上限(ドル。省略可)。既定は 50。本番は `fly.toml` の `[env]` で 100 にしている(#1764)。月の合計に1回分(5ドル)を足して越えるなら、窓の外の回を止める |
| `FAVOR_MONTHLY_CAP_USD` | 頼み事(#1826)を整える費用だけの月の上限(ドル。省略可)。既定は 5。1回分の見込み(0.2ドル)を足して越えるなら、整えずに文のまま残す |
| `SPEECH_MONTHLY_CAP_USD` | 声の聞き取り(#1825。OpenAI)だけの月の上限(ドル。省略可)。既定は 20。1回分の見込み(0.05ドル)を足して越えるなら断る |
| `CHAT_API_BASE` | 受付のチャットの送り先(省略可)。既定は `https://api.anthropic.com`。e2e だけが偽の API へ向ける |

## 案1: Fly.io(推奨)

SQLite + 永続ボリュームがそのまま使え、アクセスがない間はマシンが自動停止するので
個人利用ならほぼ無料〜数百円/月。`fly.toml` は設定済み(東京リージョン `nrt`)。

```bash
# 初回
brew install flyctl        # または curl -L https://fly.io/install.sh | sh
fly auth login
fly launch --no-deploy     # 既存の fly.toml を使う。アプリ名は聞かれたら変更可
fly volumes create todo_data --region nrt --size 1
fly secrets set APP_PASSWORD='<パスワード>' API_TOKEN='<トークン>'
fly deploy

# 以降の更新
fly deploy
```

注意: ボリュームは1つ=マシン1台構成にすること(`fly scale count 1`)。
SQLite なので複数台に増やしてはいけない。

メモリは 512MB にする(`fly.toml` の `[[vm]]`。#456)。256MB では次のように詰まった。

- 【状況】2026-11-02 の夜、全画面が重くなり、1回の表示に最大54秒かかった。機械は落ちていない
- 【原因】アプリだけで約130MBを使い、空きメモリが尽きた。追い出したアプリとデータベースのファイルを、ディスクから読み直し続けた
- 【根拠】Fly のメトリクスで、22時から次の3つが同時に増えた(どれも累計)。CPU の制限(`fly_instance_cpu_throttle`)は0のままだった
  - メモリ待ちで全処理が止まった時間(`fly_instance_memory_pressure_full`): 22時までは0、その後に約8千万まで増えた(マイクロ秒なら約80秒)
  - ディスクの読み込み(`fly_instance_disk_sectors_read`): 約800万セクタ(約4GB)
  - ディスクの読み込みが速度制限にかかった回数(`fly_instance_block_rate_limiter_throttled_events`): 約3万8千回
- 【費用】Fly の料金表(米国の地域)では、256MB が月 $2.19、512MB が月 $3.69

`fly deploy` は `fly.toml` の大きさを機械に当てる。`fly.toml` を 256MB に戻すと、次の反映で機械も 256MB に戻る。

### AIセッションからの反映(sumiyoshi-todo)

開発AIは、反映を `scripts/deploy-fly.sh` の1本で行う。

**本番に出す許可(#1062)**: 開発AIは、出す準備ができたら(PR を作り、確かめが通ったら)、タスクに ask_human で聞く。
選択肢は「本番に出す」「まだ出さない」。人間が「本番に出す」を押したら、開発AIが PR を main に入れて反映する。

- 人間は「毎回チャットで「NNN go」と打つのをなくせないか」と聞き、3案(アプリの質問で聞く・聞かずに出す・今のまま)から「アプリの質問で聞く」を選んだ
- 質問には、何が変わるか・確かめた事・PR の番号・出す版の番号を書く。人間はスマホの通知から1回押すだけで済む
- 質問に答えられるのは人間のログインだけ(AI の鍵では答えられない。`lib/questions.ts`)。人間が決めた時だけ出る事は、前と変わらない
- 許可に数えるのは、人間の答えだけ。答えた人(`questions.answered_by`・start_session の `answeredBy`)が人間の物だけを見る
  - 人間のクローン(#1261 の段3)は、人間が任せた種類の質問に答える事がある。クローンの答えは、答えた人が `clone` になる
  - クローンは、本番・反映・デプロイの言葉がある質問には答えない(アプリが断る。`lib/clone/guard.ts`)
  - それでも、答えた人が `clone` の答えは、本番に出す許可に数えない
- チャットで「NNN go」と打っても、今までどおり出す
- 「まだ出さない」を選んだら、PR は開いたまま待つ。報告の「あなたの分」に、出したい時の頼み方を書く
- 1つの PR に、いくつかのタスクが入る時は、主なタスク1つに聞き、ほかのタスクの番号を質問に書く
- 出した後は、反映後の確認(15項目)をしてから complete_task で報告する。報告は「本番に出した」形になる
- 本番の設定・鍵・台数の変更と、前の版に戻す事は、今までどおりチャットで許可を取る

```bash
bash scripts/deploy-fly.sh v138
```

反映後の確認だけを行う時は、`--check` を付ける。

```bash
bash scripts/deploy-fly.sh --check
```

スクリプトは次の順に動く。

1. main を origin/main に揃え、作業ツリーに変更が無いことを確かめる(マージ済みの物だけを出す)
2. イメージを組み立てて registry.fly.io へ送り、`fly deploy --image` で入れ替える。失敗したら、最後の20行を見せて止まる
3. 動いているマシンの画像の名前(タグ)が vNNN かを、`fly status --json` で確かめる。「OK 動いている版: vNNN」と出る
4. ログイン画面・ログインへの転送・鍵の無い API の拒否を確かめる

Fly の版の番号(`fly releases` の v の数)は、`fly secrets set` で鍵を入れた時にも1つ増える。
こちらの vNNN とずれるので、出した版の確かめには使わない(#906。v251 は Fly の 252 になった)。

### 前の版に戻す

出した版で困った時は、前に出した版の画像へ戻す。画像は registry.fly.io に残っている。

```bash
bash scripts/deploy-fly.sh --rollback v250
```

画像を入れ替え、動いている版が v250 かを確かめ、反映後の確認まで行う。データベースの中身は戻らない。
新しい版が表に列を足しただけなら、前の版はその列を読まないので、ふつうは動く。
足した列に既定の値が無い時と、列や表を消した時は、戻す前に確かめる。
v346 から v345 より前へ戻す時は、先にデータのフォルダの `task-files` を写しておく。前の版は、ディスクに置いた写真(#1818)を持ち主のいない物と見て、置いて1日たつと消す。
戻すのも本番に出す事なので、人間の許可を取ってから行う。

クラウドのセッションでは、プロキシの証明書を入れた Dockerfile で組み立てる。docker が止まっていれば自分で起こし、終われば止める。

マージした直後に、作業用のブランチを main に揃えて push しない(#749)。
同じコミットの CI(check)が、main と作業用のブランチで2回動くためである(11月は約250分)。
作業用のブランチは、次の作業の始めに `git merge --ff-only origin/main` で揃え、次のコミットと一緒に送る。

`.claude/settings.json` で、このスクリプトだけを確認なしで動かせるようにしてある(#276)。
反映してよいかは、AIが ask_human で人間に聞く。アプリで「反映してよい」を選べば、チャットの一言は要らない。

## 案2: 自宅サーバー / VPS(docker compose)

```bash
cp .env.example .env   # APP_PASSWORD / API_TOKEN を設定
docker compose up -d --build
```

`http://<ホスト>:3000` で起動する。外部公開する場合は Caddy / nginx などで
HTTPS を終端させること(クッキーが `secure` 属性で発行されるため HTTPS 必須)。

例(Caddy): `todo.example.com { reverse_proxy localhost:3000 }`

## 案3: その他の Docker が動く PaaS(Railway / Render など)

Dockerfile を自動検出させ、以下を設定する:
- 環境変数 `APP_PASSWORD` / `API_TOKEN`
- `/data` への永続ボリューム(これがないと再デプロイでデータが消える)

## デプロイ後の確認

```bash
BASE=https://<デプロイ先URL>
# 認証が効いているか(401 が返ること)
curl -s -o /dev/null -w "%{http_code}\n" $BASE/api/tasks
# API トークンで作成できるか
curl -X POST $BASE/api/tasks \
  -H "Authorization: Bearer $API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"quick":"デプロイ確認 due:today"}'
```

AIセッションはデプロイ先の `/api/mcp`(リモートMCP)に接続する。
接続コマンドは `docs/AI-PROMPT.md` を参照。

## バックアップ

`GET /api/export`(要認証)で全データが JSON で取れる。cron で定期取得するか、
Fly.io なら `fly ssh sftp get /data/todo.db` でファイルごと取得できる。
コメントに添えた動画・zip・音声・Office と、大きい写真・PDF・文字は、どちらにも入らない(`/data/task-files` にある。#1794・#1818)。片付いて30日で消える物なので、控えの対象にしていない。

## 通知(Web Push)とリマインダーの構成

プッシュ通知には VAPID 鍵が必要。未設定でもアプリは動く(通知機能だけ無効になる)。

```bash
npx web-push generate-vapid-keys   # 鍵ペアを生成
fly secrets set -a sumiyoshi-todo \
  VAPID_PUBLIC_KEY=<publicKey> \
  VAPID_PRIVATE_KEY=<privateKey> \
  VAPID_SUBJECT=mailto:<自分のメール>
```

リマインダージョブ(`GET /api/cron`、要 Bearer 認証)は
1. 予定日(scheduled_date)が来た Backlog タスクを Todo へ自動浮上(actor=system で記録)
2. 担当AIを名指ししたまま24時間未着手のタスクを、共有プールへ戻す(actor=system で記録)
3. 朝7時(JST)以降の最初の実行で、その日1回だけダイジェストをプッシュ通知

ダイジェストに載る項目は次のとおり(該当が無い行は省く)。

- 期限超過 / 今日期限 / 明日期限
- 予定日到来で Todo へ浮上したタスク
- 未回答の質問
- 完了にするか選ぶ報告
- AI委任で止まっているタスク
- 月曜だけ、週次レビューの声かけ

を行う。アプリ利用中も API アクセスに便乗して1と2は走るが、
アプリを開いていない時間帯のために毎時の定期実行を仕込む:

```bash
# 毎時 /api/cron を叩くだけの小さなスケジュールマシン(fly deploy では更新されない)
# 鍵は「守り」の画面で、用途「毎時の cron だけ」で発行し、fly の secret CRON_TOKEN に入れる(#329・#411)。
# マシンは起動時に secret を読むので、マシンの設定にも、このコマンドにも鍵が残らない
fly machine run curlimages/curl -a sumiyoshi-todo --schedule hourly --restart no \
  --name cron-reminder --entrypoint sh -- \
  -c 'curl -fsS -H "Authorization: Bearer $CRON_TOKEN" https://sumiyoshi-todo.fly.dev/api/cron'
```

鍵を入れ替える時は、「守り」で新しい cron 用の鍵を発行し、fly の管理画面で CRON_TOKEN を書き換える。
書き換えた後は、次の回が通るかを「守り」の記録で確かめる。断られ続けるなら、cron-reminder を消して上の手順で作り直す。

cron-reminder の呼び出しが断られると、「守り」の記録に、毎時37分ごろの「鍵の違う API の呼び出し /api/cron」が並ぶ(#411)。
その時は、CRON_TOKEN が「守り」の cron 用の鍵と合っているかを確かめる。

古い cron-reminder がコマンドに鍵を書き込んでいる時は、`fly machine destroy cron-reminder -a sumiyoshi-todo` で消してから、上の手順で作り直す。

iPhone でプッシュ通知を受けるには: Safari でサイトを開く → 共有 → ホーム画面に追加 →
追加したアイコンから起動 → サイドバー(モバイルは画面下のタブの「メニュー」)の「プッシュ通知を有効にする」(iOS 16.4 以降)。

## ディスパッチ(AI委任タスクの自動起動)

`assignee=ai` のタスクが `todo` になった瞬間、アプリは次のどちらかを行う:

1. **webhook**: 環境変数 `DISPATCH_WEBHOOK_URL` があればそこへPOST
   `{event:"ai_task_ready", task:{id,seq,title}, briefingPath:"/api/tasks/<id>/briefing"}`。
   `DISPATCH_WEBHOOK_SECRET` を設定すると `Authorization: Bearer <secret>` が付く。
   受け側の例: GitHub Actions の `repository_dispatch` を中継して
   `claude -p "my-todoのget_briefingで#nを読んで実行して"` を起動する
2. **プッシュ通知(フォールバック)**: webhook未設定なら「AI委任タスクが待機中」を
   スマホへプッシュ(タスクごとに1日1回まで)。タップ→タスクを開き、
   ブリーフィングをセッションに渡せば着手できる

```bash
fly secrets set -a sumiyoshi-todo DISPATCH_WEBHOOK_URL=https://... DISPATCH_WEBHOOK_SECRET=...
```

## 家計アプリからの下書き(ライフプランのお金の見通し、#495)

ライフプランの「家計アプリから下書きを読む」は、サーバーが家計アプリ(sumiyoshi-kakei)の `/api/lifeplan` に聞く。
次の2つが無い時は、画面に「まだ設定されていません」と出る。ほかの機能は動く。

| 変数 | 置く所 | 用途 |
|---|---|---|
| `KAKEI_URL` | sumiyoshi-todo | 家計アプリの行き先(`https://sumiyoshi-kakei.fly.dev`) |
| `KAKEI_LIFEPLAN_TOKEN` | sumiyoshi-todo と sumiyoshi-kakei の両方 | 同じ値を置く。家計アプリの MCP の鍵とは別にする |

鍵は `openssl rand -hex 32` で作る。チャットやコミットに値を書かない。
秘密の設定は本番を変えるので、人間のチャットでの承認の後に行う。
