# 忘れ物チェック — Production Requirement Definition

## 1. 目的と対象

ホテルなど旅先で撮影した荷物の写真を基点に、出発時に本人が持ち物を確認する、iPhone向けWebアプリケーション。対象は個人旅行者。忘れ物ゼロを保証するものではなく、記録した項目の確認漏れを減らす。

### 成功条件

- 撮影した写真と対応する項目を並べ、本人が各項目をチェックできる。
- チェックイン日・チェックアウト日・宿泊地タイムゾーンを指定できる。
- GitHubと、運用者が登録したFacebook・XなどのSNSでサインインできる。Microsoft組織アカウントは利用できない。
- 写真・サムネイル・宿泊先名・品名は端末側で暗号化して保存し、サーバーに復号鍵を預けない。
- 本人による終了操作で削除できる。操作しなくてもチェックアウト日の終了時刻を有効期限とする。
- 月額10,000円を予算目標とする。少人数・低頻度の利用を前提とし、超過の可能性は明示する。

### プライバシーの重要な境界

**保存済み写真をデータベース管理者から隠すこと**と、**開発者がいかなる状況でも写真へアクセスできないこと**は異なる。前者は端末側暗号化で対応する。後者を絶対条件にすると、Web配信コードを変更できる開発者や、平文を処理するクラウドAIを信頼しない設計が必要になる。

本番の既定構成ではクラウドAI画像解析をサーバー側で無効にし、写真の平文を転送しない。自動候補はブラウザ内のCOCO-SSDで作成する。別の管理環境で `enableCloudPhotoAnalysis` を明示的に有効化した場合のみ、本人の同意後にAPIとFoundryが写真の平文を一時処理する。この構成は「開発者でも絶対に閲覧不可能」という要件を満たさない。Web配信コードを変更できる運営者も信頼しないためには、独立した配布・検証方式が必要。

## 2. 利用フロー

1. GitHubまたは設定済みのSNSアカウントでログインする。
2. 宿泊先名、チェックイン日、チェックアウト日、宿泊地タイムゾーンを登録する。
3. 机・洗面台・ベッド周りなどを撮影するか、写真を選択する。
4. 写真を再エンコードしてEXIF/GPS等のメタデータを除去し、暗号化して保存する。
5. 端末内AIで候補を生成し、確認して登録する。検出漏れは手動で入力し、対応する写真を選ぶ。
6. クラウドAIを明示的に有効にした環境のみ、同意のうえでAI候補を確認・編集できる。
7. 出発前チェック画面で、撮影時の写真と各項目を見比べ、本人がチェックを付ける。
8. 確認後に滞在全体を削除する。未撮影の場所も最後に見回す。

## 3. 機能要件と受入条件

| ID | 要件 | 受入条件 |
|---|---|---|
| AUTH-01 | SNS認証 | 既定でGitHubへの認証リダイレクトを提供する。外部IdPでの本人認証はIdPが行う |
| AUTH-02 | Microsoft組織認証を無効化 | Microsoftのログインボタンと経路を無効にし、既存の `aad` セッションもAPIで拒否する |
| AUTH-03 | 利用者分離 | APIが認証情報から所有者を決定し、リクエスト本文の所有者指定を信用しない |
| STAY-01 | 日付登録 | 存在する日付、チェックイン≦チェックアウト、最大30泊、過去のチェックアウト不可 |
| STAY-02 | 時差 | IANAタイムゾーンでチェックアウト翌日の最初の時刻をUTCへ変換する。0:00が欠落・重複するDST境界も試験する |
| PHOTO-01 | iPhone撮影 | カメラ入力と写真ライブラリ選択を提供する。Safariによるデコード非対応形式はエラー表示 |
| PHOTO-02 | 保存制限 | 写真40枚/滞在。長辺最大1568px、JPEG再圧縮後最大1.3MB。暗号化前に容量検査する |
| LIST-01 | 手動追加 | 品名と任意の場所を入力可能。AIなしでも完結する |
| LIST-04 | 端末内AI候補 | 同一オリジンからモデルを取得し、ブラウザ内で推論する。画像解析のAPI呼び出しや外部送信なし。候補の所有者・重要度は推定しない |
| LIST-02 | AI候補（本番既定では無効） | 写真に見える私物を最大12件提案。候補の選択・編集後に暗号化保存 |
| LIST-03 | 容量 | 項目300件/滞在、追加APIは30件/リクエストまで |
| CHECK-01 | 本人によるチェック | 自動チェックしない。写真を表示し、各項目をタップしてオン/オフを保存する |
| CHECK-02 | 表示 | 未確認・重要度順で初期表示し、確認中に並べ替えない。写真は全体が見える表示で拡大可能 |
| DELETE-01 | 即時終了 | 削除確認後に端末の鍵を削除し、開いている画面の復号済みデータを閉じる。滞在および子データを削除し、サーバー側の失敗時はエラーを表示して再試行できる |
| DELETE-02 | 期限 | APIは期限切れ滞在を返さず、毎時のpurge関数がBlobメタデータ `expiresat` を見て削除する。開いている画面も期限を検査する |
| ERROR-01 | 失敗表示 | 保存・解析・復号・認証のエラーを画面へ表示する。保存失敗を成功として扱わない |

