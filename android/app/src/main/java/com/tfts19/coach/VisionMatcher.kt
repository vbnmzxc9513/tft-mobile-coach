package com.tfts19.coach

import android.graphics.Bitmap
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

data class NormBox(
    val x: Float,
    val y: Float,
    val w: Float,
    val h: Float,
    val anchor: String = "stretch"
)

data class TraitSlotCfg(val iconBox: NormBox, val countBox: NormBox)

private data class PreparedTemplate(
    val id: String,
    val zeroMean: FloatArray,
    val norm: Float
)

private data class ItemCandidateScore(
    val id: String,
    val category: String,
    val score: Float
)

private sealed class ItemMatchDecision {
    data class Matched(
        val itemId: String,
        val category: String,
        val confidence: Double,
        val margin: Double
    ) : ItemMatchDecision()

    data class Unknown(
        val category: String,
        val candidateItemId: String?,
        val confidence: Double,
        val margin: Double,
        val reason: String
    ) : ItemMatchDecision()

    object None : ItemMatchDecision()
}

private val VALID_ITEM_CATEGORIES = setOf("component", "completed", "emblem", "artifact")

private fun isSpecialItemCategory(category: String): Boolean =
    category == "emblem" || category == "artifact"

private fun inferItemCategory(itemId: String, mapped: String?, itemName: String?): String {
    if (mapped != null && mapped in VALID_ITEM_CATEGORIES) return mapped
    val lower = itemId.lowercase()
    return when {
        lower.contains("emblem") || (itemName != null && itemName.contains("徽章")) -> "emblem"
        lower.contains("artifact") -> "artifact"
        lower.contains("component") -> "component"
        else -> "completed"
    }
}

/**
 * Pure Kotlin zero-LLM visual recognition engine for TFT Mobile:
 * - Shop 5 cards (top-right square portraits via 10x8 champions_mobile RGB NCC)
 * - Augment 3 choices (10x10 RGB NCC)
 * - Left item bench (10x10 RGB NCC)
 * - Left active traits bar (10x10 polarity-invariant grayscale shape NCC + count digit)
 * - HUD telemetry (Stage/Round "2-7"/"3-3", Level 2..10, Gold 0..199 via bilinear 8x12 digit templates)
 * All thresholds, digit templates, and edge-anchored ROI coordinates load dynamically from S19/vision-config.json.
 */
