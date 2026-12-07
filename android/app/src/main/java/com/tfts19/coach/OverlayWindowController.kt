package com.tfts19.coach

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.webkit.WebViewAssetLoader
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import org.json.JSONObject
import kotlin.math.abs

/**
 * Owns WindowManager overlay views and LayoutParams:
 * - Full-screen click-through HudOverlayView (with HWC auto-hide & API 31+ obscuring opacity cap)
 * - Draggable floating bubble / high-visibility click-through unlock pill strictly above the panel
 * - Lazily initialized non-focusable WebView panel with rotation clamping and clean-capture hiding
 */
internal class OverlayWindowController(
    private val context: Context,
    private val windowManager: WindowManager,
    private val mainHandler: Handler,
    private val overlayAppearance: OverlayAppearance,
    private val configStore: ConfigStore,
    private val jsBridgeFactory: () -> Any,
    private val onTriggerBugSnapshot: () -> Unit,
    private val onRefreshNotification: () -> Unit,
    private val onPanelExpanded: () -> Unit
) {
    companion object {
        internal fun computePanelFlags(clickThrough: Boolean, focusable: Boolean): Int = when {
            clickThrough ->
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
            focusable ->
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
            else ->
                // Default: FLAG_NOT_FOCUSABLE keeps TFT Mobile focused & responsive while buttons in WebView remain fully clickable
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
        }

        internal fun computePanelSize(screenWidth: Int, screenHeight: Int, density: Float): Pair<Int, Int> {
            val isLandscape = screenWidth > screenHeight
            val panelW = if (isLandscape) {
                minOf((390 * density).toInt(), (screenWidth * 0.46f).toInt())
            } else {
                minOf((380 * density).toInt(), (screenWidth * 0.94f).toInt())
            }
            val panelH = if (isLandscape) {
                (screenHeight * 0.92f).toInt()
            } else {
                (screenHeight * 0.78f).toInt()
            }
            return Pair(panelW, panelH)
        }

        internal fun clampBubblePosition(
            x: Int,
            y: Int,
            screenWidth: Int,
            screenHeight: Int,
            density: Float,
            forceSafeTopLeft: Boolean
        ): Pair<Int, Int> {
            val maxX = maxOf(0, screenWidth - (130 * density).toInt())
            val maxY = maxOf(0, screenHeight - (64 * density).toInt())
            val minY = minOf((16 * density).toInt(), maxY)
            return if (forceSafeTopLeft) {
                Pair((14 * density).toInt().coerceIn(0, maxX), (44 * density).toInt().coerceIn(minY, maxY))
            } else {
                Pair(x.coerceIn(0, maxX), y.coerceIn(minY, maxY))
            }
        }
    }

    private var hudView: HudOverlayView? = null
    private var bubbleView: View? = null
    private var bubbleLabelView: TextView? = null
    private var bubbleBg: GradientDrawable? = null
    private var bubbleParams: WindowManager.LayoutParams? = null
    private var panelContainer: View? = null
    private var panelParams: WindowManager.LayoutParams? = null
    private var webView: WebView? = null

    var isPanelExpanded: Boolean = false
        private set
    var isClickThrough: Boolean = false
        private set
    private var isPanelFocusable = false
    @Volatile
    private var cleanCaptureActive = false

    fun ensureBaseOverlays() {
        ensureHudOverlay()
        ensureFloatingBubble()
        // Lazy-init WebView on first expand so TFT Mobile starts with 0 MB Chromium overhead
    }

    fun toggleFromNotification() {
        if (isClickThrough) {
            setPanelClickThrough(false)
        } else {
            setPanelExpanded(!isPanelExpanded)
        }
    }

    private fun ensureHudOverlay() {
        if (hudView != null) return
        val view = HudOverlayView(context).apply {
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
            alpha = overlayAppearance.hudAlpha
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
        val d = context.resources.displayMetrics.density
        val bg = GradientDrawable().apply {
            setColor(Color.argb(220, 11, 15, 27))
            setStroke((1.5f * d).toInt(), Color.rgb(245, 196, 81))
            cornerRadius = 999f
        }
        val pill = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding((10 * d).toInt(), (7 * d).toInt(), (10 * d).toInt(), (7 * d).toInt())
            background = bg
            elevation = 8 * d
        }

        val label = TextView(context).apply {
            text = "◆ TFT"
            setTextColor(Color.rgb(245, 196, 81))
            textSize = 12f
            setTypeface(typeface, android.graphics.Typeface.BOLD)
        }
        val bugBadge = TextView(context).apply {
            text = " 🐛"
            textSize = 12f
            setPadding((4 * d).toInt(), 0, 0, 0)
            setOnClickListener { onTriggerBugSnapshot() }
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
                    val dm = context.resources.displayMetrics
                    val maxX = maxOf(0, dm.widthPixels - (110 * d).toInt())
                    val maxY = maxOf(0, dm.heightPixels - (52 * d).toInt())
                    val minY = minOf((16 * d).toInt(), maxY)
                    val dx = (ev.rawX - downX).toInt()
                    val dy = (ev.rawY - downY).toInt()
                    if (abs(dx) > 10 || abs(dy) > 10) moved = true
                    params.x = (startX + dx).coerceIn(0, maxX)
                    params.y = (startY + dy).coerceIn(minY, maxY)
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

    fun bringBubbleToFrontAndClamp(forceSafeTopLeft: Boolean = false) {
        val pill = bubbleView ?: return
        val params = bubbleParams ?: return
        val dm = context.resources.displayMetrics
        val (clampedX, clampedY) = clampBubblePosition(
            x = params.x,
            y = params.y,
            screenWidth = dm.widthPixels,
            screenHeight = dm.heightPixels,
            density = dm.density,
            forceSafeTopLeft = forceSafeTopLeft
        )
        params.x = clampedX
        params.y = clampedY
        // Re-add bubbleView so Android WindowManager places it strictly ABOVE panelContainer (WebView)
        runCatching { windowManager.removeViewImmediate(pill) }
        runCatching { windowManager.addView(pill, params) }
    }

    private fun updateBubbleAppearance() {
        val d = context.resources.displayMetrics.density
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

    @SuppressLint("SetJavaScriptEnabled")
    private fun ensureCoachWebViewPanel() {
        if (panelContainer != null) return
        val dm = context.resources.displayMetrics
        val d = dm.density
        val (panelW, panelH) = computePanelSize(dm.widthPixels, dm.heightPixels, d)

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(context))
            .build()

        val wv = WebView(context).apply {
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
            addJavascriptInterface(jsBridgeFactory(), "tftAndroid")
            loadUrl("https://appassets.androidplatform.net/assets/web/index.html")
        }

        val cfg = configStore.load()
        val params = WindowManager.LayoutParams(
            panelW,
            panelH,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            computePanelFlags(isClickThrough, isPanelFocusable),
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.END
            x = (8 * d).toInt()
            y = (16 * d).toInt()
            alpha = overlayAppearance.panelAlpha(cfg.optDouble("opacity", 0.68).toFloat(), isClickThrough)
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

    fun setPanelFocusable(focusable: Boolean) {
        if (isClickThrough && focusable) return
        if (isPanelFocusable == focusable) return
        isPanelFocusable = focusable
        panelParams?.let { p ->
            p.flags = computePanelFlags(isClickThrough, isPanelFocusable)
            panelContainer?.let { v -> runCatching { windowManager.updateViewLayout(v, p) } }
        }
    }

    fun setPanelExpanded(expanded: Boolean) {
        isPanelExpanded = expanded
        if (!expanded) {
            isPanelFocusable = false
            if (isClickThrough) {
                isClickThrough = false
                pushEventToWeb("overlay:clickThroughChanged", "false")
                onRefreshNotification()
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
            val dm = context.resources.displayMetrics
            val (panelW, panelH) = computePanelSize(dm.widthPixels, dm.heightPixels, dm.density)
            panelParams?.let { p ->
                p.flags = computePanelFlags(isClickThrough, isPanelFocusable)
                p.alpha = overlayAppearance.panelAlpha(cfg.optDouble("opacity", 0.68).toFloat(), isClickThrough)
                p.width = panelW
                p.height = panelH
                panelContainer?.let { v -> runCatching { windowManager.updateViewLayout(v, p) } }
            }
            onPanelExpanded()
        } else {
            // Freeze Chromium timers & compositor while panel is hidden so TFT Mobile gets 100% GPU
            webView?.onPause()
        }
    }

    fun setPanelClickThrough(enabled: Boolean) {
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
        panelParams?.let { p ->
            p.flags = computePanelFlags(isClickThrough, isPanelFocusable)
            p.alpha = overlayAppearance.panelAlpha(cfg.optDouble("opacity", 0.68).toFloat(), enabled)
            panelContainer?.let { v -> runCatching { windowManager.updateViewLayout(v, p) } }
        }
        if (enabled) {
            // Guarantee unlock pill sits ABOVE the transparent panel at a prominent top-left spot
            bringBubbleToFrontAndClamp(forceSafeTopLeft = true)
            Toast.makeText(
                context,
                "已開啟手指穿透：點左上亮藍色「🔓 解除穿透」（或下拉通知列）恢復互動",
                Toast.LENGTH_LONG
            ).show()
        }
        onRefreshNotification()
        pushEventToWeb("overlay:clickThroughChanged", enabled.toString())
    }

    fun updatePanelOpacity(opacity: Float) {
        panelParams?.let { p ->
            p.alpha = overlayAppearance.panelAlpha(opacity, isClickThrough)
            panelContainer?.let { v -> runCatching { windowManager.updateViewLayout(v, p) } }
        }
    }

    fun updateHud(frame: JSONObject?, cfg: JSONObject) {
        val hud = hudView ?: return
        if (cleanCaptureActive && frame != null) return
        val showBoxes = cfg.optJSONObject("calibration")?.optBoolean("showBoxes", false) ?: false
        val visible = cfg.optBoolean("showOnScreenHud", true) && hud.hasDrawableContent(frame, showBoxes)
        hud.visibility = if (visible) View.VISIBLE else View.GONE
        hud.updateFrame(frame.takeIf { visible }, showBoxes)
    }

    fun clearHud() {
        val clear = Runnable {
            hudView?.let {
                it.visibility = View.GONE
                it.updateFrame(null, false)
            }
        }
        if (Looper.myLooper() == Looper.getMainLooper()) {
            clear.run()
        } else {
            mainHandler.post(clear)
        }
    }

    suspend fun <T> withOverlaysHiddenForCapture(
        onRestored: () -> Unit,
        block: suspend () -> T
    ): T {
        val hidden = withContext(Dispatchers.Main) {
            cleanCaptureActive = true
            listOfNotNull(panelContainer, hudView, bubbleView)
                .filter { it.visibility == View.VISIBLE }
                .onEach { it.visibility = View.INVISIBLE }
        }
        return try {
            block()
        } finally {
            withContext(NonCancellable + Dispatchers.Main) {
                for (view in hidden) {
                    if (view.visibility == View.INVISIBLE && view.isAttachedToWindow) {
                        view.visibility = View.VISIBLE
                    }
                }
                cleanCaptureActive = false
                onRestored()
            }
        }
    }

    fun onConfigurationChanged() {
        if (isPanelExpanded) {
            setPanelExpanded(true)
        } else {
            bringBubbleToFrontAndClamp(forceSafeTopLeft = false)
        }
    }

    fun pushEventToWeb(channel: String, payloadJson: String) {
        mainHandler.post { dispatchWebEvent(channel, payloadJson) }
    }

    fun dispatchWebEvent(channel: String, payloadJson: String) {
        val js = "window.__tftAndroidEvent && window.__tftAndroidEvent(${JSONObject.quote(channel)}, ${JSONObject.quote(payloadJson)});"
        webView?.evaluateJavascript(js, null)
    }

    fun resolveRpc(reqId: String, ok: Boolean, payloadJson: String) {
        mainHandler.post {
            val wv = webView ?: return@post
            val js = "window.__tftAndroidResolve && window.__tftAndroidResolve(${JSONObject.quote(reqId)}, $ok, ${JSONObject.quote(payloadJson)});"
            wv.evaluateJavascript(js, null)
        }
    }

    fun destroy() {
        mainHandler.post {
            hudView?.let { runCatching { windowManager.removeView(it) } }
            bubbleView?.let { runCatching { windowManager.removeView(it) } }
            panelContainer?.let { runCatching { windowManager.removeView(it) } }
            webView?.destroy()
            hudView = null
            bubbleView = null
            bubbleLabelView = null
            bubbleBg = null
            bubbleParams = null
            panelContainer = null
            panelParams = null
            webView = null
        }
    }
}
