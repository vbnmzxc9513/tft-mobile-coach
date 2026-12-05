package com.tfts19.coach

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONObject

class ConfigStore(context: Context) {
    private val secrets = CoachSecrets(context)
    private val prefs = context.getSharedPreferences("tft_s19_coach_config", Context.MODE_PRIVATE)
    private var cached: JSONObject? = null
    private val pendingLegacyKeys = mutableMapOf<String, String>()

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
        put("autoVlmRosterSync", false)
        put("playerName", "")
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
            val legacy = loaded.opt(field) as? String ?: ""
            if (legacy.isNotEmpty() && legacy != SAVED_KEY) {
                try {
                    secrets.write(field, legacy)
                    migrated = true
                } catch (_: Exception) {
                    pendingLegacyKeys[field] = legacy
                }
            }
            loaded.put(field, savedKeyMarker(field))
        }
        if (migrated) persist(loaded).commit()
        cached = loaded
        return JSONObject(loaded.toString())
    }

    @Synchronized
    fun loadForAi(): JSONObject = load().apply {
        val field = if (optString("provider") == "openai") "openaiApiKey" else "geminiApiKey"
        pendingLegacyKeys[field]?.let { savePartial(JSONObject().put(field, it)) }
        val value = secrets.read(field)
        check(value != null) {
            "暫時無法讀取已儲存的 API Key。請解鎖裝置再試一次，或到設定重新輸入。"
        }
        put(field, value)
    }

    @Synchronized
    fun savePartial(partial: JSONObject): JSONObject {
        val current = load()
        val changes = JSONObject(partial.toString())
        for (field in keyFields) {
            if (!changes.has(field)) continue
            val value = changes.opt(field) as? String
            if (value != null && value != SAVED_KEY) {
                try {
                    secrets.write(field, value)
                } catch (_: Exception) {
                    error("無法安全儲存 API Key。請解鎖裝置後再試一次。")
                }
                pendingLegacyKeys.remove(field)
            }
            changes.put(field, savedKeyMarker(field))
        }
        val merged = mergeInto(current, changes)
        cached = JSONObject(merged.toString())
        persist(merged).apply()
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
        persist(current).apply()
        return current
    }

    private fun savedKeyMarker(field: String): String =
        if (secrets.contains(field) || field in pendingLegacyKeys) SAVED_KEY else ""

    private fun persist(config: JSONObject): SharedPreferences.Editor {
        val stored = JSONObject(config.toString())
        for ((field, value) in pendingLegacyKeys) stored.put(field, value)
        return prefs.edit().putString(KEY_JSON, stored.toString())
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
