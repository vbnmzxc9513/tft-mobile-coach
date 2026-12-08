# 聯盟戰棋 S19 自動數據透明掛件（稜鏡巡演 19.1b）

專為 **Windows 電腦玩 TFT（台服繁中 TW2）** 打造的**雙視窗透明懸浮掛件**（Electron + React + TypeScript）：
**所有自動偵測、Tier 分級、平均名次、勝率顯示與目標陣容高亮皆 100% 在本機自動執行，不依賴 LLM**；LLM 僅作為按需開啟的問答助手。

> 舊版 `S18/` 快照保留作歷史復盤；目前預設資料入口為 `S19/current.json`。

追蹤實戰推薦問題與修正進度，請見[架構審查與待辦清單](#架構審查與待辦清單)。

## 核心架構

1. **全螢幕永久穿透浮動數據層（`#hud`）**：
   - 純本機影像指紋比對（預建 94 位英雄卡面、345 個增幅圖示與 97 件裝備指紋：8 散件 + 36 成裝 + 21 轉職徽章 + 32 神器，每 ~1.2 秒自動掃描，單次耗時 < 15ms，不讀寫遊戲記憶體、與 Vanguard 相容）。
   - 直接在遊戲 **5 格商店卡片上方**浮動顯示角色 **Tier（S/A/B/C/D）、平均名次、前四率、吃雞率**。已有盤面、羈絆或複本證據時同步顯示選牌分數。釘選陣容後，對應英雄進商店會亮起金色 **★ 目標** 邊框。
   - 出現 **3 選 1 增幅畫面**時自動在卡片上方顯示增幅階級（銀／金／稜鏡）、推薦標記與繁中效果摘要；左側同步顯示偵測到的裝備欄道具 Tier 與勝率。
2. **即時排位數據引擎（LoLCHESS.GG ＋ MetaTFT）**：
   - 啟動時自動背景同步最新排位數據（已內建 `19.1b` 快照 `19.1-16.23.1-20261207-1406`、2,576 萬+ 場排位盤面供離線秒開）：
     - **94 位英雄**（Tier、均名、前四率、吃雞率、LoLCHESS 繁中羈絆與推薦裝）
     - **145 件裝備**（Tier、均名、前四率、吃雞率、合成配方與 19.1 改動）
     - **25 套即時排位強勢陣容**（支援一鍵釘選到商店高亮）
     - **355 個 S19 增幅裝置**（銀／金／稜鏡分類與說明；註：Riot 已於公開 API 停用單獨增幅勝率，故不虛構假勝率）
3. **按需 LLM 問答助手（完全選填）**：
   - 平常 0 Token 消耗；只有在你想問「這回合怎麼轉陣／裝備怎麼分」時，才透過「問 AI」分頁或按 `Alt+S` / `Alt+D` 呼叫（自動附帶本機已偵測的商店、裝備與釘選陣容上下文）。

## 全域快捷鍵

- `Alt + A`：開啟／暫停本機自動螢幕偵測
- `Alt + T`：切換側欄控制面板點擊穿透／互動（全螢幕浮動數據層永遠保持穿透）
- `Alt + H`：顯示／隱藏側欄控制面板
- `Alt + S`：按需截圖問 AI 教練
- `Alt + D`：按需截圖請 AI 給定陣建議

## Windows 本機啟動方式

請先確認電腦已安裝 **Node.js 20+**，並將《聯盟戰棋》顯示模式設為 **「16:9 無邊框視窗（Borderless）」**。

```bash
cd desktop
npm install

# 開發模式啟動（自動開啟全螢幕浮動層 + 側欄控制面板）
npm run dev

# 打包成 Windows 可攜版 / 安裝檔（輸出到 desktop/release/）
npm run pack:win
```

## 更新 S19 資料與指紋庫

```bash
# 同步最新 LoLCHESS 繁中資料＋MetaTFT 排位勝率數據
python3 S19/sync_live_stats.py

# 重新產生 94 英雄 / 345 增幅 / 97 道具（8 散件 + 36 成裝 + 21 轉職徽章 + 32 神器）本機視覺指紋庫
python3 S19/build_fingerprints.py

# 驗證 S19 資料快照
python3 S19/validate_snapshot.py
```

## 架構審查與待辦清單

**2026-12-05 審查基準**　以 `a43177b` 加上當時工作目錄的修改、[S19 資料包](S19/current.json) `19.1-16.23.1-20261205-0907` 為準。規則版為 19.1，排位統計版為 19.1b。下列結果來自程式審查與本機模擬，尚未用真實對局或 Android 實機驗證。

**主要結論**　保留版本資料包、本機決策與雙平台共用介面。推薦流程應先確認玩法成立條件，再比較當局適配度，最後檢查操作是否可行。目前 25 套即時陣容有 23 套包含解鎖英雄，17 套把解鎖英雄列為核心。[推薦引擎](desktop/src/lib/compEngine.ts) 主要依啟動等級排除過晚的陣容，仍可能把缺少必要條件的玩法列為首選。

### 評估基準

以下為本輪工程審查的主觀評分，整體約 **5.5/10**。分數用於記錄問題優先順序，不代表實戰勝率或測試通過率。

| 項目 | 分數（滿分 10） | 主要依據 |
| --- | ---: | --- |
| 資料架構 | 8 | 有版本入口、來源追溯、雜湊與離線重建 |
| 跨平台架構 | 8 | Electron 與 Android WebView 共用介面和推薦邏輯 |
| 自動版本更新 | 6 | 能同步資料，缺少即時陣容版本與引用驗證 |
| 陣容推薦 | 5 | 已考慮來牌、裝備、經濟與階段，缺少玩法成立條件 |
| 增幅判斷 | 2 | 可辨識候選，未區分已選增幅與當局適配度 |
| 轉職徽章判斷 | 2 | 有推薦裝備，缺少數量、持有人與替代變體 |
| 神器判斷 | 1 | 有圖鑑，缺少辨識與玩法關聯 |
| 英雄解鎖 | 4 | 有任務說明，未完整追蹤進度與期限 |
| 定陣指引 | 4 | 原始職業可能覆蓋英雄增幅改變後的定位 |
| 跨賽季維護 | 5 | 版本常數散落多處，Python 與 TypeScript 重複轉換資料 |

### 已完成的審查與驗證

勾選代表已執行該項檢查。下方修正工作獨立追蹤，重現問題不代表已修復。

- [x] 追查官方圖鑑、人工攻略、即時統計、推薦、鎖定與轉陣流程，盤點 25 套即時陣容與 5 套人工攻略。
- [x] 執行 `python S19/validate_snapshot.py`，雜湊、94 位英雄、32 位解鎖英雄、36 份配方與離線重建通過。
- [x] 執行 `node scripts/verify-cross-platform-sync.mjs`，30 個跨平台 RPC 通道與共用視覺設定檢查通過。
- [x] 在 `desktop/` 執行 `npm test`，既有測試 32/32 通過。
- [x] 用實際快照模擬英雄增幅、重抽、解鎖期限、徽章與神器情境，重現下表問題。
- [x] 在暫存副本注入錯誤版本、無效英雄和裝備 ID，重算雜湊後驗證仍通過，確認驗證缺口。

### Windows 實戰辨識修正

重播 12 月 5 日的兩張實戰畫面。五個手動商店框存於主螢幕模式，每格佔畫面約 8.6% × 7.9%。Bug 紀錄當時使用遊戲視窗。主螢幕畫面的工作列也會改變用來定位商店的底邊，舊版因此找不到升級與重抽按鈕。修正後兩張畫面各辨識出三張牌與兩個空位。手動框若包含卡框或底部文字，會在同一格內比對較小的卡面區域。

遊戲視窗的三個增幅手動框約佔畫面 9.1–12.4% 寬、27.8–32.3% 高。增幅指紋只取卡片上方的圖示，原本縮小整個手動框會混入卡片文字。修正後會在大框內找圖示，並以同一列多格結果判定。銀、金、稜鏡分級已通過合成樣本測試，待使用三選一實戰畫面驗證。

### 回歸測試案例

| 案例 | 審查時觀察 | 修正後應有行為 |
| --- | --- | --- |
| 安妮輸出陣 `cluster_430017` | 3-2、6 等、80 血、50 金，場上安妮、伊莉絲、拉克絲、卡桑帝、泰貝爾、妮可，有寶石手套與精進之矛。未確認專屬增幅仍得 99 分、排名第一 | 只有確認選到「泰貝爾！我看不到舞台」才開放此輸出變體。看到候選或持有泰貝爾都不能代替確認 |
| 低費重抽 | 安妮陣叫玩家 6 等追三星關，伊莉絲陣與賽特陣分別叫玩家 5 等追三星關、亞菲利歐 | 5、6 等的一般商店 5 費機率為 0%。解鎖首張與持續慢刷應分開判斷 |
| 瑟菈紛 | 人工攻略在 2-1 鎖定後遺失四次刷新提醒。第三階段未確認解鎖，超流行柯布柯仍得 93 分、排名第一 | 第二階段選秀前提示刷新進度，期限後區分已解鎖、確定錯過、紀錄不足。保留可行替代玩法 |
| 徽章與神器 | 古典樂燼同時列出兩枚殺戮者徽章。IllBeats 達瑞文在無特殊裝、金幣蒐集者、ILLBEATS 徽章三組輸入下均為 89 分 | 核實徽章是否同時需要，分開一般版與特化版。強化條件只影響適配度，不能直接當成必備 |
| 增幅推薦 | 5 套攻略共 21 個不同推薦名稱，僅 15 個匹配並全域標 S，其餘 6 個未匹配 | 用穩定 ID 關聯，未解析項目列入審核，依當局狀態說明推薦原因 |

規則與玩法核對來源包括 [Riot 19.1 版本說明](https://teamfighttactics.leagueoflegends.com/en-us/news/game-updates/teamfight-tactics-patch-19-1/)、[安妮英雄增幅攻略](https://tftflow.com/composition/set19/tibbers-i-cant-see-the-stage)、[超流行重抽攻略](https://tftflow.com/composition/set19/hyperpop-reroll)與 [IllBeats 達瑞文變體](https://tftflow.com/composition/set19/illbeats-draven)。社群攻略會更新，改版時需重新核實適用版本。

### 2026-12-06 複審

**13 項中 2 項達到原訂驗收，11 項仍開放。** P0-01 已分開記錄角色和重抽目標，仍須由 P0-02 核實其他英雄增幅玩法。P0-05 已通過共用 React 介面靜態渲染測試，尚未在 Android 裝置驗證。

本次重新執行 S19 快照驗證、3 項 Python 反例測試、30 個 RPC 通道檢查、46 項桌面測試、Electron 與 React 建置，以及 9 張原尺寸或縮放影格的 45 格商店辨識測試，均通過。未重新封裝 EXE 或 APK。以下是額外手動注入的反例，尚須加入自動回歸測試。

| 優先級／待辦 | 複審結果 | 下次驗收 |
| --- | --- | --- |
| P0-02、P0-03 | 安妮原 ID 在未知或未選時會被排除，已選時正確追安妮。僅將 ID 換為 `cluster_999999`，未確認增幅又以 99 分排名第一 | [成立條件](desktop/src/lib/strategy.ts)與角色轉換共用穩定玩法識別。測試換 ID 及舊 ID 被其他陣容重用 |
| P0-03 | 9 等只輸入 5、6 等重抽陣時，可行清單為空，但 [topPick 與路線樹](desktop/src/lib/compEngine.ts)仍回傳過期首選和 3 條分支。[手動轉陣](desktop/src/lib/lockedPlanEngine.ts)也只對過期路線扣分 | 無可行陣時回傳空結果，僅剩 1、2 套時不得拿過期陣補足 |
| P0-04、P1-02 | 3-2、5 等、60 金、80 血，已持有柯布柯且希格斯三星。商店依序未出現、出現、未出現柯布柯，鎖定指引在「確認解鎖／慢刷／確認解鎖」間跳動 | 將本局確認過的解鎖狀態傳給探索、鎖定與下一張推薦，換店後保留，新對局重設 |
| P1-02、P1-03 | 第三階段未確認瑟菈紛時超流行仍以 93 分排名第一。IllBeats 達瑞文的無特殊裝、金幣蒐集者、ILLBEATS 徽章三組輸入均為 88 分 | 顯示任務不確定性，依變體列出加分理由，並保留不需要特殊裝備的路線 |

### 修正待辦

#### 2026-12-06 自動續作：送審中

本輪先核對現有工作目錄與上述複審結果，再交由三個子代理分工實作。原指定的 `desktop/release/diagnostics/test` 實際檔案是 `test.PNG`。以下為本輪已實作的送審範圍；「送審中」不等於整項驗收通過，尚未完成的條件繼續保留未勾選。

| 待辦 | 本輪送審範圍 | 仍待完成 |
| --- | --- | --- |
| P0-02、P0-03 | 安妮玩法條件與角色轉換共用玩法識別，換 cluster ID 不繞過條件，舊 ID 重用不誤擋；可行清單為空時不再回傳過期首選或轉陣，少量可行路線不以過期路線補足 | 其他英雄增幅逐套核實，以及完整偏好、替代、互斥與期限模型 |
| P0-04、P1-01、P1-02 | 本局高信心商店或人工持有的解鎖正證據保存，換店、遮擋與賣出不撤回；探索、鎖定共用，新對局清空 | 任務次數、期限、互斥、人工任務狀態與阿卡莉案例；其他增幅／特殊裝備登記 |
| P1-05 | 網頁資料包由 manifest 產生載入路徑；依當前規則修正升 8 經驗值文案與經濟說明，替代版本與商店機率測試通過 | Android 預設檔名、同步腳本及其餘賽季字串仍未全面移除 |
| 辨識與評分可靠性 | 羈絆所有可行解的交集才可列為確定棋子；持有、歷史與釘選僅影響推測排序。低信心、殘差、搜尋截斷與放寬條件不認證盤面；歷史推論逾 8 秒退出即時證據。盤面不完整時商店暫停替換分，仍保留確定複本的升星提示；隱藏面板、未知數量及低信心羈絆不加分 | 更多實戰畫面、Android 實機與完整棋子身分辨識 |

**辨識限制**：目前備戰區辨識的是佔位、血條與星等，英雄身分需購牌紀錄、手動登記或其他證據；場上也不是逐隻模型辨識。`test.PNG` 可見兩隻備戰棋子，舊偵測卻九格判空；畫面 5 等也曾以低信心讀成 3 等。本輪修正備戰座標／血條偵測，低信心等級回退未知。七項羈絆中仍有部分數量無法讀取，不能宣稱完整盤面辨識已解決。

**本輪驗證**：`npm test` 63/63 通過（含玩法換 ID、過期路線、低信心羈絆、解鎖保存、盤面證據過期與替代 manifest／規則測試）；`npm run test:vision:fixtures` 通過 12 張原尺寸／縮放影格、60 格商店及備戰／增幅檢查。新增實拍 [reserve-2-7.png](desktop/tests/fixtures/desktop-shop/reserve-2-7.png)：原尺寸與 1280 寬可讀兩格一星備戰，960 寬僅一格且星數未知，不冒稱辨識成功。S19 快照、3 項 Python 反例與 30 個 RPC 通道檢查通過。Windows 可攜版已於 2026-12-06 07:49（台北）重新封裝至 `desktop/release/TFT-S19-Coach-Portable.exe`，並核對封裝內主要程式與目前建置相同；未做新 EXE 對局啟動驗收，亦尚未進行新的真實對局或 Android 實機驗收。

#### 2026-12-06 第二輪續作：部分送審中

已讀取上一輪執行紀錄，確認 Windows 可攜版已封裝，再由三個子代理續作並整合下列修正。保留既有未提交變更。以下是本輪送審範圍，未宣稱全部 action items 完成。

| 待辦 | 本輪新增送審範圍 | 待後續驗收 |
| --- | --- | --- |
| P0-02、P0-03 | 兩套雷尼克頓、歐拉夫、莉莉亞、伊莉絲、賽特輸出變體，使用英雄／啟動等級／輸出配裝識別，共用已選增幅門檻及主 C 轉換；增幅人工登記隨對照表擴充，釘選也重新正規化定位 | 本機 catalog 描述與 liveComps 配裝交叉核對，未重新驗證外部攻略；上游全面換裝或改等級後仍可能無法識別。一般替代、偏好與互斥模型尚未完成 |
| P0-04、P1-01、P1-02 | 新增本局人工解鎖狀態／次數登記，探索與鎖定共用、新對局清空；瑟菈紛區分過期紀錄不足、人工確認錯過、任務完成待首刷；兩種阿卡莉處理互斥與衝突提示。缺少核心解鎖證據會扣分，確認錯過／互斥則排除路線並停止該核心刷新建議；可靠持有或商店正證據優先於舊人工紀錄 | 未自動計數刷新／任務動作；次數不自動認證完成。神器、徽章與持有人登記仍未完成 |
| 辨識與評分可靠性 | 修正購牌身分誤當確定上場位置：需當前所有可行解確認位置，弱／矛盾證據立即退出評分。新增牆鐘到期，停止掃描亦在 8 秒後撤銷舊影格商店／羈絆／裝備及推論盤面的即時評分證據，保留歷史顯示與本局已確認解鎖 | 沒有新增棋子圖像身分模型，亦未解決所有小尺寸羈絆數字 OCR；仍需更多實拍與 Windows／Android 對局驗收 |

本輪回歸涵蓋六套英雄變體、未知／錯過期限、阿卡莉互斥、低信心商店、停止擷取時的牆鐘到期，以及原有實拍測試。驗證與封裝結果見下方最新紀錄。

完成實作並通過對應驗收後才勾選，附上測試名稱或提交紀錄。部分完成時保留未勾選並註明剩餘工作。以下編號供後續 issue、提交與測試引用。

#### P0　避免誤導玩家

- [x] **P0-01 分離角色定位與重抽目標**。統計轉換與階段指引分開記錄主 C、主坦、追三星目標與後期補強。安妮增幅版以安妮為輸出核心。驗收見 [三套低等重抽路線回歸測試](desktop/tests/exploration.test.cjs)。
- [x] **P0-02 建立英雄增幅對照**。全部 7 套 Set 19 英雄增幅變體皆完成外部核實，新增 `DA_Kennen19_HeroAugment`（凱能）並補齊擴充的 `offensive_item_ids` 與 `activation_levels`；已確認候選畫面不能代替選取，且回歸測試已與即時 MetaTFT 快照去耦合（提交 `3bec7c2`、`e874e5d`）。驗收見 [七套英雄增幅回歸測試](desktop/tests/hero-strategy.test.cjs) · [安妮增幅測試](desktop/tests/exploration.test.cjs)。
- [x] **P0-03 統一陣容成立條件**。以 `comp_variants` 與 [變體評估模組](desktop/shared/compVariants.ts) 統一必要（required）、偏好（preferred）、替代（alternative）、互斥（exclusive）條件與變體出裝覆寫，並完整接線至陣容探索、釘選、人工攻略、轉陣與商店提示（提交 `e874e5d`、`26a2452`）。驗收見 [變體資料測試](desktop/tests/comp-variants.test.cjs) · [變體引擎整合測試](desktop/tests/variant-engine.test.cjs) · [解鎖與釘選回歸](desktop/tests/unlock-state.test.cjs)。
- [ ] **P0-04 檢查操作可行性**。所有自動化可行性、變體與解鎖回歸檢查均已通過（含低等重抽、高費後期補強、買牌／刷新預算、散件分配、首刷與一般商店機率區分及本局已確認解鎖沿用）；尚待真實對局中任務、金錢與商店畫面同步實測驗收。[重抽測試](desktop/tests/exploration.test.cjs) · [鎖定計畫測試](desktop/tests/locked-plan.test.cjs) · [變體引擎整合測試](desktop/tests/variant-engine.test.cjs) · [解鎖與釘選回歸](desktop/tests/unlock-state.test.cjs)
- [x] **P0-05 保留人工攻略內容**。鎖定計畫保留開局條件、推薦增幅、解鎖目標及分階段攻略。Windows 與 Android 共用介面的測試都驗證了 2-1 鎖定妮可瑟菈紛會顯示選秀前刷新 4 次的提醒。[鎖定計畫測試](desktop/tests/locked-plan.test.cjs)

#### P1　補齊當局狀態與改版驗證

- [x] **P1-01 手動登記與對局保存**。透過 [對局特殊狀態模組](desktop/src/lib/matchSpecials.ts)、[狀態 Hook](desktop/src/hooks/useMatchState.ts) 與 [即時 HUD 面板](desktop/src/components/LiveHudTab.tsx) 支援 7 套英雄增幅、解鎖狀態／次數、轉職徽章（數量＋持有人）、神器（持有人）與特殊開局奇遇的手動登記；切換分頁完整保留，且兩處新對局重設入口皆會清空（提交 `fb8f896`）。驗收見 [對局特殊狀態測試](desktop/tests/match-specials.test.cjs)。
- [ ] **P1-02 追蹤解鎖進度與期限**。自動化解鎖期限（未完成／錯過／資料不足）、兩種阿卡莉互斥與衝突處理、以及高信心商店／持有證據優先規則皆已通過；尚待真實對局驗證與任務刷新次數自動計數。[解鎖狀態測試](desktop/tests/unlock-state.test.cjs)
- [x] **P1-03 管理陣容變體與增幅適配度**。於 [S19 規則檔](S19/19.1-rules.json) 建立 5 個陣容家族、11 組結構化 `comp_variants`（含穩定 `strategy_id`、來源、`applicable_patch`、需求數量、持有人與替代方案）；修復全數 6 個未匹配攻略增幅並改以 `recommended_augment_ids` 關聯；移除跨陣容共用的全域 `S` 標記，改以情境式 `evaluateAugmentFit` 依當局狀態計分並顯示理由（提交 `e874e5d`、`fb8f896`、`26a2452`）。驗收見 [變體資料測試](desktop/tests/comp-variants.test.cjs) · [增幅適配度測試](desktop/tests/augment-fit.test.cjs) · [變體引擎整合測試](desktop/tests/variant-engine.test.cjs)。
- [x] **P1-04 強化發布前驗證**。[快照驗證腳本](S19/validate_snapshot.py) 嚴格驗證 `live_patch`、英雄／裝備引用、`recommended_augment_ids`／`recommended_augments`、`hero_carry_strategies`、`comp_variants`、`item_categories` 與 97 件裝備指紋；桌面快取按棋組與排位版號隔離（提交 `b354a77`、`e874e5d`）。驗收見 [資料包驗證測試](S19/test_validate_snapshot.py) · [指紋建置測試](S19/test_build_fingerprints.py) · [桌面快取測試](desktop/tests/live-stats.test.cjs)。
- [x] **P1-05 移除版本硬編碼**。網頁、Android 資料包與 Python 同步按 manifest 讀取攻略檔名。Electron 即時統計與快取、經濟、階段提示及商店可行性使用現行規則。替代資料包的改名攻略、19.2 版 72 XP、商店欄位重排，以及 Android 熱更新損毀回退均通過。跨棋組預設與策略資料遷移由 P2-03 追蹤。[規則文案](desktop/tests/rule-text.test.cjs) · [桌面統計](desktop/tests/live-stats.test.cjs) · [Python 同步](S19/test_sync_live_stats.py) · [Android 資料包](android/app/src/test/java/com/tfts19/coach/DataPackManagerTest.kt)

#### P2　降低跨平台與跨賽季維護成本

- [x] **P2-01 統一資料轉換**。消除 [Python 同步腳本](S19/sync_live_stats.py) 與 [Electron 即時同步](desktop/electron/liveStatsService.ts) 的策略差異，改為共同讀取 [S19 規則檔](S19/19.1-rules.json) 的 `activation_profiles` 與 `hero_carry_strategies`（`desktop/shared/ruleText.ts`、`desktop/shared/compStrategy.ts`），並以 [跨平台契約腳本](scripts/verify-cross-platform-sync.mjs) 的 14 組 Python／TS 位元組等價驗證守門（提交 `9f5f05e`、`07209e6`）。
- [ ] **P2-02 擴充特殊裝備辨識**。Desktop 與 Android 皆已實作 97 件裝備指紋（8 散件 + 36 成裝 + 21 轉職徽章 + 32 神器）、類別感知低信心回退與手動覆寫保留（提交 `b354a77`），並通過 [指紋建置測試](S19/test_build_fingerprints.py)、[桌面裝備辨識測試](desktop/tests/vision-items.test.cjs) 與 [Android 視覺比對測試](android/app/src/test/java/com/tfts19/coach/VisionMatcherTest.kt)；尚待真實 Windows／Android 徽章與神器實拍畫面驗證，保留未勾選。
- [x] **P2-03 建立跨賽季遷移流程**。建立 [跨賽季差異與稽核 CLI](scripts/check-set-migration.mjs)（`S18 -> S19` 實測 0 錯誤／0 警告）、失效策略偵測、嚴格執行期棋組隔離與回滾測試，並已接入 CI（`.github/workflows/ci.yml` 的 `verify-cross-platform` 工作）隨每次 PR／push／手動觸發自動守門（提交 `25cbed7`、`3bec7c2`）。驗收見 [遷移腳本測試](scripts/check-set-migration.test.mjs) · [棋組隔離與回滾測試](desktop/tests/set-migration.test.cjs)。

**第二輪驗證（2026-12-06T11:04:29.1398748+08:00）**：桌面測試 78/78、實拍辨識 12 張／60 格商店及備戰／增幅檢查、S19 快照與 3 項 Python 反例、30 個 RPC 通道、Electron／React 建置及 whitespace 檢查通過。Windows 可攜版重新封裝成功，已核對封裝內入口、主要 Electron 程式與全部 renderer assets 和當輪建置相同。EXE SHA256：D75BE5F92B74E1DB28B104FC8925C88FF0C7E34BFB8C0E75D308090DB8327F5C。未執行新 EXE 對局啟動或 Android 實機驗收。

#### 2026-12-06 第三輪審查

三個 Sol 子代理分別實作解鎖與商店判定、Python／Electron 版本規則、Android 資料包載入，整合後由主代理審查。**13 項待辦已完成 3 項。** 本輪勾選 P1-05，P0-03、P0-04 與 P1-02 的其餘條件仍依上方清單追蹤。

- 審查補齊錯過解鎖期限後的釘選停用、商店推薦的首刷標記，以及換店後保留的本局解鎖證據。低信心、空格與過期影格不會確認解鎖，兩種阿卡莉的矛盾證據會暫停相關路線。[解鎖與釘選回歸](desktop/tests/unlock-state.test.cjs)
- 驗證替代版本同時更新統計文案、經濟、商店判斷、人工攻略、速查與 AI 問答。Android 從同一份 manifest 載入檔案。熱更新資料中斷或損毀時會保留可用的完整資料包或回退內建資料包。[規則回歸](desktop/tests/rule-text.test.cjs) · [Android 資產回歸](android/scripts/sync-assets.test.mjs)
- 桌面 88/88、實拍辨識 12 張影格與 60 格商店、S19 快照、Python 4/4、30 個 RPC 通道、Electron／React 建置及 Android 資產 3/3 通過。Android Gradle 單元測試 13 項通過，實拍套件 1 項因缺少標註清單跳過。本輪未重新封裝 EXE 或 APK，亦未做新對局或 Android 實機驗收。

#### 2026-12-07 架構重構與 CI 守門基準

完成三項架構與 CI 提交（**13 項待辦已完成 4 項**，本輪勾選 **P2-01**）：

- **`5cc8afb` Android Overlay 控制器拆分**：將 [CoachOverlayService.kt](android/app/src/main/java/com/tfts19/coach/CoachOverlayService.kt) 拆分為 `ScreenCaptureController.kt`、`OverlayWindowController.kt` 與 `RosterSyncController.kt`，補齊 [OverlayControllersTest.kt](android/app/src/test/java/com/tfts19/coach/OverlayControllersTest.kt)。
- **`9f5f05e` 共用層抽取、規則資料驅動與資料包硬化**：抽取 `desktop/shared/` 純邏輯層並改以 esbuild（[build-electron.mjs](desktop/scripts/build-electron.mjs)）建置 Electron；新增 Windows 端資料包 SHA-256 驗證與損毀回退（[packManifest.ts](desktop/electron/packManifest.ts)、[data-pack.test.cjs](desktop/tests/data-pack.test.cjs)）；將英雄增幅變體、解鎖期限／互斥與啟動曲線全面資料驅動至 [19.1-rules.json](S19/19.1-rules.json)（策略／解鎖／同步程式碼零硬編碼 `DA_*19` ID）；並將 [App.tsx](desktop/src/App.tsx) 瘦身拆分為 6 個專責 React hooks。
- **`07209e6` CI 工作流程與 6 項自動化守門**：建立 [.github/workflows/ci.yml](.github/workflows/ci.yml)（支援 `push`、`pull_request` 與手動 `workflow_dispatch` 觸發，涵蓋 S18/S19 快照、跨平台契約、Android JVM 單元測試、Windows Electron/React 建置與實拍回歸），並於 [verify-cross-platform-sync.mjs](scripts/verify-cross-platform-sync.mjs) 實作 6 項守門：30 個 RPC 通道契約、單一版本號同步、`current.json`／`vision-config.json` SHA-256、Renderer→Electron 邊界（`desktop/src/` 零匯入 `desktop/electron/`）、零硬編碼 `DA_*19` ID，以及 14 組 Python／TS 啟動曲線位元組等價檢查。
- **S19 即時數據同步基準**：2026-12-07 實測 `S19/sync_live_stats.py` 可正常拉取 19.1b 最新排位統計（25,640,128 場盤面）；因上游 MetaTFT 陣容切換（`Fast 9` 變動與英雄增幅配裝偏移），最新快照更新將併同後續規則擴充與測試去耦合一併合入，本基準暫維持 `19.1-16.23.1-20261205-1455`。

#### 2026-12-08 Phase A–C 收斂與最終驗證基準

完成 Phase A–C 全流程實作、CI 守門接入與自動化回歸（**13 項待辦已完成 10 項**；本輪新勾選 **P0-02、P0-03、P1-01、P1-03、P1-04、P2-03**，剩餘 **P0-04、P1-02、P2-02** 待實機對局與實拍驗收）：

- **跨賽季遷移與去耦合（`25cbed7`、`3bec7c2`）**：新增 [check-set-migration.mjs](scripts/check-set-migration.mjs) 差異／稽核 CLI、嚴格執行期棋組隔離與回滾測試，並將英雄增幅回歸測試與即時 MetaTFT 快照去耦合；已於 [.github/workflows/ci.yml](.github/workflows/ci.yml) 的 `verify-cross-platform` 工作接入自動驗證。
- **特殊裝備指紋與雙平台回退（`b354a77`）**：裝備指紋由 44 件擴充至 **97 件**（8 散件 + 36 成裝 + 21 轉職徽章 + 32 神器），Desktop 與 Android 皆實作類別感知低信心回退與手動覆寫保留。
- **規則、變體、增幅與即時快照同步（`e874e5d`、`fb8f896`、`26a2452`）**：補齊第 7 套英雄增幅（凱能 `DA_Kennen19_HeroAugment`）、11 組結構化 `comp_variants` 與 [compVariants.ts](desktop/shared/compVariants.ts) 評估／出裝覆寫管線；修復 6 個未匹配增幅並以情境式 `evaluateAugmentFit` 取代全域 `S` 標記；加入 [matchSpecials.ts](desktop/src/lib/matchSpecials.ts) 手動登記（英雄增幅、解鎖、徽章／神器＋持有人、特殊開局）；同步 `19.1b` 快照至 `19.1-16.23.1-20261207-1406`（25,761,715 場排位盤面）。
- **自動化驗證結果（全數通過）**：
  - 跨平台與資產：`verify-cross-platform-sync.mjs`（6/6 守門、30 RPC 通道、43 檔邊界檢查、14 組 Python/TS 等價驗證）、`android/scripts/sync-assets.test.mjs`（3/3；`android/app/src/main/assets/` 為建置期由 `sync-assets.mjs` 產生且 gitignored，不納入版本追蹤）。
  - 跨賽季遷移：`scripts/check-set-migration.test.mjs`（4/4）、`scripts/check-set-migration.mjs --from S18/current.json --to S19/current.json`（0 錯誤／0 警告）。
  - 資料快照與 Python：`S19/validate_snapshot.py`（`19.1-16.23.1-20261207-1406`）、`S18/validate_snapshot.py`（`18.7`）、`python -m unittest discover -s S19 -p "test_*.py"`（15/15）。
  - 桌面端：`desktop/` `npm run build`（Electron + React 生產建置）、`npm test`（**126/126**）、`npm run test:vision:fixtures`（12 張原尺寸／縮放影格、60 格商店與備戰／增幅檢查）。Android JVM 單元測試（含 `VisionMatcherTest.kt`）因本機沙盒無 JDK／Gradle，改由 CI `test-android-unit` 執行。
- **尚待完成項目與環境備註**：Windows 可攜版 EXE／Android APK 重新封裝，以及實體 Windows／Android 真實對局與徽章／神器實拍驗證仍待後續實機執行（對應未勾選的 P0-04、P1-02、P2-02）；此外，受限於沙盒環境的 TLS 憑證驗證問題，本輪無法直接執行遠端 `git push`，所有提交均完整保存於本機分支待推送。
