#!/usr/bin/env bash
set -euo pipefail

# Generates a persistent personal Android release keystore so every future APK
# built by GitHub Actions has the exact same signing certificate and can upgrade
# in-place on your phone without uninstalling or losing settings.

OUT_FILE="${1:-tft-s19-release.jks}"
STORE_PASS="${2:-tfts19coach2026}"
KEY_ALIAS="${3:-tfts19}"

keytool -genkeypair -v \
  -keystore "$OUT_FILE" \
  -keyalg RSA \
  -keysize 2048 \
  -validity 10000 \
  -alias "$KEY_ALIAS" \
  -storepass "$STORE_PASS" \
  -keypass "$STORE_PASS" \
  -dname "CN=TFT S19 Coach, OU=Personal, O=TFTCoach, L=Taipei, ST=Taiwan, C=TW"

echo ""
echo "=== 已產生固定簽章金鑰：$OUT_FILE ==="
echo "請到 GitHub Repository -> Settings -> Secrets and variables -> Actions 新增以下 4 個 Secrets："
echo "  1. ANDROID_KEYSTORE_BASE64   = (下方整段 base64 文字)"
echo "  2. ANDROID_KEYSTORE_PASSWORD = $STORE_PASS"
echo "  3. ANDROID_KEY_ALIAS         = $KEY_ALIAS"
echo "  4. ANDROID_KEY_PASSWORD      = $STORE_PASS"
echo ""
echo "--- ANDROID_KEYSTORE_BASE64 開始 ---"
base64 -w 0 "$OUT_FILE" 2>/dev/null || base64 "$OUT_FILE"
echo ""
echo "--- ANDROID_KEYSTORE_BASE64 結束 ---"
echo ""
echo "⚠️ 請勿將 $OUT_FILE 提交到 git！"
