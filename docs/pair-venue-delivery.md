# WISS Pair：会場アルバムへの送信（会場ワーカー方式）

Pairで「同意して、終了時にすべて共有する」を選んだ写真を、会場内のImmich（`http://10.200.0.201/api`）の学会アルバムへ届ける手順です。VPSから会場Immichへは直接届かないため、Togetherと同じように**会場Macのワーカーがバックエンドから写真を取りに行き、会場LAN内のImmichへ送信**します。VPSへのVPNは不要です。

## しくみ
- Pairバックエンドに、Togetherと同じ形式の `/api/wiss/worker/*` API を追加しました。`IMMICH_DELIVERY_MODE=venue` のときだけ、共有待ちの写真を渡します。
- 会場Macでは、既存の `shared/venue-worker.js` を**Pair用の設定ファイルでもう1つ起動**します。TogetherとPairのワーカーは別プロセスで、トークンも別です。
- 送信の状態は、Pairの運営画面 `https://photo-interface.com:8443/admin/` で確認します（運営用資格は `WISS_OPERATOR_TOKEN`）。
- Immichの画像IDを保存した後に止まった場合は、アルバム登録だけをやり直します。アップロード中に止まった場合は「結果確認中」になり、運営が確認するまで自動では再送しません（Togetherと同じ方針です）。

## 準備（VPS：Pairバックエンド）
1. `WISS-Pair/backend/.env` に次を設定します。トークンは `openssl rand -hex 32` で作り、Togetherとは別の値にしてください。
   ```
   IMMICH_ENABLED=true
   IMMICH_DELIVERY_MODE=venue
   IMMICH_ALBUM_ID=d37c0696-380a-44e0-a9b8-4ae8e8a31f6f
   WISS_WORKER_TOKEN=<Pair用ワーカー資格>
   WISS_OPERATOR_TOKEN=<Pair用運営資格>
   ```
   venueモードでは、VPSに `IMMICH_API_URL` と `IMMICH_API_KEY` は不要です（空のままにしてください）。
2. `git pull --ff-only` → `npm ci` → `pm2 restart wiss-pair-2026 --update-env` の順に実行します。
3. 確認します。
   ```sh
   curl --fail https://photo-interface.com:8443/health
   curl -s -X POST -H "Authorization: Bearer <Pair用ワーカー資格>" https://photo-interface.com:8443/api/wiss/worker/jobs/claim
   # → {"job":null} なら設定OK（409ならモードがvenueではない、401ならトークン違い）
   ```
   `/api/wiss/*` と `/admin/` は、既存のNginx（8443番ポート、ルート全体を転送）でそのまま届きます。

**注意**：Pairのバックエンドを更新する前に共有予約された写真は、そのまま送信待ちに残ります。venueモードに切り替えた後、ワーカーが順に送信します。

## 準備（会場Mac）
1. リポジトリのルートにある `.env.venue-worker-pair`（Git管理外）を開き、`WISS_WORKER_TOKEN=` にVPSのPair用ワーカー資格を入れます。ImmichのURL・キー・アルバムIDは、Together用の `.env.venue-worker` からコピー済みです。テンプレートは `shared/venue-worker-pair.env.example` にあります。
2. 会場Wi-Fi（またはImmichに届くLAN）に接続して、2つのワーカーを別々のターミナルで起動します。
   ```sh
   npm run worker:together   # = node --env-file=.env.venue-worker shared/venue-worker.js
   npm run worker:pair       # = node --env-file=.env.venue-worker-pair shared/venue-worker.js
   ```
   同じ設定ファイルのワーカーを2つ同時に起動しないでください。
3. スリープを防ぎます。電源につないだうえで、別のターミナルで `caffeinate -dimsu` を実行したままにします。

## 会場での確認（本番アルバムへの試験投稿は避ける）
- ワーカーのログが `Waiting for venue network` のままなら、Macから `http://10.200.0.201/api/server/ping` に届いていません。ネットワークを確認してください。
- 運営画面で「送信先: 会場ワーカー / 送信: 稼働」と表示されることを確認します。
- 実際の撮影の後、運営画面で「完了」の件数が増えるか、写真一覧の共有状態が「共有完了」になるかを確認します。
- 「結果確認中」の写真が出たら、Immichのアルバムを確認してから、「共有完了」または「再送」を選んでください。

## 切り戻し
- 送信を止める：運営画面の「共有を一時停止」を押すか、`.env` を `IMMICH_DELIVERY_MODE=hold` にして再起動します。写真は送信待ちのまま保持されます。
- ワーカーを止めても写真は失われません。処理中だったものは、5分後に再試行待ちか結果確認中に移ります。

## テスト
`node WISS-Pair/backend/test/venue-delivery.test.js`
- ユニットテスト：モード・一時停止・リース・アルバム登録のみの再開・結果確認中・運営による解決・再起動
- 通しのテスト：実際のPairサーバー、実際の `shared/venue-worker.js`、模擬Immichの組み合わせで、写真2枚が完了まで進むこと、認証、運営画面、一時コピーの削除

本物のImmichとPairの本番環境では、まだ検証していません。
