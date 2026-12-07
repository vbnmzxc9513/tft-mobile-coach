package com.tfts19.coach

import android.media.projection.MediaProjection
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Coordinates optional background VLM roster reconciliation on stage starts or when
 * an untracked bench unit persists without an observed shop purchase.
 */
internal class RosterSyncController(
    private val scope: CoroutineScope,
    private val configStore: ConfigStore,
    private val dataPackManager: DataPackManager,
    private val aiClient: AiCoachClient,
    private val isProjectionActive: (MediaProjection) -> Boolean,
    private val onReconciled: (MediaProjection, Int, String, String) -> Unit
) {
    private val rosterSyncBusy = AtomicBoolean(false)
    private var rosterMatch = -1
    private var rosterSyncCount = 0
    private var rosterSyncLast = 0L
    private var rosterSyncRound = ""
    private val untrackedBench = mutableMapOf<Int, Long>()
    private var priorOccupied = emptySet<Int>()
    private var lastRosterShop: JSONArray? = null

    fun maybeSync(
        frame: JSONObject,
        cfg: JSONObject,
        snap: CapturedFrame,
        projection: MediaProjection,
        currentMatch: Int
    ) {
        if (!cfg.optBoolean("autoVlmRosterSync") || frame.optBoolean("augmentModalActive")) return
        val key = if (cfg.optString("provider") == "openai") "openaiApiKey" else "geminiApiKey"
        if (cfg.optString(key).isBlank()) return
        if (rosterMatch != currentMatch) {
            rosterMatch = currentMatch
            rosterSyncCount = 0
            rosterSyncRound = ""
            untrackedBench.clear()
            priorOccupied = emptySet()
            lastRosterShop = null
        }
        val telemetry = frame.optJSONObject("telemetry") ?: return
        val round = telemetry.optString("round")
        if (!round.matches(Regex("""[1-9]-[1-7]"""))) return
        val timestamp = frame.optLong("timestamp")
        val atStageStart = round in setOf("2-1", "3-1", "4-1", "5-1") && round != rosterSyncRound
        val bench = frame.optJSONArray("benchSlots") ?: JSONArray()
        val occupied = (0 until bench.length()).filter { bench.getJSONObject(it).optBoolean("occupied") }.toSet()
        val previous = priorOccupied
        if (occupied.isNotEmpty()) priorOccupied = occupied
        val oldShop = lastRosterShop
        val currentShop = frame.optJSONArray("shop") ?: JSONArray()
        lastRosterShop = currentShop
        val observedPurchase = oldShop != null && (0 until currentShop.length()).any { i ->
            currentShop.getJSONObject(i).optBoolean("empty") && oldShop.optJSONObject(i)?.isNull("championId") == false
        }
        if (occupied.isNotEmpty()) {
            val dropped = untrackedBench.keys.filter { it !in occupied }
            val added = occupied - previous
            val movedAt = if (occupied.size == previous.size && dropped.size == 1 && added.size == 1)
                untrackedBench[dropped.single()] else null
            dropped.forEach(untrackedBench::remove)
            if (!observedPurchase) for (slot in added) untrackedBench[slot] = movedAt ?: timestamp
        }
        val unknownReady = occupied.any { slot -> untrackedBench[slot]?.let { timestamp - it > 4000 } == true }
        if ((!atStageStart && !unknownReady) || rosterSyncCount >= 3 ||
            timestamp - rosterSyncLast <= 45_000 || !rosterSyncBusy.compareAndSet(false, true)) return

        val match = rosterMatch
        val signature = rosterFrameSignature(frame)
        rosterSyncRound = round
        rosterSyncCount++
        rosterSyncLast = timestamp
        untrackedBench.clear()

        scope.launch {
            try {
                val config = configStore.loadForAi()
                if (!isProjectionActive(projection) || !config.optBoolean("autoVlmRosterSync") || config.optString(key).isBlank()) {
                    return@launch
                }
                val champions = dataPackManager.getS19BundleJson().getJSONObject("catalog").getJSONArray("champions")
                val names = (0 until champions.length()).joinToString("、") { i ->
                    val unit = champions.getJSONObject(i)
                    unit.getString("name") + "=" + unit.getString("id")
                }
                val image = snap.toJpegDataUrl(quality = 78)
                val prompt = "只辨識自己棋盤與備戰區。備戰區由左到右，不確定或被遮擋就留空或省略。只回傳 JSON：" +
                    """{"board":[{"id":"合法ID","stars":1}],"bench":[{"id":"合法ID","stars":1}]}""" +
                    "。合法名稱與 ID：$names"
                val payload = JSONObject().put("mode", "roster_sync")
                    .put("messages", JSONArray().put(JSONObject().put("text", prompt).put("imageDataUrl", image)))
                if (!isProjectionActive(projection)) return@launch
                val result = aiClient.askCoach(config, payload)
                onReconciled(projection, match, signature, result)
            } catch (_: Exception) {
                // Local roster tracking continues when an optional reconciliation fails.
            } finally {
                rosterSyncBusy.set(false)
            }
        }
    }
}
