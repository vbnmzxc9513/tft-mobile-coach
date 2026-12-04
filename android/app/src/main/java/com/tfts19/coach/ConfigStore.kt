package com.tfts19.coach

import android.content.Context
import org.json.JSONObject

class ConfigStore(context: Context) {
    private val secrets = CoachSecrets(context)
    private val prefs = context.getSharedPreferences("tft_s19_coach_config", Context.MODE_PRIVATE)
    private var cached: JSONObject? = null

    companion object {
        private val keyFields = listOf("geminiApiKey", "openaiApiKey")
        private const val SAVED_KEY = "••••••••"
        private const val KEY_JSON = "overlay_config_json"
        const val DEFAULT_DATA_PACK_BASE_URL =
            "https://raw.githubusercontent.com/vbnmzxc9513/tft-mobile-coach/main/S19"
    }

    private fun defaultJson(): JSONObject = JSONObject().apply {
        put("provider", "gemini")
        put("geminiApiKey", "")
        put("geminiModel", "gemini-2.5-flash")
        put("openaiApiKey", "")
        put("openaiBaseUrl", "https://api.openai.com/v1")
        put("openaiModel", "gpt-4o-mini")
        put("opacity", 0.68)
        put("autoSendOnHotkey", true)
        put("alwaysOnTop", true)
        put("autoScanEnabled", true)
        put("scanIntervalMs", 2000)
        put("showOnScreenHud", true)
        put("lowSpecMode", true)
        put("pinnedCompId", JSONObject.NULL)
        put("calibration", JSONObject().apply {
            put("shopYOffset", 0.0)
            put("augmentYOffset", 0.0)
            put("showBoxes", false)
        })
        put("autoUpdateDataPack", true)
        put("dataPackBaseUrl", DEFAULT_DATA_PACK_BASE_URL)
        put("autoCheckAppUpdate", true)
    }

    @Synchronized
    fun load(): JSONObject {
        cached?.let { return JSONObject(it.toString()) }
        val base = defaultJson()
        val raw = prefs.getString(KEY_JSON, null)
        val loaded = if (raw == null) {
            base
        } else {
            try {
                mergeInto(base, JSONObject(raw))
            } catch (_: Exception) {
                base
            }
        }
        var migrated = false
        for (field in keyFields) {
            val legacy = loaded.optString(field)
            if (legacy.isNotEmpty() && legacy != SAVED_KEY) {
                secrets.write(field, legacy)
                migrated = true
            }
            loaded.put(field, if (secrets.contains(field)) SAVED_KEY else "")
        }
        if (migrated) check(prefs.edit().putString(KEY_JSON, loaded.toString()).commit())
        cached = loaded
        return JSONObject(loaded.toString())
    }

    @Synchronized
    fun loadForAi(): JSONObject = load().apply {
        val field = if (optString("provider") == "openai") "openaiApiKey" else "geminiApiKey"
        put(field, secrets.read(field))
    }

    @Synchronized
    fun savePartial(partial: JSONObject): JSONObject {
        val current = load()
        val changes = JSONObject(partial.toString())
        for (field in keyFields) {
            if (!changes.has(field)) continue
            val value = changes.getString(field)
            if (value != SAVED_KEY) secrets.write(field, value)
            changes.put(field, if (secrets.contains(field)) SAVED_KEY else "")
        }
        val merged = mergeInto(current, changes)
        cached = JSONObject(merged.toString())
        prefs.edit().putString(KEY_JSON, merged.toString()).apply()
        return merged
    }

    @Synchronized
    fun updateCalibration(calPartial: JSONObject): JSONObject {
        val current = load()
        val cal = current.optJSONObject("calibration") ?: JSONObject()
        val keys = calPartial.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            cal.put(k, calPartial.get(k))
        }
        current.put("calibration", cal)
        cached = JSONObject(current.toString())
        prefs.edit().putString(KEY_JSON, current.toString()).apply()
        return current
    }

    private fun mergeInto(target: JSONObject, source: JSONObject): JSONObject {
        val keys = source.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            if (k == "calibration" && source.optJSONObject(k) != null) {
                val targetCal = target.optJSONObject(k) ?: JSONObject()
                val srcCal = source.getJSONObject(k)
                val ck = srcCal.keys()
                while (ck.hasNext()) {
                    val sub = ck.next()
                    targetCal.put(sub, srcCal.get(sub))
                }
                target.put(k, targetCal)
            } else {
                target.put(k, source.get(k))
            }
        }
        return target
    }
}
