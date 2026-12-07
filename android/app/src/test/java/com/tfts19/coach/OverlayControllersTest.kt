package com.tfts19.coach

import android.view.WindowManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class OverlayControllersTest {
    @Test fun captureDimsDownscaleLargeLandscapeAndStayEven() {
        val (w, h) = ScreenCaptureController.computeCaptureDims(2400, 1080)
        assertEquals(960, w)
        assertEquals(432, h)
        assertEquals(0, w % 2)
        assertEquals(0, h % 2)
    }

    @Test fun captureDimsPreserveSmallScreensWithMinimumFloor() {
        val (w, h) = ScreenCaptureController.computeCaptureDims(800, 360)
        assertEquals(800, w)
        assertEquals(360, h)

        val (minW, minH) = ScreenCaptureController.computeCaptureDims(200, 100)
        assertEquals(320, minW)
        assertEquals(180, minH)
    }

    @Test fun panelFlagsKeepDefaultNonFocusableAndClickThroughNonTouchable() {
        val defaultFlags = OverlayWindowController.computePanelFlags(clickThrough = false, focusable = false)
        assertTrue((defaultFlags and WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE) != 0)
        assertTrue((defaultFlags and WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL) != 0)
        assertTrue((defaultFlags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE) == 0)

        val focusableFlags = OverlayWindowController.computePanelFlags(clickThrough = false, focusable = true)
        assertTrue((focusableFlags and WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE) == 0)
        assertTrue((focusableFlags and WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL) != 0)

        val clickThroughFlags = OverlayWindowController.computePanelFlags(clickThrough = true, focusable = true)
        assertTrue((clickThroughFlags and WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE) != 0)
        assertTrue((clickThroughFlags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE) != 0)
    }

    @Test fun panelSizeAdaptsToLandscapeAndPortrait() {
        val (landW, landH) = OverlayWindowController.computePanelSize(2400, 1080, 3f)
        assertEquals(1104, landW)
        assertEquals(993, landH)

        val (portW, portH) = OverlayWindowController.computePanelSize(1080, 2400, 3f)
        assertEquals(1015, portW)
        assertEquals((2400 * 0.78f).toInt(), portH)
    }

    @Test fun bubbleClampKeepsUnlockPillInsideSafeBoundsAfterRotation() {
        val (safeX, safeY) = OverlayWindowController.clampBubblePosition(
            x = 2200, y = 1200, screenWidth = 1080, screenHeight = 2400, density = 3f, forceSafeTopLeft = true
        )
        assertEquals(42, safeX)
        assertEquals(132, safeY)

        val (clampedX, clampedY) = OverlayWindowController.clampBubblePosition(
            x = 2200, y = 2500, screenWidth = 1080, screenHeight = 2400, density = 3f, forceSafeTopLeft = false
        )
        assertEquals(1080 - 390, clampedX)
        assertEquals(2400 - 192, clampedY)
    }
}
