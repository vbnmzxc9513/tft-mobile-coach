package com.tfts19.coach

import android.annotation.SuppressLint
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Base64
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.core.app.NotificationCompat
import androidx.webkit.WebViewAssetLoader
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import kotlin.math.abs

class CoachOverlayService : Service() {

    companion object {
        const val ACTION_START = "com.tfts19.coach.ACTION_START"
        const val ACTION_TOGGLE_PANEL = "com.tfts19.coach.ACTION_TOGGLE_PANEL"
        const val ACTION_BUG_SNAPSHOT = "com.tfts19.coach.ACTION_BUG_SNAPSHOT"
        const val ACTION_STOP = "com.tfts19.coach.ACTION_STOP"

        const val EXTRA_RESULT_CODE = "result_code"
        const val EXTRA_RESULT_DATA = "result_data"
        const val EXTRA_ENABLE_CAPTURE = "enable_capture"

        private const val CHANNEL_ID = "tft_s19_coach_overlay"
        private const val NOTIF_ID = 1901

        @Volatile
        var isRunning: Boolean = false
            private set
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mainHandler = Handler(Looper.getMainLooper())

    private lateinit var windowManager: WindowManager
    private lateinit var configStore: ConfigStore
    private lateinit var dataPackManager: DataPackManager
    private lateinit var visionMatcher: VisionMatcher
    private val aiClient = AiCoachClient()

    private var hudView: HudOverlayView? = null
    private var bubbleView: View? = null
    private var bubbleLabelView: TextView? = null
    private var bubbleBg: GradientDrawable? = null
    private var bubbleParams: WindowManager.LayoutParams? = null
    private var panelContainer: View? = null
    private var panelParams: WindowManager.LayoutParams? = null
    private var webView: WebView? = null
    private var isPanelExpanded = false
    private var isClickThrough = false

    private var mediaProjection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var captureWidth = 960
    private var captureHeight = 540

    @Volatile
    private var latestBitmap: Bitmap? = null
    @Volatile
    private var lastDetectionJson: JSONObject? = null
    @Volatile
    private var cachedLiveStats: JSONObject? = null
    @Volatile
    private var transitionUnitIds: Set<String> = emptySet()

    private var scanRunnable: Runnable? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        isRunning = true
        windowManager = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        configStore = ConfigStore(this)
        dataPackManager = DataPackManager(this)
        visionMatcher = VisionMatcher(dataPackManager)
        cachedLiveStats = runCatching { dataPackManager.getLiveStatsJson() }.getOrNull()
        createNotificationChannel()
        BugReportManager.appendLog("info", "CoachOverlayService created")
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_TOGGLE_PANEL -> {
                mainHandler.post { setPanelExpanded(!isPanelExpanded) }
                return START_STICKY
            }
            ACTION_BUG_SNAPSHOT -> {
                pushEventToWeb("overlay:hotkeyBugReport", "null")
                return START_STICKY
            }
        }

