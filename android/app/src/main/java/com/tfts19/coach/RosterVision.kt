package com.tfts19.coach

import kotlin.math.abs
import kotlin.math.roundToInt

data class OcrTextLine(val text: String, val top: Int, val bottom: Int, val left: Int = 0)
fun interface TraitTextRecognizer {
    fun recognizeLines(pixels: IntArray, imgW: Int, imgH: Int, box: NormBox): List<OcrTextLine>
}

data class OcrTrait(val id: String, val name: String, val count: Int?, val top: Int, val bottom: Int)
data class OcrTraitPanel(val traits: List<OcrTrait>, val hiddenTraitCount: Int?, val visible: Boolean)

private fun normalizeTrait(s: String) = java.text.Normalizer.normalize(s, java.text.Normalizer.Form.NFKC)
    .lowercase(java.util.Locale.ROOT).filter { it.isLetterOrDigit() }

private fun editDistance(a: String, b: String): Int {
    val distance = IntArray(b.length + 1) { it }
    for (i in a.indices) {
        var diagonal = distance[0]
        distance[0] = i + 1
        for (j in b.indices) {
            val above = distance[j + 1]
            distance[j + 1] = minOf(above + 1, distance[j] + 1, diagonal + if (a[i] == b[j]) 0 else 1)
            diagonal = above
        }
    }
    return distance.last()
}

fun parseTraitOcrLines(lines: List<OcrTextLine>, catalog: Map<String, String>, itemsVisible: Boolean = false): OcrTraitPanel {
    if (itemsVisible) return OcrTraitPanel(emptyList(), null, false)
    val ratio = Regex("""([0-9lI|]{1,2})\s*[/／]\s*([0-9lI|]{1,2})\s*$""")
    val single = Regex("""^[0-9lI|]{1,2}$""")
    val collapsed = Regex("""([0-9lI|]{1,2})\s*[+＋]\s*$""")
    fun count(text: String) = text.replace(Regex("[lI|]"), "1").toIntOrNull()?.takeIf { it in 0..12 }
    val names = catalog.entries.map { it to normalizeTrait(it.value) }
    val found = linkedMapOf<String, OcrTrait>()
    var pending: OcrTrait? = null
    var hidden: Int? = null
    val rows = mutableListOf<MutableList<OcrTextLine>>()
    for (line in lines.sortedBy { it.top }) {
        val prior = rows.lastOrNull()
        val first = prior?.first()
        if (first != null && first.bottom - line.top >= minOf(first.bottom - first.top, line.bottom - line.top) * .65) {
            prior.add(line)
        } else {
            rows.add(mutableListOf(line))
        }
    }
    for (row in rows) {
        val line = OcrTextLine(row.sortedBy { it.left }.joinToString(" ") { it.text },
            row.minOf { it.top }, row.maxOf { it.bottom })
        val text = java.text.Normalizer.normalize(line.text.trim(), java.text.Normalizer.Form.NFKC)
        val marker = collapsed.matchEntire(text)
        if (marker != null) {
            hidden = count(marker.groupValues[1])
            continue
        }
        val fraction = ratio.find(text)
        val number = fraction?.groupValues?.get(1)?.let(::count) ?: text.takeIf(single::matches)?.let(::count)
        val label = if (fraction != null) text.substring(0, fraction.range.first).trim() else text
        if ((label.isEmpty() || single.matches(label)) && number != null) {
            val previous = pending
            if (previous != null && line.top - previous.bottom <= maxOf(10, previous.bottom - previous.top) * 2) {
                found[previous.id] = previous.copy(count = number, bottom = line.bottom)
            }
            pending = null
            continue
        }
        val normalized = normalizeTrait(label)
        val exact = names.filter { (_, name) -> name == normalized }.singleOrNull()
        val fuzzy = if (exact == null && normalized.length >= 3) names.filter { (_, name) ->
            name.length >= 3 && abs(name.length - normalized.length) <= 1 && editDistance(name, normalized) == 1
        }.singleOrNull() else null
        val match = (exact ?: fuzzy)?.first
        pending = match?.let { OcrTrait(it.key, it.value, number, line.top, line.bottom) }
        pending?.let { if (it.count != null || it.id !in found) found[it.id] = it }
    }
    return OcrTraitPanel(found.values.toList(), hidden, found.isNotEmpty())
}

internal data class PixelRect(val x0: Int, val y0: Int, val x1: Int, val y1: Int)
internal fun NormBox.pixelRect(w: Int, h: Int) = PixelRect(
    (x * w).roundToInt().coerceIn(0, w), (y * h).roundToInt().coerceIn(0, h),
    ((x + this.w) * w).roundToInt().coerceIn(0, w), ((y + this.h) * h).roundToInt().coerceIn(0, h)
)

