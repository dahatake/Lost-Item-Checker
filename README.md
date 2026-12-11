# 忘れ物チェック

ホテルで撮った写真から候補を作り、出発時に元の写真を見ながら本人がチェックするiPhone向けWebアプリ。

**公開URL:** https://proud-ocean-09e96c700.4.azurestaticapps.net/

## 利用方法

1. GitHubまたは設定済みのSNSアカウントでログイン。Microsoft組織アカウントは利用できません。
2. 宿泊先・チェックイン/アウト日・タイムゾーンを登録。
3. 写真を撮影/選択し、端末内AIで候補を作成。見つからない項目は手動で追加。
4. 「出発前チェック」で写真を見て、一つずつ本人がチェック。
5. 終了時に滞在データを削除。操作しなくてもチェックアウト日24:00を期限として自動削除。

写真・品名・宿泊先名はブラウザで暗号化し、復号鍵は同じ端末のIndexedDBだけに保持します。鍵が消えると運営者も復旧できません。作成と確認には**同じブラウザ/ホーム画面アプリ**を使用してください。

**重要:** 本番の既定構成ではクラウドAI画像解析を無効にし、写真の候補作成をブラウザ内で行います。初回は同じサイトから約19 MBのモデルを取得します。対応品目には限りがあり、例えば充電ケーブル・パスポートは手動で追加してください。Web配信コードを改変できる開発者を暗号学的に排除するものではありません。詳細・削除の限界は [PRD](docs/PRD.md) を確認してください。

## 開発・検証

低頻度利用向けに、APIはFunctions Flex Consumption（512 MB・常駐0台・最大10台）、データはBlob Storage（毎時の削除関数で期限切れを消去）を使用します。初回アクセスは遅くなる場合があります。画像解析は端末内で行い、Log Analyticsは0.023 GB/日の取り込み上限を設定しています。ただしSWA Standard・Private Endpoint等の固定費は残ります。[費用と制約](docs/PRD.md#10-性能予算運用)を参照してください。

開発には Node.js 22.12 以降の LTS 版、npm、Azure CLI、Azure Developer CLIを使用します。Function本番ランタイムはNode.js 22。

```powershell
npm --prefix api ci
npm --prefix web ci
npm --prefix api run build
npm --prefix api test
npm --prefix web run build
npm --prefix web test
Set-Location web
npx playwright install chromium --only-shell
npm run test:e2e
```

ブラウザ試験は既定で上記公開URLを使用。`TEST_URL` で変更可能。業務フロー試験はAPI模擬応答を用いるため、利用者の写真や既存データを変更しません。IdP本人ログイン・本番DBとのエンドツーエンド動作は別途実アカウントで確認してください。

端末内検出には [TensorFlow.js COCO-SSD](https://github.com/tensorflow/tfjs-models/tree/master/coco-ssd)（Google LLC、Apache-2.0）を使用します。ビルド時に公開モデルのSHA-256を検証し、ライセンスとともに同梱します。ブラウザ試験画像は NickW1129 の [Lenovo ThinkPad T470](https://commons.wikimedia.org/wiki/File:Lenovo_ThinkPad_T470.jpg)（CC0）です。

## Azure配置

`azure.yaml` と `infra/main.bicep` を使用。SWA Standard、Functions Flex、Blobデータ保存、Foundry 2モデル、Storage、VNet/Private Endpoint/DNS、監視、予算アラートを構築します。

```powershell
az login
azd auth login
azd env new <環境名>
azd env set AZURE_SUBSCRIPTION_ID <subscription-id>
azd env set AZURE_LOCATION japaneast
azd env set AZURE_RESOURCE_GROUP <resource-group>
azd env set BUDGET_CONTACT_EMAIL <通知先>
azd provision
azd deploy
```

モデルのクォータ、リージョン対応、サブスクリプションの請求通貨を事前確認。予算の既定値はUSD請求向け60で、**強制停止ではありません**。Private EndpointへアクセスするためFunctionのVNet統合が必要です。公開ネットワークを許可する回避策は使用しません。

日程・鍵・削除・認証構成・費用・残余リスク・将来要件は [Production Requirement Definition](docs/PRD.md) に記載しています。

### SNS追加

GitHubは既定で利用可能。Facebook/X/Google/Apple/LINEを追加する場合は各IdPでOAuth/OIDCアプリ登録し、IDと秘密値をSWAアプリ設定へ保存します。ビルド環境へ対応するIDを設定すると `web/scripts/gen-swa-config.mjs` が構成とログインボタンを生成します。カスタム認証ではGitHubのカスタム登録も必要です。設定名とコールバックは [PRDの認証節](docs/PRD.md#9-認証プロバイダー追加) を参照。

### Decision評価

```powershell
$env:FOUNDRY_ENDPOINT = 'https://<foundry-account>.cognitiveservices.azure.com/'
node scripts\eval\eval-decision.mjs
```

Azure認証とCognitive Services User権限が必要。テキスト40ケースの探索的比較であり、iPhone実写の検出精度ではありません。

### 保存監査

```powershell
$env:DATA_ACCOUNT_URL = 'https://<storage-account>.blob.core.windows.net'
$env:DATA_CONTAINER = 'data'
node scripts\verify-at-rest.mjs
```

Storage Blob Data ReaderとPrivate Endpointへの接続が必要。監査用の合成データを `node scripts\smoke-blob.mjs` 等で作成してから実行してください。データが0件なら失敗し、写真や品名は出力しません。