日程の登録後変更はAPIに存在するが、本版UIには編集画面を持たない。日程を間違えた場合は削除して再作成する。

## 4. アーキテクチャ

```mermaid
flowchart TD
  I[iPhone Safari / ホーム画面] --> S[Azure Static Web Apps Standard]
  S --> A[GitHub / 構成済みSNS]
  I --> K[IndexedDB: 非抽出AES鍵]
  S --> F[Azure Functions Flex: 所有者認可]
  F --> V[VNet統合]
  V --> P[Private Endpoint]
  P --> C[Blob Storage: 暗号文と期限メタデータ]
  P --> B[Storage: 配置パッケージ]
  F -. 明示同意時の写真のみ .-> G[Foundry: gpt-6.2-sol]
  F -. 判定 .-> D[Microsoft-Decision-1.1]
```

- Web: React / TypeScript / Vite。外部CDN・解析用SDKなし。
- API: Azure Functions Node.js 22。Static Web Appsとのリンク経由で利用し、直アクセスはEasy Authで拒否する。
- データアクセス: Managed Identity とStorage Blob Data RBAC。アカウントキー認証は無効。
- Storage（データ用コンテナー `data` を含む）: publicNetworkAccess無効、Blob用Private Endpoint 1つとPrivate DNSで接続する。組織ポリシーを緩和しない。メタデータもBlobに保存する。Table Storageは採用しない。組織ポリシー `StorageAccount_PublicNetwork_Modify` で公開接続が強制的に無効化され、Private Endpointはサブリソース（blob/table）ごとに必要になる。そのためTable用のPrivate EndpointとDNSゾーンが追加で必要になり、費用が下がらない。
- リージョン: Functions/Storage/監視はJapan East、SWAはEast Asia、FoundryはAustralia East。
- ホーム画面追加用manifest/iconあり。Service Workerは使用せず、写真やAPIをオフラインキャッシュしない。

## 5. 暗号化・脅威モデル

### 暗号方式

滞在ごとにWeb CryptoでAES-256-GCM鍵を生成し、`extractable=false` でIndexedDBへ保存する。鍵レコードは認証プロバイダーとユーザーIDで名前空間を分ける。各暗号化で96bit乱数IVを生成し、用途（title/label/photo/thumb）をAADに束縛する。サーバー形式は `{iv:base64, ct:base64}`。鍵のバックアップ・運営者による復旧は提供しない。

### 保護対象と限界

| 脅威 | 対応・残余リスク |
|---|---|
| 別ユーザーによる読取 | SWA認証、API所有者検査、所有者IDのSHA-256で分離したBlobパス（`u/<hash>/`） |
| DB管理者・バックアップ読取 | 写真・品名等は暗号文。滞在日付、項目数、チェック状態、解析スコア、ユーザー識別子等のメタデータは見える |
| 鍵の誤削除 | アカウントごとに分離。別アカウントのログイン・一括削除で他者の有効な鍵を消さない |
| 改ざん・用途間差し替え | GCM認証タグと用途AAD。別滞在の鍵では復号不可 |
| XSS・悪意ある配信コード | CSPで外部スクリプト等を制限。ただし開発者による悪意ある正規デプロイを防ぐものではない |
| 端末の不正利用 | ログイン中の端末・同一オリジンのJavaScriptは復号可能。非抽出鍵は本人認証器そのものではない |
| クラウドAI | 同意時のみ平文を転送。プロセス管理者のアクセスを暗号学的に排除できない |
| Microsoftの安全性監視 | 対象モデル・契約の条件により保持や人手レビューの可能性。写真を送信する前に最新のデータ処理条件を確認する |
| Safariのストレージ削除 | ITPやOSの容量管理でIndexedDBが消えると復旧不可。Safariとホーム画面アプリで鍵を共有できるとは限らない |

