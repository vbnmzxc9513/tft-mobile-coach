package com.tfts19.coach

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MainActivity : AppCompatActivity() {

    private lateinit var dataPackManager: DataPackManager
    private lateinit var overlayStatusText: TextView
    private lateinit var notifStatusText: TextView
    private lateinit var serviceStatusText: TextView
    private lateinit var versionText: TextView

    private val notifLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { refreshStatuses() }

    private val mediaProjectionLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { res ->
        if (res.resultCode == Activity.RESULT_OK && res.data != null) {
            launchOverlayService(enableCapture = true, resultCode = res.resultCode, resultData = res.data)
        } else {
            Toast.makeText(this, "未授權螢幕擷取，可改用「免抓圖模式」或重新授權", Toast.LENGTH_LONG).show()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        dataPackManager = DataPackManager(this)
        val rootScroll = buildUi()
        setContentView(rootScroll)
        ViewCompat.setOnApplyWindowInsetsListener(rootScroll) { v, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        refreshStatuses()
    }

    override fun onResume() {
        super.onResume()
        refreshStatuses()
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

    private fun makeCard(): LinearLayout = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(14), dp(12), dp(14), dp(12))
        background = GradientDrawable().apply {
            setColor(Color.rgb(21, 28, 46))
            setStroke(dp(1), Color.argb(90, 148, 163, 184))
            cornerRadius = dp(12).toFloat()
        }
        layoutParams = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply { bottomMargin = dp(12) }
    }

    private fun makeButton(text: String, bgColor: Int, textColor: Int = Color.WHITE, onClick: () -> Unit): Button {
        return Button(this).apply {
            this.text = text
            isAllCaps = false
            setTextColor(textColor)
            textSize = 14f
            setTypeface(typeface, Typeface.BOLD)
            background = GradientDrawable().apply {
                setColor(bgColor)
                cornerRadius = dp(10).toFloat()
            }
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
            setOnClickListener { onClick() }
        }
    }

    private fun buildUi(): ScrollView {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.rgb(11, 15, 27))
            setPadding(dp(18), dp(22), dp(18), dp(28))
        }

        // Header
        root.addView(TextView(this).apply {
            text = "◆ TFT S19 透明教練掛件 (Android)"
            setTextColor(Color.rgb(245, 196, 81))
            textSize = 20f
            setTypeface(typeface, Typeface.BOLD)
        })

        versionText = TextView(this).apply {
            setTextColor(Color.rgb(148, 163, 184))
            textSize = 12f
            setPadding(0, dp(4), 0, dp(14))
        }
        root.addView(versionText)

        // Step 1 & 2 Permissions Card
        val permCard = makeCard()
        permCard.addView(TextView(this).apply {
            text = "步驟 1：必要權限（免 Root・不讀取遊戲記憶體）"
            setTextColor(Color.rgb(226, 232, 240))
            textSize = 14f
            setTypeface(typeface, Typeface.BOLD)
        })
        overlayStatusText = TextView(this).apply {
            textSize = 13f
            setPadding(0, dp(8), 0, dp(2))
        }
        permCard.addView(overlayStatusText)
        permCard.addView(makeButton("開啟「顯示在其他應用程式上層」權限", Color.rgb(30, 58, 138)) {
            val intent = Intent(
                Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:$packageName")
            )
            startActivity(intent)
        })

        notifStatusText = TextView(this).apply {
            textSize = 13f
            setPadding(0, dp(10), 0, dp(2))
        }
        permCard.addView(notifStatusText)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            permCard.addView(makeButton("允許前景通知（快捷收合／一鍵報 Bug）", Color.rgb(30, 41, 59)) {
                notifLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            })
        }
        root.addView(permCard)

        // Step 2 Launch Card
        val launchCard = makeCard()
        launchCard.addView(TextView(this).apply {
            text = "步驟 2：啟動懸浮教練，再切進手機版 TFT"
            setTextColor(Color.rgb(253, 230, 138))
            textSize = 14f
            setTypeface(typeface, Typeface.BOLD)
        })
        serviceStatusText = TextView(this).apply {
            textSize = 12.5f
            setTextColor(Color.rgb(148, 163, 184))
            setPadding(0, dp(6), 0, dp(4))
        }
        launchCard.addView(serviceStatusText)

        launchCard.addView(makeButton(
            "▶️ 啟動懸浮教練（含畫面自動辨識＋穿透 HUD）",
            Color.rgb(245, 196, 81),
            Color.rgb(11, 15, 27)
        ) {
            if (!Settings.canDrawOverlays(this)) {
                Toast.makeText(this, "請先開啟「顯示在其他應用程式上層」權限！", Toast.LENGTH_LONG).show()
                return@makeButton
            }
            val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            val captureIntent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                mgr.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
            } else {
                mgr.createScreenCaptureIntent()
            }
            mediaProjectionLauncher.launch(captureIntent)
        })

        launchCard.addView(makeButton(
            "✨ 免抓圖模式啟動（只開懸浮定陣／Roadmap／金錢 PR）",
            Color.rgb(14, 116, 144)
        ) {
            if (!Settings.canDrawOverlays(this)) {
                Toast.makeText(this, "請先開啟「顯示在其他應用程式上層」權限！", Toast.LENGTH_LONG).show()
                return@makeButton
            }
            launchOverlayService(enableCapture = false, resultCode = Activity.RESULT_CANCELED, resultData = null)
        })

        launchCard.addView(makeButton("⏹ 停止懸浮掛件", Color.rgb(127, 29, 29)) {
            startService(Intent(this, CoachOverlayService::class.java).setAction(CoachOverlayService.ACTION_STOP))
            Toast.makeText(this, "已停止懸浮教練", Toast.LENGTH_SHORT).show()
            serviceStatusText.postDelayed({ refreshStatuses() }, 300)
        })
        root.addView(launchCard)

        // Tools Card: Update Check & Bug Reports
        val toolsCard = makeCard()
        toolsCard.addView(TextView(this).apply {
            text = "工具與除錯（版本更新・Bug 快照分享）"
            setTextColor(Color.rgb(226, 232, 240))
            textSize = 14f
            setTypeface(typeface, Typeface.BOLD)
        })
        toolsCard.addView(makeButton("⬆️ 檢查 GitHub 最新版 Android APK", Color.rgb(30, 41, 59)) {
            Toast.makeText(this, "正在檢查 GitHub Releases…", Toast.LENGTH_SHORT).show()
            CoroutineScope(Dispatchers.IO).launch {
                val res = dataPackManager.checkApkUpdate()
                withContext(Dispatchers.Main) {
                    Toast.makeText(this@MainActivity, res.optString("message"), Toast.LENGTH_LONG).show()
                    if (res.optString("status") == "update_available") {
                        val url = res.optJSONObject("remote")?.optString("releaseUrl")
                            ?: "https://github.com/vbnmzxc9513/tft-mobile-coach/releases/tag/latest-android"
                        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                    }
                }
            }
        })
        toolsCard.addView(makeButton("🐛 分享最近一次 Bug 快照（截圖＋去敏 Log）", Color.rgb(124, 45, 18)) {
            val out = BugReportManager.shareReport(this, null)
            if (out.startsWith("尚無") || out.startsWith("找不到")) {
                Toast.makeText(this, out, Toast.LENGTH_SHORT).show()
            }
        })
        root.addView(toolsCard)

        // Footer note
        root.addView(TextView(this).apply {
            text = "※ 啟動後會縮小成可拖曳的「◆ TFT」懸浮小圓球，切進手機版 TFT 即可使用；點浮球展開透明面板，點浮球旁的 🐛 可隨時截圖記錄 Bug。"
            setTextColor(Color.rgb(148, 163, 184))
            textSize = 11.5f
            gravity = Gravity.START
        })

        return ScrollView(this).apply {
            setBackgroundColor(Color.rgb(11, 15, 27))
            addView(root)
        }
    }

    private fun launchOverlayService(enableCapture: Boolean, resultCode: Int, resultData: Intent?) {
        val intent = Intent(this, CoachOverlayService::class.java).apply {
            action = CoachOverlayService.ACTION_START
            putExtra(CoachOverlayService.EXTRA_ENABLE_CAPTURE, enableCapture)
            putExtra(CoachOverlayService.EXTRA_RESULT_CODE, resultCode)
            if (resultData != null) putExtra(CoachOverlayService.EXTRA_RESULT_DATA, resultData)
        }
        ContextCompat.startForegroundService(this, intent)
        Toast.makeText(this, "懸浮教練已啟動！現在可直接切進手機版 TFT", Toast.LENGTH_LONG).show()
        moveTaskToBack(true)
    }

    private fun refreshStatuses() {
        val buildInfo = dataPackManager.getBuildInfoJson()
        val pack = runCatching { dataPackManager.getStatusJson() }.getOrNull()
        versionText.text = "APK v${buildInfo.optString("appVersion")} (${buildInfo.optString("gitSha")}) · 資料包 ${pack?.optString("packVersion") ?: "S19"}"

        val hasOverlay = Settings.canDrawOverlays(this)
        overlayStatusText.text = if (hasOverlay) "✅ 懸浮窗權限：已開啟" else "⚠️ 懸浮窗權限：尚未開啟（必須）"
        overlayStatusText.setTextColor(if (hasOverlay) Color.rgb(52, 211, 153) else Color.rgb(251, 146, 60))

        val hasNotif = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        notifStatusText.text = if (hasNotif) "✅ 通知權限：已開啟" else "ℹ️ 通知權限：建議開啟（用於快捷列操作）"
        notifStatusText.setTextColor(if (hasNotif) Color.rgb(52, 211, 153) else Color.rgb(148, 163, 184))

        serviceStatusText.text = if (CoachOverlayService.isRunning) {
            "🟢 狀態：懸浮教練正在背景執行中"
        } else {
            "⚪ 狀態：尚未啟動"
        }
    }
}
