package com.tfts19.coach

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class VisionMatcherTest {
    private val root = generateSequence(File("").absoluteFile) { it.parentFile }
        .map { File(it, "S19") }.first { File(it, "current.json").isFile }
    private fun read(name: String) = JSONObject(File(root, name).readText())
    private val manifest = read("current.json")
    private val config = read(manifest.getString("vision_config"))
    private val fingerprints = read(manifest.getString("fingerprints"))
    private val stats = read(manifest.getString("live_stats"))
    private val catalog = read(manifest.getString("catalog"))
    private val matcher = VisionMatcher({ config }, { fingerprints }, { JSONObject().put("catalog", catalog) })
    private val mobile = config.getJSONObject("android_landscape")
    private val glyphs = config.getJSONObject("digitTemplates").getJSONObject("glyphs")
    private val width = 1280
    private val height = 590

    private data class Area(val x: Int, val y: Int, val w: Int, val h: Int)

    private fun area(box: JSONObject): Area {
        val scale = mobile.getDouble("targetAspect").toFloat() / (width.toFloat() / height)
        val x = box.getDouble("x").toFloat()
        val xProjected = when (box.optString("anchor")) {
            "left" -> x * scale
            "right" -> 1f - (1f - x) * scale
            "center" -> .5f + (x - .5f) * scale
            else -> x
        }
        return Area((xProjected * width).toInt(), (box.getDouble("y").toFloat() * height).toInt(),
            (box.getDouble("w").toFloat() * scale * width).toInt(), (box.getDouble("h").toFloat() * height).toInt())
    }

    private fun frame() = IntArray(width * height) { 0xff101010.toInt() }
    private fun setPixel(pixels: IntArray, x: Int, y: Int, color: Int) {
        pixels[y * width + x] = color
    }
    private fun scan(pixels: IntArray) = matcher.analyzePixels(pixels, width, height, stats, emptySet(), emptySet(), 0f, 0f)

    private fun drawText(pixels: IntArray, box: JSONObject, text: String, noise: Boolean = false) {
        val region = area(box)
        var start = region.x + if (noise) 5 else 2
        val top = region.y + 1
        if (noise) for (row in 3..6) for (col in 0..1) setPixel(pixels, region.x + col, top + row, -1)
        for (digit in text) {
            if (digit == '-') {
                for (y in 5..6) for (x in 0..3) setPixel(pixels, start + x, top + y, -1)
                start += 6
                continue
            }
            val glyph = when (digit) {
                '1' -> JSONArray(listOf(
                    0,255,0, 255,255,0, 255,255,0, 0,255,0, 0,255,0, 0,255,0,
                    0,255,0, 0,255,0, 0,255,0, 0,255,0, 0,255,0, 255,255,255
                ))
                else -> glyphs.getJSONArray(digit.toString())
            }
            val columns = if (digit == '1') 3 else 8
            for (y in 0 until 12) for (x in 0 until columns) {
                if (glyph.getInt(y * columns + x) > 128) setPixel(pixels, start + x, top + y, -1)
            }
            start += columns + 2
        }
    }

    @Test fun stageOneAndLaterRoundsReadFromTheirOwnRegion() {
        val telemetry = mobile.getJSONObject("telemetry")
        val rounds = telemetry.getJSONArray("roundBoxes")
        val cases = listOf(
            Triple("1-3", 2, 3), Triple("1-4", 3, 11), Triple("2-2", 3, 11),
            Triple("2-7", 4, 29), Triple("3-3", 5, 47), Triple("4-3", 6, 3)
        )
        for ((round, level, gold) in cases) {
            val frame = frame()
            drawText(frame, rounds.getJSONObject(if (round.startsWith("1-")) 1 else 0), round)
            drawText(frame, telemetry.getJSONObject("levelBox"), level.toString())
            drawText(frame, telemetry.getJSONObject("goldBox"), gold.toString(), noise = true)
            val result = scan(frame).getJSONObject("telemetry")
            assertEquals(round, result.getString("round"))
            assertEquals("level at $round", level, result.getInt("level"))
            assertEquals("gold at $round", gold, result.getInt("gold"))
        }
        assertTrue(scan(frame()).getJSONObject("telemetry").isNull("round"))
    }

    @Test fun mobileShopMasksThreeTraitRowsAndMatchesBothPortraitCrops() {
        val slots = mobile.getJSONArray("shopSlots")
        val originalShop = listOf("DA_Sett19", "DA_Lillia19", "DA_Kayn19", "DA_Varus19", "DA_Olaf19")
        for (ids in listOf(originalShop, listOf("DA_Ziggs19") + originalShop.drop(1))) {
            val frame = frame()
            for ((index, id) in ids.withIndex()) {
                val slot = area(slots.getJSONObject(index))
                val crop = fingerprints.getJSONObject(
                    if (id == "DA_Ziggs19") "champions_mobile_alt" else "champions_mobile"
                ).getJSONArray(id)
                val insetX = (slot.w * .03f).toInt()
                val insetY = (slot.h * .03f).toInt()
                val innerW = (slot.w * .94f).toInt()
                val innerH = (slot.h * .94f).toInt()
                for (y in 0 until slot.h) for (x in 0 until slot.w) {
                    if (x < 2 || y < 2) setPixel(frame, slot.x + x, slot.y + y, 0xffff90d0.toInt())
                }
                for (gy in 0 until 8) for (gx in 0 until 10) {
                    val cell = (gy * 10 + gx) * 3
                    val rgb = if (gx < 5 && gy >= 4) 0xffffe8ff.toInt()
                        else 0xff000000.toInt() or (crop.getInt(cell) shl 16) or (crop.getInt(cell + 1) shl 8) or crop.getInt(cell + 2)
                    for (y in gy * innerH / 8 until (gy + 1) * innerH / 8) {
                        for (x in gx * innerW / 10 until (gx + 1) * innerW / 10) {
                            setPixel(frame, slot.x + insetX + x, slot.y + insetY + y, rgb)
                        }
                    }
                }
            }
            val result = scan(frame).getJSONArray("shop")
            assertEquals(result.toString(), ids, (0 until result.length()).map { result.getJSONObject(it).optString("championId") })
        }
    }
}