class VisionMatcher internal constructor(
    private val visionConfig: () -> JSONObject?,
    private val fingerprints: () -> JSONObject?,
    private val dataBundle: () -> JSONObject,
    private val traitTextRecognizer: TraitTextRecognizer? = null
) {
    constructor(dataPackManager: DataPackManager, traitTextRecognizer: TraitTextRecognizer? = null) : this(
        dataPackManager::getVisionConfigJson,
        dataPackManager::getVisualFingerprintsJson,
        dataPackManager::getS19BundleJson, traitTextRecognizer
    )

    private var champTemplates: List<PreparedTemplate> = emptyList()
    private var maskedChampTemplates: List<PreparedTemplate> = emptyList()
    private var augTemplates: List<PreparedTemplate> = emptyList()
    private var itemTemplates: List<PreparedTemplate> = emptyList()
    private var traitTemplates: List<PreparedTemplate> = emptyList()
    private var digitTemplates: List<PreparedTemplate> = emptyList()
    private var championNameMap: Map<String, String> = emptyMap()
    private var traitNameMap: Map<String, String> = emptyMap()
    private var itemNameMap: Map<String, String> = emptyMap()
    private var itemCategoryMap: Map<String, String> = emptyMap()

    private var champDims = intArrayOf(10, 8)
    private var augDims = intArrayOf(10, 10)
    private var itemDims = intArrayOf(10, 10)
    private var traitDims = intArrayOf(10, 10)
    private var digitDims = intArrayOf(8, 12)
    private var loaded = false

    private var shopMinStd = 14f
    private var shopConfidence = 0.65f
    private var augmentMinStd = 16f
    private var augmentConfidence = 0.74f
    private var augmentMinHits = 2
    private var itemMinStd = 18f
    private var itemConfidence = 0.78f
    private var emblemItemConfidence = 0.82f
    private var artifactItemConfidence = 0.82f
    private var specialItemMinMargin = 0.05f
    private var specialItemLowConfidenceFloor = 0.65f
    private var standardItemMinMargin = 0.02f
    private var traitMinStd = 12f
    private var traitConfidence = 0.68f
    private var digitConfidence = 0.58f
    private var targetAspect = 2.1695f

    private var baseShopSlots = (0 until 5).map { idx ->
        NormBox(0.3428f + idx * 0.1318f, 0.0508f, 0.1182f, 0.1780f, "right")
    }

    private var baseAugmentSlots = listOf(
        NormBox(0.235f, 0.255f, 0.068f, 0.145f, "center"),
        NormBox(0.466f, 0.255f, 0.068f, 0.145f, "center"),
        NormBox(0.697f, 0.255f, 0.068f, 0.145f, "center")
    )

    private var baseItemSlots = (0 until 8).map { idx ->
        NormBox(0.055f, 0.155f + idx * 0.068f, 0.024f, 0.052f, "left")
    }

    private val defaultRoundBoxes = listOf(
        NormBox(0.370f, 0.002f, 0.034f, 0.028f, "center"),
        NormBox(0.406f, 0.002f, 0.034f, 0.028f, "center")
    )
    private var roundBoxes = defaultRoundBoxes
    private var combatRoundBox = NormBox(0.396f, 0.004f, 0.030f, 0.038f, "center")
    private var playerHealthBox = NormBox(0.881f, 0.116f, 0.081f, 0.608f, "right")
    private var shopNameY = 0.314f
    private var shopNameHeight = 0.050f
    private val roundPattern = Regex("^(?:1-[1-4]|[2-7]-[1-7])$")
    private var useMobileShopTemplates = false
    private var levelBox = NormBox(0.118f, 0.922f, 0.018f, 0.038f, "left")
    private var goldBox = NormBox(0.950f, 0.878f, 0.036f, 0.052f, "right")

    private var baseTraitSlots = (0 until 7).map { idx ->
        TraitSlotCfg(
            iconBox = NormBox(0.0605f, 0.1547f + idx * 0.0703f, 0.0156f, 0.0339f, "left"),
            countBox = NormBox(0.0880f, 0.1740f + idx * 0.0703f, 0.0120f, 0.0280f, "left")
        )
    }

    @Synchronized
    fun invalidate() {
        loaded = false
    }

    private var traitTextBox: NormBox? = null
    private var benchSlots: List<NormBox> = emptyList()

    private fun parseBox(o: JSONObject?): NormBox? {
        if (o == null) return null
        return NormBox(
            x = o.optDouble("x", 0.0).toFloat(),
            y = o.optDouble("y", 0.0).toFloat(),
            w = o.optDouble("w", 0.0).toFloat(),
            h = o.optDouble("h", 0.0).toFloat(),
            anchor = o.optString("anchor", "stretch")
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

    private fun putShopChampion(
        slot: JSONObject, id: String, stat: JSONObject, confidence: Double, pinned: Set<String>, transition: Set<String>
    ) {
        slot.put("empty", false)
        slot.put("championId", id)
        slot.put("name", stat.optString("name", id))
        slot.put("cost", stat.optInt("cost", 1))
        slot.put("confidence", confidence)
        slot.put("tier", stat.optString("tier", "B"))
        slot.put("avgPlace", stat.optDouble("avgPlace", 4.5))
        slot.put("winRate", stat.optDouble("winRate", 12.5))
        slot.put("top4Rate", stat.optDouble("top4Rate", 50.0))
        slot.put("inPinnedComp", id in pinned)
        slot.put("inTransitionPick", id !in pinned && id in transition)
        slot.put("unlockable", stat.optBoolean("unlockable", false))
    }

    private fun applyVisionConfig() {
        val cfg = visionConfig() ?: return
        val baseThr = cfg.optJSONObject("thresholds")
        val mob = cfg.optJSONObject("android_landscape")
        val mobThr = mob?.optJSONObject("thresholds")
        fun thr(key: String, def: Double): Float {
            val v = if (mobThr != null && mobThr.has(key)) mobThr.optDouble(key, def)
            else baseThr?.optDouble(key, def) ?: def
            return v.toFloat()
        }
        shopMinStd = thr("shopMinStd", 14.0)
        shopConfidence = thr("shopConfidence", 0.65)
        augmentMinStd = thr("augmentMinStd", 16.0)
        augmentConfidence = thr("augmentConfidence", 0.74)
        augmentMinHits = (mobThr?.optInt("augmentMinHits", -1)
            ?.takeIf { it > 0 }
            ?: baseThr?.optInt("augmentMinHits", 2)
            ?: 2)
        itemMinStd = thr("itemMinStd", 18.0)
        itemConfidence = thr("itemConfidence", 0.78)
        emblemItemConfidence = max(itemConfidence, thr("emblemItemConfidence", 0.82))
        artifactItemConfidence = max(itemConfidence, thr("artifactItemConfidence", 0.82))
        specialItemMinMargin = thr("specialItemMinMargin", 0.05)
        specialItemLowConfidenceFloor = thr("specialItemLowConfidenceFloor", 0.65)
        traitMinStd = thr("traitMinStd", 12.0)
        traitConfidence = thr("traitConfidence", 0.68)
        digitConfidence = thr("digitConfidence", 0.58)
        mob?.optDouble("targetAspect", 2.1695)?.takeIf { it > 1.0 }?.let { targetAspect = it.toFloat() }
        parseBoxList(mob?.optJSONArray("shopSlots"))?.takeIf { it.size == 5 }?.let { baseShopSlots = it }
        parseBoxList(mob?.optJSONArray("augmentSlots"))?.takeIf { it.size == 3 }?.let { baseAugmentSlots = it }
        parseBoxList(mob?.optJSONArray("itemSlots"))?.let { baseItemSlots = it }

        traitTextBox = parseBox(mob?.optJSONObject("traitTextBox"))
        benchSlots = parseBoxList(mob?.optJSONArray("benchSlots"))?.takeIf { it.size == 9 }.orEmpty()
        val tel = mob?.optJSONObject("telemetry")
        roundBoxes = parseBoxList(tel?.optJSONArray("roundBoxes"))
            ?: parseBox(tel?.optJSONObject("roundBox"))?.let(::listOf)
            ?: defaultRoundBoxes
        parseBox(tel?.optJSONObject("levelBox"))?.let { levelBox = it }
        parseBox(tel?.optJSONObject("goldBox"))?.let { goldBox = it }
        parseBox(tel?.optJSONObject("combatRoundBox"))?.let { combatRoundBox = it }
        parseBox(tel?.optJSONObject("playerHealthBox"))?.let { playerHealthBox = it }
        mob?.optJSONObject("shopNameBand")?.let {
            shopNameY = it.optDouble("y", .314).toFloat()
            shopNameHeight = it.optDouble("h", .050).toFloat()
        }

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
            val bundle = dataBundle()
            val catalog = bundle.optJSONObject("catalog")
            val champions = catalog?.optJSONArray("champions") ?: JSONArray()
            championNameMap = buildMap {
                for (i in 0 until champions.length()) {
                    val champion = champions.optJSONObject(i) ?: continue
                    val id = champion.optString("id")
                    val name = champion.optString("name")
                    if (id.isNotBlank() && name.isNotBlank()) put(id, name)
                }
            }
            val traitsArr = catalog?.optJSONArray("traits")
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
            val itemsArr = catalog?.optJSONArray("items")
            itemNameMap = buildMap {
                if (itemsArr != null) {
                    for (i in 0 until itemsArr.length()) {
                        val item = itemsArr.optJSONObject(i) ?: continue
                        val id = item.optString("id", "")
                        val name = item.optString("name", "")
                        if (id.isNotEmpty() && name.isNotEmpty()) put(id, name)
                    }
                }
            }
        } catch (_: Exception) {
            traitNameMap = emptyMap()
            itemNameMap = emptyMap()
        }

        val fp = fingerprints() ?: return false
        val dims = fp.optJSONObject("dims")
        val hasMobileChamps = fp.optJSONObject("champions_mobile")?.let { it.length() > 0 } == true
        if (dims != null) {
            if (hasMobileChamps) {
                dims.optJSONArray("champions_mobile")?.let { champDims = intArrayOf(it.optInt(0, 10), it.optInt(1, 8)) }
            } else {
                dims.optJSONArray("champions")?.let { champDims = intArrayOf(it.optInt(0, 12), it.optInt(1, 7)) }
            }
            dims.optJSONArray("augments")?.let { augDims = intArrayOf(it.optInt(0, 10), it.optInt(1, 10)) }
            dims.optJSONArray("items")?.let { itemDims = intArrayOf(it.optInt(0, 10), it.optInt(1, 10)) }
            dims.optJSONArray("traits")?.let { traitDims = intArrayOf(it.optInt(0, 10), it.optInt(1, 10)) }
        }
        useMobileShopTemplates = hasMobileChamps && champDims.contentEquals(intArrayOf(10, 8))
        val primary = fp.optJSONObject(if (hasMobileChamps) "champions_mobile" else "champions")
        val alternate = if (useMobileShopTemplates) fp.optJSONObject("champions_mobile_alt") else null
        champTemplates = prepareTemplates(primary) + prepareTemplates(alternate)
        maskedChampTemplates = if (useMobileShopTemplates) {
            prepareTemplates(primary, maskMobileShop = true) + prepareTemplates(alternate, maskMobileShop = true)
        } else emptyList()
        augTemplates = prepareTemplates(fp.optJSONObject("augments"))
        itemTemplates = prepareTemplates(fp.optJSONObject("items"))
        val rawCategories = fp.optJSONObject("item_categories")
        itemCategoryMap = buildMap {
            for (tpl in itemTemplates) {
                val mapped = rawCategories?.optString(tpl.id, "")?.takeIf { it.isNotEmpty() }
                put(tpl.id, inferItemCategory(tpl.id, mapped, itemNameMap[tpl.id]))
            }
        }
        traitTemplates = prepareTemplates(fp.optJSONObject("traits"))
        return champTemplates.isNotEmpty()
    }

    private fun prepareTemplates(obj: JSONObject?, maskMobileShop: Boolean = false): List<PreparedTemplate> {
        if (obj == null) return emptyList()
        val out = ArrayList<PreparedTemplate>(obj.length())
        val keys = obj.keys()
        while (keys.hasNext()) {
            val id = keys.next()
            val arr = obj.optJSONArray(id) ?: continue
            val data = FloatArray(arr.length()) { arr.optDouble(it, 0.0).toFloat() }
            if (maskMobileShop && data.size != 10 * 8 * 3) continue
            val raw = if (maskMobileShop) maskShopText(data) else data
            val n = raw.size
            if (n == 0) continue
            var sum = 0f
            for (value in raw) sum += value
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
        val actualAspect = imgW.toFloat() / imgH.toFloat()
        val s = (targetAspect / actualAspect).coerceIn(0.65f, 1.45f)
        return when (box.anchor) {
            "right" -> NormBox(
                x = (1f - (1f - box.x) * s).coerceIn(0f, 0.98f),
                y = box.y,
                w = (box.w * s).coerceIn(0.005f, 1f),
                h = box.h,
                anchor = box.anchor
            )
            "left" -> NormBox(
                x = (box.x * s).coerceIn(0f, 0.98f),
                y = box.y,
                w = (box.w * s).coerceIn(0.005f, 1f),
                h = box.h,
                anchor = box.anchor
            )
            "center" -> NormBox(
                x = (0.5f + (box.x - 0.5f) * s).coerceIn(0f, 0.98f),
                y = box.y,
                w = (box.w * s).coerceIn(0.005f, 1f),
                h = box.h,
                anchor = box.anchor
            )
            else -> box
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

    private fun maskShopText(rgb: FloatArray): FloatArray {
        val clean = FloatArray(60 * 3)
        var out = 0
        for (gy in 0 until 8) {
            val start = (gy * 10 + if (gy >= 4) 5 else 0) * 3
            val end = (gy + 1) * 10 * 3
            rgb.copyInto(clean, out, start, end)
            out += end - start
        }
        return clean
    }

    private fun bestMatch(
        vec: FloatArray,
        templates: List<PreparedTemplate>,
        polarityInvariant: Boolean = false,
        allowedIds: Set<String>? = null,
        stripVariantSuffix: Boolean = false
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
            val logicalId = if (stripVariantSuffix) tpl.id.substringBefore('_') else tpl.id
            if (allowedIds != null && !allowedIds.contains(logicalId)) continue
            var dot = 0f
            val tzm = tpl.zeroMean
            for (i in 0 until n) {
                dot += zm[i] * tzm[i]
            }
            val raw = dot / (norm * tpl.norm)
            val score = if (polarityInvariant) abs(raw) else raw
            if (score > bestScore) {
                bestScore = score
                bestId = logicalId
            }
        }
        return if (bestId.isNotEmpty()) Pair(bestId, bestScore) else null
    }

    private fun matchItemSlot(vec: FloatArray): ItemMatchDecision {
        val n = vec.size
        if (n == 0 || itemTemplates.isEmpty()) return ItemMatchDecision.None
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
        if (norm < 1e-3f) return ItemMatchDecision.None

        var best: ItemCandidateScore? = null
        var second: ItemCandidateScore? = null
        var bestSpecial: ItemCandidateScore? = null

        for (tpl in itemTemplates) {
            if (tpl.zeroMean.size != n) continue
            var dot = 0f
            val tzm = tpl.zeroMean
            for (i in 0 until n) {
                dot += zm[i] * tzm[i]
            }
            val score = dot / (norm * tpl.norm)
            if (score.isNaN() || score.isInfinite()) continue
            val category = itemCategoryMap[tpl.id] ?: inferItemCategory(tpl.id, null, itemNameMap[tpl.id])
            val candidate = ItemCandidateScore(tpl.id, category, score)
            if (best == null || score > best.score) {
                if (best != null && best.id != candidate.id) {
                    second = best
                }
                best = candidate
            } else if (candidate.id != best.id && (second == null || score > second.score)) {
                second = candidate
            }
            if (isSpecialItemCategory(category)) {
                if (bestSpecial == null || score > bestSpecial.score) {
                    bestSpecial = candidate
                }
            }
        }

        val top = best ?: return ItemMatchDecision.None
        val runnerUp = second
        val topSpecial = bestSpecial
        val margin = if (runnerUp != null) top.score - runnerUp.score else top.score
        val requiredConf = when (top.category) {
            "emblem" -> emblemItemConfidence
            "artifact" -> artifactItemConfidence
            else -> itemConfidence
        }
        val round3 = { value: Float -> (max(0f, value) * 1000f).toInt() / 1000.0 }

        // Cross-category conflict guard: do not misreport a standard item when an emblem/artifact is nearly tied.
        if (!isSpecialItemCategory(top.category) &&
            topSpecial != null &&
            topSpecial.score >= specialItemLowConfidenceFloor &&
            top.score - topSpecial.score < specialItemMinMargin
        ) {
            return ItemMatchDecision.Unknown(
                category = topSpecial.category,
                candidateItemId = topSpecial.id,
                confidence = round3(top.score),
                margin = round3(top.score - topSpecial.score),
                reason = "cross_category_conflict"
            )
        }

        if (isSpecialItemCategory(top.category)) {
            if (top.score >= requiredConf) {
                if (runnerUp != null && margin < specialItemMinMargin) {
                    return ItemMatchDecision.Unknown(
                        category = top.category,
                        candidateItemId = top.id,
                        confidence = round3(top.score),
                        margin = round3(margin),
                        reason = "ambiguous_margin"
                    )
                }
                return ItemMatchDecision.Matched(
                    itemId = top.id,
                    category = top.category,
                    confidence = round3(top.score),
                    margin = round3(margin)
                )
            }
            if (top.score >= specialItemLowConfidenceFloor) {
                return ItemMatchDecision.Unknown(
                    category = top.category,
                    candidateItemId = top.id,
                    confidence = round3(top.score),
                    margin = round3(margin),
                    reason = "low_confidence"
                )
            }
            return ItemMatchDecision.None
        }

        if (top.score >= requiredConf && (runnerUp == null || margin >= standardItemMinMargin)) {
            return ItemMatchDecision.Matched(
                itemId = top.id,
                category = top.category,
                confidence = round3(top.score),
                margin = round3(margin)
            )
        }
        return ItemMatchDecision.None
    }

    // A thin digit one has a stable upright stem and a head that projects left.
    private fun looksLikeOne(mask: BooleanArray, stride: Int, x: Int, y: Int, w: Int, h: Int): Boolean {
        if (w < 2 || h < 5 || w.toFloat() / h >= 0.52f) return false
        var left = w
        var right = -1
        for (row in (h * 0.50f).toInt() until (h * 0.84f).toInt()) {
            var rowLeft = w
            var rowRight = -1
            for (col in 0 until w) {
                if (!mask[(y + row) * stride + x + col]) continue
                rowLeft = min(rowLeft, col)
                rowRight = col
            }
            if (rowRight < 0) return false
            left = min(left, rowLeft)
            right = max(right, rowRight)
        }
        if (left == 0 || right - left + 1 > (w + 1) / 2) return false
        for (row in 0 until (h * 0.45f).toInt()) for (col in 0 until left) {
            if (mask[(y + row) * stride + x + col]) return true
        }
        return false
    }

    // On gold glyphs only, an open upper-left is evidence for 3 over a close 5 match.
    private fun upperLeftIsOpen(mask: BooleanArray, stride: Int, x: Int, y: Int, w: Int, h: Int): Boolean {
        val rows = (h * .25f).toInt() until (h * .47f).toInt()
        val side = max(1, w / 3)
        var left = 0
        var middleRight = 0
        for (row in rows) for (col in 0 until w) {
            if (!mask[(y + row) * stride + x + col]) continue
            if (col < side) left++ else middleRight++
        }
        val area = rows.count() * side
        return area > 0 && left * 10 <= area && middleRight * 3 >= area
    }

    private fun recognizeDigitsInBox(
        pixels: IntArray,
        imgW: Int,
        imgH: Int,
        screenBox: NormBox,
        allowedChars: Set<String>,
        minConf: Float = digitConfidence,
        ignoreShortNoise: Boolean = false,
        digitContext: String? = null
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
        if (range < 40f) return null
        val digitFloor = when (digitContext) { "gold" -> 115f; "round" -> 110f; else -> 0f }
        val thr = max(minL + range * 0.54f, digitFloor)

        val mask = BooleanArray(w * h)
        val colCounts = IntArray(w)
        for (y in 0 until h) {
            for (x in 0 until w) {
                if (luma[y * w + x] >= thr) {
                    if (digitContext == "round" || digitContext == "gold") {
                        val pixel = pixels[(y0 + y) * imgW + x0 + x]
                        val r = pixel shr 16 and 255
                        val g = pixel shr 8 and 255
                        val b = pixel and 255
                        if (r < 110 || abs(r - g) > 65 || g - b > 92 || b - r > 55) continue
                    }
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
                    val glyphHeight = gy1 - gy0 + 1
                    if (glyphHeight > 0 && (!ignoreShortNoise || glyphHeight <= h * 0.88f)) {
                        runs.add(GlyphRun(start, x1, gy0, gy1))
                    }
                }
            }
        }
        if (runs.isEmpty()) return null
        val maxGlyphH = runs.maxOf { it.y1 - it.y0 + 1 }
        if (maxGlyphH < 4) return null

        val tw = digitDims[0]
        val th = digitDims[1]
        val templates = digitTemplates.filter {
            val variant = it.id.substringAfter('_', "")
            variant != "round" && variant != "gold" || variant == digitContext
        }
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
            if (gh < maxGlyphH * (if (ignoreShortNoise) 0.62f else 0.45f)) continue

            // Bilinear resampling into 8x12 normalized [0..255] patch for crisp small mobile HUD fonts
            val patch = FloatArray(tw * th)
            val denomY = max(1, th - 1).toFloat()
            val scaledWidth = if (gw.toFloat() / gh < 0.52f) {
                (gw * th.toFloat() / gh + 0.5f).toInt().coerceIn(1, tw)
            } else tw
            val offsetX = (tw - scaledWidth + 1) / 2
            val denomX = max(1, scaledWidth - 1).toFloat()
            val spanY = max(0, gh - 1).toFloat()
            val spanX = max(0, gw - 1).toFloat()
            for (py in 0 until th) {
                val fy = r.y0 + (py / denomY) * spanY
                val yLo = fy.toInt().coerceIn(r.y0, r.y1)
                val yHi = min(r.y1, yLo + 1)
                val wy = fy - yLo
                for (px in 0 until scaledWidth) {
                    val fx = r.x0 + (if (scaledWidth == 1) 0.5f else px / denomX) * spanX
                    val xLo = fx.toInt().coerceIn(r.x0, r.x1)
                    val xHi = min(r.x1, xLo + 1)
                    val wx = fx - xLo
                    val v00 = luma[yLo * w + xLo]
                    val v10 = luma[yLo * w + xHi]
                    val v01 = luma[yHi * w + xLo]
                    val v11 = luma[yHi * w + xHi]
                    val interp = (v00 * (1f - wx) + v10 * wx) * (1f - wy) +
                        (v01 * (1f - wx) + v11 * wx) * wy
                    patch[py * tw + offsetX + px] = ((interp - minL) * 255f) / range
                }
            }
            var m = bestMatch(patch, templates, false, allowedChars, stripVariantSuffix = true)
            if ("1" in allowedChars && (m?.second ?: 0f) < 0.82f &&
                looksLikeOne(mask, w, r.x0, r.y0, gw, gh)) {
                m = "1" to 0.82f
            }
            if (digitContext == "gold" && m?.first == "5" &&
                upperLeftIsOpen(mask, w, r.x0, r.y0, gw, gh)) {
                val three = bestMatch(patch, templates, allowedIds = setOf("3"), stripVariantSuffix = true)
                if (three != null && three.second >= minConf && three.second >= m.second - 0.06f) m = three
            }
            if (m == null || m.second < minConf) return null
            sb.append(m.first)
            confSum += m.second
        }
        if (sb.isEmpty() || sb.length > 5) return null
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
        augmentYOffset: Float,
        playerName: String = "",
        cleanCapture: Boolean = false
    ): JSONObject {
        val started = System.currentTimeMillis()
        val ready = ensureLoaded()
        val championsMap = statsJson.optJSONObject("champions") ?: JSONObject()
        val augmentsMap = statsJson.optJSONObject("augments") ?: JSONObject()
        val itemsMap = statsJson.optJSONObject("items") ?: JSONObject()

        val isLandscape = imgW >= imgH
        val shopArray = JSONArray()
        val shopGlows = mutableMapOf<Int, GlowSignal>()
        val unreadShopLabels = mutableMapOf<Int, NormBox>()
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
                    val full = bestMatch(vec, champTemplates)
                    val masked = if (maskedChampTemplates.isNotEmpty()) {
                        bestMatch(maskShopText(vec), maskedChampTemplates)
                    } else null
                    val m = if (masked != null && masked.second > (full?.second ?: -1f)) masked else full
                    val score = m?.second ?: 0f
                    val stat = if (m != null && score >= shopConfidence) championsMap.optJSONObject(m.first) else null
                    if (m != null && stat != null) {
                        val cid = m.first
                        shopGlows[slotIdx] = shopGlow(pixels, imgW, imgH, box)
                        putShopChampion(slotObj, cid, stat, (score * 1000).toInt() / 1000.0, pinnedUnitIds, transitionUnitIds)
                    } else {
                        unreadShopLabels[slotIdx] = box.copy(x = box.x + box.w * .005f, y = shopNameY + shopYOffset,
                            w = box.w * .76f, h = shopNameHeight)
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

        for ((slot, signal) in shopGlows) {
            val highlight = classifyShopGlow(signal, shopGlows.filterKeys { it != slot }.values.toList())
            if (highlight != null) shopArray.getJSONObject(slot).put("upgradeHighlight", highlight)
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

        // Items (category-aware thresholds + low-confidence fallback for emblems/artifacts)
        val itemsArray = JSONArray()
        val lowConfidenceItemsArray = JSONArray()
        if (ready && isLandscape) {
            val seen = HashSet<String>()
            for ((slotIdx, rawBox) in baseItemSlots.withIndex()) {
                val box = projectToScreenNorm(rawBox, imgW, imgH)
                val (vec, std) = samplePatchRgb(pixels, imgW, imgH, box, itemDims[0], itemDims[1])
                if (std < itemMinStd) continue
                when (val decision = matchItemSlot(vec)) {
                    is ItemMatchDecision.Matched -> {
                        if (seen.contains(decision.itemId)) continue
                        val stat = itemsMap.optJSONObject(decision.itemId)
                        val resolvedName = stat?.optString("name", "")?.takeIf { it.isNotEmpty() }
                            ?: itemNameMap[decision.itemId]
                            ?: decision.itemId
                        seen.add(decision.itemId)
                        itemsArray.put(JSONObject().apply {
                            put("slot", slotIdx)
                            put("itemId", decision.itemId)
                            put("name", resolvedName)
                            put("category", decision.category)
                            put("confidence", decision.confidence)
                            put("tier", stat?.optString("tier", "")?.takeIf { it.isNotEmpty() } ?: JSONObject.NULL)
                            put("avgPlace", if (stat != null && stat.has("avgPlace")) stat.optDouble("avgPlace") else JSONObject.NULL)
                            put("winRate", if (stat != null && stat.has("winRate")) stat.optDouble("winRate") else JSONObject.NULL)
                            put("top4Rate", if (stat != null && stat.has("top4Rate")) stat.optDouble("top4Rate") else JSONObject.NULL)
                        })
                    }
                    is ItemMatchDecision.Unknown -> {
                        val candidateId = decision.candidateItemId
                        val candidateStat = candidateId?.let { itemsMap.optJSONObject(it) }
                        val candidateName = candidateStat?.optString("name", "")?.takeIf { it.isNotEmpty() }
                            ?: candidateId?.let { itemNameMap[it] ?: it }
                        lowConfidenceItemsArray.put(JSONObject().apply {
                            put("slot", slotIdx)
                            put("status", "unknown")
                            put("category", decision.category)
                            put("candidateItemId", candidateId ?: JSONObject.NULL)
                            put("candidateName", candidateName ?: JSONObject.NULL)
                            put("confidence", decision.confidence)
                            put("margin", decision.margin)
                            put("reason", decision.reason)
                        })
                    }
                    ItemMatchDecision.None -> Unit
                }
            }
        }

        val shopVisible = shopGlows.isNotEmpty()
        if (ready && isLandscape && !augmentModalActive && traitTextRecognizer != null &&
            (shopVisible || cleanCapture && unreadShopLabels.size >= 2)) {
            val recovered = readShopNames(pixels, imgW, imgH, unreadShopLabels, championNameMap, traitTextRecognizer)
            for ((slot, id) in recovered) {
                val stat = championsMap.optJSONObject(id) ?: continue
                putShopChampion(shopArray.getJSONObject(slot), id, stat, 0.90, pinnedUnitIds, transitionUnitIds)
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
            val stageBoxes = if (shopVisible) roundBoxes else roundBoxes + combatRoundBox
            for ((index, roundBox) in stageBoxes.withIndex()) {
                val candidate = recognizeDigitsInBox(
                    pixels, imgW, imgH, projectToScreenNorm(roundBox, imgW, imgH), roundChars, digitContext = "round"
                ) ?: continue
                if (!roundPattern.matches(candidate.first)) continue
                val stage = candidate.first[0].digitToInt()
                if (roundBoxes.size == 2 && (stage == 1) != (index == 1)) continue
                if (index >= roundBoxes.size && stage == 1) continue
                roundVal = candidate.first
                stageNumVal = stage
                roundConf = candidate.second.toDouble()
                break
            }
            val lvRes = recognizeDigitsInBox(pixels, imgW, imgH, projectToScreenNorm(levelBox, imgW, imgH), digitsOnly)
            if (lvRes != null && Regex("^\\d{1,2}$").matches(lvRes.first)) {
                val lv = lvRes.first.toIntOrNull()
                if (lv != null && lv in 2..10) {
                    levelVal = lv
                    levelConf = lvRes.second.toDouble()
                }
            }
            val gRes = recognizeDigitsInBox(pixels, imgW, imgH, projectToScreenNorm(goldBox, imgW, imgH), digitsOnly, ignoreShortNoise = true, digitContext = "gold")
            if (gRes != null && Regex("^\\d{1,3}$").matches(gRes.first)) {
                val g = gRes.first.toIntOrNull()
                if (g != null && g in 0..199) {
                    goldVal = g
                    goldConf = gRes.second.toDouble()
                }
            }
        }

        val hp = if (ready && isLandscape && !augmentModalActive && !shopVisible &&
            roundVal != null && playerName.isNotBlank() && traitTextRecognizer != null) {
            val playerBox = projectToScreenNorm(playerHealthBox, imgW, imgH)
            readOwnHealth(traitTextRecognizer.recognizeLines(pixels, imgW, imgH, playerBox), playerName)
        } else null
        val telemetryObj = JSONObject().apply {
            put("round", roundVal ?: JSONObject.NULL)
            put("stageNum", stageNumVal ?: JSONObject.NULL)
            put("level", levelVal ?: JSONObject.NULL)
            put("gold", goldVal ?: JSONObject.NULL)
            put("hp", hp ?: JSONObject.NULL)
            put("roundConfidence", roundConf)
            put("levelConfidence", levelConf)
            put("goldConfidence", goldConf)
        }

        // Automatic left-side trait bar scan
        val traitsArray = JSONArray()
        val textBox = traitTextBox?.let { projectToScreenNorm(it, imgW, imgH) }
        val itemsVisible = itemsArray.length() > 0
        val traitsAllowed = ready && isLandscape && !itemsVisible && !augmentModalActive
        val text = if (traitsAllowed && textBox != null && traitTextRecognizer != null) {
            parseTraitOcrLines(traitTextRecognizer.recognizeLines(pixels, imgW, imgH, textBox), traitNameMap)
        } else OcrTraitPanel(emptyList(), null, false)
        if (text.visible && textBox != null) {
            for ((slot, trait) in text.traits.withIndex()) {
                traitsArray.put(JSONObject().apply {
                    put("slot", slot)
                    put("traitId", trait.id)
                    put("name", trait.name)
                    put("count", trait.count ?: JSONObject.NULL)
                    put("confidence", if (trait.count == null) 0.75 else 0.9)
                    put("box", JSONObject().put("x", textBox.x.toDouble()).put("w", textBox.w.toDouble())
                        .put("y", textBox.y + trait.top.toDouble() / imgH).put("h", (trait.bottom - trait.top).toDouble() / imgH))
                })
            }
        } else if (traitsAllowed && traitTemplates.isNotEmpty()) {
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

        val benchArray = JSONArray()
        var benchVisible = false
        if (ready && isLandscape && !augmentModalActive) {
            for ((slot, raw) in benchSlots.withIndex()) {
                val signal = scanBenchSlot(pixels, imgW, imgH, projectToScreenNorm(raw, imgW, imgH))
                benchVisible = benchVisible || signal.occupied
                benchArray.put(JSONObject().put("slot", slot).put("occupied", signal.occupied)
                    .put("starLevel", signal.starLevel ?: JSONObject.NULL).put("confidence", signal.confidence))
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
            put("lowConfidenceItems", lowConfidenceItemsArray)
            put("telemetry", telemetryObj)
            put("activeTraits", traitsArray)
            put("traitPanelVisible", traitsAllowed && (text.visible || traitTextRecognizer == null && traitsArray.length() > 0))
            val hiddenTraits = text.hiddenTraitCount
                ?: 0.takeIf { text.visible && text.traits.size < 7 && text.traits.all { it.count != null } }
            hiddenTraits?.let { put("hiddenTraitCount", it) }
            if (benchArray.length() == 9) {
                put("benchSlots", benchArray)
                put("benchBarVisible", benchVisible || shopGlows.size >= 2)
            }
        }
    }
}
