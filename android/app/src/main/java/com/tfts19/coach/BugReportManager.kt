package com.tfts19.coach

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

object BugReportManager {
    private const val MAX_LOGS = 80
    private val logs = ArrayDeque<JSONObject>()

    @Synchronized
    fun appendLog(level: String, message: String) {
        val entry = JSONObject().apply {
            put("at", SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).format(Date()))
            put("level", level)
            put("message", message.take(600))
        }
        logs.addLast(entry)
        while (logs.size > MAX_LOGS) {
            logs.removeFirst()
        }
    }

    @Synchronized
    fun snapshotLogs(): JSONArray {
        val arr = JSONArray()
        logs.forEach { arr.put(it) }
        return arr
    }

    fun getRootDir(context: Context): File {
        val base = context.getExternalFilesDir("bug-reports") ?: File(context.filesDir, "bug-reports")
        if (!base.exists()) base.mkdirs()
        return base
    }

    fun createSnapshot(
        context: Context,
        configStore: ConfigStore,
        dataPackManager: DataPackManager,
        uiState: JSONObject,
        lastDetection: JSONObject?,
        latestFrameBitmap: Bitmap?
    ): JSONObject {
        val now = Date()
        val folderStamp = SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(now)
        val isoStamp = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US).format(now)
        val id = "bug-$folderStamp"
        val reportDir = File(getRootDir(context), id).apply { mkdirs() }

        val screenshotPaths = JSONArray()
        if (latestFrameBitmap != null && !latestFrameBitmap.isRecycled) {
            try {
                val imgFile = File(reportDir, "game-clean.jpg")
                FileOutputStream(imgFile).use { fos ->
                    latestFrameBitmap.compress(Bitmap.CompressFormat.JPEG, 85, fos)
                }
                screenshotPaths.put(imgFile.absolutePath)
            } catch (e: Exception) {
                appendLog("warn", "Android bug snapshot bitmap save failed: ${e.message}")
            }
        }

        // Strictly scrub API keys from config!
        val rawCfg = configStore.load()
        val hasGemini = rawCfg.optString("geminiApiKey", "").trim().isNotEmpty()
        val hasOpenAi = rawCfg.optString("openaiApiKey", "").trim().isNotEmpty()
        val safeCfg = JSONObject(rawCfg.toString()).apply {
            remove("geminiApiKey")
            remove("openaiApiKey")
            put("hasGeminiKey", hasGemini)
            put("hasOpenaiKey", hasOpenAi)
        }

        val dm = context.resources.displayMetrics
        val payload = JSONObject().apply {
            put("id", id)
            put("timestamp", isoStamp)
            put("appBuildInfo", dataPackManager.getBuildInfoJson())
            put("dataPackStatus", dataPackManager.getStatusJson())
            put("system", JSONObject().apply {
                put("platform", "android")
                put("manufacturer", Build.MANUFACTURER)
                put("model", Build.MODEL)
                put("sdkInt", Build.VERSION.SDK_INT)
                put("release", Build.VERSION.RELEASE)
                put("primaryDisplay", JSONObject().apply {
                    put("size", JSONObject().apply {
                        put("width", dm.widthPixels)
                        put("height", dm.heightPixels)
                    })
                    put("scaleFactor", dm.density.toDouble())
                })
            })
            put("configSanitized", safeCfg)
            put("lastDetection", lastDetection ?: JSONObject.NULL)
            put("uiState", uiState)
            put("recentLogs", snapshotLogs())
        }

        val reportJsonFile = File(reportDir, "report.json")
        val summaryFile = File(reportDir, "summary.txt")
        reportJsonFile.writeText(payload.toString(2), Charsets.UTF_8)
        summaryFile.writeText(buildSummaryText(payload), Charsets.UTF_8)

        appendLog("info", "已建立 Android Bug 快照：$id（截圖 ${screenshotPaths.length()} 張）")

        return JSONObject().apply {
            put("id", id)
            put("timestamp", isoStamp)
            put("reportDir", reportDir.absolutePath)
            put("screenshotPaths", screenshotPaths)
            put("reportJsonPath", reportJsonFile.absolutePath)
            put("summaryPath", summaryFile.absolutePath)
            put("message", "已保存 Bug 快照（${screenshotPaths.length()} 張截圖＋去敏診斷 Log）")
        }
    }

    fun tagExisting(context: Context, reportDirPath: String, category: String, note: String?): Boolean {
        val root = getRootDir(context).canonicalFile
        val target = File(reportDirPath).canonicalFile
        if (!target.path.startsWith(root.path + File.separator)) return false
        val jsonFile = File(target, "report.json")
        if (!jsonFile.exists()) return false
        return try {
            val payload = JSONObject(jsonFile.readText(Charsets.UTF_8))
            val ui = payload.optJSONObject("uiState") ?: JSONObject()
            ui.put("category", category)
            if (!note.isNullOrBlank()) ui.put("note", note.trim())
            payload.put("uiState", ui)
            jsonFile.writeText(payload.toString(2), Charsets.UTF_8)
            File(target, "summary.txt").writeText(buildSummaryText(payload), Charsets.UTF_8)
            true
        } catch (_: Exception) {
            false
        }
    }

    fun getLatestReportDir(context: Context): File? {
        val root = getRootDir(context)
        return root.listFiles { f -> f.isDirectory && f.name.startsWith("bug-") }
            ?.maxByOrNull { it.lastModified() }
    }

    fun shareReport(context: Context, specificDirPath: String?): String {
        val targetDir = if (!specificDirPath.isNullOrBlank()) {
            val f = File(specificDirPath)
            if (f.exists() && f.isDirectory) f else getLatestReportDir(context)
        } else {
            getLatestReportDir(context)
        } ?: return "尚無 Bug 快照記錄"

        val uris = ArrayList<Uri>()
        val authority = "${context.packageName}.fileprovider"
        listOf("game-clean.jpg", "summary.txt", "report.json").forEach { name ->
            val file = File(targetDir, name)
            if (file.exists()) {
                uris.add(FileProvider.getUriForFile(context, authority, file))
            }
        }
        if (uris.isEmpty()) return "找不到可分享的快照檔案"

        val intent = Intent(Intent.ACTION_SEND_MULTIPLE).apply {
            type = "*/*"
            putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
            putExtra(Intent.EXTRA_SUBJECT, "TFT S19 Android Bug 快照 (${targetDir.name})")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        val chooser = Intent.createChooser(intent, "分享 TFT S19 Bug 快照與去敏 Log").apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(chooser)
        return targetDir.absolutePath
    }

    private fun buildSummaryText(payload: JSONObject): String {
        val ui = payload.optJSONObject("uiState") ?: JSONObject()
        val sys = payload.optJSONObject("system") ?: JSONObject()
        val disp = sys.optJSONObject("primaryDisplay") ?: JSONObject()
        val sz = disp.optJSONObject("size") ?: JSONObject()
        val pack = payload.optJSONObject("dataPackStatus") ?: JSONObject()
        val det = payload.optJSONObject("lastDetection")

        val sb = StringBuilder()
        sb.appendLine("=== TFT S19 Android 透明教練掛件 Bug 快照 ===")
        sb.appendLine("時間：${payload.optString("timestamp")}")
        sb.appendLine("分類：${ui.optString("category", "未分類")}")
        sb.appendLine("裝置：${sys.optString("manufacturer")} ${sys.optString("model")} (Android ${sys.optString("release")} / API ${sys.optInt("sdkInt")})")
        sb.appendLine("解析度：${sz.optInt("width")}x${sz.optInt("height")} (density=${disp.optDouble("scaleFactor")})")
        sb.appendLine("資料包：${pack.optString("packVersion")} (${pack.optString("livePatch")})")
        sb.appendLine()
        fun shown(field: String): String = if (ui.isNull(field)) "未偵測" else ui.optString(field)
        sb.appendLine("--- 盤面狀態 ---")
        sb.appendLine("階段/回合：階段 ${shown("stageNum")} · ${shown("currentRound")} · Lv${shown("currentLevel")}")
        sb.appendLine("經濟：${shown("currentGold")} 金 (PR ${shown("goldPr")} · ${ui.optString("goldVerdict")})")
        sb.appendLine("血量：${shown("currentHp")}")
        sb.appendLine("備戰區：${ui.optJSONArray("benchUnitIds") ?: "尚未登記"}")
        sb.appendLine("釘選陣容：${if (ui.isNull("pinnedCompId")) "無" else ui.optString("pinnedCompId")}")
        sb.appendLine()
        sb.appendLine("--- 最近一次視覺辨識 ---")
        if (det == null) {
            sb.appendLine("尚無辨識影格（可能為免抓圖模式）")
        } else {
            sb.appendLine("來源：${det.optString("sourceName")} (${det.optLong("scanDurationMs")}ms)")
            val shop = det.optJSONArray("shop")
            if (shop != null) {
                for (i in 0 until shop.length()) {
                    val s = shop.optJSONObject(i) ?: continue
                    val label = if (!s.isNull("championId")) {
                        "${s.optString("name")}(${s.optString("championId")}) conf=${s.optDouble("confidence")} tier=${s.optString("tier")}"
                    } else if (s.optBoolean("empty", false)) {
                        "空位/已買"
                    } else {
                        "未辨識 (conf=${s.optDouble("confidence")})"
                    }
                    sb.appendLine("  商店 #${i + 1}: $label")
                }
            }
        }
        return sb.toString()
    }
}
