package com.tfts19.coach

import org.json.JSONArray
import org.json.JSONObject

internal fun rosterFrameSignature(frame: JSONObject): String {
    val result = StringBuilder()
    val shop = frame.optJSONArray("shop") ?: JSONArray()
    for (i in 0 until shop.length()) {
        val slot = shop.getJSONObject(i)
        result.append(slot.optString("championId")).append('/').append(slot.optBoolean("empty"))
            .append('/').append(slot.optString("upgradeHighlight")).append(';')
    }
    val bench = frame.optJSONArray("benchSlots") ?: JSONArray()
    for (i in 0 until bench.length()) {
        val slot = bench.getJSONObject(i)
        result.append(slot.optBoolean("occupied")).append('/').append(slot.optInt("starLevel")).append(';')
    }
    val traits = frame.optJSONArray("activeTraits") ?: JSONArray()
    for (i in 0 until traits.length()) {
        val trait = traits.getJSONObject(i)
        result.append(trait.optString("name")).append('/').append(trait.optInt("count", -1)).append(';')
    }
    return result.append(frame.optBoolean("traitPanelVisible")).append('/').append(frame.optInt("hiddenTraitCount", -1))
        .append('/').append(frame.optBoolean("augmentModalActive")).toString()
}

internal class RosterFrameHistory {
    private val frames = ArrayDeque<JSONObject>()
    private var latestSignature = ""
    private var lastRound = ""
    private var lastLevel = 0
    @Volatile
    var match = 0
        private set

    @Synchronized
    fun append(frame: JSONObject) {
        if (!frame.optBoolean("tftWindowFound") ||
            frame.optLong("timestamp") <= (frames.lastOrNull()?.optLong("timestamp") ?: 0)) return
        val telemetry = frame.optJSONObject("telemetry") ?: JSONObject()
        val round = telemetry.optString("round", "")
        val level = telemetry.optInt("level", 0)
        val stage = lastRound.substringBefore('-').toIntOrNull() ?: 0
        if ((round in setOf("1-1", "1-2", "1-3") && stage >= 3) ||
            (stage >= 2 && lastLevel >= 5 && level in 2..3 &&
                (round in setOf("1-1", "1-2", "1-3") || telemetry.isNull("round")))) {
            frames.clear()
            match++
        }
        if (!telemetry.isNull("round")) lastRound = round
        if (level > 0) lastLevel = level
        val signature = rosterFrameSignature(frame) + telemetry.optString("round") +
            "/" + level + "/" + telemetry.optInt("gold", -1)
        val observation = JSONObject()
        for (key in listOf("timestamp", "tftWindowFound", "shop", "telemetry", "activeTraits", "benchSlots",
            "benchBarVisible", "traitPanelVisible", "hiddenTraitCount", "augmentModalActive")) {
            if (frame.has(key)) observation.put(key, frame.get(key))
        }
        if (signature == latestSignature && frames.lastOrNull()?.has("rosterSync") == false) frames.removeLast()
        latestSignature = signature
        if (frames.size >= 960) frames.removeFirst()
        frames.addLast(observation)
    }

    @Synchronized
    fun markReconciled(frame: JSONObject, raw: String) {
        frames.lastOrNull()?.takeIf { it.optLong("timestamp") == frame.optLong("timestamp") }?.put("rosterSync", raw)
    }

    @Synchronized
    fun attachTo(frame: JSONObject?): JSONObject? = frame?.let {
        val previous = JSONArray()
        for (observation in frames) {
            if (observation.optLong("timestamp") < frame.optLong("timestamp")) previous.put(observation)
        }
        JSONObject(frame.toString()).put("rosterHistory", previous)
    }
}
