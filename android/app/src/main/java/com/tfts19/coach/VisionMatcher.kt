package com.tfts19.coach

import android.graphics.Bitmap
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

data class NormBox(val x: Float, val y: Float, val w: Float, val h: Float)

data class TraitSlotCfg(val iconBox: NormBox, val countBox: NormBox)

private data class PreparedTemplate(
    val id: String,
    val zeroMean: FloatArray,
    val norm: Float
)

/**
 * Pure Kotlin zero-LLM visual recognition engine for TFT Mobile:
 * - Shop 5 cards (12x7 RGB NCC)
 * - Augment 3 choices (10x10 RGB NCC)
 * - Left item bench (10x10 RGB NCC)
 * - Left active traits bar (10x10 polarity-invariant grayscale shape NCC + count digit)
 * - HUD telemetry (Stage/Round "3-2", Level 2..10, Gold 0..199 via 8x12 digit templates)
 * All thresholds, digit templates, and ROI coordinates are loaded dynamically from hot-updatable S19/vision-config.json.
 */
class VisionMatcher(private val dataPackManager: DataPackManager) {
    private var champTemplates: List<PreparedTemplate> = emptyList()
    private var augTemplates: List<PreparedTemplate> = emptyList()
    private var itemTemplates: List<PreparedTemplate> = emptyList()
    private var traitTemplates: List<PreparedTemplate> = emptyList()
    private var digitTemplates: List<PreparedTemplate> = emptyList()
    private var traitNameMap: Map<String, String> = emptyMap()

    private var champDims = intArrayOf(12, 7)
    private var augDims = intArrayOf(10, 10)
    private var itemDims = intArrayOf(10, 10)
    private var traitDims = intArrayOf(10, 10)
    private var digitDims = intArrayOf(8, 12)
    private var loaded = false

    private var shopMinStd = 14f
    private var shopConfidence = 0.68f
    private var augmentMinStd = 16f
    private var augmentConfidence = 0.75f
    private var augmentMinHits = 2
    private var itemMinStd = 18f
    private var itemConfidence = 0.78f
    private var traitMinStd = 14f
    private var traitConfidence = 0.68f
    private var digitConfidence = 0.62f
    private var targetAspect = 16f / 9f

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

    private var roundBox = NormBox(0.375f, 0.012f, 0.068f, 0.044f)
    private var levelBox = NormBox(0.072f, 0.720f, 0.048f, 0.042f)
    private var goldBox = NormBox(0.455f, 0.715f, 0.088f, 0.046f)

    private var baseTraitSlots = (0 until 7).map { idx ->
        TraitSlotCfg(
            iconBox = NormBox(0.016f, 0.175f + idx * 0.074f, 0.028f, 0.050f),
            countBox = NormBox(0.046f, 0.181f + idx * 0.074f, 0.022f, 0.038f)
        )
    }

    @Synchronized
    fun invalidate() {
        loaded = false
    }

    private fun parseBox(o: JSONObject?): NormBox? {
        if (o == null) return null
        return NormBox(
            x = o.optDouble("x", 0.0).toFloat(),
            y = o.optDouble("y", 0.0).toFloat(),
            w = o.optDouble("w", 0.0).toFloat(),
            h = o.optDouble("h", 0.0).toFloat()
        )
    }