未ログインや別利用者のAPI要求は拒否する。ブラウザのストレージへのOSレベルアクセス、画面撮影、端末の侵害、悪意あるアップデートは保証の対象外。

## 6. データライフサイクル

| データ | 保存場所 | 期限・削除 |
|---|---|---|
| 写真・サムネイル・宿泊先・品名 | Blobの暗号文 | 滞在の有効期限を各Blobのメタデータ `expiresat` に設定し、毎時purgeで削除 |
| 暗号鍵 | 所有者のブラウザIndexedDB | 本人の終了操作時、またはアプリが期限切れを検出した時 |
| 生画像・AI応答 | ブラウザ/API/Foundry処理メモリ | アプリは平文をDB・ログに記録しない。ただし上流サービスの処理条件は別 |
| 利用回数 | Blob quota文書 | UTC日単位・2日後に期限切れ。濫用防止用で、滞在の写真とは独立 |
| Blobのバックアップ | なし | 論理削除・バージョニング・追加バックアップは構成しない。ストレージ内部の物理消去は非同期 |
| 運用テレメトリー | Application Insights / Log Analytics | 設定上30日。本文や画像はログ記録しない。アクセスに関するメタデータは残り得る |

削除は毎時のTimer関数 `purge` が行う。期限切れBlob、メタデータのないBlob（2日の猶予後）、親の滞在がない孤立Blob（1時間後）を削除する。保険としてライフサイクル管理で `data/` 配下を最終更新から400日後に削除する（purgeが止まった場合の上限）。読取APIも `expiresAt` を検査し、期限切れを返さない。

**「宿泊終了時に全データを破棄」は、利用可能性の停止と削除要求を意味する。オフライン端末の鍵、バックアップ、IdPのログ、AI事業者の保持データまで同時刻に物理消去することは保証しない。** 端末の鍵削除は他の端末へ遠隔伝播しない。鍵を失った暗号文の復元はできない。

## 7. AIモデルとDecisionの位置付け

- 本番既定の候補抽出: TensorFlow.js COCO-SSD Lite MobileNet V2。初回モデル取得は約19 MB、推論はCPUで実行。対応は携帯電話、ノートPC、バッグ、スーツケース、傘、歯ブラシなど15分類。同じ分類は候補1件にまとめる。未対応品目・同種複数個は手動入力で補う。ホテル備品との区別は本人が行う。
- 候補抽出: `gpt-6.2-sol`、DataZoneStandard、capacity 30。デプロイ名 `gpt-6.2-sol`。
- 判定: `Microsoft-Decision-1.1` version 1、GlobalStandard、capacity 10。デプロイ名 `decision-1-1`。
- Decisionは旅行のゴール自体を自律設定するためではなく、「持ち帰るべき私物か」「置き忘れると旅行に支障があるか」という固定された判断基準の確率的評価に用いる。最終的な候補選択とチェックは人が行う。
- 所有者判定は guest/hotel/unknown のchoice、重要度はnoulを使用。
- guest確率≧0.60は持ち物候補、hotel確率≧0.75は備品、それ以外は要確認。判定サービスの障害時は警告を返し、候補を非表示にしない。
- 現在の抽出プロンプトは備品を候補から除外するため、Decisionは抽出漏れを救済できない。実写で候補再現率を評価し、必要なら抽出条件を変更する。

### 評価

`scripts/eval/cases.mjs` の固定40ケースを用いた**テキスト入力の探索的評価**:

| 指標 | 結果 |
|---|---:|
| Decision 所有者判定argmax正解率 | 97.5% |
| Brier score | 0.04 |
| 比較用gpt分類正解率 | 97.5% |
| 私物24件のうち備品として非表示 | 0件 |
| 私物: 持ち物候補 / 要確認 | 23 / 1 |
| 備品16件: 備品 / 要確認 / 持ち物候補 | 15 / 1 / 0 |
| 私物での重要度二値正解率 | 75% |
| 判定バッチ中央値 | 約3.3秒 |

この小標本は実写の物体検出性能や本番環境の校正を保証しない。特に充電ケーブルなど曖昧な物を隠さない設計を優先する。モデル変更時は同じケースで再評価し、実際のホテル写真（権利・同意を取得済み）を用いた未使用テストセットを追加する。

