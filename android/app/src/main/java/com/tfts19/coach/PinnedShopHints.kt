package com.tfts19.coach

import org.json.JSONArray
import org.json.JSONObject

internal data class PinnedShopHints(val compId: String?, val allowed: Boolean, val transitionIds: Set<String>)

internal fun findComp(comps: JSONArray?, compId: String): JSONObject? {
    if (comps == null) return null
    for (i in 0 until comps.length()) {
        val comp = comps.optJSONObject(i) ?: continue
        if (comp.optString("id") == compId) return comp
    }
    return null
}

internal fun pinnedShopUnits(liveComp: JSONObject?, guide: JSONObject?): Set<String> {
    return when {
        liveComp != null -> liveComp.optJSONArray("builds").unitIds("championId")
            .ifEmpty { liveComp.optJSONArray("units").unitIds() }
        guide != null -> (guide.optJSONArray("carries").unitIds("champion_id") +
            guide.optJSONArray("tanks").unitIds("champion_id"))
            .ifEmpty { guide.optJSONArray("core_units").unitIds() }
        else -> emptySet()
    }
}

internal fun applyPinnedShopHints(frame: JSONObject, compId: String?, pinnedUnits: Set<String>, hints: PinnedShopHints?) {
    val activeHints = hints?.takeIf { it.compId == compId }
    val locked = compId != null && pinnedUnits.isNotEmpty()
    val enabled = locked && activeHints?.allowed != false
    val transitions = activeHints?.transitionIds.orEmpty()
    frame.put("lockedCompActive", locked)
    val shop = frame.optJSONArray("shop") ?: return
    for (i in 0 until shop.length()) {
        val slot = shop.optJSONObject(i) ?: continue
        val id = slot.optString("championId")
        slot.put("inPinnedComp", enabled && id in pinnedUnits)
        slot.put("inTransitionPick", enabled && id !in pinnedUnits && id in transitions)
    }
}

internal fun JSONArray?.unitIds(field: String? = null): Set<String> = buildSet {
    val rows = this@unitIds ?: return@buildSet
    for (i in 0 until rows.length()) {
        val value = if (field == null) rows.opt(i) else rows.optJSONObject(i)?.opt(field)
        if (value is String && value.isNotBlank()) add(value)
    }
}
