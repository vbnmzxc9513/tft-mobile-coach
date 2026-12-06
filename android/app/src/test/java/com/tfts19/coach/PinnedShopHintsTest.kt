package com.tfts19.coach

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PinnedShopHintsTest {
    private fun shopFrame() = JSONObject("""{"shop":[{"championId":"carry"},{"championId":"tank"}]}""")

    @Test fun persistedCompShowsItsBuildUnitsBeforeThePanelOpens() {
        val liveComp = JSONObject("""{"builds":[{"championId":"carry"}],"units":["carry","tank"]}""")
        val frame = shopFrame()
        applyPinnedShopHints(frame, "pinned", pinnedShopUnits(liveComp, null), null)

        assertTrue(frame.getBoolean("lockedCompActive"))
        val shop = frame.getJSONArray("shop")
        assertTrue(shop.getJSONObject(0).getBoolean("inPinnedComp"))
        assertFalse(shop.getJSONObject(1).getBoolean("inPinnedComp"))
    }

    @Test fun savedGuideResolvesCarryAndTankWithCoreFallback() {
        val guide = JSONObject("""{
            "carries":[{"champion_id":"carry"}],"tanks":[{"champion_id":"tank"}],"core_units":["later"]
        }""")
        assertEquals(setOf("carry", "tank"), pinnedShopUnits(null, guide))
        assertEquals(setOf("later"), pinnedShopUnits(null, JSONObject("""{"core_units":["later"]}""")))
    }

    @Test fun currentPlanMaySuppressHighlightsAndOldPlanCannotOverrideANewPin() {
        val frame = shopFrame()
        val shop = frame.getJSONArray("shop")
        val core = shop.getJSONObject(0)
        val transition = shop.getJSONObject(1)
        val blocked = PinnedShopHints("old", false, setOf("tank"))
        applyPinnedShopHints(frame, "old", setOf("carry"), blocked)
        assertFalse(core.getBoolean("inPinnedComp"))
        assertFalse(transition.getBoolean("inTransitionPick"))

        applyPinnedShopHints(frame, "new", setOf("carry"), blocked)
        assertTrue(core.getBoolean("inPinnedComp"))
        assertFalse(transition.getBoolean("inTransitionPick"))

        applyPinnedShopHints(frame, "new", setOf("carry"), PinnedShopHints("new", true, setOf("tank")))
        assertTrue(transition.getBoolean("inTransitionPick"))

        applyPinnedShopHints(frame, null, emptySet(), null)
        assertFalse(frame.getBoolean("lockedCompActive"))
        assertFalse(core.getBoolean("inPinnedComp"))
        assertFalse(transition.getBoolean("inTransitionPick"))
    }
}