## 8. APIとデータモデル

すべての業務APIに認証を要求する。所有者キーは `identityProvider:userId`。クライアントからの任意パーティション指定は受け付けない。

| API | 用途 |
|---|---|
| GET `/api/me` | 利用者・鍵名前空間・解析回数上限 |
| DELETE `/api/me/data` | 所有者パーティション内の全データ削除 |
| GET/POST `/api/stays` | 滞在一覧・登録 |
| GET/PATCH/DELETE `/api/stays/{id}` | 滞在詳細・日程更新・関連データ削除 |
| POST `/api/stays/{id}/photos` | 暗号化済み写真とサムネイル保存 |
| GET/DELETE `/api/stays/{id}/photos/{photoId}` | 暗号化写真の読取・削除 |
| POST `/api/stays/{id}/items` | 暗号化済み項目の追加 |
| PATCH/DELETE `/api/stays/{id}/items/{itemId}` | チェック・ラベル更新・削除 |
| POST `/api/analyze` | 同意済みJPEGの一時解析 |

ドキュメント共通: id/userId/type/expiresAt/ttl。stayは日付・タイムゾーンと暗号化title、photoは暗号化blob/thumb、itemは暗号化labelとphotoId・checked・source・確率を保持する。HTTP応答はno-store。

## 9. 認証プロバイダー追加

既定はSWA管理のGitHubのみ。Microsoft（aad）で作成済みの滞在はSNSアカウントへ移行しない。既存の暗号化データは元の期限に従い削除される。

Google / Apple / X / Facebook / LINEは設定生成に対応するが、各サービスのアプリ登録・審査・クライアント資格情報が必要で、資格情報なしに有効化はできない。ボタンは構成済みプロバイダーのみ表示する。

| プロバイダー | ビルド時に存在させるID設定 | SWAアプリ設定の秘密値 |
|---|---|---|
| GitHub | GITHUB_CLIENT_ID | GITHUB_CLIENT_SECRET |
| Google | GOOGLE_CLIENT_ID | GOOGLE_CLIENT_SECRET |
| Apple | APPLE_CLIENT_ID | APPLE_CLIENT_SECRET（Appleの署名済みclient secret、有効期限管理が必要） |
| X | TWITTER_CONSUMER_KEY | TWITTER_CONSUMER_SECRET |
| Facebook | FACEBOOK_APP_ID | FACEBOOK_APP_SECRET |
| LINE | LINE_CLIENT_ID | LINE_CLIENT_SECRET |

コールバックURLは `https://<ホスト名>/.auth/login/<provider>/callback`（Xの `<provider>` は `twitter`）。LINEはOpenID Connect well-knownを利用する。SWAのカスタム認証を有効にすると管理版GitHubも無効になるため、GitHubを同時にカスタム登録する。GitHubのID設定がなければ構成生成を中止する。IDと秘密値はSWAのアプリ設定に保存し、IDだけをビルド環境へ渡して再ビルド・再デプロイする。本番への切り替え前に既存GitHubユーザーの滞在と暗号鍵が引き続き利用できることを確認する。

## 10. 性能・予算・運用

