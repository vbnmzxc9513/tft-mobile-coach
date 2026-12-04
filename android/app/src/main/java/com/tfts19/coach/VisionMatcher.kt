package com.tfts19.coach

import android.graphics.Bitmap
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

data class NormBox(val x: Float, val y: Float, val w: Float, val h: Float)

private data class PreparedTemplate(
    val id: String,
    val zeroMean: FloatArray,
    val norm: Float
)

/**
 * Pure Kotlin zero-LLM NCC visual fingerprint matcher for TFT Mobile.
 * Uses the exact same visual-fingerprints.json schema as the PC Electron overlay,
 * while projecting ROIs onto the centered 16:9 safe playfield inside ultra-wide
 * Android landscape screens (19.5:9 / 20:9 / 21:9 / 16:9 / tablets).
 */
class VisionMatcher(private val dataPackManager: DataPackManager) {
    private var champTemplates: List<PreparedTemplate> = emptyList()
    private var augTemplates: List<PreparedTemplate> = emptyList()
    private var itemTemplates: List<PreparedTemplate> = emptyList()
    private var champDims = intArrayOf(12, 7)
    private var augDims = intArrayOf(10, 10)
    private var itemDims = intArrayOf(10, 10)
    private var loaded = false

    private var shopMinStd = 14f
    private var shopConfidence = 0.68f
    private var augmentMinStd = 16f
    private var augmentConfidence = 0.75f
    private var augmentMinHits = 2
    private var itemMinStd = 18f
    private var itemConfidence = 0.78f
    private var targetAspect = 16f / 9f

    // Default fallback ROIs (overridden at runtime by hot-updatable S19/vision-config.json)
    private var baseShopSlots = listOf(
        NormBox(0.150f, 0.775f, 0.132f, 0.138f),
        NormBox(0.292f, 0.775f, 0.132f, 0.138f),
        NormBox(0.434f, 0.775f, 0.132f, 0.138f),
        NormBox(0.576f, 0.775f, 0.132f, 0.138f),
        NormBox(0.718f, 0.775f, 0.132f, 0.138f)
    )

    private var baseAugmentSlots = listOf(
        NormBox(0.225f, 0.275f, 0.068f, 0.120f),
        NormBox(0.466f, 0.275f, 0.068f, 0.120f),
        NormBox(0.707f, 0.275f, 0.068f, 0.120f)
    )

    private var baseItemSlots = (0 until 8).map { idx ->
        NormBox(0.015f, 0.220f + idx * 0.064f, 0.032f, 0.056f)
    }

    @Synchronized
    fun invalidate() {
        loaded = false
    }

