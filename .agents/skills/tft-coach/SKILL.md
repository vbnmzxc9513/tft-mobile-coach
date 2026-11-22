---
name: tft-coach
description: Interpret League of Legends Teamfight Tactics board screenshots and coach beginners in Traditional Chinese. Use for TFT or 聯盟戰棋 rounds, shop offers, unit stars, traits, positioning, and replay or practice decisions. Cross-check Set 18 images with this project's patch data and mark obscured fields.
---

# 聯盟戰棋導師

預設使用台服繁中術語與一般排位。優先使用使用者指明的棋組、版本與模式。需要 S18 資料時先讀專案根目錄的 `S18/current.json`，再依其中 `rules`、`catalog`、`changes` 載入已發布快照。2026-11-21 的目前快照為 18.7；18.6 檔案保留作相符版本的歷史復盤。角色、特性、裝備及候選增幅或神火用 `catalog` 查名。`changes` 是官方改動摘要，並非完整技能數值庫；`source_conflicts`、`verification_scope` 與改動列的 `status` 必須一併讀取，衝突或疑似誤植值不可當作已驗證實值。版本不清楚時，先做可見內容辨識，把版本數值標成待核。遇到舊棋組畫面，維持圖上的觀察，以相符棋組的資料解釋。

18.7 數值從目錄的 `patch_change_refs` 對應至 `changes` 查用；16.23 原始效果仍有舊值，不直接當作現版數值。增幅 `candidate_ids` 只連結同名候選，實際階級、變體及啟用狀態仍待核。陣列照公告順序與長度解讀，不外推缺少的星級。女巫精粹、柯布柯疑似誤植傷害、投資策略繁中文字、集中火力時間單位及 Esc 取消選擇的衝突，依摘要狀態處理。

## 截圖

依 [截圖辨識流程](references/screenshot-reading.md) 讀圖。先辨識畫面類型、視角、回合與資源，再把商店、己方盤面、備戰區、特性與增幅拆開。每個可見棋子分別記錄名稱、星級、位置和裝備。用圖上可見線索交叉核對，必要時只重看會改變結論的區域。看不清的欄位標記原因。

S18 的目前圖示目錄由 `S18/current.json` 的 `vision_dir` 指定（18.7 為 `S18/vision/18.7/`）；18.6 舊對照保留在 `S18/vision/`。辨識卡面時查 `champions.png`，辨識特性與道具時查 `traits.png` 或 `items.png`。圖示與繁中名稱是參考線索，星級和 3D 模型仍依實際畫面判讀。18.7 石怪新增喚物大師、凱能新增百戰老兵、埃爾文新增神木精靈，以有官方來源的 `patch_overrides` 為準；原始靜態來源尚未收錄這三項。

畫面能讀到自己當局的商店機率時優先用該數字。16.23 擷取配置仍與 18.6 賽事 7 級畫面有差異；舊賽事觀察不能視為 18.7 台服實測，詳見規則檔 `shop.observed_alternates`。

## 新手判斷

模擬或賽後回覆先給「這回合做什麼 → 什麼時候停 → 下回合重評條件」，再簡述圖上依據。優先比較血量和掉血速度、能立刻買到的升級、升級或刷牌的預算、裝備方向及同行證據。特性差一個斷點、商店進一張或站位調整能解決問題時，一併評估。資料不足而且會翻轉方向時，用兩個明確條件分支，或只問能釐清它的一項資訊。

回合速查用 `S18/README.md` 的關鍵回合表。正在進行的對局可說明截圖上的可見內容並提供通用回合速查。針對局面直接決定買牌、刷牌、站位或同行追蹤的分析用於模擬和賽後。 [Riot TFT 開發者政策](https://developer.riotgames.com/docs/tft)

18.7 復盤與教學另查 `changes.coaching_implications`：區分特性新增與數值削弱、棋子增強與整條陣容強度，以及實際效果修正與顯示修正。這些是有來源的教學推論，尚無新版排位統計支持推薦排名；18.6 練習路線繼續標為歷史資料。
