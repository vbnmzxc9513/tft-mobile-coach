package com.tfts19.coach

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
import android.hardware.input.InputManager
import android.media.projection.MediaProjection
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.widget.Toast
import androidx.core.app.NotificationCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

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
        private const val RELEASE_PAGE_URL = "https://github.com/vbnmzxc9513/tft-mobile-coach/releases/tag/latest-android"

        @Volatile
        var isRunning: Boolean = false
            private set
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mainHandler = Handler(Looper.getMainLooper())

    private lateinit var configStore: ConfigStore
    private lateinit var dataPackManager: DataPackManager
    private lateinit var visionMatcher: VisionMatcher
    private lateinit var captureController: ScreenCaptureController
    private lateinit var overlayController: OverlayWindowController
    private lateinit var rosterSyncController: RosterSyncController

    private val aiClient = AiCoachClient()
    private val traitTextOcr = TraitTextOcr()
    private val rosterHistory = RosterFrameHistory()
    private val scanMutex = Mutex()

    @Volatile
    private var lastDetectionJson: JSONObject? = null
    @Volatile
    private var cachedLiveStats: JSONObject? = null
    private var cachedCompGuides: JSONArray? = null
    private var pinnedShopHints: PinnedShopHints? = null
    private var scanRunnable: Runnable? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        isRunning = true
        val windowManager = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val overlayAppearance = OverlayAppearance(if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            getSystemService(InputManager::class.java)?.maximumObscuringOpacityForTouch ?: 0.8f
        } else null)
        configStore = ConfigStore(this)
        dataPackManager = DataPackManager(this)
        visionMatcher = VisionMatcher(dataPackManager, traitTextOcr)
        cachedLiveStats = runCatching { dataPackManager.getLiveStatsJson() }.getOrNull()

        captureController = ScreenCaptureController(
            context = this,
            mainHandler = mainHandler,
            onProjectionStopped = {
                stopCaptureResources()
                promoteForeground(false)
            }
        )
        overlayController = OverlayWindowController(
            context = this,
            windowManager = windowManager,
            mainHandler = mainHandler,
            overlayAppearance = overlayAppearance,
            configStore = configStore,
            jsBridgeFactory = { AndroidJsBridge() },
            onTriggerBugSnapshot = ::triggerBugSnapshot,
            onRefreshNotification = ::refreshNotification,
            onPanelExpanded = { pushDetectionToWeb(lastDetectionJson, includeHistory = true) }
        )
        rosterSyncController = RosterSyncController(
            scope = scope,
            configStore = configStore,
            dataPackManager = dataPackManager,
            aiClient = aiClient,
            isProjectionActive = { projection -> captureController.mediaProjection === projection },
            onReconciled = ::onRosterReconciled
        )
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
                mainHandler.post { overlayController.toggleFromNotification() }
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
        val captureData = resultData?.takeIf { enableCapture && resultCode == Activity.RESULT_OK }
        if (captureController.isActive) stopCaptureResources()
        promoteForeground(captureData != null)

        mainHandler.post { overlayController.ensureBaseOverlays() }

        if (captureData != null) {
            if (captureController.start(resultCode, captureData)) {
                startScanLoop()
            }
        } else {
            BugReportManager.appendLog("info", "懸浮教練以「免抓圖模式」啟動")
        }

        checkAutoDataPackUpdate()
        return START_STICKY
    }

    private fun checkAutoDataPackUpdate() {
        val cfg = configStore.load()
        if (!cfg.optBoolean("autoUpdateDataPack", true)) return
        scope.launch {
            val res = dataPackManager.checkAndHotUpdate(
                cfg.optString("dataPackBaseUrl", ConfigStore.DEFAULT_DATA_PACK_BASE_URL),
                false
            )
            if (res.optString("status") == "updated") {
                visionMatcher.invalidate()
                refreshPinnedData(runCatching { dataPackManager.getLiveStatsJson() }.getOrNull())
                val ev = JSONObject().apply {
                    put("s19", dataPackManager.getS19BundleJson())
                    put("liveStats", cachedLiveStats ?: JSONObject())
                    put("packStatus", dataPackManager.getStatusJson())
                }
                overlayController.pushEventToWeb("datapack:updated", ev.toString())
                BugReportManager.appendLog("info", "背景熱更新資料包完成：${res.optString("remotePackVersion")}")
            }
        }
    }

    private fun promoteForeground(capturing: Boolean) {
        val notification = buildNotification(capturing)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            @Suppress("DEPRECATION") // API 29–33 allow a foreground overlay without a capture service type.
            val type = when {
                capturing -> ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE -> ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
                else -> ServiceInfo.FOREGROUND_SERVICE_TYPE_NONE
            }
            startForeground(NOTIF_ID, notification, type)
        } else {
            startForeground(NOTIF_ID, notification)
        }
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

        val clickThrough = overlayController.isClickThrough
        val contentText = when {
            clickThrough -> "半透明手指穿透中：點浮動「🔓 解除穿透」或此處按鈕恢復互動"
            withCapture -> "畫面自動辨識＋點擊穿透 HUD 已啟動"
            else -> "免抓圖懸浮模式（點浮球展開面板）"
        }
        val primaryLabel = if (clickThrough) "🔓 解除穿透" else "展開/收合"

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
            nm.notify(NOTIF_ID, buildNotification(captureController.isActive))
        }
    }

    private fun triggerBugSnapshot() {
        // 1-tap silent background capture: never pop up modals or interrupt live TFT matches
        scope.launch {
            val res = createBugReport(JSONObject().put("silentCapture", true))
            val id = res.optString("reportId", "")
            withContext(Dispatchers.Main) {
                Toast.makeText(
                    this@CoachOverlayService,
                    if (id.isNotBlank()) "📸 已靜默存檔 Bug 快照 ($id)｜賽後再去主畫面分享" else "📸 已靜默存檔 Bug 快照",
                    Toast.LENGTH_SHORT
                ).show()
            }
        }
    }

    private fun startScanLoop() {
        scanRunnable?.let { mainHandler.removeCallbacks(it) }
        val r = object : Runnable {
            override fun run() {
                val cfg = configStore.load()
                val interval = cfg.optLong("scanIntervalMs", 2000L).coerceIn(1000L, 4500L)
                if (cfg.optBoolean("autoScanEnabled", true) && captureController.isActive) {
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

    private fun resolvePinnedUnits(compId: String): Set<String> {
        val liveComp = findComp(cachedLiveStats?.optJSONArray("liveComps"), compId)
        if (liveComp != null) return pinnedShopUnits(liveComp, null)
        val guides = cachedCompGuides ?: runCatching { dataPackManager.getCompGuidesJson().getJSONArray("comps") }
            .getOrNull()?.also { cachedCompGuides = it }
        return pinnedShopUnits(null, findComp(guides, compId))
    }

    private suspend fun runScanOnceInternal(cleanCapture: Boolean = false): JSONObject? {
        if (cleanCapture) scanMutex.lock() else if (!scanMutex.tryLock()) return null
        return try {
            val projection = captureController.mediaProjection ?: return null
            val snap = (if (cleanCapture) {
                overlayController.withOverlaysHiddenForCapture(
                    onRestored = { overlayController.updateHud(lastDetectionJson, configStore.load()) }
                ) {
                    // Give the compositor time to remove the overlay before arming one frame.
                    delay(70)
                    captureController.captureSnapshot(projection, timeoutMs = 550L)
                }
            } else {
                captureController.captureSnapshot(projection)
            }) ?: return null

            val stats = cachedLiveStats
                ?: runCatching { dataPackManager.getLiveStatsJson() }.getOrNull()?.also { cachedLiveStats = it }
                ?: return null
            val cfg = configStore.load()
            val cal = cfg.optJSONObject("calibration") ?: JSONObject()
            val frame = visionMatcher.analyzePixels(
                pixels = snap.pixels,
                imgW = snap.width,
                imgH = snap.height,
                statsJson = stats,
                pinnedUnitIds = emptySet(),
                transitionUnitIds = emptySet(),
                shopYOffset = cal.optDouble("shopYOffset", 0.0).toFloat(),
                augmentYOffset = cal.optDouble("augmentYOffset", 0.0).toFloat(),
                playerName = cfg.optString("playerName").trim().take(32),
                cleanCapture = cleanCapture
            )
            synchronized(this) {
                if (captureController.mediaProjection !== projection) return null
                rosterHistory.append(frame)
                publishDetection(frame)
                if (!cleanCapture) {
                    rosterSyncController.maybeSync(frame, cfg, snap, projection, rosterHistory.match)
                }
            }
            frame
        } finally {
            scanMutex.unlock()
        }
    }

    @Synchronized
    private fun onRosterReconciled(projection: MediaProjection, match: Int, signature: String, result: String) {
        val latest = lastDetectionJson
        if (captureController.mediaProjection === projection && latest != null && result.length <= 12_000 &&
            rosterHistory.match == match && rosterFrameSignature(latest) == signature &&
            configStore.load().optBoolean("autoVlmRosterSync")
        ) {
            rosterHistory.markReconciled(latest, result)
            publishDetection(JSONObject(latest.toString()).put("rosterSync", result))
        }
    }

    @Synchronized
    private fun publishDetection(frame: JSONObject) {
        val cfg = configStore.load()
        val compId = (cfg.opt("pinnedCompId") as? String)?.takeIf { it.isNotBlank() }
        applyPinnedShopHints(frame, compId, compId?.let(::resolvePinnedUnits).orEmpty(), pinnedShopHints)
        lastDetectionJson = frame
        mainHandler.post {
            if (frame === lastDetectionJson) overlayController.updateHud(frame, cfg)
        }
        pushDetectionToWeb(frame)
    }

    @Synchronized
    private fun refreshShopLabels() {
        lastDetectionJson?.let { publishDetection(JSONObject(it.toString())) }
    }

    @Synchronized
    private fun refreshPinnedData(stats: JSONObject?) {
        cachedLiveStats = stats
        cachedCompGuides = null
        refreshShopLabels()
    }

    private fun pushDetectionToWeb(frame: JSONObject?, includeHistory: Boolean = false) {
        mainHandler.post {
            // Drop queued frames from an earlier capture session and leave the hidden WebView idle.
            if (!overlayController.isPanelExpanded || frame !== lastDetectionJson) return@post
            val data = if (includeHistory) rosterHistory.attachTo(frame) else frame
            overlayController.dispatchWebEvent("vision:detection", data?.toString() ?: "null")
        }
    }

    inner class AndroidJsBridge {
        @JavascriptInterface
        fun setFocusable(focusable: Boolean) {
            mainHandler.post { overlayController.setPanelFocusable(focusable) }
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
                    overlayController.resolveRpc(reqId, true, outJson)
                } catch (e: Exception) {
                    BugReportManager.appendLog("warn", "RPC $method error: ${e.message}")
                    overlayController.resolveRpc(reqId, false, JSONObject.quote(e.message ?: "Android 操作失敗"))
                }
            }
        }
    }

    private suspend fun handleRpc(method: String, args: JSONObject): Any? {
        return when (method) {
            "s19:getData" -> dataPackManager.getS19BundleJson()
            "stats:get", "stats:refresh" -> dataPackManager.getLiveStatsJson().also { cachedLiveStats = it }
            "datapack:getStatus" -> dataPackManager.getStatusJson()
            "datapack:checkUpdate" -> checkDataPackUpdate(args.optBoolean("force", false))
            "appUpdate:getBuildInfo" -> dataPackManager.getBuildInfoJson()
            "appUpdate:check" -> dataPackManager.checkApkUpdate()
            "appUpdate:downloadAndApply", "appUpdate:openReleasePage" -> openReleasePage(method == "appUpdate:openReleasePage")
            "config:get" -> configStore.load()
            "config:save" -> saveAndApplyConfig(args.optJSONObject("partial") ?: JSONObject())
            "vision:getLast" -> rosterHistory.attachTo(lastDetectionJson)
            "vision:scanOnce" -> runScanOnceInternal(cleanCapture = true)
            "vision:setAutoScan" -> saveAndApplyConfig(JSONObject().put("autoScanEnabled", args.optBoolean("enabled", true)))
            "hud:setVisible" -> saveAndApplyConfig(JSONObject().put("showOnScreenHud", args.optBoolean("visible", true)))
            "hud:setPinnedComp" -> setPinnedComp(args)
            "hud:setTransitionUnits" -> setTransitionUnits(args)
            "hud:updateCalibration" -> updateCalibration(args.optJSONObject("cal") ?: JSONObject())
            "bugReport:create" -> createBugReport(args.optJSONObject("uiState") ?: JSONObject())
            "bugReport:tag" -> BugReportManager.tagExisting(
                context = this,
                reportDirPath = args.optString("reportDir", ""),
                category = args.optString("category", ""),
                note = if (args.isNull("note")) null else args.optString("note")
            )
            "bugReport:openFolder" -> {
                val dir = if (args.isNull("specificDir")) null else args.optString("specificDir")
                withContext(Dispatchers.Main) { BugReportManager.shareReport(this@CoachOverlayService, dir) }
            }
            "ai:test" -> aiClient.testConnection(configStore.loadForAi())
            "ai:ask" -> aiClient.askCoach(configStore.loadForAi(), args.optJSONObject("payload") ?: JSONObject())
            "screen:capture" -> captureScreenDataUrl()
            "clipboard:writeText" -> copyToClipboard(args.optString("text", ""))
            "window:setOpacity" -> updateWindowOpacity(args.optDouble("opacity", 0.68))
            "window:setClickThrough" -> args.optBoolean("enabled", false).also { enabled ->
                withContext(Dispatchers.Main) { overlayController.setPanelClickThrough(enabled) }
            }
            "window:setCompactMode", "window:hide" -> {
                withContext(Dispatchers.Main) { overlayController.setPanelExpanded(false) }
                true
            }
            "app:quit" -> {
                withContext(Dispatchers.Main) { stopSelf() }
                null
            }
            else -> null
        }
    }

    private fun checkDataPackUpdate(force: Boolean): JSONObject {
        val cfg = configStore.load()
        val res = dataPackManager.checkAndHotUpdate(
            cfg.optString("dataPackBaseUrl", ConfigStore.DEFAULT_DATA_PACK_BASE_URL),
            force
        )
        if (res.optString("status") == "updated") {
            visionMatcher.invalidate()
            refreshPinnedData(dataPackManager.getLiveStatsJson())
        }
        return res
    }

    private suspend fun openReleasePage(openOnly: Boolean): Any {
        withContext(Dispatchers.Main) {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(RELEASE_PAGE_URL)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
        return if (openOnly) true else JSONObject().apply {
            put("status", "downloaded")
            put("message", "已開啟 GitHub Releases 下載頁，請直接下載並安裝最新版 Android APK。")
        }
    }

    private fun saveAndApplyConfig(partial: JSONObject): JSONObject {
        val updated = configStore.savePartial(partial)
        applyRuntimeConfig(updated)
        return updated
    }

    @Synchronized
    private fun setPinnedComp(args: JSONObject): JSONObject {
        pinnedShopHints = null
        val compId = if (args.isNull("compId")) JSONObject.NULL else args.optString("compId")
        val updated = configStore.savePartial(JSONObject().put("pinnedCompId", compId))
        refreshShopLabels()
        return updated
    }

    @Synchronized
    private fun setTransitionUnits(args: JSONObject): Boolean {
        val activePin = configStore.load().opt("pinnedCompId") as? String
        val compId = if (args.has("pinnedCompId")) args.opt("pinnedCompId") as? String else activePin
        if (compId != activePin) return false
        pinnedShopHints = PinnedShopHints(compId, args.optBoolean("allowHighlights"), args.optJSONArray("unitIds").unitIds())
        refreshShopLabels()
        return true
    }

    private suspend fun updateCalibration(cal: JSONObject): JSONObject {
        val updated = configStore.updateCalibration(cal)
        applyRuntimeConfig(updated)
        if (captureController.isActive) runScanOnceInternal()
        return updated
    }

    private suspend fun createBugReport(uiState: JSONObject): JSONObject {
        val bmp = captureController.captureFreshBitmap()
        return try {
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

    private suspend fun captureScreenDataUrl(): JSONObject {
        check(captureController.isActive) { "目前為免抓圖模式，請重新從主畫面點「啟動懸浮教練（含畫面自動辨識）」以擷取畫面。" }
        val snap = checkNotNull(captureController.captureFreshSnapshot()) { "暫時無法擷取畫面，請再試一次。" }
        return JSONObject().apply {
            put("imageDataUrl", snap.toJpegDataUrl(quality = 82))
            put("sourceName", "Android 遊戲畫面 (${snap.width}x${snap.height})")
        }
    }

    private suspend fun copyToClipboard(text: String): Boolean {
        withContext(Dispatchers.Main) {
            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("TFT S19 Team Code", text))
            Toast.makeText(this@CoachOverlayService, "已複製到剪貼簿，可直接貼進 TFT 隊伍規劃器", Toast.LENGTH_SHORT).show()
        }
        return true
    }

    private suspend fun updateWindowOpacity(opacity: Double): Double {
        val op = opacity.coerceIn(0.25, 1.0)
        configStore.savePartial(JSONObject().put("opacity", op))
        withContext(Dispatchers.Main) { overlayController.updatePanelOpacity(op.toFloat()) }
        return op
    }

    private fun applyRuntimeConfig(cfg: JSONObject) {
        mainHandler.post {
            overlayController.updateHud(lastDetectionJson, cfg)
            overlayController.updatePanelOpacity(cfg.optDouble("opacity", 0.68).toFloat())
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        captureController.onConfigurationChanged()
        overlayController.onConfigurationChanged()
    }

    @Synchronized
    private fun stopCaptureResources() {
        scanRunnable?.let { mainHandler.removeCallbacks(it) }
        scanRunnable = null
        captureController.stop()
        lastDetectionJson = null
        overlayController.clearHud()
        pushDetectionToWeb(null)
    }

    override fun onDestroy() {
        isRunning = false
        stopCaptureResources()
        scope.cancel()
        runCatching { traitTextOcr.close() }
        overlayController.destroy()
        captureController.shutdown()
        super.onDestroy()
    }
}