    private fun parseBoxList(arr: JSONArray?): List<NormBox>? {
        if (arr == null || arr.length() == 0) return null
        val out = ArrayList<NormBox>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            out.add(
                NormBox(
                    x = o.optDouble("x", 0.0).toFloat(),
                    y = o.optDouble("y", 0.0).toFloat(),
                    w = o.optDouble("w", 0.0).toFloat(),
                    h = o.optDouble("h", 0.0).toFloat()
                )
            )
        }
        return if (out.isNotEmpty()) out else null
    }

    private fun applyVisionConfig() {
        val cfg = dataPackManager.getVisionConfigJson() ?: return
        val baseThr = cfg.optJSONObject("thresholds")
        val mob = cfg.optJSONObject("android_landscape")
        val mobThr = mob?.optJSONObject("thresholds")
        fun thr(key: String, def: Double): Float {
            val v = if (mobThr != null && mobThr.has(key)) mobThr.optDouble(key, def)
            else baseThr?.optDouble(key, def) ?: def
            return v.toFloat()
        }
        shopMinStd = thr("shopMinStd", 14.0)
        shopConfidence = thr("shopConfidence", 0.68)
        augmentMinStd = thr("augmentMinStd", 16.0)
        augmentConfidence = thr("augmentConfidence", 0.75)
        augmentMinHits = (mobThr?.optInt("augmentMinHits", -1)
            ?.takeIf { it > 0 }
            ?: baseThr?.optInt("augmentMinHits", 2)
            ?: 2)
        itemMinStd = thr("itemMinStd", 18.0)
        itemConfidence = thr("itemConfidence", 0.78)
        mob?.optDouble("targetAspect", 16.0 / 9.0)?.takeIf { it > 1.0 }?.let { targetAspect = it.toFloat() }
        parseBoxList(mob?.optJSONArray("shopSlots"))?.takeIf { it.size == 5 }?.let { baseShopSlots = it }
        parseBoxList(mob?.optJSONArray("augmentSlots"))?.takeIf { it.size == 3 }?.let { baseAugmentSlots = it }
        parseBoxList(mob?.optJSONArray("itemSlots"))?.let { baseItemSlots = it }
    }

    @Synchronized
    private fun ensureLoaded(): Boolean {
        if (loaded) return champTemplates.isNotEmpty()
        loaded = true
        applyVisionConfig()
        val fp = dataPackManager.getVisualFingerprintsJson() ?: return false
        val dims = fp.optJSONObject("dims")
        if (dims != null) {
            dims.optJSONArray("champions")?.let { champDims = intArrayOf(it.optInt(0, 12), it.optInt(1, 7)) }
            dims.optJSONArray("augments")?.let { augDims = intArrayOf(it.optInt(0, 10), it.optInt(1, 10)) }
            dims.optJSONArray("items")?.let { itemDims = intArrayOf(it.optInt(0, 10), it.optInt(1, 10)) }
        }
        champTemplates = prepareTemplates(fp.optJSONObject("champions"))
        augTemplates = prepareTemplates(fp.optJSONObject("augments"))
        itemTemplates = prepareTemplates(fp.optJSONObject("items"))
        return champTemplates.isNotEmpty()
    }

    private fun prepareTemplates(obj: JSONObject?): List<PreparedTemplate> {
        if (obj == null) return emptyList()
        val out = ArrayList<PreparedTemplate>(obj.length())
        val keys = obj.keys()
        while (keys.hasNext()) {
            val id = keys.next()
            val arr = obj.optJSONArray(id) ?: continue
            val n = arr.length()
            if (n == 0) continue
            var sum = 0f
            val raw = FloatArray(n)
            for (i in 0 until n) {
                val v = arr.optDouble(i, 0.0).toFloat()
                raw[i] = v
                sum += v
            }
            val mean = sum / n
            var sq = 0f
            val zm = FloatArray(n)
            for (i in 0 until n) {
                val d = raw[i] - mean
                zm[i] = d
                sq += d * d
            }
            val norm = sqrt(sq)
            if (norm > 1e-3f) {
                out.add(PreparedTemplate(id, zm, norm))
            }
        }
        return out
    }

    /**
     * Maps a 16:9 safe-playfield box onto actual screen normalized [0..1] coordinates.
     * On ultra-wide Android phones (e.g., 20:9), TFT Mobile centers its HUD within the safe area.
     */
    private fun projectToScreenNorm(box: NormBox, imgW: Int, imgH: Int): NormBox {
        if (imgW <= 0 || imgH <= 0) return box
        val aspect = imgW.toFloat() / imgH.toFloat()
        return if (aspect > targetAspect + 0.05f) {
            val playW = targetAspect / aspect
            val marginX = (1f - playW) / 2f
            NormBox(
                x = marginX + box.x * playW,
                y = box.y,
                w = box.w * playW,
                h = box.h
            )
        } else {
            box
        }
    }

    private fun samplePatchRgb(bitmap: Bitmap, screenBox: NormBox, outW: Int, outH: Int): Pair<FloatArray, Float> {
        val imgW = bitmap.width
        val imgH = bitmap.height
        val x0 = max(0, (screenBox.x * imgW).toInt())
        val y0 = max(0, (screenBox.y * imgH).toInt())
        val w = max(1, min(imgW - x0, (screenBox.w * imgW).toInt()))
        val h = max(1, min(imgH - y0, (screenBox.h * imgH).toInt()))

        val vec = FloatArray(outW * outH * 3)
        var lumaSum = 0f
        var lumaSqSum = 0f
        var count = 0
        var idx = 0

        for (gy in 0 until outH) {
            val sy0 = y0 + (gy * h) / outH
            val sy1 = max(sy0 + 1, y0 + ((gy + 1) * h) / outH)
            for (gx in 0 until outW) {
                val sx0 = x0 + (gx * w) / outW
                val sx1 = max(sx0 + 1, x0 + ((gx + 1) * w) / outW)
                var rAcc = 0f
                var gAcc = 0f
                var bAcc = 0f
                var n = 0
                val stepY = max(1, (sy1 - sy0) / 3)
                val stepX = max(1, (sx1 - sx0) / 3)
                var py = sy0
                while (py < sy1 && py < imgH) {
                    var px = sx0
                    while (px < sx1 && px < imgW) {
                        val c = bitmap.getPixel(px, py)
                        rAcc += (c shr 16) and 0xFF
                        gAcc += (c shr 8) and 0xFF
                        bAcc += c and 0xFF
                        n++
                        px += stepX
                    }
                    py += stepY
                }
                val div = max(1, n).toFloat()
                val r = rAcc / div
                val g = gAcc / div
                val b = bAcc / div
                vec[idx++] = r
                vec[idx++] = g
                vec[idx++] = b
                val luma = 0.299f * r + 0.587f * g + 0.114f * b
                lumaSum += luma
                lumaSqSum += luma * luma
                count++
            }
        }
        val meanL = lumaSum / max(1, count)
        val std = sqrt(max(0f, lumaSqSum / max(1, count) - meanL * meanL))
        return Pair(vec, std)
    }

    private fun bestMatch(vec: FloatArray, templates: List<PreparedTemplate>): Pair<String, Float>? {
        val n = vec.size
        var sum = 0f
        for (i in 0 until n) sum += vec[i]
        val mean = sum / n
        var sq = 0f
        val zm = FloatArray(n)
        for (i in 0 until n) {
            val d = vec[i] - mean
            zm[i] = d
            sq += d * d
        }
        val norm = sqrt(sq)
        if (norm < 1e-3f) return null

        var bestId = ""
        var bestScore = -1f
        for (tpl in templates) {
            if (tpl.zeroMean.size != n) continue
            var dot = 0f
            val tzm = tpl.zeroMean
            for (i in 0 until n) {
                dot += zm[i] * tzm[i]
            }
            val score = dot / (norm * tpl.norm)
            if (score > bestScore) {
                bestScore = score
                bestId = tpl.id
            }
        }
        return if (bestId.isNotEmpty()) Pair(bestId, bestScore) else null
    }

    fun analyzeBitmap(
        bitmap: Bitmap,
        statsJson: JSONObject,
        pinnedUnitIds: Set<String>,
        transitionUnitIds: Set<String>,
        shopYOffset: Float,
        augmentYOffset: Float
    ): JSONObject {
        val started = System.currentTimeMillis()
        val ready = ensureLoaded()
        val championsMap = statsJson.optJSONObject("champions") ?: JSONObject()
        val augmentsMap = statsJson.optJSONObject("augments") ?: JSONObject()
        val itemsMap = statsJson.optJSONObject("items") ?: JSONObject()

        val isLandscape = bitmap.width >= bitmap.height
        val shopArray = JSONArray()
        for ((slotIdx, rawBox) in baseShopSlots.withIndex()) {
            val shifted = rawBox.copy(y = min(0.92f, max(0.05f, rawBox.y + shopYOffset)))
            val box = projectToScreenNorm(shifted, bitmap.width, bitmap.height)
            val slotObj = JSONObject().apply {
                put("slot", slotIdx)
                put("box", JSONObject().apply {
                    put("x", box.x.toDouble())
                    put("y", box.y.toDouble())
                    put("w", box.w.toDouble())
                    put("h", box.h.toDouble())
                })
            }
            if (!ready || !isLandscape) {
                slotObj.put("empty", true)
                slotObj.put("championId", JSONObject.NULL)
                slotObj.put("name", JSONObject.NULL)
                slotObj.put("cost", JSONObject.NULL)
                slotObj.put("confidence", 0.0)
                slotObj.put("tier", JSONObject.NULL)
                slotObj.put("avgPlace", JSONObject.NULL)
                slotObj.put("winRate", JSONObject.NULL)
                slotObj.put("top4Rate", JSONObject.NULL)
                slotObj.put("inPinnedComp", false)
                slotObj.put("inTransitionPick", false)
                slotObj.put("unlockable", false)
            } else {
                val (vec, std) = samplePatchRgb(bitmap, box, champDims[0], champDims[1])
                if (std < shopMinStd) {
                    slotObj.put("empty", true)
                    slotObj.put("championId", JSONObject.NULL)
                    slotObj.put("name", JSONObject.NULL)
                    slotObj.put("cost", JSONObject.NULL)
                    slotObj.put("confidence", 0.0)
                    slotObj.put("tier", JSONObject.NULL)
                    slotObj.put("avgPlace", JSONObject.NULL)
                    slotObj.put("winRate", JSONObject.NULL)
                    slotObj.put("top4Rate", JSONObject.NULL)
                    slotObj.put("inPinnedComp", false)
                    slotObj.put("inTransitionPick", false)
                    slotObj.put("unlockable", false)
                } else {
                    val m = bestMatch(vec, champTemplates)
                    val score = m?.second ?: 0f
                    val stat = if (m != null && score >= shopConfidence) championsMap.optJSONObject(m.first) else null
                    if (m != null && stat != null) {
                        val cid = m.first
                        slotObj.put("empty", false)
                        slotObj.put("championId", cid)
                        slotObj.put("name", stat.optString("name", cid))
                        slotObj.put("cost", stat.optInt("cost", 1))
                        slotObj.put("confidence", (score * 1000).toInt() / 1000.0)
                        slotObj.put("tier", stat.optString("tier", "B"))
                        slotObj.put("avgPlace", stat.optDouble("avgPlace", 4.5))
                        slotObj.put("winRate", stat.optDouble("winRate", 12.5))
                        slotObj.put("top4Rate", stat.optDouble("top4Rate", 50.0))
                        slotObj.put("inPinnedComp", pinnedUnitIds.contains(cid))
                        slotObj.put("inTransitionPick", !pinnedUnitIds.contains(cid) && transitionUnitIds.contains(cid))
                        slotObj.put("unlockable", stat.optBoolean("unlockable", false))
                    } else {
                        slotObj.put("empty", false)
                        slotObj.put("championId", JSONObject.NULL)
                        slotObj.put("name", JSONObject.NULL)
                        slotObj.put("cost", JSONObject.NULL)
                        slotObj.put("confidence", (score * 1000).toInt() / 1000.0)
                        slotObj.put("tier", JSONObject.NULL)
                        slotObj.put("avgPlace", JSONObject.NULL)
                        slotObj.put("winRate", JSONObject.NULL)
                        slotObj.put("top4Rate", JSONObject.NULL)
                        slotObj.put("inPinnedComp", false)
                        slotObj.put("inTransitionPick", false)
                        slotObj.put("unlockable", false)
                    }
                }
            }
            shopArray.put(slotObj)
        }

        // Augments
        val rawAugs = mutableListOf<JSONObject>()
        var augHits = 0
        for ((slotIdx, rawBox) in baseAugmentSlots.withIndex()) {
            val shifted = rawBox.copy(y = min(0.65f, max(0.05f, rawBox.y + augmentYOffset)))
            val box = projectToScreenNorm(shifted, bitmap.width, bitmap.height)
            val augObj = JSONObject().apply {
                put("slot", slotIdx)
                put("box", JSONObject().apply {
                    put("x", box.x.toDouble())
                    put("y", box.y.toDouble())
                    put("w", box.w.toDouble())
                    put("h", box.h.toDouble())
                })
            }
            if (ready && isLandscape) {
                val (vec, std) = samplePatchRgb(bitmap, box, augDims[0], augDims[1])
                val m = if (std >= augmentMinStd) bestMatch(vec, augTemplates) else null
                val score = m?.second ?: 0f
                val stat = if (m != null && score >= augmentConfidence) augmentsMap.optJSONObject(m.first) else null
                if (m != null && stat != null) {
                    augHits++
                    augObj.put("augmentId", m.first)
                    augObj.put("name", stat.optString("name", m.first))
                    augObj.put("rarityLabel", stat.optString("rarityLabel", ""))
                    augObj.put("editorialTier", if (stat.isNull("editorialTier")) JSONObject.NULL else stat.optString("editorialTier"))
                    augObj.put("desc", stat.optString("desc", ""))
                    augObj.put("confidence", (score * 1000).toInt() / 1000.0)
                } else {
                    augObj.put("augmentId", JSONObject.NULL)
                    augObj.put("name", JSONObject.NULL)
                    augObj.put("rarityLabel", JSONObject.NULL)
                    augObj.put("editorialTier", JSONObject.NULL)
                    augObj.put("desc", JSONObject.NULL)
                    augObj.put("confidence", (score * 1000).toInt() / 1000.0)
                }
            } else {
                augObj.put("augmentId", JSONObject.NULL)
                augObj.put("name", JSONObject.NULL)
                augObj.put("rarityLabel", JSONObject.NULL)
                augObj.put("editorialTier", JSONObject.NULL)
                augObj.put("desc", JSONObject.NULL)
                augObj.put("confidence", 0.0)
            }
            rawAugs.add(augObj)
        }
        val augmentModalActive = augHits >= augmentMinHits
        val augmentsArray = JSONArray()
        if (augmentModalActive) {
            rawAugs.forEach { augmentsArray.put(it) }
        }

        // Items
        val itemsArray = JSONArray()
        if (ready && isLandscape) {
            val seen = HashSet<String>()
            for ((slotIdx, rawBox) in baseItemSlots.withIndex()) {
                val box = projectToScreenNorm(rawBox, bitmap.width, bitmap.height)
                val (vec, std) = samplePatchRgb(bitmap, box, itemDims[0], itemDims[1])
                if (std < itemMinStd) continue
                val m = bestMatch(vec, itemTemplates) ?: continue
                if (m.second < itemConfidence || seen.contains(m.first)) continue
                val stat = itemsMap.optJSONObject(m.first) ?: continue
                seen.add(m.first)
                itemsArray.put(JSONObject().apply {
                    put("slot", slotIdx)
                    put("itemId", m.first)
                    put("name", stat.optString("name", m.first))
                    put("confidence", (m.second * 1000).toInt() / 1000.0)
                    put("tier", stat.optString("tier", "B"))
                    put("avgPlace", stat.optDouble("avgPlace", 4.5))
                    put("winRate", stat.optDouble("winRate", 12.5))
                    put("top4Rate", stat.optDouble("top4Rate", 50.0))
                })
            }
        }

        return JSONObject().apply {
            put("timestamp", System.currentTimeMillis())
            put("sourceName", "Android 螢幕 (${bitmap.width}x${bitmap.height}${if (isLandscape) " 橫向" else " 直向"})")
            put("tftWindowFound", isLandscape)
            put("scanDurationMs", max(1L, System.currentTimeMillis() - started))
            put("shop", shopArray)
            put("augmentModalActive", augmentModalActive)
            put("augments", augmentsArray)
            put("items", itemsArray)
        }
    }
}
