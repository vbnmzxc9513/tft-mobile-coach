package com.tfts19.coach

import android.graphics.Bitmap
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

internal class TraitTextOcr : TraitTextRecognizer, AutoCloseable {
    private val client = lazy { TextRecognition.getClient(ChineseTextRecognizerOptions.Builder().build()) }
    private val busy = AtomicBoolean(false)

    override fun recognizeLines(pixels: IntArray, imgW: Int, imgH: Int, box: NormBox): List<OcrTextLine> {
        val rect = box.pixelRect(imgW, imgH)
        val width = rect.x1 - rect.x0
        val height = rect.y1 - rect.y0
        if (width < 16 || height < 30 || !busy.compareAndSet(false, true)) return emptyList()
        // Preserve the ROI, but enlarge small in-game glyphs for the offline text model.
        val scale = if (width < 110) 2 else 1
        val bitmap = try {
            val crop = IntArray(width * height)
            for (y in 0 until height) {
                pixels.copyInto(crop, y * width, (rect.y0 + y) * imgW + rect.x0, (rect.y0 + y) * imgW + rect.x1)
            }
            val original = Bitmap.createBitmap(crop, width, height, Bitmap.Config.ARGB_8888)
            if (scale == 1) original else try {
                Bitmap.createScaledBitmap(original, width * scale, height * scale, true)
            } finally {
                original.recycle()
            }
        } catch (_: Exception) {
            busy.set(false)
            return emptyList()
        }
        val task = try {
            client.value.process(InputImage.fromBitmap(bitmap, 0)).addOnCompleteListener({ it.run() }) {
                bitmap.recycle()
                busy.set(false)
            }
        } catch (_: Exception) {
            bitmap.recycle()
            busy.set(false)
            return emptyList()
        }
        return try {
            // Called by the scan worker. ImageReader's capture handler processes frames separately.
            Tasks.await(task, 180, TimeUnit.MILLISECONDS).textBlocks.flatMap { block ->
                block.lines.mapNotNull { line ->
                    line.boundingBox?.let { OcrTextLine(line.text, it.top / scale, it.bottom / scale, it.left / scale) }
                }
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    override fun close() {
        if (client.isInitialized()) client.value.close()
    }
}
