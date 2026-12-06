package com.tfts19.coach

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class OverlayAppearanceTest {
    @Test fun hudAndPanelTogetherStayBelowThePlatformLimit() {
        for (maximum in listOf(0.4f, 0.8f, 1f)) {
            val appearance = OverlayAppearance(maximum)
            for (opacity in listOf(0.25f, 0.68f, 1f)) {
                val panel = appearance.panelAlpha(opacity, clickThrough = true)
                val combined = 1f - (1f - appearance.hudAlpha) * (1f - panel)
                assertTrue("Combined opacity $combined exceeds $maximum", combined <= maximum)
                assertEquals(opacity, appearance.panelAlpha(opacity, clickThrough = false), 0f)
            }
        }
    }

    @Test fun versionsWithoutObscuringLimitsKeepTheExistingOpacity() {
        val appearance = OverlayAppearance(null)
        assertEquals(1f, appearance.hudAlpha, 0f)
        assertEquals(0.8f, appearance.panelAlpha(1f, clickThrough = true), 0f)
    }
}
