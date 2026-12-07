package com.tfts19.coach

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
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

    @Test fun goldReadsLongHookOnesAndRejectsOverlayBoundaries() {
        val box = mobile.getJSONObject("telemetry").getJSONObject("goldBox")
        val pixels = frame()
        val region = area(box)
        for (start in listOf(3, 14)) {
            for (row in 0 until 17) {
                for (column in 5..7) setPixel(pixels, region.x + start + column, region.y + 5 + row, -1)
                if (row < 7) for (column in 0..4) {
                    if (column + row >= 3) setPixel(pixels, region.x + start + column, region.y + 5 + row, -1)
                }
            }
        }
        assertEquals(11, scan(pixels).getJSONObject("telemetry").getInt("gold"))
        for (row in 0 until region.h - 1) for (column in 29..35) {
            setPixel(pixels, region.x + column, region.y + row, -1)
        }
        assertEquals(11, scan(pixels).getJSONObject("telemetry").getInt("gold"))
        for (row in 0 until region.h) for (column in 0..28) {
            setPixel(pixels, region.x + column, region.y + row, 0xff101010.toInt())
        }
        assertTrue(scan(pixels).getJSONObject("telemetry").isNull("gold"))
    }

    @Test fun goldReadsFlatTopThreeWithCentralStrokes() {
        val bounds = area(mobile.getJSONObject("telemetry").getJSONObject("goldBox"))
        val pixels = frame()
        val rows = listOf(
            "01111100", "01111110", "01000001", "00110000", "00110000", "00111100",
            "00011110", "00000111", "00000111", "11010111", "11111110", "01111100"
        )
        rows.forEachIndexed { row, line ->
            line.forEachIndexed { col, value ->
                if (value == '1') setPixel(pixels, bounds.x + 4 + col, bounds.y + 3 + row, -1)
            }
        }
        assertEquals(3, scan(pixels).getJSONObject("telemetry").getInt("gold"))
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
                val maskedTest = id == "DA_Ziggs19"
                for (gy in 0 until 8) for (gx in 0 until 10) {
                    val cell = (gy * 10 + gx) * 3
                    val rgb = if (maskedTest && gx < 5 && gy >= 4) 0xffffe8ff.toInt()
                        else 0xff000000.toInt() or (crop.getInt(cell) shl 16) or (crop.getInt(cell + 1) shl 8) or crop.getInt(cell + 2)
                    for (y in gy * slot.h / 8 until (gy + 1) * slot.h / 8) {
                        for (x in gx * slot.w / 10 until (gx + 1) * slot.w / 10) {
                            setPixel(frame, slot.x + x, slot.y + y, rgb)
                        }
                    }
                }
            }
            val result = scan(frame).getJSONArray("shop")
            assertEquals(result.toString(), ids, (0 until result.length()).map { result.getJSONObject(it).optString("championId") })
        }
    }

    @Test fun ocrRecoversExactShopNamesInMiddleAndRightSlotsWhenPortraitsFail() {
        val slots = mobile.getJSONArray("shopSlots")
        val pixels = frame()
        for (index in listOf(2, 4)) {
            val slot = area(slots.getJSONObject(index))
            for (y in 0 until slot.h) for (x in 0 until slot.w) {
                val color = if ((x * 10 / slot.w + y * 8 / slot.h) % 2 == 0) 0xff202020 else 0xffc0c0c0
                setPixel(pixels, slot.x + x, slot.y + y, color.toInt())
            }
        }
        val before = scan(pixels).getJSONArray("shop")
        for (index in listOf(2, 4)) {
            assertTrue(before.getJSONObject(index).isNull("championId"))
            assertEquals(false, before.getJSONObject(index).getBoolean("empty"))
        }
        val fakeOcr = TraitTextRecognizer { _, _, atlasHeight, _ ->
            listOf(OcrTextLine("希格斯", 6, 18), OcrTextLine("柔依", atlasHeight / 2 + 6, atlasHeight / 2 + 18))
        }
        val withOcr = VisionMatcher({ config }, { fingerprints }, { JSONObject().put("catalog", catalog) }, fakeOcr)
        val after = withOcr.analyzePixels(pixels, width, height, stats, setOf("DA_Ziggs19"), emptySet(),
            0f, 0f, cleanCapture = true).getJSONArray("shop")
        assertEquals("DA_Ziggs19", after.getJSONObject(2).getString("championId"))
        assertEquals(true, after.getJSONObject(2).getBoolean("inPinnedComp"))
        assertEquals("DA_Zoe19", after.getJSONObject(4).getString("championId"))
        assertTrue(after.getJSONObject(3).isNull("championId"))
    }

    @Test fun combatRoundAndHealthUseTheNamedVisiblePlayerRow() {
        val pixels = frame()
        val telemetry = mobile.getJSONObject("telemetry")
        drawText(pixels, telemetry.getJSONObject("combatRoundBox"), "2-7")
        drawText(pixels, telemetry.getJSONObject("goldBox"), "62", noise = true)
        val rows = listOf(
            OcrTextLine("Other", 9, 20, 16), OcrTextLine("100", 23, 32, 52),
            OcrTextLine("阿皮卡丘勃", 42, 54, 12), OcrTextLine("89", 58, 68, 56),
            OcrTextLine("Another", 77, 89, 20), OcrTextLine("74", 92, 103, 56),
        )
        val fakeOcr = TraitTextRecognizer { _, _, _, crop ->
            if (crop.x > .8f) rows else emptyList()
        }
        val withOcr = VisionMatcher({ config }, { fingerprints }, { JSONObject().put("catalog", catalog) }, fakeOcr)
        val frame = withOcr.analyzePixels(pixels, width, height, stats, emptySet(), emptySet(), 0f, 0f, "阿皮卡丘勃")
        assertEquals("2-7", frame.getJSONObject("telemetry").getString("round"))
        assertEquals(62, frame.getJSONObject("telemetry").getInt("gold"))
        assertEquals(89, frame.getJSONObject("telemetry").getInt("hp"))
        assertEquals(null, readOwnHealth(rows, "未顯示的玩家"))
        assertEquals(null, readOwnHealth(rows.filter { it.text != "89" }, "阿皮卡丘勃"))
        assertEquals(78, readOwnHealth(listOf(OcrTextLine("阿皮卡丘勃 78", 10, 24, 12)), "阿皮卡丘勃"))
    }

    @Test fun traitOcrPairsChineseAndEnglishNamesWithCountsAndFoldedRows() {
        val traits = mapOf("v" to "重裝戰士", "a" to "奧術大師", "i" to "IllBeats",
            "t" to "True Damage", "k" to "K/DA", "bit" to "8-Bit", "s" to "Ionic Spark")
        val lines = listOf("重裝戰土", "4 / 6", "IllBeats l/2", "奧術大師", "1", "True Damage 2/3",
            "K/DA", "1/3", "8-Bit 1/2", "Ionic Spark", "1/3", "1+").mapIndexed { i, text ->
            OcrTextLine(text, i * 12, i * 12 + 9)
        }.reversed()
        val panel = parseTraitOcrLines(lines, traits)
        assertTrue(panel.visible)
        assertEquals(1, panel.hiddenTraitCount)
        assertEquals(mapOf("v" to 4, "i" to 1, "a" to 1, "t" to 2, "k" to 1, "bit" to 1, "s" to 1),
            panel.traits.associate { it.id to it.count })
        assertEquals(false, parseTraitOcrLines(lines, traits, itemsVisible = true).visible)
        assertEquals(false, parseTraitOcrLines(listOf(OcrTextLine("未知", 1, 9)), traits).visible)
    }

    @Test fun nineBenchRegionsReadBarsAndCopperSilverGoldBadgesAtCaptureSize() {
        val w = 960
        val h = 442
        val pixels = IntArray(w * h) { 0xff171717.toInt() }
        val boxes = mobile.getJSONArray("benchSlots")
        val colors = listOf(0xffbf8636.toInt(), 0xffd7e6f3.toInt(), 0xfff5d34f.toInt())
        for (i in 0 until boxes.length()) {
            val box = boxes.getJSONObject(i)
            val x0 = (box.getDouble("x") * w).toInt() + 9
            val y0 = (box.getDouble("y") * h).toInt() + 9
            if (i != 4) for (dy in 0..2) for (dx in 0..33) pixels[(y0 + dy) * w + x0 + dx] = 0xff31d34b.toInt()
            for (dy in 0..3) for (dx in 2..9) pixels[(y0 + dy) * w + x0 - dx] = colors[i % 3]
        }
        val observed = matcher.analyzePixels(pixels, w, h, stats, emptySet(), emptySet(), 0f, 0f)
        val bench = observed.getJSONArray("benchSlots")
        assertEquals(9, bench.length())
        assertTrue(observed.getBoolean("benchBarVisible"))
        for (i in 0 until bench.length()) {
            val slot = bench.getJSONObject(i)
            assertEquals(i != 4, slot.getBoolean("occupied"))
            assertEquals(if (i == 4) 0 else i % 3 + 1, slot.optInt("starLevel", 0))
        }
    }

    @Test fun shopGlowRequiresAVisibleIncreaseOverPeerFrames() {
        assertEquals(null, classifyShopGlow(GlowSignal(.30, .0), listOf(GlowSignal(.29, .0), GlowSignal(.28, .0))))
        assertEquals("upgrade", classifyShopGlow(GlowSignal(.45, .05), listOf(GlowSignal(.12, .06), GlowSignal(.08, .03))))
        assertEquals("pair", classifyShopGlow(GlowSignal(.08, .40), listOf(GlowSignal(.1, .05), GlowSignal(.08, .05))))
    }

    private fun paintItemVector(pixels: IntArray, slotBox: JSONObject, vector: IntArray) {
        val region = area(slotBox)
        for (gy in 0 until 10) for (gx in 0 until 10) {
            val cell = (gy * 10 + gx) * 3
            val rgb = 0xff000000.toInt() or (vector[cell] shl 16) or (vector[cell + 1] shl 8) or vector[cell + 2]
            for (y in gy * region.h / 10 until (gy + 1) * region.h / 10) {
                for (x in gx * region.w / 10 until (gx + 1) * region.w / 10) {
                    setPixel(pixels, region.x + x, region.y + y, rgb)
                }
            }
        }
    }

    @Test fun itemBenchRecognizesEmblemsAndArtifactsAndFallsBackOnAmbiguousSpecialItems() {
        val itemSlots = mobile.getJSONArray("itemSlots")
        val itemsFp = fingerprints.getJSONObject("items")
        val itemCategories = fingerprints.getJSONObject("item_categories")
        val componentId = itemCategories.keys().asSequence().first { itemCategories.getString(it) == "component" }
        val emblemId = itemCategories.keys().asSequence().first { itemCategories.getString(it) == "emblem" }
        val artifactId = itemCategories.keys().asSequence().first { itemCategories.getString(it) == "artifact" }

        fun toIntVec(arr: JSONArray) = IntArray(arr.length()) { arr.getInt(it) }
        val sunfireVec = toIntVec(itemsFp.getJSONArray("DA_SunfireCape"))
        val talismanVec = toIntVec(itemsFp.getJSONArray("DA_Item_Artifact_TalismanOfAscension"))
        val ambiguousBlend = IntArray(sunfireVec.size) { idx ->
            (sunfireVec[idx] * 0.55f + talismanVec[idx] * 0.45f).toInt().coerceIn(0, 255)
        }

        val pixels = frame()
        paintItemVector(pixels, itemSlots.getJSONObject(0), toIntVec(itemsFp.getJSONArray(componentId)))
        paintItemVector(pixels, itemSlots.getJSONObject(1), toIntVec(itemsFp.getJSONArray(emblemId)))
        paintItemVector(pixels, itemSlots.getJSONObject(2), toIntVec(itemsFp.getJSONArray(artifactId)))
        paintItemVector(pixels, itemSlots.getJSONObject(3), ambiguousBlend)

        val observed = scan(pixels)
        val detectedItems = observed.getJSONArray("items")
        val lowConfidence = observed.getJSONArray("lowConfidenceItems")

        assertEquals(3, detectedItems.length())
        assertEquals(componentId, detectedItems.getJSONObject(0).getString("itemId"))
        assertEquals("component", detectedItems.getJSONObject(0).getString("category"))
        assertEquals(emblemId, detectedItems.getJSONObject(1).getString("itemId"))
        assertEquals("emblem", detectedItems.getJSONObject(1).getString("category"))
        assertEquals(artifactId, detectedItems.getJSONObject(2).getString("itemId"))
        assertEquals("artifact", detectedItems.getJSONObject(2).getString("category"))

        assertEquals(1, lowConfidence.length())
        assertEquals(3, lowConfidence.getJSONObject(0).getInt("slot"))
        assertEquals("unknown", lowConfidence.getJSONObject(0).getString("status"))
        assertTrue(
            lowConfidence.getJSONObject(0).getString("reason") in
                setOf("cross_category_conflict", "ambiguous_margin", "low_confidence")
        )
    }

    @Test fun realScreenshotsMatchAtNativeAndCaptureSize() {
        val manifestPath = System.getenv("TFT_VISION_SCREENSHOT_MANIFEST")
        assumeTrue("Set TFT_VISION_SCREENSHOT_MANIFEST to enable the real-frame suite", !manifestPath.isNullOrBlank())
        val fixture = File(manifestPath!!).absoluteFile
        val directory = requireNotNull(fixture.parentFile)
        val frames = JSONObject(fixture.readText()).getJSONArray("frames")
        require(frames.length() == 6) { "Expected six real screenshots" }
        val failures = mutableListOf<String>()
        for (index in 0 until frames.length()) {
            val frame = frames.getJSONObject(index)
            val imagePath = File(frame.getString("file"))
            val expected = frame.getJSONObject("expected")
            val expectedTelemetry = expected.getJSONObject("telemetry")
            val expectedShop = expected.getJSONObject("shop")
            require(expectedTelemetry.length() + expectedShop.length() > 0)
            val sizes = frame.getJSONObject("sizes")
            for (label in listOf("native", "capture")) {
                val image = sizes.getJSONObject(label)
                val width = image.getInt("width")
                val height = image.getInt("height")
                if (label == "capture") require(maxOf(width, height) <= 960)
                val rgb = directory.resolve(image.getString("rgb")).readBytes()
                require(rgb.size == width * height * 3)
                val pixels = IntArray(width * height) { index ->
                    val base = index * 3
                    0xff000000.toInt() or ((rgb[base].toInt() and 255) shl 16) or
                        ((rgb[base + 1].toInt() and 255) shl 8) or (rgb[base + 2].toInt() and 255)
                }
                val observed = matcher.analyzePixels(pixels, width, height, stats, emptySet(), emptySet(), 0f, 0f)
                val actualTelemetry = observed.getJSONObject("telemetry")
                for (field in expectedTelemetry.keys()) {
                    val wanted = expectedTelemetry.get(field)
                    val actual = actualTelemetry.get(field)
                    if (wanted != actual) failures.add("${imagePath.name} $label $field: expected $wanted, got $actual")
                }
                for (slot in expectedShop.keys()) {
                    val wanted = expectedShop.get(slot)
                    val actual = observed.getJSONArray("shop").getJSONObject(slot.toInt()).get("championId")
                    if (wanted != actual) failures.add("${imagePath.name} $label slot $slot: expected $wanted, got $actual")
                }
            }
        }
        assertTrue(failures.joinToString("\n"), failures.isEmpty())
    }

}
