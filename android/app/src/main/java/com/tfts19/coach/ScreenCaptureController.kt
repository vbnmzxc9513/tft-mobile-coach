package com.tfts19.coach

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Handler
import android.os.HandlerThread
import android.os.Process
import android.util.Base64
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.ByteArrayOutputStream

internal class CapturedFrame(
    val pixels: IntArray,
    val width: Int,
    val height: Int
) {
    fun toBitmap(): Bitmap = Bitmap.createBitmap(pixels, width, height, Bitmap.Config.ARGB_8888)

    fun toJpegDataUrl(quality: Int): String {
        val bitmap = toBitmap()
        return try {
            val buffer = ByteArrayOutputStream()
            bitmap.compress(Bitmap.CompressFormat.JPEG, quality, buffer)
            "data:image/jpeg;base64,${Base64.encodeToString(buffer.toByteArray(), Base64.NO_WRAP)}"
        } finally {
            if (!bitmap.isRecycled) bitmap.recycle()
        }
    }
}

/**
 * Owns MediaProjection, standby VirtualDisplay, ImageReader, background capture HandlerThread,
 * and reusable IntArray pixel buffers for low-overhead on-demand single-frame snapshots.
 */
internal class ScreenCaptureController(
    private val context: Context,
    private val mainHandler: Handler,
    private val onProjectionStopped: () -> Unit
) {
    companion object {
        const val CAPTURE_MAX_LONG_SIDE = 960f

        internal fun computeCaptureDims(
            screenWidth: Int,
            screenHeight: Int,
            maxLongSide: Float = CAPTURE_MAX_LONG_SIDE
        ): Pair<Int, Int> {
            val longSide = maxOf(1, maxOf(screenWidth, screenHeight))
            val scale = minOf(1.0f, maxLongSide / longSide.toFloat())
            val w = maxOf(320, ((screenWidth * scale).toInt() and -2))
            val h = maxOf(180, ((screenHeight * scale).toInt() and -2))
            return Pair(w, h)
        }
    }

    private var captureThread: HandlerThread? = null
    private var captureHandler: Handler? = null

    @Volatile
    var mediaProjection: MediaProjection? = null
        private set

    val isActive: Boolean
        get() = mediaProjection != null

    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var captureWidth = 640
    private var captureHeight = 360

    private val captureLock = Any()
    private var capturePixels: IntArray? = null
    private var capturePixelsW = 0
    private var capturePixelsH = 0
    private var rowTempBytes = ByteArray(0)

    private val captureMutex = Mutex()
    // Capture requests, the reader and the virtual display are owned by the capture handler.
    private var pendingCaptureDeferred: CompletableDeferred<Boolean>? = null
    private var captureTimeoutRunnable: Runnable? = null

    init {
        val ct = HandlerThread("tft-capture", Process.THREAD_PRIORITY_BACKGROUND)
        ct.start()
        captureThread = ct
        captureHandler = Handler(ct.looper)
    }

    fun start(resultCode: Int, data: Intent): Boolean {
        return try {
            val mgr = context.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            val proj = checkNotNull(mgr.getMediaProjection(resultCode, data)) { "未取得螢幕擷取授權" }
            mediaProjection = proj

            val dm = context.resources.displayMetrics
            val (cw, ch) = computeCaptureDims(dm.widthPixels, dm.heightPixels)
            captureWidth = cw
            captureHeight = ch

            val cbHandler = captureHandler ?: mainHandler
            proj.registerCallback(object : MediaProjection.Callback() {
                override fun onStop() {
                    mainHandler.post {
                        if (mediaProjection !== proj) return@post
                        BugReportManager.appendLog("warn", "MediaProjection stopped by system")
                        onProjectionStopped()
                    }
                }
            }, cbHandler)

            configureCaptureDisplay(proj, cw, ch, dm.densityDpi)
            BugReportManager.appendLog(
                "info",
                "MediaProjection 低耗能按需擷取已啟動 (${captureWidth}x${captureHeight}, 原螢幕 ${dm.widthPixels}x${dm.heightPixels})"
            )
            true
        } catch (e: Exception) {
            BugReportManager.appendLog("error", "MediaProjection 啟動失敗: ${e.message}")
            onProjectionStopped()
            false
        }
    }

    fun onConfigurationChanged() {
        val dm = context.resources.displayMetrics
        val (nextW, nextH) = computeCaptureDims(dm.widthPixels, dm.heightPixels)
        val dpi = dm.densityDpi
        val proj = mediaProjection
        if (proj != null && (nextW != captureWidth || nextH != captureHeight)) {
            captureWidth = nextW
            captureHeight = nextH
            configureCaptureDisplay(proj, nextW, nextH, dpi)
            BugReportManager.appendLog("info", "螢幕旋轉切換，已重建擷取尺寸：${captureWidth}x${captureHeight}")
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
                        onProjectionStopped()
                    }
                }
            }
        }
    }

    private fun setupVirtualDisplayLocked(proj: MediaProjection, w: Int, h: Int, dpi: Int) {
        runCatching { virtualDisplay?.setSurface(null) }
        completeCapture(false)
        imageReader?.close()
        synchronized(captureLock) { capturePixels = null }

        val handler = captureHandler ?: mainHandler
        val reader = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 3)
        reader.setOnImageAvailableListener({ r -> onCaptureImageAvailable(proj, r) }, handler)
        imageReader = reader

        // Start detached (surface = null) so SurfaceFlinger does ZERO continuous 60/120Hz GPU mirroring
        val display = virtualDisplay
        if (display != null) {
            display.resize(w, h, dpi)
            return
        }
        virtualDisplay = checkNotNull(proj.createVirtualDisplay(
            "TFT_S19_Coach_Capture",
            w, h, dpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            null,
            null,
            handler
        )) { "無法建立虛擬顯示器" }
    }

    private fun onCaptureImageAvailable(projection: MediaProjection, reader: ImageReader) {
        val image = try {
            reader.acquireLatestImage()
        } catch (_: Exception) {
            null
        } ?: return

        try {
            if (mediaProjection !== projection || reader !== imageReader || pendingCaptureDeferred == null) {
                // Stray trailing frame after detach: drop immediately so BufferQueue never stalls
                return
            }
            // Detach Surface immediately after capturing 1 frame -> SurfaceFlinger returns to 0% overhead
            runCatching { virtualDisplay?.setSurface(null) }
            val plane = image.planes[0]
            val buffer = plane.buffer
            val pixelStride = plane.pixelStride
            val rowStride = plane.rowStride
            val imgW = image.width
            val imgH = image.height

            synchronized(captureLock) {
                if (mediaProjection !== projection) {
                    completeCapture(false)
                    return
                }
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
            completeCapture(true)
        } catch (_: Exception) {
            runCatching { virtualDisplay?.setSurface(null) }
            completeCapture(false)
        } finally {
            image.close()
        }
    }

    private fun completeCapture(success: Boolean) {
        captureTimeoutRunnable?.let { captureHandler?.removeCallbacks(it) }
        captureTimeoutRunnable = null
        val waiting = pendingCaptureDeferred
        pendingCaptureDeferred = null
        waiting?.complete(success)
    }

    private suspend fun captureSingleFrameLocked(projection: MediaProjection, timeoutMs: Long): Boolean {
        val handler = captureHandler ?: return false
        val deferred = CompletableDeferred<Boolean>()

        val queued = handler.post {
            val vd = virtualDisplay
            val reader = imageReader
            if (mediaProjection !== projection || vd == null || reader == null) {
                deferred.complete(false)
                return@post
            }
            completeCapture(false)
            pendingCaptureDeferred = deferred

            val timeoutR = Runnable {
                if (pendingCaptureDeferred === deferred) {
                    runCatching { vd.setSurface(null) }
                    completeCapture(false)
                }
            }
            captureTimeoutRunnable = timeoutR
            handler.postDelayed(timeoutR, timeoutMs)

            try {
                vd.setSurface(reader.surface)
            } catch (_: Exception) {
                completeCapture(false)
            }
        }
        return queued && deferred.await()
    }

    private fun snapshotCapturedPixels(projection: MediaProjection): CapturedFrame? {
        synchronized(captureLock) {
            if (mediaProjection !== projection) return null
            val src = capturePixels ?: return null
            if (capturePixelsW <= 0 || capturePixelsH <= 0) return null
            return CapturedFrame(src.copyOf(), capturePixelsW, capturePixelsH)
        }
    }

    suspend fun captureSnapshot(projection: MediaProjection, timeoutMs: Long = 350L): CapturedFrame? =
        captureMutex.withLock {
            if (!captureSingleFrameLocked(projection, timeoutMs)) return@withLock null
            snapshotCapturedPixels(projection)
        }

    suspend fun captureFreshSnapshot(): CapturedFrame? {
        val projection = mediaProjection ?: return null
        return captureSnapshot(projection)
    }

    suspend fun captureFreshBitmap(): Bitmap? = captureFreshSnapshot()?.toBitmap()

    fun stop() {
        val projection = mediaProjection
        mediaProjection = null
        synchronized(captureLock) {
            capturePixels = null
            capturePixelsW = 0
            capturePixelsH = 0
        }
        val cleanup = Runnable {
            runCatching { virtualDisplay?.setSurface(null) }
            completeCapture(false)
            runCatching { virtualDisplay?.release() }
            virtualDisplay = null
            runCatching { imageReader?.close() }
            imageReader = null
            runCatching { projection?.stop() }
        }
        val ch = captureHandler
        if (ch != null && captureThread?.isAlive == true) {
            ch.post(cleanup)
        } else {
            cleanup.run()
        }
    }

    fun shutdown() {
        captureThread?.quitSafely()
        captureThread = null
        captureHandler = null
    }
}
