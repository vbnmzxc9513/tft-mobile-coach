package com.tfts19.coach

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.view.View
import org.json.JSONObject

/**
 * Permanently click-through transparent Canvas HUD mounted above TFT Mobile.
 * Draws floating Tier / Core / Transition badges over recognized shop cards and augment choices,
 * plus optional red calibration rectangles when showBoxes is toggled on.
 */
class HudOverlayView(context: Context) : View(context) {
    private var latestFrame: JSONObject? = null
    private var showBoxes = false
    private val density = context.resources.displayMetrics.density

    private val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
    }
    private val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 1.6f * density
    }
    private val guideBoxPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        color = Color.argb(215, 251, 113, 133)
        strokeWidth = 2f * density
    }
    private val titlePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        textSize = 11.5f * density
        typeface = Typeface.DEFAULT_BOLD
    }
    private val tmpRect = RectF()
    private val subPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.rgb(203, 213, 225)
        textSize = 9.5f * density
    }

    private fun showShopLabel(frame: JSONObject, slot: JSONObject): Boolean =
        !slot.isNull("championId") && (!frame.optBoolean("lockedCompActive", false) ||
            slot.optBoolean("inPinnedComp", false) || slot.optBoolean("inTransitionPick", false))

    fun hasDrawableContent(frame: JSONObject?, showCalibrationBoxes: Boolean): Boolean {
        if (frame == null) return false
        if (showCalibrationBoxes) return true
        if (frame.optBoolean("augmentModalActive", false)) return true
        val shop = frame.optJSONArray("shop")
        if (shop != null) {
            for (i in 0 until shop.length()) {
                val slot = shop.optJSONObject(i) ?: continue
                if (showShopLabel(frame, slot)) return true
            }
        }
        return false
    }

    fun updateFrame(frame: JSONObject?, showCalibrationBoxes: Boolean) {
        latestFrame = frame
        showBoxes = showCalibrationBoxes
        postInvalidate()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val frame = latestFrame ?: return
        val w = width.toFloat()
        val h = height.toFloat()
        if (w <= 0f || h <= 0f) return

        val shop = frame.optJSONArray("shop")
        if (shop != null) {
            for (i in 0 until shop.length()) {
                val slot = shop.optJSONObject(i) ?: continue
                val box = slot.optJSONObject("box") ?: continue
                val bx = box.optDouble("x", 0.0).toFloat() * w
                val by = box.optDouble("y", 0.0).toFloat() * h
                val bw = box.optDouble("w", 0.0).toFloat() * w
                val bh = box.optDouble("h", 0.0).toFloat() * h

                if (showBoxes) {
                    canvas.drawRect(bx - 3f * density, by - 3f * density, bx + bw + 3f * density, by + bh + 3f * density, guideBoxPaint)
                }

                if (!showShopLabel(frame, slot)) continue
                val tier = slot.optString("tier", "B")
                val inPinned = slot.optBoolean("inPinnedComp", false)
                val inTransition = slot.optBoolean("inTransitionPick", false)
                val unlockable = slot.optBoolean("unlockable", false)
                val avgPlace = slot.optDouble("avgPlace", 4.5)
                val winRate = slot.optDouble("winRate", 12.5)

                val accentColor = when {
                    inPinned -> Color.rgb(245, 196, 81)      // Gold: pinned comp core
                    inTransition -> Color.rgb(34, 211, 238)  // Cyan: transition / item holder
                    tier == "S" -> Color.rgb(245, 196, 81)
                    tier == "A" -> Color.rgb(52, 211, 153)
                    else -> Color.rgb(148, 163, 184)
                }

                val tagText = when {
                    inPinned -> "★ 必買 ($tier)"
                    inTransition -> "⚡ 過渡 ($tier)"
                    unlockable -> "$tier 🔓解鎖"
                    else -> "$tier 級"
                }
                val subText = "#${"%.2f".format(avgPlace)} · 勝${"%.0f".format(winRate)}%"

                val pillH = 30f * density
                // TFT Mobile shop sits at the TOP of the screen (by < 25% height): place badge right BELOW the full card!
                // PC-style bottom shop: place badge right ABOVE the card.
                val isTopShop = by < h * 0.25f
                val pillTop = if (isTopShop) {
                    (by + bh * 1.82f + 4f * density).coerceAtMost(h - pillH - 4f * density)
                } else {
                    (by - pillH - 4f * density).coerceAtLeast(4f * density)
                }
                tmpRect.set(bx, pillTop, bx + bw, pillTop + pillH)

                bgPaint.color = when {
                    inPinned -> Color.argb(238, 48, 34, 8)
                    inTransition -> Color.argb(234, 8, 38, 54)
                    else -> Color.argb(222, 11, 15, 27)
                }
                borderPaint.color = accentColor
                canvas.drawRoundRect(tmpRect, 8f * density, 8f * density, bgPaint)
                canvas.drawRoundRect(tmpRect, 8f * density, 8f * density, borderPaint)

                titlePaint.color = accentColor
                canvas.drawText(tagText, tmpRect.left + 6f * density, tmpRect.top + 13f * density, titlePaint)
                canvas.drawText(subText, tmpRect.left + 6f * density, tmpRect.top + 25f * density, subPaint)
            }
        }

        val augActive = frame.optBoolean("augmentModalActive", false)
        val augments = frame.optJSONArray("augments")
        if (augActive && augments != null) {
            for (i in 0 until augments.length()) {
                val aug = augments.optJSONObject(i) ?: continue
                val box = aug.optJSONObject("box") ?: continue
                val bx = box.optDouble("x", 0.0).toFloat() * w
                val by = box.optDouble("y", 0.0).toFloat() * h
                val bw = box.optDouble("w", 0.0).toFloat() * w
                val bh = box.optDouble("h", 0.0).toFloat() * h

                if (showBoxes) {
                    canvas.drawRect(bx - 3f * density, by - 3f * density, bx + bw + 3f * density, by + bh + 3f * density, guideBoxPaint)
                }
                if (aug.isNull("augmentId")) continue

                val name = aug.optString("name", "")
                val tier = if (aug.isNull("editorialTier")) "—" else aug.optString("editorialTier", "—")
                val rarity = aug.optString("rarityLabel", "")

                val pillW = maxOf(bw * 1.9f, 118f * density)
                val cx = bx + bw / 2f
                val pillH = 30f * density
                val pillTop = (by - pillH - 6f * density).coerceAtLeast(4f * density)
                tmpRect.set(cx - pillW / 2f, pillTop, cx + pillW / 2f, pillTop + pillH)

                bgPaint.color = Color.argb(228, 17, 14, 38)
                borderPaint.color = Color.rgb(167, 139, 250)
                canvas.drawRoundRect(tmpRect, 8f * density, 8f * density, bgPaint)
                canvas.drawRoundRect(tmpRect, 8f * density, 8f * density, borderPaint)

                titlePaint.color = Color.rgb(245, 196, 81)
                canvas.drawText("$tier 級 · $rarity", tmpRect.left + 7f * density, tmpRect.top + 13f * density, titlePaint)
                canvas.drawText(name.take(10), tmpRect.left + 7f * density, tmpRect.top + 25f * density, subPaint)
            }
        }

        if (showBoxes) {
            val traits = frame.optJSONArray("activeTraits")
            if (traits != null) {
                for (i in 0 until traits.length()) {
                    val tr = traits.optJSONObject(i) ?: continue
                    val box = tr.optJSONObject("box") ?: continue
                    val bx = box.optDouble("x", 0.0).toFloat() * w
                    val by = box.optDouble("y", 0.0).toFloat() * h
                    val bw = box.optDouble("w", 0.0).toFloat() * w
                    val bh = box.optDouble("h", 0.0).toFloat() * h
                    canvas.drawRect(bx - 3f * density, by - 3f * density, bx + bw + 3f * density, by + bh + 3f * density, guideBoxPaint)
                }
            }
        }
    }
}
