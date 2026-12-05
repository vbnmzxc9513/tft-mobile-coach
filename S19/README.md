# S19 稜鏡巡演｜19.1 資料底稿

2026 年 12 月 3 日查核，適用一般模式與排位、台服繁中名稱（TW2）。目前入口為 [current.json](current.json)。

| 檔案 | 內容 |
| --- | --- |
| [19.1-rules.json](19.1-rules.json) | 商店機率、牌池、19.1 更新後經驗表（7→8 調回 60 XP）、解鎖機制核心規則、19.1 道具重製與關鍵回合速查 |
| [19.1-catalog.json](19.1-catalog.json) | 官方 TFT Unreal Data Dragon（`16.23.1` 19.1 匯出）94 位英雄（含 32 位解鎖英雄任務）、50 個特性、8 散件與 36 標準合成表、171 道具、345 增幅裝置與 25 個開局奇遇 |
| [19.1-comps.json](19.1-comps.json) | 19.1 開季 5 套熱門定陣路線（附散件標籤、階段過渡、解鎖目標與隊伍規劃器代碼） |
| [來源紀錄](sources/19.1/manifest.json) | 7 份官方 Data Dragon 繁中 JSON 的 URL、SHA-256 與檔案大小 |
| [build_catalog.py](build_catalog.py) | 跨平台 Python 建置腳本（支援 `--source-dir` 離線重建或線上抓取） |
| [validate_snapshot.py](validate_snapshot.py) | 雜湊、來源溯源、94 棋子／32 解鎖／36 合成表／陣容引用與離線位元組一致驗證 |

## 重建與驗證

```bash
# 離線重建 S19 目錄
python3 S19/build_catalog.py --source-dir S19/sources/19.1

# 驗證快照完整性
python3 S19/validate_snapshot.py
```

> 說明：19.1 起的 Data Dragon 改由 TFT Unreal 管線匯出，目前首版匯出尚未包含「英雄對應特性陣列」欄位，因此英雄名冊聚焦於名稱、費用、方型／立繪圖檔與官方解鎖條件；待官方補上欄位後可直接由 `build_catalog.py` 擴充。

## 手機 OCR 實拍回歸

實拍圖與人工標註放在工作目錄外。建立含六筆影格的 JSON，每筆提供相對於 JSON 的檔名，以及可確認的回合、等級、金錢和商店格標註。欄位寫成 `null` 表示預期沒有讀值，省略則不評分。商店索引從 0 開始。

```json
{
  "frames": [
    {
      "file": "Screenshot_20261205_111018_TFT.jpg",
      "expected": {
        "telemetry": { "round": "1-3", "level": 2, "gold": 3 },
        "shop": { "0": "DA_Neeko19", "1": "DA_Ziggs19", "2": null, "3": null, "4": "DA_Elise19" }
      }
    }
  ]
}
```

```sh
fixture_dir=$(mktemp -d)
python3 S19/vision_screenshot_fixtures.py prepare /path/to/labels.json "$fixture_dir"
TFT_VISION_SCREENSHOT_MANIFEST="$fixture_dir/frames.json" gradle -p android testReleaseUnitTest --tests '*realScreenshotsMatchAtNativeAndCaptureSize' --rerun-tasks
```

測試使用 Android 的 `VisionMatcher` 跑原圖及最長邊 960px 的雙線性縮圖。它可檢查縮圖敏感度，實機 MediaProjection 的像素差異仍須以擷取原檔確認。欲建立實拍字形模板，可從一個字元的像素框擷取並把輸出合併到 `digitTemplates.glyphs`，再更新 `current.json` 的設定檔 SHA-256。用另外的影格驗證辨識，避免讓訓練裁切與測試樣本相同。

```sh
python3 S19/vision_screenshot_fixtures.py extract /path/to/screenshot.jpg 1_round LEFT TOP RIGHT BOTTOM
```
