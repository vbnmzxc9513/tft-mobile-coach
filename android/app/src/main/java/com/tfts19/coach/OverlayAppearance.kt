package com.tfts19.coach

import kotlin.math.sqrt

internal class OverlayAppearance(maximumObscuringOpacity: Float?) {
    // Leave room for rounding when Android combines the two overlay windows.
    private val touchOpacityLimit = maximumObscuringOpacity?.times(0.99f)
    val hudAlpha = touchOpacityLimit?.let { 1f - sqrt(1f - it) } ?: 1f

    fun panelAlpha(opacity: Float, clickThrough: Boolean): Float {
        val alpha = opacity.coerceIn(0.25f, 1f)
        if (!clickThrough) return alpha
        val requested = (alpha * 0.8f).coerceAtLeast(0.25f)
        val limit = touchOpacityLimit ?: return requested
        // The full-screen HUD can be visible underneath the panel at any time.
        return minOf(requested, (limit - hudAlpha) / (1f - hudAlpha))
    }
}
