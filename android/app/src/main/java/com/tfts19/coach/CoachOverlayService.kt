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
import android.os.HandlerThread
import android.os.IBinder
import android.os.Looper
import android.os.Process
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
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.atomic.AtomicBoolean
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
        private const val CAPTURE_MAX_LONG_SIDE = 960f

        @Volatile
        var isRunning: Boolean = false
            private set
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mainHandler = Handler(Looper.getMainLooper())
    private var captureThread: HandlerThread? = null
    private var captureHandler: Handler? = null

    private lateinit var windowManager: WindowManager
    private lateinit var configStore: ConfigStore
    private lateinit var dataPackManager: DataPackManager
    private lateinit var visionMatcher: VisionMatcher
    private val aiClient = AiCoachClient()
    private val traitTextOcr = TraitTextOcr()
    private val rosterHistory = RosterFrameHistory()
    private val rosterSyncBusy = AtomicBoolean(false)
    private var rosterMatch = -1
    private var rosterSyncCount = 0
    private var rosterSyncLast = 0L
    private var rosterSyncRound = ""
    private val untrackedBench = mutableMapOf<Int, Long>()
    private var priorOccupied = emptySet<Int>()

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
    private var isPanelFocusable = false

    private var mediaProjection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var captureWidth = 640
    private var captureHeight = 360

    private val captureLock = Any()
    private var capturePixels: IntArray? = null
    private var capturePixelsW = 0
    private var capturePixelsH = 0
    private var rowTempBytes = ByteArray(0)

    private val scanMutex = Mutex()
    private val captureMutex = Mutex()
    @Volatile private var cleanCaptureActive = false
    private val captureArmed = AtomicBoolean(false)
    @Volatile
    private var pendingCaptureDeferred: CompletableDeferred<Boolean>? = null
    private var captureTimeoutRunnable: Runnable? = null

    @Volatile
    private var lastDetectionJson: JSONObject? = null
    @Volatile
    private var cachedLiveStats: JSONObject? = null
    @Volatile
    private var transitionUnitIds: Set<String> = emptySet()
    @Volatile
    private var allowPinnedHighlights = false

    private var scanRunnable: Runnable? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        isRunning = true
        windowManager = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        configStore = ConfigStore(this)
        dataPackManager = DataPackManager(this)
        visionMatcher = VisionMatcher(dataPackManager, traitTextOcr)
        cachedLiveStats = runCatching { dataPackManager.getLiveStatsJson() }.getOrNull()
        val ct = HandlerThread("tft-capture", Process.THREAD_PRIORITY_BACKGROUND)
        ct.start()
        captureThread = ct
        captureHandler = Handler(ct.looper)
        createNotificationChannel()
        BugReportManager.appendLog("info", "CoachOverlayService created (API ${Build.VERSION.SDK_INT})")
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_TOGGLE_PANEL -> {
                mainHandler.post {
                    if (isClickThrough) {
                        setPanelClickThrough(false)
                    } else {
                        setPanelExpanded(!isPanelExpanded)
                    }
                }
                return START_STICKY
            }
            ACTION_BUG_SNAPSHOT -> {
                triggerBugSnapshot()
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
            // Lazy-init WebView on first expand so TFT Mobile starts with 0 MB Chromium overhead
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

        val contentText = when {
            isClickThrough -> "半透明手指穿透中：點浮動「🔓 解除穿透」或此處按鈕恢復互動"
            withCapture -> "畫面自動辨識＋點擊穿透 HUD 已啟動"
            else -> "免抓圖懸浮模式（點浮球展開面板）"
        }
        val primaryLabel = if (isClickThrough) "🔓 解除穿透" else "展開/收合"

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_menu_compass)
            .setContentTitle("TFT S19 透明教練執行中")
            .setContentText(contentText)
            .setOngoing(true)
            .addAction(0, primaryLabel, toggleIntent)
            .addAction(0, "記錄 Bug", bugIntent)
            .addAction(0, "停止", stopIntent)
            .build()
    }

    private fun refreshNotification() {
        runCatching {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.notify(NOTIF_ID, buildNotification(mediaProjection != null))
        }
    }

    private fun ensureHudOverlay() {
        if (hudView != null) return
        val view = HudOverlayView(this).apply {
            visibility = View.GONE
        }
        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        ).apply {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }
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
                triggerBugSnapshot()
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
                    val dm = resources.displayMetrics
                    val maxX = maxOf(0, dm.widthPixels - (110 * d).toInt())
                    val maxY = maxOf(0, dm.heightPixels - (52 * d).toInt())
                    val dx = (ev.rawX - downX).toInt()
                    val dy = (ev.rawY - downY).toInt()
                    if (abs(dx) > 10 || abs(dy) > 10) moved = true
                    params.x = (startX + dx).coerceIn(0, maxX)
                    params.y = (startY + dy).coerceIn((16 * d).toInt(), maxY)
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

    private fun bringBubbleToFrontAndClamp(forceSafeTopLeft: Boolean = false) {
        val pill = bubbleView ?: return
        val params = bubbleParams ?: return
        val dm = resources.displayMetrics
        val d = dm.density
        val maxX = maxOf(0, dm.widthPixels - (130 * d).toInt())
        val maxY = maxOf(0, dm.heightPixels - (64 * d).toInt())
        if (forceSafeTopLeft) {
            params.x = (14 * d).toInt().coerceIn(0, maxX)
            params.y = (44 * d).toInt().coerceIn((16 * d).toInt(), maxY)
        } else {
            params.x = params.x.coerceIn(0, maxX)
            params.y = params.y.coerceIn((16 * d).toInt(), maxY)
        }
        // Re-add bubbleView so Android WindowManager places it strictly ABOVE panelContainer (WebView)
        runCatching { windowManager.removeViewImmediate(pill) }
        runCatching { windowManager.addView(pill, params) }
    }

    private fun triggerBugSnapshot() {
        // 1-tap silent background capture: never pop up modals or interrupt live TFT matches
        scope.launch {
            if (mediaProjection != null) {
                captureSingleFrameSuspend(350L)
            }
            val bmp = createLatestBitmapSnapshot()
            try {
                val res = BugReportManager.createSnapshot(
                    context = this@CoachOverlayService,
                    configStore = configStore,
                    dataPackManager = dataPackManager,
                    uiState = JSONObject().put("silentCapture", true),
                    lastDetection = lastDetectionJson,
                    latestFrameBitmap = bmp
                )
                val id = res.optString("reportId", "")
                withContext(Dispatchers.Main) {
                    Toast.makeText(
                        this@CoachOverlayService,
                        if (id.isNotBlank()) "📸 已靜默存檔 Bug 快照 ($id)｜賽後再去主畫面分享" else "📸 已靜默存檔 Bug 快照",
                        Toast.LENGTH_SHORT
                    ).show()
                }
            } finally {
                if (bmp != null && !bmp.isRecycled) bmp.recycle()
            }
        }
    }

    private fun updateBubbleAppearance() {
        val d = resources.displayMetrics.density
        if (isClickThrough) {
            bubbleLabelView?.text = "🔓 解除穿透"
            bubbleLabelView?.setTextColor(Color.WHITE)
            bubbleLabelView?.textSize = 13f
            bubbleBg?.setColor(Color.argb(242, 8, 145, 178))
            bubbleBg?.setStroke((2f * d).toInt(), Color.WHITE)
        } else {
            bubbleLabelView?.text = "◆ TFT"
            bubbleLabelView?.setTextColor(Color.rgb(245, 196, 81))
            bubbleLabelView?.textSize = 12f
            bubbleBg?.setColor(Color.argb(228, 11, 15, 27))
            bubbleBg?.setStroke((1.5f * d).toInt(), Color.rgb(245, 196, 81))
        }
    }

    private fun computePanelFlags(): Int {
        return when {
            isClickThrough ->
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
            isPanelFocusable ->
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
            else ->
                // Default: FLAG_NOT_FOCUSABLE keeps TFT Mobile focused & responsive while buttons in WebView remain fully clickable
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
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
            computePanelFlags(),
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.END
            x = (8 * d).toInt()
            y = (16 * d).toInt()
            alpha = cfg.optDouble("opacity", 0.68).toFloat().coerceIn(0.25f, 1.0f)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }

        wv.visibility = View.GONE
        windowManager.addView(wv, params)
        webView = wv
        panelContainer = wv
        panelParams = params
        // Ensure floating bubble always stays on top of panelContainer in WindowManager Z-order
        bringBubbleToFrontAndClamp(forceSafeTopLeft = false)
    }

    private fun setPanelFocusable(focusable: Boolean) {
        if (isClickThrough && focusable) return
        if (isPanelFocusable == focusable) return
        isPanelFocusable = focusable
        panelParams?.let { p ->
            p.flags = computePanelFlags()
            panelContainer?.let { v -> runCatching { windowManager.updateViewLayout(v, p) } }
        }
    }

    private fun setPanelExpanded(expanded: Boolean) {
        isPanelExpanded = expanded
        if (!expanded) {
            isPanelFocusable = false
            if (isClickThrough) {
                isClickThrough = false
                pushEventToWeb("overlay:clickThroughChanged", "false")
                refreshNotification()
            }
        } else {
            ensureCoachWebViewPanel()
        }
        updateBubbleAppearance()
        panelContainer?.visibility = if (expanded) View.VISIBLE else View.GONE
        bubbleView?.visibility = if (expanded && !isClickThrough) View.GONE else View.VISIBLE
        if (!expanded || isClickThrough) {
            bringBubbleToFrontAndClamp(forceSafeTopLeft = isClickThrough)
        }
        if (expanded) {
            webView?.onResume()
            val cfg = configStore.load()
            val dm = resources.displayMetrics
            val d = dm.density
            val isLandscape = dm.widthPixels > dm.heightPixels
            panelParams?.let { p ->
                p.flags = computePanelFlags()
                val baseAlpha = cfg.optDouble("opacity", 0.68).toFloat().coerceIn(0.25f, 1.0f)
                p.alpha = if (isClickThrough) (baseAlpha * 0.80f).coerceIn(0.25f, 0.85f) else baseAlpha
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
            rosterHistory.attachTo(lastDetectionJson)?.let { frame ->
                pushEventToWeb("vision:detection", frame.toString())
            }
        } else {
            // Freeze Chromium timers & compositor while panel is hidden so TFT Mobile gets 100% GPU
            webView?.onPause()
        }
    }

    private fun setPanelClickThrough(enabled: Boolean) {
        isClickThrough = enabled
        if (enabled) {
            isPanelFocusable = false
            if (!isPanelExpanded) {
                isPanelExpanded = true
                ensureCoachWebViewPanel()
                webView?.onResume()
                panelContainer?.visibility = View.VISIBLE
            }
        }
        updateBubbleAppearance()
        bubbleView?.visibility = if (enabled || !isPanelExpanded) View.VISIBLE else View.GONE

        val cfg = configStore.load()
        val baseAlpha = cfg.optDouble("opacity", 0.68).toFloat().coerceIn(0.25f, 1.0f)
        panelParams?.let { p ->
            p.flags = computePanelFlags()
            p.alpha = if (enabled) (baseAlpha * 0.80f).coerceIn(0.25f, 0.85f) else baseAlpha
            panelContainer?.let { v -> runCatching { windowManager.updateViewLayout(v, p) } }
        }
        if (enabled) {
            // Guarantee unlock pill sits ABOVE the transparent panel at a prominent top-left spot
            bringBubbleToFrontAndClamp(forceSafeTopLeft = true)
            Toast.makeText(this, "已開啟手指穿透：點左上亮藍色「🔓 解除穿透」（或下拉通知列）恢復互動", Toast.LENGTH_LONG).show()
        }
        refreshNotification()
        pushEventToWeb("overlay:clickThroughChanged", enabled.toString())
    }

    private fun computeCaptureDims(): Pair<Int, Int> {
        val dm = resources.displayMetrics
        val longSide = maxOf(dm.widthPixels, dm.heightPixels)
        val scale = minOf(1.0f, CAPTURE_MAX_LONG_SIDE / longSide.toFloat())
        val w = maxOf(320, ((dm.widthPixels * scale).toInt() and -2))
        val h = maxOf(180, ((dm.heightPixels * scale).toInt() and -2))
        return Pair(w, h)
    }

    private fun startMediaProjection(resultCode: Int, data: Intent) {
        try {
            val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            val proj = mgr.getMediaProjection(resultCode, data) ?: return
            if (mediaProjection != null) stopCaptureResources()
            mediaProjection = proj

            val dm = resources.displayMetrics
            val (cw, ch) = computeCaptureDims()
            captureWidth = cw
            captureHeight = ch

            val cbHandler = captureHandler ?: mainHandler
            proj.registerCallback(object : MediaProjection.Callback() {
                override fun onStop() {
                    mainHandler.post {
                        if (mediaProjection !== proj) return@post
                        BugReportManager.appendLog("warn", "MediaProjection stopped by system")
                        stopCaptureResources()
                        hudView?.visibility = View.GONE
                        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                        nm.notify(NOTIF_ID, buildNotification(false))
                    }
                }
            }, cbHandler)

            configureCaptureDisplay(proj, cw, ch, dm.densityDpi)
            startScanLoop()
            BugReportManager.appendLog(
                "info",
                "MediaProjection 低耗能按需擷取已啟動 (${captureWidth}x${captureHeight}, 原螢幕 ${dm.widthPixels}x${dm.heightPixels})"
            )
        } catch (e: Exception) {
            BugReportManager.appendLog("error", "MediaProjection 啟動失敗: ${e.message}")
        }
    }

    private fun configureCaptureDisplay(proj: MediaProjection, w: Int, h: Int, dpi: Int) {
        (captureHandler ?: mainHandler).post {
            if (mediaProjection !== proj) return@post
            try {
                setupVirtualDisplayLocked(proj, w, h, dpi)
            } catch (e: RuntimeException) {
                BugReportManager.appendLog("error", "畫面擷取尺寸設定失敗: ${e.message}")
                mainHandler.post {
                    if (mediaProjection === proj) {
                        stopCaptureResources()
                        hudView?.visibility = View.GONE
                    }
                }
            }
        }
    }

    private fun setupVirtualDisplayLocked(proj: MediaProjection, w: Int, h: Int, dpi: Int) {
        captureArmed.set(false)
        captureTimeoutRunnable?.let { captureHandler?.removeCallbacks(it) }
        captureTimeoutRunnable = null
        pendingCaptureDeferred?.complete(false)
        pendingCaptureDeferred = null

        runCatching { virtualDisplay?.setSurface(null) }
        imageReader?.close()
        synchronized(captureLock) { capturePixels = null }

        val handler = captureHandler ?: mainHandler
        val reader = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 3)
        reader.setOnImageAvailableListener({ r -> onCaptureImageAvailable(r) }, handler)
        imageReader = reader

        // Start detached (surface = null) so SurfaceFlinger does ZERO continuous 60/120Hz GPU mirroring
        val display = virtualDisplay
        if (display != null) {
            display.resize(w, h, dpi)
            return
        }
        virtualDisplay = proj.createVirtualDisplay(
            "TFT_S19_Coach_Capture",
            w, h, dpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            null,
            null,
            handler
        )
    }

    private fun onCaptureImageAvailable(reader: ImageReader) {
        val image = try {
            reader.acquireLatestImage()
        } catch (_: Exception) {
            null
        } ?: return

        try {
            if (!captureArmed.compareAndSet(true, false)) {
                // Stray trailing frame after detach: drop immediately so BufferQueue never stalls
                return
            }
            // Detach Surface immediately after capturing 1 frame -> SurfaceFlinger returns to 0% overhead
            runCatching { virtualDisplay?.setSurface(null) }
            captureTimeoutRunnable?.let { captureHandler?.removeCallbacks(it) }
            captureTimeoutRunnable = null

            val plane = image.planes[0]
            val buffer = plane.buffer
            val pixelStride = plane.pixelStride
            val rowStride = plane.rowStride
            val imgW = image.width
            val imgH = image.height

            synchronized(captureLock) {
                val needed = imgW * imgH
                var dst = capturePixels
                if (dst == null || dst.size != needed) {
                    dst = IntArray(needed)
                    capturePixels = dst
                }
                if (rowTempBytes.size < rowStride) {
                    rowTempBytes = ByteArray(rowStride)
                }
                val rowBuf = rowTempBytes
                var dstOff = 0
                for (y in 0 until imgH) {
                    buffer.position(y * rowStride)
                    val remaining = minOf(rowStride, buffer.remaining())
                    buffer.get(rowBuf, 0, remaining)
                    var srcOff = 0
                    for (x in 0 until imgW) {
                        val r = rowBuf[srcOff].toInt() and 0xFF
                        val g = rowBuf[srcOff + 1].toInt() and 0xFF
                        val b = rowBuf[srcOff + 2].toInt() and 0xFF
                        dst[dstOff++] = (0xFF shl 24) or (r shl 16) or (g shl 8) or b
                        srcOff += pixelStride
                    }
                }
                capturePixelsW = imgW
                capturePixelsH = imgH
            }
            pendingCaptureDeferred?.complete(true)
            pendingCaptureDeferred = null
        } catch (_: Exception) {
            runCatching { virtualDisplay?.setSurface(null) }
            pendingCaptureDeferred?.complete(false)
            pendingCaptureDeferred = null
        } finally {
            image.close()
        }
    }

    private suspend fun captureSingleFrameSuspend(timeoutMs: Long = 350L): Boolean = captureMutex.withLock {
        val handler = captureHandler ?: return@withLock false
        val deferred = CompletableDeferred<Boolean>()

        handler.post {
            val vd = virtualDisplay
            val reader = imageReader
            if (vd == null || reader == null) {
                deferred.complete(false)
                return@post
            }
            pendingCaptureDeferred?.complete(false)
            pendingCaptureDeferred = deferred
            captureArmed.set(true)

            val timeoutR = Runnable {
                if (captureArmed.compareAndSet(true, false)) {
                    runCatching { vd.setSurface(null) }
                    pendingCaptureDeferred?.complete(false)
                    pendingCaptureDeferred = null
                }
            }
            captureTimeoutRunnable?.let { handler.removeCallbacks(it) }
            captureTimeoutRunnable = timeoutR
            handler.postDelayed(timeoutR, timeoutMs)

            try {
                vd.setSurface(reader.surface)
            } catch (_: Exception) {
                captureArmed.set(false)
                handler.removeCallbacks(timeoutR)
                captureTimeoutRunnable = null
                deferred.complete(false)
                pendingCaptureDeferred = null
            }
        }
        deferred.await()
    }

    private fun snapshotCapturedPixels(): Triple<IntArray, Int, Int>? {
        synchronized(captureLock) {
            val src = capturePixels ?: return null
            if (capturePixelsW <= 0 || capturePixelsH <= 0) return null
            return Triple(src.copyOf(), capturePixelsW, capturePixelsH)
        }
    }

    private fun createLatestBitmapSnapshot(): Bitmap? {
        val snap = snapshotCapturedPixels() ?: return null
        return Bitmap.createBitmap(snap.first, snap.second, snap.third, Bitmap.Config.ARGB_8888)
    }

    private fun startScanLoop() {
        scanRunnable?.let { mainHandler.removeCallbacks(it) }
        val r = object : Runnable {
            override fun run() {
                val cfg = configStore.load()
                val interval = cfg.optLong("scanIntervalMs", 2000L).coerceIn(1000L, 4500L)
                if (cfg.optBoolean("autoScanEnabled", true) && mediaProjection != null) {
                    if (!scanMutex.isLocked) {
                        scope.launch(Dispatchers.Default) { runScanOnceInternal() }
                    }
                }
                mainHandler.postDelayed(this, interval)
            }
        }
        scanRunnable = r
        mainHandler.postDelayed(r, 1200L)
    }

    private fun resolvePinnedUnits(cfg: JSONObject, stats: JSONObject): Set<String> {
        val pinnedId = if (cfg.isNull("pinnedCompId")) null else cfg.optString("pinnedCompId", "")
        if (pinnedId.isNullOrBlank()) return emptySet()
        val comps = stats.optJSONArray("liveComps") ?: return emptySet()
        for (i in 0 until comps.length()) {
            val c = comps.optJSONObject(i) ?: continue
            if (c.optString("id") == pinnedId) {
                val set = HashSet<String>()
                val builds = c.optJSONArray("builds")
                if (builds != null) {
                    for (b in 0 until builds.length()) {
                        builds.optJSONObject(b)?.optString("championId")?.takeIf { it.isNotBlank() }?.let(set::add)
                    }
                }
                if (set.isEmpty()) {
                    val units = c.optJSONArray("units") ?: return emptySet()
                    for (u in 0 until units.length()) set.add(units.optString(u))
                }
                return set
            }
        }
        return emptySet()
    }

    private suspend fun captureWithoutCoach(): Triple<IntArray, Int, Int>? {
        val hidden = withContext(Dispatchers.Main) {
            cleanCaptureActive = true
            listOfNotNull(panelContainer, hudView, bubbleView).filter { it.visibility == View.VISIBLE }
                .onEach { it.visibility = View.INVISIBLE }
        }
        return try {
            // Give the compositor time to remove the overlay before arming one frame.
            delay(70)
            if (captureSingleFrameSuspend(550L)) snapshotCapturedPixels() else null
        } finally {
            withContext(NonCancellable + Dispatchers.Main) {
                for (view in hidden) {
                    if (view.visibility == View.INVISIBLE && view.isAttachedToWindow) view.visibility = View.VISIBLE
                }
                cleanCaptureActive = false
            }
        }
    }

    private suspend fun runScanOnceInternal(cleanCapture: Boolean = false): JSONObject? {
        if (cleanCapture) scanMutex.lock() else if (!scanMutex.tryLock()) return null
        return try {
            if (mediaProjection == null) return null
            val snap = (if (cleanCapture) captureWithoutCoach()
                else if (captureSingleFrameSuspend()) snapshotCapturedPixels() else null) ?: return null
            val stats = cachedLiveStats ?: runCatching { dataPackManager.getLiveStatsJson() }.getOrNull()?.also { cachedLiveStats = it } ?: return null
            val cfg = configStore.load()
            val cal = cfg.optJSONObject("calibration") ?: JSONObject()
            val frame = visionMatcher.analyzePixels(
                pixels = snap.first,
                imgW = snap.second,
                imgH = snap.third,
                statsJson = stats,
                pinnedUnitIds = emptySet(),
                transitionUnitIds = emptySet(),
                shopYOffset = cal.optDouble("shopYOffset", 0.0).toFloat(),
                augmentYOffset = cal.optDouble("augmentYOffset", 0.0).toFloat(),
                playerName = cfg.optString("playerName").trim().take(32),
                cleanCapture = cleanCapture
            )
            rosterHistory.append(frame)
            publishDetection(frame)
            if (!cleanCapture) maybeSyncRoster(frame, cfg, snap)
            frame
        } finally {
            scanMutex.unlock()
        }
    }

    private fun maybeSyncRoster(frame: JSONObject, cfg: JSONObject, snap: Triple<IntArray, Int, Int>) {
        if (!cfg.optBoolean("autoVlmRosterSync") || frame.optBoolean("augmentModalActive")) return
        val key = if (cfg.optString("provider") == "openai") "openaiApiKey" else "geminiApiKey"
        if (cfg.optString(key).isBlank()) return
        if (rosterMatch != rosterHistory.match) {
            rosterMatch = rosterHistory.match
            rosterSyncCount = 0
            rosterSyncRound = ""
            untrackedBench.clear()
            priorOccupied = emptySet()
            lastRosterShop = null
        }
        val telemetry = frame.optJSONObject("telemetry") ?: return
        val round = telemetry.optString("round")
        if (!round.matches(Regex("""[1-9]-[1-7]"""))) return
        val timestamp = frame.optLong("timestamp")
        val atStageStart = round in setOf("2-1", "3-1", "4-1", "5-1") && round != rosterSyncRound
        val bench = frame.optJSONArray("benchSlots") ?: JSONArray()
        val occupied = (0 until bench.length()).filter { bench.getJSONObject(it).optBoolean("occupied") }.toSet()
        val previous = priorOccupied
        if (occupied.isNotEmpty()) priorOccupied = occupied
        val oldShop = lastRosterShop
        val currentShop = frame.optJSONArray("shop") ?: JSONArray()
        lastRosterShop = currentShop
        val observedPurchase = oldShop != null && (0 until currentShop.length()).any { i ->
            currentShop.getJSONObject(i).optBoolean("empty") && oldShop.optJSONObject(i)?.isNull("championId") == false
        }
        if (occupied.isNotEmpty()) {
            val dropped = untrackedBench.keys.filter { it !in occupied }
            val added = occupied - previous
            val movedAt = if (occupied.size == previous.size && dropped.size == 1 && added.size == 1)
                untrackedBench[dropped.single()] else null
            dropped.forEach(untrackedBench::remove)
            if (!observedPurchase) for (slot in added) untrackedBench[slot] = movedAt ?: timestamp
        }
        val unknownReady = occupied.any { slot -> untrackedBench[slot]?.let { timestamp - it > 4000 } == true }
        if ((!atStageStart && !unknownReady) || rosterSyncCount >= 3 ||
            timestamp - rosterSyncLast <= 45_000 || !rosterSyncBusy.compareAndSet(false, true)) return
        val match = rosterMatch
        val signature = rosterFrameSignature(frame)
        rosterSyncRound = round
        rosterSyncCount++
        rosterSyncLast = timestamp
        untrackedBench.clear()
        scope.launch {
            try {
                val config = configStore.loadForAi()
                if (!config.optBoolean("autoVlmRosterSync") || config.optString(key).isBlank()) return@launch
                val champions = dataPackManager.getS19BundleJson().getJSONObject("catalog").getJSONArray("champions")
                val names = (0 until champions.length()).joinToString("、") { i ->
                    val unit = champions.getJSONObject(i)
                    unit.getString("name") + "=" + unit.getString("id")
                }
                val bitmap = Bitmap.createBitmap(snap.first, snap.second, snap.third, Bitmap.Config.ARGB_8888)
                val image = try {
                    val buffer = ByteArrayOutputStream()
                    bitmap.compress(Bitmap.CompressFormat.JPEG, 78, buffer)
                    "data:image/jpeg;base64,${Base64.encodeToString(buffer.toByteArray(), Base64.NO_WRAP)}"
                } finally {
                    bitmap.recycle()
                }
                val prompt = "只辨識自己棋盤與備戰區。備戰區由左到右，不確定或被遮擋就留空或省略。只回傳 JSON："+
                    """{"board":[{"id":"合法ID","stars":1}],"bench":[{"id":"合法ID","stars":1}]}""" +
                    "。合法名稱與 ID：$names"
                val payload = JSONObject().put("mode", "roster_sync")
                    .put("messages", JSONArray().put(JSONObject().put("text", prompt).put("imageDataUrl", image)))
                val result = aiClient.askCoach(config, payload)
                synchronized(this@CoachOverlayService) {
                    val latest = lastDetectionJson
                    if (latest != null && result.length <= 12_000 && rosterHistory.match == match &&
                        rosterFrameSignature(latest) == signature && configStore.load().optBoolean("autoVlmRosterSync")) {
                        rosterHistory.markReconciled(latest, result)
                        publishDetection(JSONObject(latest.toString()).put("rosterSync", result))
                    }
                }
            } catch (_: Exception) {
                // Local roster tracking continues when an optional reconciliation fails.
            } finally {
                rosterSyncBusy.set(false)
            }
        }
    }

    private var lastRosterShop: JSONArray? = null

    @Synchronized
    private fun publishDetection(frame: JSONObject) {
        val cfg = configStore.load()
        val locked = !cfg.isNull("pinnedCompId")
        frame.put("lockedCompActive", locked)
        val pinned = cachedLiveStats?.let { resolvePinnedUnits(cfg, it) } ?: emptySet()
        frame.optJSONArray("shop")?.let { shop ->
            for (i in 0 until shop.length()) {
                val slot = shop.optJSONObject(i) ?: continue
                val id = slot.optString("championId")
                slot.put("inPinnedComp", locked && allowPinnedHighlights && id in pinned)
                slot.put("inTransitionPick", locked && allowPinnedHighlights && id !in pinned && id in transitionUnitIds)
            }
        }
        lastDetectionJson = frame
        val showHud = cfg.optBoolean("showOnScreenHud", true)
        val showBoxes = cfg.optJSONObject("calibration")?.optBoolean("showBoxes", false) ?: false
        mainHandler.post {
            val hv = hudView ?: return@post
            if (cleanCaptureActive) return@post
            val shouldShow = showHud && hv.hasDrawableContent(frame, showBoxes)
            hv.visibility = if (shouldShow) View.VISIBLE else View.GONE
            if (shouldShow) hv.updateFrame(frame, showBoxes)
        }
        // Avoid waking the WebView while the panel is collapsed.
        if (isPanelExpanded && webView != null) pushEventToWeb("vision:detection", frame.toString())
    }

    @Synchronized
    private fun refreshShopLabels() {
        lastDetectionJson?.let { publishDetection(JSONObject(it.toString())) }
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
        fun setFocusable(focusable: Boolean) {
            mainHandler.post { setPanelFocusable(focusable) }
        }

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
            "vision:getLast" -> rosterHistory.attachTo(lastDetectionJson)
            "vision:scanOnce" -> runScanOnceInternal(cleanCapture = true)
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
                allowPinnedHighlights = false
                val compId = if (args.isNull("compId")) JSONObject.NULL else args.optString("compId")
                transitionUnitIds = emptySet()
                val updated = configStore.savePartial(JSONObject().put("pinnedCompId", compId))
                refreshShopLabels()
                updated
            }
            "hud:setTransitionUnits" -> {
                allowPinnedHighlights = args.optBoolean("allowHighlights", false)
                val arr = args.optJSONArray("unitIds")
                val next = HashSet<String>()
                if (arr != null) {
                    for (i in 0 until arr.length()) next.add(arr.optString(i))
                }
                transitionUnitIds = next
                refreshShopLabels()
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
                if (mediaProjection != null) captureSingleFrameSuspend(350L)
                val bmp = createLatestBitmapSnapshot()
                try {
                    BugReportManager.createSnapshot(
                        context = this,
                        configStore = configStore,
                        dataPackManager = dataPackManager,
                        uiState = uiState,
                        lastDetection = lastDetectionJson,
                        latestFrameBitmap = bmp
                    )
                } finally {
                    if (bmp != null && !bmp.isRecycled) bmp.recycle()
                }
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
            "ai:test" -> aiClient.testConnection(configStore.loadForAi())
            "ai:ask" -> aiClient.askCoach(configStore.loadForAi(), args.optJSONObject("payload") ?: JSONObject())
            "screen:capture" -> {
                if (mediaProjection != null) captureSingleFrameSuspend(350L)
                val bmp = createLatestBitmapSnapshot()
                    ?: throw IllegalStateException("目前為免抓圖模式，請重新從主畫面點「啟動懸浮教練（含畫面自動辨識）」以擷取畫面。")
                try {
                    val baos = ByteArrayOutputStream()
                    bmp.compress(Bitmap.CompressFormat.JPEG, 82, baos)
                    val b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP)
                    JSONObject().apply {
                        put("imageDataUrl", "data:image/jpeg;base64,$b64")
                        put("sourceName", "Android 遊戲畫面 (${bmp.width}x${bmp.height})")
                    }
                } finally {
                    if (!bmp.isRecycled) bmp.recycle()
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
                        p.alpha = if (isClickThrough) (op.toFloat() * 0.80f).coerceIn(0.25f, 0.85f) else op.toFloat()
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
            hudView?.let { hv ->
                val shouldShow = showHud && hv.hasDrawableContent(lastDetectionJson, showBoxes)
                hv.visibility = if (shouldShow) View.VISIBLE else View.GONE
                if (shouldShow) {
                    hv.updateFrame(lastDetectionJson, showBoxes)
                }
            }
            panelParams?.let { p ->
                val baseAlpha = cfg.optDouble("opacity", 0.68).toFloat().coerceIn(0.25f, 1.0f)
                p.alpha = if (isClickThrough) (baseAlpha * 0.80f).coerceIn(0.25f, 0.85f) else baseAlpha
                panelContainer?.let { v -> runCatching { windowManager.updateViewLayout(v, p) } }
            }
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val (nextW, nextH) = computeCaptureDims()
        val dpi = resources.displayMetrics.densityDpi
        val proj = mediaProjection
        if (proj != null && (nextW != captureWidth || nextH != captureHeight)) {
            captureWidth = nextW
            captureHeight = nextH
            configureCaptureDisplay(proj, nextW, nextH, dpi)
            BugReportManager.appendLog("info", "螢幕旋轉切換，已重建擷取尺寸：${captureWidth}x${captureHeight}")
        }
        if (isPanelExpanded) {
            setPanelExpanded(true)
        } else {
            bringBubbleToFrontAndClamp(forceSafeTopLeft = false)
        }
    }

    private fun stopCaptureResources() {
        scanRunnable?.let { mainHandler.removeCallbacks(it) }
        scanRunnable = null
        captureArmed.set(false)
        captureTimeoutRunnable?.let { captureHandler?.removeCallbacks(it) }
        captureTimeoutRunnable = null
        pendingCaptureDeferred?.complete(false)
        pendingCaptureDeferred = null

        val vd = virtualDisplay
        val ir = imageReader
        val mp = mediaProjection
        virtualDisplay = null
        imageReader = null
        mediaProjection = null

        val cleanup = Runnable {
            runCatching { vd?.setSurface(null) }
            runCatching { vd?.release() }
            runCatching { ir?.close() }
            runCatching { mp?.stop() }
        }
        val ch = captureHandler
        if (ch != null && captureThread?.isAlive == true) {
            ch.post(cleanup)
        } else {
            cleanup.run()
        }
    }

    override fun onDestroy() {
        isRunning = false
        stopCaptureResources()
        scope.cancel()
        runCatching { traitTextOcr.close() }
        mainHandler.post {
            hudView?.let { runCatching { windowManager.removeView(it) } }
            bubbleView?.let { runCatching { windowManager.removeView(it) } }
            panelContainer?.let { runCatching { windowManager.removeView(it) } }
            webView?.destroy()
        }
        captureThread?.quitSafely()
        captureThread = null
        captureHandler = null
        synchronized(captureLock) {
            capturePixels = null
            capturePixelsW = 0
            capturePixelsH = 0
        }
        super.onDestroy()
    }
}
