# WISS Pair

`yuriverse/wiss2026/syuron_test/2026Collaboratry_Photographer_Interface` の通常撮影機能を基にした1対1アプリです。元のホーム、シーン別テンプレート、ガイド作成、ライブラリ、写真一覧、QRでの撮影者参加、ライブ映像、ガイドの位置・倍率・透過度調整、写真解析と撮り直し支援を維持します。

ユーザ実験開始・再開、実験者設定、条件割当、計画・試行管理、参加者の評価・アンケート、研究ログと研究用Exportは含みません。解析結果は撮影支援に必要な状態として保持します。

撮影者のライブ共有はカメラ許可後に自動開始します。手動のライブ共有・送信ボタンはありません。撮影者の「撮影を終了して写真を送る」または被写体の「撮影を終了して写真を受け取る」で、削除していない撮影済み写真をまとめて被写体へ送ります。送信失敗時は終了画面の「写真を再送する」で再試行できます。撮影後の解析用の一時アップロードは継続します。

被写体側は初めて映像が届くとQRからカメラ映像へ自動で切り替わります。「撮影者をつなぎ直す」でQRへ戻した後は、自動では切り替わりません。ガイドはセッション開始時に共有し、種類・透過度・位置リセットは「ガイド調整」から開きます。撮影者の参加・カメラ準備・写真送信・失敗・受信完了を案内します。終了後の送信状態はサーバーに保存するため、再接続後も表示できます。

## iPhone

`photo2026/photo2026.xcodeproj` を開き、実機へRunしてください。Bundle IDは `com.yurinisocha.wiss2026prod.single`、表示名は `WISS Pair` のままです。

既定のサーバーURLは **https://photo-interface.com:8443**。変更する場合はiPhoneの「設定 → アプリ → WISS Pair → サーバーURL」で指定し、アプリを終了して開き直します。QRとWebSocketも同じ接続先を使用します。

## サーバー

リポジトリルートでNode.js 22以上を使います。

```sh
npm ci
# 既存 .env がない場合のみ作成
[ -f WISS-Pair/backend/.env ] || cp WISS-Pair/backend/.env.example WISS-Pair/backend/.env
python3 -m venv WISS-Pair/backend/.venv
WISS-Pair/backend/.venv/bin/pip install -r WISS-Pair/backend/guide_processor/requirements.txt
```

`.env` の `WISS_PYTHON` に仮想環境のPythonの絶対パス、`WISS_DATA_DIR` にリポジトリ外の専用保存先を設定してください。3101番ポートで起動し、Nginxの8443から転送します。既存サービスが動いている場合は二重起動しません。

```sh
npm run start:pair
# PM2で既に管理しているサーバーの更新時はこちら
pm2 restart wiss-pair-2026 --update-env
curl --fail https://photo-interface.com:8443/health
```

撮影者画面はルート `/?sessionId=...`、APIは `/api/session/...`、`/api/sessions/...`、`/api/photos`、映像は `/ws/video`、通知は `/ws/session` です。既存Nginxのルート全体のプロキシとWebSocket設定で転送できます。

写真は `WISS_DATA_DIR/uploads`、保存ガイドの参照情報は `WISS_DATA_DIR/reference_guides` に置きます。旧当日版のデータは削除・移行せず、別形式として残します。通常撮影のセッション保存期間は既定6時間です。写真は端末保存してください。

旧当日版の `/api/wiss` とは互換性がないため、**PairのバックエンドとiOSアプリはセットで更新**してください。Togetherには変更しません。復元元と同じくQRのセッションIDを知る人がその撮影へ参加できる方式です。学会アルバム共有は以下の事前同意・自動送信方式です。旧当日版の運営画面は含みません。

## 学会アルバムへの共有

撮影前、被写体が説明を読み「同意して、終了時にすべて共有する」または「共有せずに撮影する（端末保存のみ）」を選択します。選択をサーバーに保存してからQRを表示します。同じ撮影中の選択は固定し、新しい撮影で選び直せます。共有同意は従来のQRセッション識別方式に紐づき、本人認証を追加するものではありません。

同意したセッションが終了し、撮影者が写真を被写体へ届けた後、残っている全写真を自動で共有予約します。削除済み写真、未送信の下書き、参照写真は対象外です。端末保存は別操作で、保存済みの表示とアルバム共有状態が写真一覧に残ります。共有処理中の一覧は5秒ごとに更新します。

APIキーはサーバーの `.env` だけに設定し、iOS・Web・Gitへ含めません。現在のローカル設定は `IMMICH_ENABLED=false` / `IMMICH_DELIVERY_MODE=hold` です。IP決定後、プロトコル・ポート・APIパスまで含む `IMMICH_API_URL`（例 `https://host:port/api`）とサーバーからの到達性、Immichのバージョン・API権限を確認し、`IMMICH_ENABLED=true` / `IMMICH_DELIVERY_MODE=backend` に切り替えてPM2を再起動します。実サービスへの送信はまだ検証していません。会場内限定のIPでこのバックエンドから到達できない場合は、VPN接続など到達手段の準備が必要です。

共有予約の写真は `WISS_DATA_DIR/album-sharing/assets`、同意・送信状態は同フォルダの `state.json` に永続保存します。通常セッションの6時間の期限とは別に保管し、アップロードとアルバム登録の両方が成功した後に予約用コピーを削除します。未コピーの共有対象写真があるセッションも自動削除しません。共有予約の保存上限は既定2GiBです。

既存のImmich送信処理を使い、画像IDの保存後はアルバム登録だけ再試行します。結果不明の送信・再試行上限・共有先変更は「運営の確認が必要」と表示し、自動で再アップロードしません。同意を保存済みでも共有は任意であり、端末への保存を妨げません。運営による不明結果の照合・解消は別途必要です。

## 検証

```sh
WISS_PYTHON=/absolute/path/to/python npm run test:pair
WISS-Pair/backend/.venv/bin/python -m unittest discover -s WISS-Pair/backend/guide_processor -p 'test_*.py'
xcodebuild -project WISS-Pair/photo2026/photo2026.xcodeproj -scheme photo2026 -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO build
```

通信テストは一時ポート・一時保存先を使い、終了時に停止・削除します。実機2台のカメラ・QR・写真保存・解析結果の見え方は別途確認が必要です。

## 撮影後の構図解析

撮影写真は人物検出モデル（yolov8n）1回で解析し、お手本との人物位置・大きさ・頭上／左右の余白を比較します。撮影者には優先度の高い指示を1件ずつ表示します。ポーズの採点・関節推定・シルエット抽出は撮影後の解析では行いません。ガイド生成は従来のままです。余白は人物の検出枠を基準にするため、頭より上に腕などがある写真では頭そのものの位置とは一致しない場合があります。撮影写真の未検出・複数人・検出エラーでは構図OKと判定しません。旧お手本は保存済みの切り抜き写真から初回解析時に再検出し、結果を別ファイルにキャッシュします。複数人のお手本では旧ガイドの人物枠と明確に一致する人物を選び、新規お手本では明らかに大きい主被写体だけを選びます。対象が曖昧な場合は解析を保留します。元のガイド・写真は変更しません。
