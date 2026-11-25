# 長くいた所の種類を当てる地図(#822)

記録庫の週の集計(`lifelog_week`)で、名札の外で長くいた所の種類(駅・店・飲食など)を当てるための地図のデータです。
人間は「外に送らない」を選びました。座標を外の地図のサービスに送らず、サーバーの中で、このファイルを使って当てます。

## 中身

`kanto.bin.gz` は、OpenStreetMap の関東の地図から、次の種類の物の位置と広さだけを抜き出した物です。

- 入れた物: 位置(緯度経度・小数6桁)・種類・広さ(同じ広さの円の半径。点の物は0)
- 入れない物: 名前・住所・電話番号・地図の番号・札の残り
- 種類: 駅・飲食・店・公園・病院・学校・運動・寺社・観光・宿・公共(地図の札との対応は `lib/lifelog/placesData.ts` の `kindOfTags`)

| 項目 | 値 |
|---|---|
| 元の地図 | download.openstreetmap.fr の `extracts/asia/japan/kanto.osm.pbf` |
| 地図の時点 | 2026-11-25 00:13 UTC(元のファイルの kanto.state.txt) |
| 件数 | 349,753件(うち広がりのある物 138,082件) |
| 大きさ | 約2.6MB |

## 出典と使ってよい範囲

© OpenStreetMap contributors。地図のデータは Open Database License(ODbL)で使えます。
このファイルは ODbL の「派生したデータベース」です。人間の画面と AI に渡す数え方の説明(`stayKindMethod`)に、出典を出しています。

## 入れ替え方(地図を新しくする時)

開発の機械で、次を順に行います。外の部品は使いません(node と tsx だけ)。

1. 関東の地図のファイルを取る(約570MB。プロキシが Geofabrik を通さないため、フランスの写しを使う)
   - `curl -o kanto.osm.pbf https://download.openstreetmap.fr/extracts/asia/japan/kanto.osm.pbf`
   - 同じ所の `kanto.osm.pbf.md5` と `md5sum` の値が同じなら、壊れていない
2. 置き場を作る(約2分。メモリを約2GB使う)
   - `node --max-old-space-size=8192 node_modules/.bin/tsx scripts/places/build-places.ts kanto.osm.pbf places/kanto.bin.gz "OpenStreetMap 関東(YYYY-MM-DD 時点。download.openstreetmap.fr の kanto.osm.pbf)"`
3. この README の表(時点・件数・大きさ)を直し、コミットする。本番に出すと、新しい地図で当てる

取った `kanto.osm.pbf` は、コミットしません(大きく、要らない名前も入っている)。