        val enableCapture = intent?.getBooleanExtra(EXTRA_ENABLE_CAPTURE, false) ?: false
        val resultCode = intent?.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED) ?: Activity.RESULT_CANCELED
        @Suppress("DEPRECATION")
        val resultData: Intent? = intent?.getParcelableExtra(EXTRA_RESULT_DATA)

        val notif = buildNotification(enableCapture)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val fgsType = if (enableCapture && resultCode == Activity.RESULT_OK && resultData != null) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            } else {
                0
            }
            if (fgsType != 0) {
                startForeground(NOTIF_ID, notif, fgsType)
            } else {
                startForeground(NOTIF_ID, notif)
            }
        } else {
            startForeground(NOTIF_ID, notif)
        }

        mainHandler.post {
            ensureHudOverlay()
            ensureFloatingBubble()
            ensureCoachWebViewPanel()
        }

        if (enableCapture && resultCode == Activity.RESULT_OK && resultData != null) {
            startMediaProjection(resultCode, resultData)
        } else {
            BugReportManager.appendLog("info", "懸浮教練以「免抓圖模式」啟動")
        }

        // Background auto check for S19 data pack hot-update
        val cfg = configStore.load()
        if (cfg.optBoolean("autoUpdateDataPack", true)) {
            scope.launch {
                val res = dataPackManager.checkAndHotUpdate(
                    cfg.optString("dataPackBaseUrl", ConfigStore.DEFAULT_DATA_PACK_BASE_URL),
                    false
                )
                if (res.optString("status") == "updated") {
                    visionMatcher.invalidate()
                    cachedLiveStats = runCatching { dataPackManager.getLiveStatsJson() }.getOrNull()
                    val ev = JSONObject().apply {
                        put("s19", dataPackManager.getS19BundleJson())
                        put("liveStats", cachedLiveStats ?: JSONObject())
                        put("packStatus", dataPackManager.getStatusJson())
                    }
                    pushEventToWeb("datapack:updated", ev.toString())
                    BugReportManager.appendLog("info", "背景熱更新資料包完成：${res.optString("remotePackVersion")}")
                }
            }
        }

        return START_STICKY
    }

    private fun createNotificationChannel() {
        val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val ch = NotificationChannel(
            CHANNEL_ID,
            "TFT S19 懸浮教練服務",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "顯示 TFT S19 懸浮球、透明定陣與即時商店辨識狀態"
        }
        mgr.createNotificationChannel(ch)
    }

    private fun buildNotification(withCapture: Boolean): Notification {
        val toggleIntent = PendingIntent.getService(
            this, 1,
            Intent(this, CoachOverlayService::class.java).setAction(ACTION_TOGGLE_PANEL),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val bugIntent = PendingIntent.getService(
            this, 2,
            Intent(this, CoachOverlayService::class.java).setAction(ACTION_BUG_SNAPSHOT),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val stopIntent = PendingIntent.getService(
            this, 3,
            Intent(this, CoachOverlayService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_menu_compass)
            .setContentTitle("TFT S19 透明教練執行中")
            .setContentText(if (withCapture) "畫面自動辨識＋點擊穿透 HUD 已啟動" else "免抓圖懸浮模式（點浮球展開面板）")
            .setOngoing(true)
            .addAction(0, "展開/收合", toggleIntent)
            .addAction(0, "記錄 Bug", bugIntent)
            .addAction(0, "停止", stopIntent)
            .build()
    }

    private fun ensureHudOverlay() {
        if (hudView != null) return
        val view = HudOverlayView(this)
        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        )
        windowManager.addView(view, params)
        hudView = view
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun ensureFloatingBubble() {
        if (bubbleView != null) return
        val d = resources.displayMetrics.density
        val bg = GradientDrawable().apply {
            setColor(Color.argb(220, 11, 15, 27))
            setStroke((1.5f * d).toInt(), Color.rgb(245, 196, 81))
            cornerRadius = 999f
        }
        val pill = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding((10 * d).toInt(), (7 * d).toInt(), (10 * d).toInt(), (7 * d).toInt())
            background = bg
            elevation = 8 * d
        }

        val label = TextView(this).apply {
            text = "◆ TFT"
            setTextColor(Color.rgb(245, 196, 81))
            textSize = 12f
            setTypeface(typeface, android.graphics.Typeface.BOLD)
        }
        val bugBadge = TextView(this).apply {
            text = " 🐛"
            textSize = 12f
            setPadding((4 * d).toInt(), 0, 0, 0)
            setOnClickListener {
                pushEventToWeb("overlay:hotkeyBugReport", "null")
                Toast.makeText(this@CoachOverlayService, "📸 正在記錄 Bug 快照…", Toast.LENGTH_SHORT).show()
            }
        }
        pill.addView(label)
        pill.addView(bugBadge)

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = (12 * d).toInt()
            y = (110 * d).toInt()
        }

        var downX = 0f
        var downY = 0f
        var startX = 0
        var startY = 0
        var moved = false

        label.setOnTouchListener { _, ev ->
            when (ev.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = ev.rawX
                    downY = ev.rawY
                    startX = params.x
                    startY = params.y
                    moved = false
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = (ev.rawX - downX).toInt()
                    val dy = (ev.rawY - downY).toInt()
                    if (abs(dx) > 10 || abs(dy) > 10) moved = true
                    params.x = startX + dx
                    params.y = startY + dy
                    runCatching { windowManager.updateViewLayout(pill, params) }
                    true
                }
                MotionEvent.ACTION_UP -> {
                    if (!moved) {
                        if (isClickThrough) {
                            setPanelClickThrough(false)
                        } else {
                            setPanelExpanded(true)
                        }
                    }
                    true
                }
                else -> false
            }
        }

        windowManager.addView(pill, params)
        bubbleView = pill
        bubbleLabelView = label
        bubbleBg = bg
        bubbleParams = params
    }

    private fun updateBubbleAppearance() {
        val d = resources.displayMetrics.density
        if (isClickThrough) {
            bubbleLabelView?.text = "🔓 互動"
            bubbleLabelView?.setTextColor(Color.rgb(34, 211, 238))
            bubbleBg?.setStroke((1.5f * d).toInt(), Color.rgb(34, 211, 238))
        } else {
            bubbleLabelView?.text = "◆ TFT"
            bubbleLabelView?.setTextColor(Color.rgb(245, 196, 81))
            bubbleBg?.setStroke((1.5f * d).toInt(), Color.rgb(245, 196, 81))
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun ensureCoachWebViewPanel() {
        if (panelContainer != null) return
        val dm = resources.displayMetrics
        val d = dm.density
        val isLandscape = dm.widthPixels > dm.heightPixels
        val panelW = if (isLandscape) {
            minOf((390 * d).toInt(), (dm.widthPixels * 0.46f).toInt())
        } else {
            minOf((380 * d).toInt(), (dm.widthPixels * 0.94f).toInt())
        }
        val panelH = if (isLandscape) {
            (dm.heightPixels * 0.92f).toInt()
        } else {
            (dm.heightPixels * 0.78f).toInt()
        }

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        val wv = WebView(this).apply {
            setBackgroundColor(Color.TRANSPARENT)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.databaseEnabled = true
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView?,
                    request: WebResourceRequest
                ): WebResourceResponse? {
                    return assetLoader.shouldInterceptRequest(request.url)
                }
            }
            addJavascriptInterface(AndroidJsBridge(), "tftAndroid")
            loadUrl("https://appassets.androidplatform.net/assets/web/index.html")
        }

        val cfg = configStore.load()
        val params = WindowManager.LayoutParams(
            panelW,
            panelH,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.END
            x = (8 * d).toInt()
            y = (16 * d).toInt()
            alpha = cfg.optDouble("opacity", 0.68).toFloat().coerceIn(0.25f, 1.0f)
        }

        wv.visibility = View.GONE
        windowManager.addView(wv, params)
        webView = wv
        panelContainer = wv
        panelParams = params
    }

    private fun setPanelExpanded(expanded: Boolean) {
        isPanelExpanded = expanded
        if (!expanded && isClickThrough) {
            isClickThrough = false
            pushEventToWeb("overlay:clickThroughChanged", "false")
        }
        updateBubbleAppearance()
        panelContainer?.visibility = if (expanded) View.VISIBLE else View.GONE
        bubbleView?.visibility = if (expanded && !isClickThrough) View.GONE else View.VISIBLE
        if (expanded) {
            val cfg = configStore.load()
            val dm = resources.displayMetrics
            val d = dm.density
            val isLandscape = dm.widthPixels > dm.heightPixels
            panelParams?.let { p ->
                p.flags = if (isClickThrough) {
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                        WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                        WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                } else {
                    WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                        WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                }
                val baseAlpha = cfg.optDouble("opacity", 0.68).toFloat().coerceIn(0.25f, 1.0f)
                p.alpha = if (isClickThrough) (baseAlpha * 0.80f).coerceIn(0.25f, 0.62f) else baseAlpha
                p.width = if (isLandscape) {
                    minOf((390 * d).toInt(), (dm.widthPixels * 0.46f).toInt())
                } else {
                    minOf((380 * d).toInt(), (dm.widthPixels * 0.94f).toInt())
                }
                p.height = if (isLandscape) {
                    (dm.heightPixels * 0.92f).toInt()
                } else {
                    (dm.heightPixels * 0.78f).toInt()
                }
                panelContainer?.let { v -> runCatching { windowManager.updateViewLayout(v, p) } }
            }
        }
    }

    private fun setPanelClickThrough(enabled: Boolean) {
        isClickThrough = enabled
        if (enabled && !isPanelExpanded) {
            isPanelExpanded = true
            panelContainer?.visibility = View.VISIBLE
        }
        updateBubbleAppearance()
        bubbleView?.visibility = if (enabled || !isPanelExpanded) View.VISIBLE else View.GONE

        val cfg = configStore.load()
        val baseAlpha = cfg.optDouble("opacity", 0.68).toFloat().coerceIn(0.25f, 1.0f)
        panelParams?.let { p ->
            p.flags = if (enabled) {
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
            } else {
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
            }
            p.alpha = if (enabled) (baseAlpha * 0.80f).coerceIn(0.25f, 0.62f) else baseAlpha
            panelContainer?.let { v -> runCatching { windowManager.updateViewLayout(v, p) } }
        }
        pushEventToWeb("overlay:clickThroughChanged", enabled.toString())
        if (enabled) {
            Toast.makeText(this, "已開啟半透明手指穿透：可直接操作底下棋盤，點「🔓 互動」恢復", Toast.LENGTH_SHORT).show()
        }
    }

    private fun startMediaProjection(resultCode: Int, data: Intent) {
        try {
            val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            val proj = mgr.getMediaProjection(resultCode, data) ?: return
            mediaProjection = proj

            val dm = resources.displayMetrics
            val longSide = maxOf(dm.widthPixels, dm.heightPixels)
            val shortSide = minOf(dm.widthPixels, dm.heightPixels)
            val scale = minOf(1.0f, 960f / longSide.toFloat())
            captureWidth = maxOf(320, (dm.widthPixels * scale).toInt())
            captureHeight = maxOf(240, (dm.heightPixels * scale).toInt())

            proj.registerCallback(object : MediaProjection.Callback() {
                override fun onStop() {
                    BugReportManager.appendLog("warn", "MediaProjection stopped by system")
                    stopCaptureResources()
                }
            }, mainHandler)

            setupVirtualDisplay(proj, captureWidth, captureHeight, dm.densityDpi)
            startScanLoop()
            BugReportManager.appendLog(
                "info",
                "MediaProjection 已啟動 (${captureWidth}x${captureHeight}, 原螢幕 ${longSide}x${shortSide})"
            )
        } catch (e: Exception) {
            BugReportManager.appendLog("error", "MediaProjection 啟動失敗: ${e.message}")
        }
    }

    private fun setupVirtualDisplay(proj: MediaProjection, w: Int, h: Int, dpi: Int) {
        imageReader?.close()
        virtualDisplay?.release()
        val reader = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 2)
        imageReader = reader
        virtualDisplay = proj.createVirtualDisplay(
            "TFT_S19_Coach_Capture",
            w, h, dpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            reader.surface,
            null,
            mainHandler
        )
    }

    private fun grabLatestBitmap(): Bitmap? {
        val reader = imageReader ?: return latestBitmap
        val image = try {
            reader.acquireLatestImage()
        } catch (_: Exception) {
            null
        } ?: return latestBitmap

        return try {
            val plane = image.planes[0]
            val buffer = plane.buffer
            val pixelStride = plane.pixelStride
            val rowStride = plane.rowStride
            val rowPadding = rowStride - pixelStride * image.width
            val paddedBmp = Bitmap.createBitmap(
                image.width + rowPadding / pixelStride,
                image.height,
                Bitmap.Config.ARGB_8888
            )
            paddedBmp.copyPixelsFromBuffer(buffer)
            val cropped = Bitmap.createBitmap(paddedBmp, 0, 0, image.width, image.height)
            paddedBmp.recycle()
            val prev = latestBitmap
            latestBitmap = cropped
            if (prev != null && !prev.isRecycled) prev.recycle()
            cropped
        } catch (_: Exception) {
            latestBitmap
        } finally {
            image.close()
        }
    }

    private fun startScanLoop() {
        scanRunnable?.let { mainHandler.removeCallbacks(it) }
        val r = object : Runnable {
            override fun run() {
                val cfg = configStore.load()
                val interval = cfg.optLong("scanIntervalMs", 1600L).coerceIn(800L, 4000L)
                if (cfg.optBoolean("autoScanEnabled", true) && mediaProjection != null) {
                    scope.launch { runScanOnceInternal() }
                }
                mainHandler.postDelayed(this, interval)
            }
        }
        scanRunnable = r
        mainHandler.postDelayed(r, 900L)
    }

    private fun resolvePinnedUnits(cfg: JSONObject, stats: JSONObject): Set<String> {
        val pinnedId = if (cfg.isNull("pinnedCompId")) null else cfg.optString("pinnedCompId", "")
        if (pinnedId.isNullOrBlank()) return emptySet()
        val comps = stats.optJSONArray("liveComps") ?: return emptySet()
        for (i in 0 until comps.length()) {
            val c = comps.optJSONObject(i) ?: continue
            if (c.optString("id") == pinnedId) {
                val units = c.optJSONArray("units") ?: return emptySet()
                val set = HashSet<String>()
                for (u in 0 until units.length()) set.add(units.optString(u))
                return set
            }
        }
        return emptySet()
    }

    private fun runScanOnceInternal(): JSONObject? {
        val bmp = grabLatestBitmap() ?: return lastDetectionJson
        val stats = cachedLiveStats ?: runCatching { dataPackManager.getLiveStatsJson() }.getOrNull() ?: return null
        val cfg = configStore.load()
        val cal = cfg.optJSONObject("calibration") ?: JSONObject()
        val frame = visionMatcher.analyzeBitmap(
            bitmap = bmp,
            statsJson = stats,
            pinnedUnitIds = resolvePinnedUnits(cfg, stats),
            transitionUnitIds = transitionUnitIds,
            shopYOffset = cal.optDouble("shopYOffset", 0.0).toFloat(),
            augmentYOffset = cal.optDouble("augmentYOffset", 0.0).toFloat()
        )
        lastDetectionJson = frame

        val showHud = cfg.optBoolean("showOnScreenHud", true)
        val showBoxes = cal.optBoolean("showBoxes", false)
        mainHandler.post {
            hudView?.visibility = if (showHud) View.VISIBLE else View.GONE
            if (showHud) {
                hudView?.updateFrame(frame, showBoxes)
            }
        }
        pushEventToWeb("vision:detection", frame.toString())
        return frame
    }

    private fun pushEventToWeb(channel: String, payloadJson: String) {
        mainHandler.post {
            val wv = webView ?: return@post
            val js = "window.__tftAndroidEvent && window.__tftAndroidEvent(${JSONObject.quote(channel)}, ${JSONObject.quote(payloadJson)});"
            wv.evaluateJavascript(js, null)
        }
    }

    private fun resolveRpc(reqId: String, ok: Boolean, payloadJson: String) {
        mainHandler.post {
            val wv = webView ?: return@post
            val js = "window.__tftAndroidResolve && window.__tftAndroidResolve(${JSONObject.quote(reqId)}, $ok, ${JSONObject.quote(payloadJson)});"
            wv.evaluateJavascript(js, null)
        }
    }

    inner class AndroidJsBridge {
        @JavascriptInterface
        fun invoke(reqId: String, method: String, argsJson: String) {
            scope.launch {
                try {
                    val args = if (argsJson.isBlank()) JSONObject() else JSONObject(argsJson)
                    val result: Any? = handleRpc(method, args)
                    val outJson = when (result) {
                        null -> "null"
                        is JSONObject -> result.toString()
                        is JSONArray -> result.toString()
                        is Boolean -> result.toString()
                        is Number -> result.toString()
                        is String -> JSONObject.quote(result)
                        else -> JSONObject.quote(result.toString())
                    }
                    resolveRpc(reqId, true, outJson)
                } catch (e: Exception) {
                    BugReportManager.appendLog("warn", "RPC $method error: ${e.message}")
                    resolveRpc(reqId, false, JSONObject.quote(e.message ?: "Android 操作失敗"))
                }
            }
        }
    }

    private suspend fun handleRpc(method: String, args: JSONObject): Any? {
        return when (method) {
            "s19:getData" -> dataPackManager.getS19BundleJson()
            "stats:get", "stats:refresh" -> {
                val stats = dataPackManager.getLiveStatsJson()
                cachedLiveStats = stats
                stats
            }
            "datapack:getStatus" -> dataPackManager.getStatusJson()
            "datapack:checkUpdate" -> {
                val cfg = configStore.load()
                val res = dataPackManager.checkAndHotUpdate(
                    cfg.optString("dataPackBaseUrl", ConfigStore.DEFAULT_DATA_PACK_BASE_URL),
                    args.optBoolean("force", false)
                )
                if (res.optString("status") == "updated") {
                    visionMatcher.invalidate()
                    cachedLiveStats = dataPackManager.getLiveStatsJson()
                }
                res
            }
            "appUpdate:getBuildInfo" -> dataPackManager.getBuildInfoJson()
            "appUpdate:check" -> dataPackManager.checkApkUpdate()
            "appUpdate:downloadAndApply", "appUpdate:openReleasePage" -> {
                val url = "https://github.com/vbnmzxc9513/tft-mobile-coach/releases/tag/latest-android"
                withContext(Dispatchers.Main) {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }
                if (method == "appUpdate:openReleasePage") true
                else JSONObject().apply {
                    put("status", "downloaded")
                    put("message", "已開啟 GitHub Releases 下載頁，請直接下載並安裝最新版 Android APK。")
                }
            }
            "config:get" -> configStore.load()
            "config:save" -> {
                val updated = configStore.savePartial(args.optJSONObject("partial") ?: JSONObject())
                applyRuntimeConfig(updated)
                updated
            }
            "vision:getLast" -> lastDetectionJson
            "vision:scanOnce" -> runScanOnceInternal()
            "vision:setAutoScan" -> {
                val updated = configStore.savePartial(JSONObject().put("autoScanEnabled", args.optBoolean("enabled", true)))
                applyRuntimeConfig(updated)
                updated
            }
            "hud:setVisible" -> {
                val visible = args.optBoolean("visible", true)
                val updated = configStore.savePartial(JSONObject().put("showOnScreenHud", visible))
                applyRuntimeConfig(updated)
                updated
            }
            "hud:setPinnedComp" -> {
                val compId = if (args.isNull("compId")) JSONObject.NULL else args.optString("compId")
                val updated = configStore.savePartial(JSONObject().put("pinnedCompId", compId))
                if (mediaProjection != null) runScanOnceInternal()
                updated
            }
            "hud:setTransitionUnits" -> {
                val arr = args.optJSONArray("unitIds")
                val next = HashSet<String>()
                if (arr != null) {
                    for (i in 0 until arr.length()) next.add(arr.optString(i))
                }
                transitionUnitIds = next
                true
            }
            "hud:updateCalibration" -> {
                val updated = configStore.updateCalibration(args.optJSONObject("cal") ?: JSONObject())
                applyRuntimeConfig(updated)
                if (mediaProjection != null) runScanOnceInternal()
                updated
            }
            "bugReport:create" -> {
                val uiState = args.optJSONObject("uiState") ?: JSONObject()
                val bmp = grabLatestBitmap()
                BugReportManager.createSnapshot(
                    context = this,
                    configStore = configStore,
                    dataPackManager = dataPackManager,
                    uiState = uiState,
                    lastDetection = lastDetectionJson,
                    latestFrameBitmap = bmp
                )
            }
            "bugReport:tag" -> {
                BugReportManager.tagExisting(
                    context = this,
                    reportDirPath = args.optString("reportDir", ""),
                    category = args.optString("category", ""),
                    note = if (args.isNull("note")) null else args.optString("note")
                )
            }
            "bugReport:openFolder" -> {
                val dir = if (args.isNull("specificDir")) null else args.optString("specificDir")
                withContext(Dispatchers.Main) {
                    BugReportManager.shareReport(this@CoachOverlayService, dir)
                }
            }
            "ai:test" -> aiClient.testConnection(configStore.load())
            "ai:ask" -> aiClient.askCoach(configStore.load(), args.optJSONObject("payload") ?: JSONObject())
            "screen:capture" -> {
                val bmp = grabLatestBitmap()
                    ?: throw IllegalStateException("目前為免抓圖模式，請重新從主畫面點「啟動懸浮教練（含畫面自動辨識）」以擷取畫面。")
                val baos = ByteArrayOutputStream()
                bmp.compress(Bitmap.CompressFormat.JPEG, 82, baos)
                val b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP)
                JSONObject().apply {
                    put("imageDataUrl", "data:image/jpeg;base64,$b64")
                    put("sourceName", "Android 遊戲畫面 (${bmp.width}x${bmp.height})")
                }
            }
            "clipboard:writeText" -> {
                val txt = args.optString("text", "")
                withContext(Dispatchers.Main) {
                    val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                    cm.setPrimaryClip(ClipData.newPlainText("TFT S19 Team Code", txt))
                    Toast.makeText(this@CoachOverlayService, "已複製到剪貼簿，可直接貼進 TFT 隊伍規劃器", Toast.LENGTH_SHORT).show()
                }
                true
            }
            "window:setOpacity" -> {
                val op = args.optDouble("opacity", 0.68).coerceIn(0.25, 1.0)
                configStore.savePartial(JSONObject().put("opacity", op))
                withContext(Dispatchers.Main) {
                    panelParams?.let { p ->
                        p.alpha = if (isClickThrough) (op.toFloat() * 0.80f).coerceIn(0.25f, 0.62f) else op.toFloat()
                        panelContainer?.let { v -> runCatching { windowManager.updateViewLayout(v, p) } }
                    }
                }
                op
            }
            "window:setClickThrough" -> {
                val enabled = args.optBoolean("enabled", false)
                withContext(Dispatchers.Main) { setPanelClickThrough(enabled) }
                enabled
            }
            "window:setCompactMode", "window:hide" -> {
                withContext(Dispatchers.Main) { setPanelExpanded(false) }
                true
            }
            "app:quit" -> {
                withContext(Dispatchers.Main) { stopSelf() }
                null
            }
            else -> null
        }
    }

    private fun applyRuntimeConfig(cfg: JSONObject) {
        val showHud = cfg.optBoolean("showOnScreenHud", true)
        val cal = cfg.optJSONObject("calibration") ?: JSONObject()
        val showBoxes = cal.optBoolean("showBoxes", false)
        mainHandler.post {
            hudView?.visibility = if (showHud) View.VISIBLE else View.GONE
            if (showHud) {
                hudView?.updateFrame(lastDetectionJson, showBoxes)
            }
            panelParams?.let { p ->
                val baseAlpha = cfg.optDouble("opacity", 0.68).toFloat().coerceIn(0.25f, 1.0f)
                p.alpha = if (isClickThrough) (baseAlpha * 0.80f).coerceIn(0.25f, 0.62f) else baseAlpha
                panelContainer?.let { v -> runCatching { windowManager.updateViewLayout(v, p) } }
            }
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val dm = resources.displayMetrics
        val longSide = maxOf(dm.widthPixels, dm.heightPixels)
        val scale = minOf(1.0f, 960f / longSide.toFloat())
        val nextW = maxOf(320, (dm.widthPixels * scale).toInt())
        val nextH = maxOf(240, (dm.heightPixels * scale).toInt())
        val proj = mediaProjection
        if (proj != null && (nextW != captureWidth || nextH != captureHeight)) {
            captureWidth = nextW
            captureHeight = nextH
            setupVirtualDisplay(proj, captureWidth, captureHeight, dm.densityDpi)
            BugReportManager.appendLog("info", "螢幕旋轉切換，已重建擷取尺寸：${captureWidth}x${captureHeight}")
        }
        if (isPanelExpanded) {
            setPanelExpanded(true)
        }
    }

    private fun stopCaptureResources() {
        scanRunnable?.let { mainHandler.removeCallbacks(it) }
        scanRunnable = null
        runCatching { virtualDisplay?.release() }
        virtualDisplay = null
        runCatching { imageReader?.close() }
        imageReader = null
        runCatching { mediaProjection?.stop() }
        mediaProjection = null
    }

    override fun onDestroy() {
        isRunning = false
        stopCaptureResources()
        scope.cancel()
        mainHandler.post {
            hudView?.let { runCatching { windowManager.removeView(it) } }
            bubbleView?.let { runCatching { windowManager.removeView(it) } }
            panelContainer?.let { runCatching { windowManager.removeView(it) } }
            webView?.destroy()
        }
        latestBitmap?.let { if (!it.isRecycled) it.recycle() }
        latestBitmap = null
        super.onDestroy()
    }
}