internal data class BenchSignal(val occupied: Boolean, val starLevel: Int?, val confidence: Double)
private fun green(color: Int): Boolean {
    val r = color shr 16 and 255
    val g = color shr 8 and 255
    val b = color and 255
    return g > 135 && g - r > 55 && g - b > 50
}

internal fun scanBenchSlot(pixels: IntArray, w: Int, h: Int, box: NormBox): BenchSignal {
    val rect = box.pixelRect(w, h)
    val minRun = maxOf(8, ((rect.x1 - rect.x0) * .42).roundToInt())
    var best = 0
    var bestX = 0
    var bestY = 0
    var lastLeft = 0
    var lastRight = 0
    var lastY = -2
    for (y in rect.y0 until rect.y1) {
        var left = 0
        var right = 0
        var x = rect.x0
        while (x < rect.x1) {
            if (!green(pixels[y * w + x])) { x++; continue }
            val start = x++
            while (x < rect.x1 && green(pixels[y * w + x])) x++
            if (x - start > right - left) { left = start; right = x }
        }
        val overlap = minOf(right, lastRight) - maxOf(left, lastLeft)
        if (lastY == y - 1 && overlap >= minRun && overlap > best) {
            best = overlap
            bestY = lastY
            bestX = minOf(left, lastLeft)
        }
        if (right - left >= minRun) { lastLeft = left; lastRight = right; lastY = y }
    }
    if (best < minRun) return BenchSignal(false, null, 0.0)
    val colors = IntArray(4)
    val scale = w / 960.0
    for (y in maxOf(0, bestY - maxOf(1, (2 * scale).roundToInt())) until minOf(h, bestY + maxOf(3, (8 * scale).roundToInt()))) {
        for (x in maxOf(0, bestX - maxOf(5, (15 * scale).roundToInt())) until bestX) {
            val p = pixels[y * w + x]
            val r = p shr 16 and 255
            val g = p shr 8 and 255
            val b = p and 255
            when {
                r > 190 && g > 155 && b < 100 -> colors[3]++
                r > 160 && g > 175 && b > 185 && abs(r - b) < 45 -> colors[2]++
                r > 130 && r > g && g > b && r - b > 35 -> colors[1]++
            }
        }
    }
    val star = (1..3).maxByOrNull { colors[it] }?.takeIf { colors[it] >= maxOf(3, (5 * scale * scale).roundToInt()) &&
        colors[it] >= (1..3).filter { other -> other != it }.maxOf { other -> colors[other] } * 1.2 }
    return BenchSignal(true, star, (best.toDouble() / (rect.x1 - rect.x0) + 0.3).coerceAtMost(1.0))
}

internal data class GlowSignal(val gold: Double, val cyan: Double)
internal fun shopGlow(pixels: IntArray, w: Int, h: Int, box: NormBox): GlowSignal {
    val rect = box.pixelRect(w, h)
    val width = rect.x1 - rect.x0
    val height = rect.y1 - rect.y0
    if (width < 10 || height < 10) return GlowSignal(0.0, 0.0)
    var gold = 0
    var cyan = 0
    var count = 0
    for (y in rect.y0 until rect.y0 + (height * .65).toInt()) {
        for (x in rect.x0 until rect.x1) {
            if (y - rect.y0 >= height * .05 && x - rect.x0 >= width * .04 && rect.x1 - x > width * .04) continue
            val color = pixels[y * w + x]
            val r = color shr 16 and 255
            val g = color shr 8 and 255
            val b = color and 255
            if (r > 205 && g > 172 && g - b > 62 && r - g < 75) gold++
            if (g > 192 && b > 205 && minOf(g, b) - r > 54) cyan++
            count++
        }
    }
    return GlowSignal(gold.toDouble() / count, cyan.toDouble() / count)
}

internal fun classifyShopGlow(signal: GlowSignal, peers: List<GlowSignal>): String? {
    if (peers.isEmpty()) return null
    fun baseline(values: List<Double>) = values.sorted()[values.size / 2]
    val gold = signal.gold - baseline(peers.map { it.gold })
    val cyan = signal.cyan - baseline(peers.map { it.cyan })
    return when {
        signal.gold >= .22 && gold >= .14 && gold > cyan -> "upgrade"
        signal.cyan >= .20 && cyan >= .13 -> "pair"
        else -> null
    }
}