    private fun parseBoxList(arr: JSONArray?): List<NormBox>? {
        if (arr == null || arr.length() == 0) return null
        val out = ArrayList<NormBox>(arr.length())
        for (i in 0 until arr.length()) {
            parseBox(arr.optJSONObject(i))?.let { out.add(it) }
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
        traitMinStd = thr("traitMinStd", 14.0)
        traitConfidence = thr("traitConfidence", 0.68)
        digitConfidence = thr("digitConfidence", 0.62)
        mob?.optDouble("targetAspect", 16.0 / 9.0)?.takeIf { it > 1.0 }?.let { targetAspect = it.toFloat() }
        parseBoxList(mob?.optJSONArray("shopSlots"))?.takeIf { it.size == 5 }?.let { baseShopSlots = it }
        parseBoxList(mob?.optJSONArray("augmentSlots"))?.takeIf { it.size == 3 }?.let { baseAugmentSlots = it }
        parseBoxList(mob?.optJSONArray("itemSlots"))?.let { baseItemSlots = it }

        val tel = mob?.optJSONObject("telemetry")
        parseBox(tel?.optJSONObject("roundBox"))?.let { roundBox = it }
        parseBox(tel?.optJSONObject("levelBox"))?.let { levelBox = it }
        parseBox(tel?.optJSONObject("goldBox"))?.let { goldBox = it }

        val tArr = mob?.optJSONArray("traitSlots")
        if (tArr != null && tArr.length() > 0) {
            val parsed = ArrayList<TraitSlotCfg>(tArr.length())
            for (i in 0 until tArr.length()) {
                val item = tArr.optJSONObject(i) ?: continue
                val ib = parseBox(item.optJSONObject("iconBox")) ?: continue
                val cb = parseBox(item.optJSONObject("countBox")) ?: continue
                parsed.add(TraitSlotCfg(ib, cb))
            }
            if (parsed.isNotEmpty()) baseTraitSlots = parsed
        }

        val dt = cfg.optJSONObject("digitTemplates")
        if (dt != null) {
            dt.optJSONArray("dims")?.let { digitDims = intArrayOf(it.optInt(0, 8), it.optInt(1, 12)) }
            digitTemplates = prepareTemplates(dt.optJSONObject("glyphs"))
        }
    }

    @Synchronized
    private fun ensureLoaded(): Boolean {
        if (loaded) return champTemplates.isNotEmpty()
        loaded = true
        applyVisionConfig()
        try {
            val bundle = dataPackManager.getS19BundleJson()
            val traitsArr = bundle.optJSONObject("catalog")?.optJSONArray("traits")
            val map = HashMap<String, String>()
            if (traitsArr != null) {
                for (i in 0 until traitsArr.length()) {
                    val t = traitsArr.optJSONObject(i) ?: continue
                    val id = t.optString("id", "")
                    val name = t.optString("name", "")
                    if (id.isNotEmpty() && name.isNotEmpty()) map[id] = name
                }
            }
            traitNameMap = map
        } catch (_: Exception) {
            traitNameMap = emptyMap()
        }

        val fp = dataPackManager.getVisualFingerprintsJson() ?: return false
        val dims = fp.optJSONObject("dims")
        if (dims != null) {
            dims.optJSONArray("champions")?.let { champDims = intArrayOf(it.optInt(0, 12), it.optInt(1, 7)) }
            dims.optJSONArray("augments")?.let { augDims = intArrayOf(it.optInt(0, 10), it.optInt(1, 10)) }
            dims.optJSONArray("items")?.let { itemDims = intArrayOf(it.optInt(0, 10), it.optInt(1, 10)) }
            dims.optJSONArray("traits")?.let { traitDims = intArrayOf(it.optInt(0, 10), it.optInt(1, 10)) }
        }
        champTemplates = prepareTemplates(fp.optJSONObject("champions"))
        augTemplates = prepareTemplates(fp.optJSONObject("augments"))
        itemTemplates = prepareTemplates(fp.optJSONObject("items"))
        traitTemplates = prepareTemplates(fp.optJSONObject("traits"))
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

    private fun samplePatchRgb(
        pixels: IntArray,
        imgW: Int,
        imgH: Int,
        screenBox: NormBox,
        outW: Int,
        outH: Int
    ): Pair<FloatArray, Float> {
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
                    val rowOff = py * imgW
                    var px = sx0
                    while (px < sx1 && px < imgW) {
                        val c = pixels[rowOff + px]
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

    private fun samplePatchGray(
        pixels: IntArray,
        imgW: Int,
        imgH: Int,
        screenBox: NormBox,
        outW: Int,
        outH: Int
    ): Pair<FloatArray, Float> {
        val x0 = max(0, (screenBox.x * imgW).toInt())
        val y0 = max(0, (screenBox.y * imgH).toInt())
        val w = max(1, min(imgW - x0, (screenBox.w * imgW).toInt()))
        val h = max(1, min(imgH - y0, (screenBox.h * imgH).toInt()))

        val vec = FloatArray(outW * outH)
        var sum = 0f
        var sqSum = 0f
        var idx = 0
        for (gy in 0 until outH) {
            val sy = min(imgH - 1, y0 + (gy * h) / outH)
            val rowOff = sy * imgW
            for (gx in 0 until outW) {
                val sx = min(imgW - 1, x0 + (gx * w) / outW)
                val c = pixels[rowOff + sx]
                val luma = 0.299f * ((c shr 16) and 0xFF) + 0.587f * ((c shr 8) and 0xFF) + 0.114f * (c and 0xFF)
                vec[idx++] = luma
                sum += luma
                sqSum += luma * luma
            }
        }
        val n = max(1, vec.size)
        val mean = sum / n
        val std = sqrt(max(0f, sqSum / n - mean * mean))
        return Pair(vec, std)
    }

    private fun bestMatch(
        vec: FloatArray,
        templates: List<PreparedTemplate>,
        polarityInvariant: Boolean = false,
        allowedIds: Set<String>? = null
    ): Pair<String, Float>? {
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
            if (allowedIds != null && !allowedIds.contains(tpl.id)) continue
            var dot = 0f
            val tzm = tpl.zeroMean
            for (i in 0 until n) {
                dot += zm[i] * tzm[i]
            }
            val raw = dot / (norm * tpl.norm)
            val score = if (polarityInvariant) abs(raw) else raw
            if (score > bestScore) {
                bestScore = score
                bestId = tpl.id
            }
        }
        return if (bestId.isNotEmpty()) Pair(bestId, bestScore) else null
    }

    private fun recognizeDigitsInBox(
        pixels: IntArray,
        imgW: Int,
        imgH: Int,
        screenBox: NormBox,
        allowedChars: Set<String>
    ): Pair<String, Float>? {
        if (digitTemplates.isEmpty()) return null
        val x0 = max(0, min(imgW - 4, (screenBox.x * imgW).toInt()))
        val y0 = max(0, min(imgH - 4, (screenBox.y * imgH).toInt()))
        val w = max(4, min(imgW - x0, (screenBox.w * imgW).toInt()))
        val h = max(4, min(imgH - y0, (screenBox.h * imgH).toInt()))

        val luma = FloatArray(w * h)
        var minL = 255f
        var maxL = 0f
        for (y in 0 until h) {
            val rowOff = (y0 + y) * imgW + x0
            for (x in 0 until w) {
                val c = pixels[rowOff + x]
                val l = 0.299f * ((c shr 16) and 0xFF) + 0.587f * ((c shr 8) and 0xFF) + 0.114f * (c and 0xFF)
                luma[y * w + x] = l
                if (l < minL) minL = l
                if (l > maxL) maxL = l
            }
        }
        val range = maxL - minL
        if (range < 45f) return null
        val thr = minL + range * 0.56f

        val mask = BooleanArray(w * h)
        val colCounts = IntArray(w)
        for (y in 0 until h) {
            for (x in 0 until w) {
                if (luma[y * w + x] >= thr) {
                    mask[y * w + x] = true
                    colCounts[x]++
                }
            }
        }

        data class GlyphRun(val x0: Int, val x1: Int, val y0: Int, val y1: Int)
        val runs = ArrayList<GlyphRun>()
        var inRun = false
        var start = 0
        for (x in 0..w) {
            val active = x < w && colCounts[x] > 0
            if (active && !inRun) {
                inRun = true
                start = x
            } else if (!active && inRun) {
                inRun = false
                val x1 = x - 1
                val gw = x1 - start + 1
                if (gw in 1..max(4, (h * 1.15f).toInt())) {
                    var gy0 = h
                    var gy1 = -1
                    for (yy in 0 until h) {
                        for (xx in start..x1) {
                            if (mask[yy * w + xx]) {
                                if (yy < gy0) gy0 = yy
                                if (yy > gy1) gy1 = yy
                            }
                        }
                    }
                    if (gy1 >= gy0) runs.add(GlyphRun(start, x1, gy0, gy1))
                }
            }
        }
        if (runs.isEmpty() || runs.size > 5) return null
        val maxGlyphH = runs.maxOf { it.y1 - it.y0 + 1 }
        if (maxGlyphH < 4) return null

        val tw = digitDims[0]
        val th = digitDims[1]
        val sb = StringBuilder()
        var confSum = 0f
        for (r in runs) {
            val gw = r.x1 - r.x0 + 1
            val gh = r.y1 - r.y0 + 1
            if (allowedChars.contains("-") && gh * 2.1f < maxGlyphH && gw >= gh) {
                sb.append('-')
                confSum += 0.90f
                continue
            }
            if (gh < maxGlyphH * 0.45f) continue

            val patch = FloatArray(tw * th)
            for (py in 0 until th) {
                val sy0 = r.y0 + (py * gh) / th
                val sy1 = max(sy0 + 1, r.y0 + ((py + 1) * gh) / th)
                for (px in 0 until tw) {
                    val sx0 = r.x0 + (px * gw) / tw
                    val sx1 = max(sx0 + 1, r.x0 + ((px + 1) * gw) / tw)
                    var acc = 0f
                    var cnt = 0
                    var sy = sy0
                    while (sy < sy1 && sy <= r.y1) {
                        var sx = sx0
                        while (sx < sx1 && sx <= r.x1) {
                            acc += ((luma[sy * w + sx] - minL) * 255f) / range
                            cnt++
                            sx++
                        }
                        sy++
                    }
                    patch[py * tw + px] = if (cnt > 0) acc / cnt else 0f
                }
            }
            val m = bestMatch(patch, digitTemplates, false, allowedChars) ?: return null
            if (m.second < digitConfidence) return null
            sb.append(m.first)
            confSum += m.second
        }
        if (sb.isEmpty()) return null
        val avgConf = ((confSum / sb.length) * 100).toInt() / 100f
        return Pair(sb.toString(), avgConf)
    }

    fun analyzeBitmap(
        bitmap: Bitmap,
        statsJson: JSONObject,
        pinnedUnitIds: Set<String>,
        transitionUnitIds: Set<String>,
        shopYOffset: Float,
        augmentYOffset: Float
    ): JSONObject {
        val w = bitmap.width
        val h = bitmap.height
        val pixels = IntArray(w * h)
        bitmap.getPixels(pixels, 0, w, 0, 0, w, h)
        return analyzePixels(
            pixels = pixels,
            imgW = w,
            imgH = h,
            statsJson = statsJson,
            pinnedUnitIds = pinnedUnitIds,
            transitionUnitIds = transitionUnitIds,
            shopYOffset = shopYOffset,
            augmentYOffset = augmentYOffset
        )
    }

    fun analyzePixels(
        pixels: IntArray,
        imgW: Int,
        imgH: Int,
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

        val isLandscape = imgW >= imgH
        val shopArray = JSONArray()
        for ((slotIdx, rawBox) in baseShopSlots.withIndex()) {
            val shifted = rawBox.copy(y = min(0.92f, max(0.05f, rawBox.y + shopYOffset)))
            val box = projectToScreenNorm(shifted, imgW, imgH)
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
                val (vec, std) = samplePatchRgb(pixels, imgW, imgH, box, champDims[0], champDims[1])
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
            val box = projectToScreenNorm(shifted, imgW, imgH)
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
                val (vec, std) = samplePatchRgb(pixels, imgW, imgH, box, augDims[0], augDims[1])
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
                val box = projectToScreenNorm(rawBox, imgW, imgH)
                val (vec, std) = samplePatchRgb(pixels, imgW, imgH, box, itemDims[0], itemDims[1])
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

        // Automatic HUD telemetry (Stage/Round, Level, Gold)
        val digitsOnly = setOf("0", "1", "2", "3", "4", "5", "6", "7", "8", "9")
        val roundChars = digitsOnly + "-"
        var roundVal: String? = null
        var stageNumVal: Int? = null
        var roundConf = 0.0
        var levelVal: Int? = null
        var levelConf = 0.0
        var goldVal: Int? = null
        var goldConf = 0.0

        if (ready && isLandscape && digitTemplates.isNotEmpty()) {
            val rRes = recognizeDigitsInBox(pixels, imgW, imgH, projectToScreenNorm(roundBox, imgW, imgH), roundChars)
            if (rRes != null && Regex("^[1-7]-[1-7]$").matches(rRes.first)) {
                roundVal = rRes.first
                stageNumVal = rRes.first.substringBefore('-').toIntOrNull()
                roundConf = rRes.second.toDouble()
            }
            val lvRes = recognizeDigitsInBox(pixels, imgW, imgH, projectToScreenNorm(levelBox, imgW, imgH), digitsOnly)
            if (lvRes != null && Regex("^\\d{1,2}$").matches(lvRes.first)) {
                val lv = lvRes.first.toIntOrNull()
                if (lv != null && lv in 2..10) {
                    levelVal = lv
                    levelConf = lvRes.second.toDouble()
                }
            }
            val gRes = recognizeDigitsInBox(pixels, imgW, imgH, projectToScreenNorm(goldBox, imgW, imgH), digitsOnly)
            if (gRes != null && Regex("^\\d{1,3}$").matches(gRes.first)) {
                val g = gRes.first.toIntOrNull()
                if (g != null && g in 0..199) {
                    goldVal = g
                    goldConf = gRes.second.toDouble()
                }
            }
        }

        val telemetryObj = JSONObject().apply {
            put("round", roundVal ?: JSONObject.NULL)
            put("stageNum", stageNumVal ?: JSONObject.NULL)
            put("level", levelVal ?: JSONObject.NULL)
            put("gold", goldVal ?: JSONObject.NULL)
            put("roundConfidence", roundConf)
            put("levelConfidence", levelConf)
            put("goldConfidence", goldConf)
        }

        // Automatic left-side trait bar scan
        val traitsArray = JSONArray()
        if (ready && isLandscape && traitTemplates.isNotEmpty()) {
            val seenTraits = HashSet<String>()
            for ((slotIdx, tSlot) in baseTraitSlots.withIndex()) {
                val iconBox = projectToScreenNorm(tSlot.iconBox, imgW, imgH)
                val (grayVec, std) = samplePatchGray(pixels, imgW, imgH, iconBox, traitDims[0], traitDims[1])
                if (std < traitMinStd) continue
                val m = bestMatch(grayVec, traitTemplates, polarityInvariant = true) ?: continue
                if (m.second < traitConfidence || seenTraits.contains(m.first)) continue
                seenTraits.add(m.first)

                var countVal: Int? = null
                val cBox = projectToScreenNorm(tSlot.countBox, imgW, imgH)
                val cRes = recognizeDigitsInBox(pixels, imgW, imgH, cBox, digitsOnly)
                if (cRes != null && Regex("^\\d{1,2}$").matches(cRes.first)) {
                    val c = cRes.first.toIntOrNull()
                    if (c != null && c in 1..12) countVal = c
                }

                traitsArray.put(JSONObject().apply {
                    put("slot", slotIdx)
                    put("box", JSONObject().apply {
                        put("x", iconBox.x.toDouble())
                        put("y", iconBox.y.toDouble())
                        put("w", iconBox.w.toDouble())
                        put("h", iconBox.h.toDouble())
                    })
                    put("traitId", m.first)
                    put("name", traitNameMap[m.first] ?: m.first)
                    put("count", countVal ?: JSONObject.NULL)
                    put("confidence", (m.second * 1000).toInt() / 1000.0)
                })
            }
        }

        return JSONObject().apply {
            put("timestamp", System.currentTimeMillis())
            put("sourceName", "Android 螢幕 (${imgW}x${imgH}${if (isLandscape) " 橫向" else " 直向"})")
            put("tftWindowFound", isLandscape)
            put("scanDurationMs", max(1L, System.currentTimeMillis() - started))
            put("shop", shopArray)
            put("augmentModalActive", augmentModalActive)
            put("augments", augmentsArray)
            put("items", itemsArray)
            put("telemetry", telemetryObj)
            put("activeTraits", traitsArray)
        }
    }
}