- 初期対象は少人数。快適性の目標は通常の一覧操作5秒以内、写真解析60秒以内。未達時に再操作を誘発しないエラー表示を行う。
- 低頻度利用を優先し、Functions Flex Consumptionは最小の512 MB、Always Readyは0台、最大インスタンス数は10とする（不正な大量アクセス時の課金上振れを抑える）。待機中はゼロへ縮退するため、初回アクセスのコールドスタートを許容する。CPUも小さくなるため、2048 MBに比べて実行時間が延びる可能性がある。メモリ割当量の削減率を総料金の削減率とみなさない。
- データはBlob Storage（従量制）、Foundryはトークン従量制を維持する。クラウド写真解析は無効で、モデルを配置しているだけで予約スループット課金は発生しない。端末内の画像解析はAzureの推論料金を消費しない。
- Log Analyticsは従量制・保持30日とし、取り込み上限はサービスが許す最小の0.023 GB/日。超過時には診断ログが欠ける。上限の反映遅延や対象外データがあるため、料金の強制上限とはみなさない。
- 日次AI上限はユーザー単位30回（UTC日）、実行失敗時も1回として消費する。全ユーザー合計の課金上限ではない。
- SWA Standard: 参考小売価格 約1,432円/月。
- Private Endpoint: 1.5909円/時 × 730時間 × 1個 ≒1,161円/月。
- 上記の固定部分は約2,593円/月。さらにPrivate DNS・Storage・Functions・監視・AIトークン・通信料金等がかかる。少量利用の管理目標は合計10,000円/月未満とし、実請求で検証する。AI料金の包括的な定額見積りはしない。
- 未使用でもSWA Standard、1つのPrivate Endpoint、Private DNS等の固定費は残る（目安: SWA Standard 約$9、Private Endpoint 約$7.3、Private DNS 約$0.5で月約$18。Cosmos DBをBlobへ移行してPrivate Endpointを1つ減らした。従量分はほぼゼロ）。SWA Freeは既存FunctionsのリンクとカスタムSNS認証に対応しない。Private EndpointはStorageの公開接続を禁止する組織ポリシーに従い維持する。単なるプラン変更でゼロ円にはできない。さらに削減するには、データ保存・認証・接続方式の設計変更と移行検証が必要。
- サブスクリプションの請求通貨はUSD。予算アラートは60 USD（参照レート159.095円/USDで約9,546円）。為替変動・税・契約割引により異なる。80%実績、100%予測で通知する。
- **Azure Budgetは通知であり強制停止ではない。公開GitHub認証では他者も利用できるため、月額上限を保証できない。** 公開範囲の拡大前に招待制・全体レート制限・費用連動停止を設計する。
- 対障害: 再試行の前に一覧を確認する。複数項目保存や滞在カスケード削除は全体トランザクションではなく、失敗時に部分反映があり得る。重複防止・並行操作の強化は拡張要件。
- 定期確認: 予算、AI応答失敗、認証資格情報期限、Private DNS、期限切れデータ、ログに本文がないこと。

## 11. 検証とリリースゲート

- 単体試験: 所有者認可、偽装ドメイン、日付/DST、暗号文検証、Decision閾値、暗号往復・改ざん・非抽出鍵、ユーザー別鍵削除。
- ブラウザ試験: 390×844、作成→写真→実モデルでノートPC検出（解析API呼び出しゼロ・別オリジンへの通信ゼロ）→候補保存→再読込→写真付き手動チェック→鍵削除。手動追加と任意のクラウド分岐も検査する。業務APIは模擬応答で、クラウドの認証・DB連携を代替しない。
- 公開スモーク: HTTPS、ログイン画面、SWA `/api/me` が未認証401、GitHubリダイレクト、Microsoftログイン経路の拒否、Function直アクセス拒否。
- 保存監査: `scripts/verify-at-rest.mjs` をPrivate Endpointへ到達できる実行環境から、Storage Blob Data Reader権限で実行。本文を表示せず形状・期限を検査し、0件は合格扱いにしない。この検査だけで暗号の安全性を証明しない。
- 合成データ試験: `scripts/smoke-blob.mjs` で実Blobに一時的な暗号文を作成し、読取・復号・作成専用条件（409）・期限メタデータ・削除を確認する。実ユーザー写真の保存監査や期限到達時の長時間試験とは区別する。
- 本人の実IdPサインイン、実Blob読書き、iPhone実機カメラ、期限の長時間試験、実写AI精度は本番利用前に別途確認する。

## 12. 変更管理

機能追加ごとに要件ID・受入条件・データ保存範囲・鍵互換性・費用影響を更新する。暗号形式や所有者キーを変更する場合は既存暗号文の読取互換性と移行時の消去を設計する。

優先する拡張: iPhone実機での速度・実写評価、旅行用品を含む端末内モデルへの拡張、独立したクライアント配布・検証、全体予算制御、チェックアウト時刻指定、日程編集UI、項目更新の冪等性、passkey PRF等を用いた本人限定の複数端末鍵管理。

## 参考資料

- [Static Web Apps認証](https://learn.microsoft.com/azure/static-web-apps/authentication-authorization)
- [カスタム認証](https://learn.microsoft.com/azure/static-web-apps/authentication-custom)
- [Blob Storageのライフサイクル管理](https://learn.microsoft.com/azure/storage/blobs/lifecycle-management-overview)
- [Azure OpenAIのデータ処理](https://learn.microsoft.com/legal/cognitive-services/openai/data-privacy)
- [Microsoft Decision](https://ai.azure.com/catalog/models/Microsoft-Decision-1.1)
- [Azure小売価格API](https://learn.microsoft.com/rest/api/cost-management/retail-prices/azure-retail-prices)
