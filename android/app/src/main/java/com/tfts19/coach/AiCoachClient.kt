package com.tfts19.coach

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

class AiCoachClient {
    private val http = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(45, TimeUnit.SECONDS)
        .build()

    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    fun testConnection(config: JSONObject): String {
        val provider = config.optString("provider", "gemini")
        return if (provider == "openai") {
            val apiKey = config.optString("openaiApiKey", "").trim()
            if (apiKey.isEmpty()) throw IllegalStateException("尚未填入 OpenAI 相容 API Key（免填仍可使用所有自動偵測與定陣功能）。")
            val model = config.optString("openaiModel", "gpt-4o-mini").trim()
            val baseUrl = config.optString("openaiBaseUrl", "https://api.openai.com/v1").trim().trimEnd('/')
            callOpenAi(baseUrl, apiKey, model, "請只回覆：TFT S19 Android 連線成功", null)
        } else {
            val apiKey = config.optString("geminiApiKey", "").trim()
            if (apiKey.isEmpty()) throw IllegalStateException("尚未填入 Gemini API Key（免填仍可使用所有自動偵測與定陣功能）。")
            val model = config.optString("geminiModel", "gemini-2.5-flash").trim()
            callGemini(apiKey, model, "請只回覆：TFT S19 Android 連線成功", null)
        }
    }

    fun askCoach(config: JSONObject, payload: JSONObject): String {
        val provider = config.optString("provider", "gemini")
        val messages = payload.optJSONArray("messages") ?: JSONArray()
        val lastMsg = if (messages.length() > 0) messages.optJSONObject(messages.length() - 1) else null
        val userText = lastMsg?.optString("text", "") ?: "請給我這回合建議"
        val imageDataUrl = lastMsg?.optString("imageDataUrl", "")?.takeIf { it.startsWith("data:image/") }

        val rosterSync = payload.optString("mode") == "roster_sync"
        if (rosterSync && (!config.optBoolean("autoVlmRosterSync") || imageDataUrl == null)) {
            throw IllegalStateException("尚未開啟自動 AI 對帳。")
        }
        val ctx = if (rosterSync) userText else buildString {
            appendLine("你是聯盟戰棋 TFT S19 繁體中文專業教練，回答精簡、可立刻操作（最多 6 行重點）。")
            val stage = payload.optString("stageContext", "")
            if (stage.isNotBlank()) appendLine("目前盤面：$stage")
            val detected = payload.optString("detectedSummary", "")
            if (detected.isNotBlank()) appendLine("即時辨識：$detected")
            val pinned = payload.optString("pinnedCompSummary", "")
            if (pinned.isNotBlank()) appendLine("釘選陣容：$pinned")
            val rag = payload.optString("ragContext", "")
            if (rag.isNotBlank()) {
                appendLine("--- 本機結構化 RAG 證據 ---")
                appendLine(rag.take(2600))
            }
            appendLine("--- 玩家問題 ---")
            appendLine(userText)
        }

        return if (provider == "openai") {
            val apiKey = config.optString("openaiApiKey", "").trim()
            if (apiKey.isEmpty()) throw IllegalStateException("請先至設定頁填入 API Key。")
            val model = config.optString("openaiModel", "gpt-4o-mini").trim()
            val baseUrl = config.optString("openaiBaseUrl", "https://api.openai.com/v1").trim().trimEnd('/')
            callOpenAi(baseUrl, apiKey, model, ctx, imageDataUrl, rosterSync)
        } else {
            val apiKey = config.optString("geminiApiKey", "").trim()
            if (apiKey.isEmpty()) throw IllegalStateException("請先至設定頁填入 Gemini API Key。")
            val model = config.optString("geminiModel", "gemini-2.5-flash").trim()
            callGemini(apiKey, model, ctx, imageDataUrl, rosterSync)
        }
    }

    private fun callGemini(apiKey: String, model: String, prompt: String, imageDataUrl: String?, rosterSync: Boolean = false): String {
        val parts = JSONArray().apply {
            put(JSONObject().put("text", prompt))
            if (imageDataUrl != null) {
                val comma = imageDataUrl.indexOf(',')
                if (comma > 0) {
                    val mime = imageDataUrl.substring(5, imageDataUrl.indexOf(';')).ifBlank { "image/jpeg" }
                    val b64 = imageDataUrl.substring(comma + 1)
                    put(JSONObject().put("inlineData", JSONObject().apply {
                        put("mimeType", mime)
                        put("data", b64)
                    }))
                }
            }
        }
        val body = JSONObject().apply {
            put("contents", JSONArray().put(JSONObject().apply {
                put("role", "user")
                put("parts", parts)
            }))
        }
        val url = "https://generativelanguage.googleapis.com/v1beta/models/$model:generateContent?key=$apiKey"
        val req = Request.Builder().url(url).post(body.toString().toRequestBody(jsonMedia)).build()
        val call = http.newCall(req)
        if (rosterSync) call.timeout().timeout(20, TimeUnit.SECONDS)
        call.execute().use { res ->
            val raw = res.body?.string() ?: ""
            if (!res.isSuccessful) throw RuntimeException("Gemini HTTP ${res.code}: ${raw.take(200)}")
            val root = JSONObject(raw)
            val cand = root.optJSONArray("candidates")?.optJSONObject(0)
            val contentParts = cand?.optJSONObject("content")?.optJSONArray("parts")
            val text = contentParts?.optJSONObject(0)?.optString("text", "") ?: ""
            return text.ifBlank { "AI 未回傳內容，請再試一次。" }
        }
    }

    private fun callOpenAi(baseUrl: String, apiKey: String, model: String, prompt: String, imageDataUrl: String?, rosterSync: Boolean = false): String {
        val content: Any = if (imageDataUrl != null) {
            JSONArray().apply {
                put(JSONObject().put("type", "text").put("text", prompt))
                put(JSONObject().put("type", "image_url").put("image_url", JSONObject().put("url", imageDataUrl)))
            }
        } else {
            prompt
        }
        val body = JSONObject().apply {
            put("model", model)
            put("messages", JSONArray().put(JSONObject().apply {
                put("role", "user")
                put("content", content)
            }))
        }
        val req = Request.Builder()
            .url("$baseUrl/chat/completions")
            .header("Authorization", "Bearer $apiKey")
            .post(body.toString().toRequestBody(jsonMedia))
            .build()
        val call = http.newCall(req)
        if (rosterSync) call.timeout().timeout(20, TimeUnit.SECONDS)
        call.execute().use { res ->
            val raw = res.body?.string() ?: ""
            if (!res.isSuccessful) throw RuntimeException("OpenAI HTTP ${res.code}: ${raw.take(200)}")
            val root = JSONObject(raw)
            val msg = root.optJSONArray("choices")?.optJSONObject(0)?.optJSONObject("message")
            return msg?.optString("content", "")?.ifBlank { "AI 未回傳內容。" } ?: "AI 未回傳內容。"
        }
    }
}
