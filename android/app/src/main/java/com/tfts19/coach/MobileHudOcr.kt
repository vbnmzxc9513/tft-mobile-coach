package com.tfts19.coach

import java.text.Normalizer
import java.util.Locale

private fun normalizedHudLabel(text: String): String =
    Normalizer.normalize(text, Normalizer.Form.NFKC).lowercase(Locale.ROOT).filterNot { it.isWhitespace() }

internal fun readShopNames(
    pixels: IntArray, width: Int, height: Int, boxes: Map<Int, NormBox>,
    names: Map<String, String>, recognizer: TraitTextRecognizer,
): Map<Int, String> {
    if (boxes.isEmpty()) return emptyMap()
    val crops = boxes.map { (slot, box) -> slot to box.pixelRect(width, height) }
        .filter { (_, box) -> box.x1 - box.x0 >= 24 && box.y1 - box.y0 >= 10 }
    if (crops.isEmpty()) return emptyMap()

    // Stack labels so neighboring cards can never be joined into one OCR line.
    val atlasWidth = crops.maxOf { (_, box) -> box.x1 - box.x0 } + 12
    val rowHeight = crops.maxOf { (_, box) -> box.y1 - box.y0 } + 14
    val atlasHeight = maxOf(30, rowHeight * crops.size)
    val atlas = IntArray(atlasWidth * atlasHeight) { 0xff10141b.toInt() }
    for ((index, entry) in crops.withIndex()) {
        val box = entry.second
        for (y in box.y0 until box.y1) {
            val source = width * y + box.x0
            val target = atlasWidth * (index * rowHeight + 5 + y - box.y0) + 4
            pixels.copyInto(atlas, target, source, source + box.x1 - box.x0)
        }
    }
    val namesByText = names.entries.groupBy { normalizedHudLabel(it.value) }
    return recognizer.recognizeLines(atlas, atlasWidth, atlasHeight, NormBox(0f, 0f, 1f, 1f))
        .groupBy { (it.top + it.bottom) / 2 / rowHeight }
        .mapNotNull { (index, lines) ->
            val slot = crops.getOrNull(index)?.first ?: return@mapNotNull null
            val ids = lines.mapNotNull { line -> namesByText[normalizedHudLabel(line.text)]?.singleOrNull()?.key }.distinct()
            ids.singleOrNull()?.let { slot to it }
        }.toMap()
}

internal fun readOwnHealth(lines: List<OcrTextLine>, playerName: String): Int? {
    val name = normalizedHudLabel(playerName)
    if (name.length < 2) return null
    fun hp(text: String): Int? = text.trim().toIntOrNull()?.takeIf { it in 0..100 }
    val nameMatches = lines.filter { normalizedHudLabel(it.text) == name }
    val inline = lines.mapNotNull { line ->
        val match = Regex("""^(.+?)\s+(\d{1,3})$""").matchEntire(line.text.trim()) ?: return@mapNotNull null
        if (normalizedHudLabel(match.groupValues[1]) == name) hp(match.groupValues[2]) else null
    }
    // A health number belongs to the named row or its own lower line, before the next player.
    if (nameMatches.size > 1 || inline.size > 1 || inline.isNotEmpty() && nameMatches.isNotEmpty()) return null
    if (inline.size == 1) return inline.single()
    val owner = nameMatches.singleOrNull() ?: return null
    val nameHeight = (owner.bottom - owner.top).coerceAtLeast(4)
    val nextPlayerTop = lines.filter { it.top > owner.bottom && it.text.any(Char::isLetter) }.minOfOrNull { it.top } ?: Int.MAX_VALUE
    return lines.filter { line -> line !== owner && line.left >= owner.left - 3 &&
        line.top >= owner.top - 2 && line.top < nextPlayerTop &&
        (if (line.top < owner.bottom) line.left > owner.left else line.top <= owner.bottom + nameHeight) }
        .mapNotNull { hp(it.text) }.singleOrNull()
}
