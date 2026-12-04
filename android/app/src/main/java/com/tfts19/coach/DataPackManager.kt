package com.tfts19.coach

import android.content.Context
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.util.concurrent.TimeUnit

class DataPackManager(private val context: Context) {
    private val http = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .build()

    private val hotDir: File
        get() = File(context.filesDir, "s19-pack")

    private fun readTextAsset(assetPath: String): String {
        return context.assets.open(assetPath).bufferedReader(Charsets.UTF_8).use { it.readText() }
    }

    private fun hasCompleteHotPack(): Boolean {
        val currentFile = File(hotDir, "current.json")
        if (!currentFile.exists()) return false
        return try {
            val cur = JSONObject(currentFile.readText(Charsets.UTF_8))
            val required = listOf(
                cur.optString("catalog", "19.1-catalog.json"),
                cur.optString("rules", "19.1-rules.json"),
                cur.optString("comps", "19.1-comps.json"),
                cur.optString("live_stats", "19.1-live-stats.json"),
                cur.optString("fingerprints", "19.1-fingerprints.json")
            )
            required.all { File(hotDir, it).exists() }
        } catch (_: Exception) {
            false
        }
    }

    private fun readPackFile(fileName: String): String {
        val hotFile = File(hotDir, fileName)
        if (hasCompleteHotPack() && hotFile.exists()) {
            return hotFile.readText(Charsets.UTF_8)
        }
        return readTextAsset("S19/$fileName")
    }

    fun getCurrentManifest(): JSONObject = JSONObject(readPackFile("current.json"))

    fun getS19BundleJson(): JSONObject {
        val current = getCurrentManifest()
        val catalogFile = current.optString("catalog", "19.1-catalog.json")
        val rulesFile = current.optString("rules", "19.1-rules.json")
        val compsFile = current.optString("comps", "19.1-comps.json")

        return JSONObject().apply {
            put("current", current)
            put("catalog", JSONObject(readPackFile(catalogFile)))
            put("rules", JSONObject(readPackFile(rulesFile)))
            put("comps", JSONObject(readPackFile(compsFile)))
        }
    }

    fun getLiveStatsJson(): JSONObject {
        val current = getCurrentManifest()
        val liveStatsFile = current.optString("live_stats", "19.1-live-stats.json")
        return JSONObject(readPackFile(liveStatsFile))
    }

    fun getVisualFingerprintsJson(): JSONObject? {
        return try {
            val current = getCurrentManifest()
            val fpFile = current.optString("fingerprints", "19.1-fingerprints.json")
            JSONObject(readPackFile(fpFile))
        } catch (_: Exception) {
            null
        }
    }

    fun getVisionConfigJson(): JSONObject? {
        return try {
            val current = getCurrentManifest()
            val cfgFile = current.optString("vision_config", "vision-config.json")
            JSONObject(readPackFile(cfgFile))
        } catch (_: Exception) {
            null
        }
    }

    fun getStatusJson(): JSONObject {
        val isHot = hasCompleteHotPack()
        val current = getCurrentManifest()
        val setNum = current.optInt("set", 19)
        val patch = current.optString("patch", "19.1")
        return JSONObject().apply {
            put("source", if (isHot) "hot_update" else "bundled")
            put("set", setNum)
            put("setCode", current.optString("set_code", "TFTSet$setNum"))
            put("titleZhTw", current.optString("title_zh_tw", "稜鏡巡演"))
            put("patch", patch)
            put("livePatch", current.optString("live_patch", patch))
            put("dataDragonBuild", current.optString("data_dragon_build", ""))
            put("packVersion", current.optString("pack_version", "$patch-${current.optString("checked_on", "")}"))
            put("updatedAt", current.optString("updated_at", current.optString("checked_on", "")))
            put("activeDir", if (isHot) hotDir.absolutePath else "assets/S19 (內建快照)")
        }
    }

    fun getBuildInfoJson(): JSONObject {
        return try {
            JSONObject(readTextAsset("build-info.json"))
        } catch (_: Exception) {
            JSONObject().apply {
                put("appVersion", "0.1.0")
                put("gitSha", "android")
                put("builtAt", "")
                put("repo", "vbnmzxc9513/tft-mobile-coach")
                put("releaseTag", "latest-android")
                put("exeName", "TFT-S19-Coach-Android.apk")
                put("isPortableExe", false)
                put("portableExePath", JSONObject.NULL)
            }
        }
    }

    fun checkAndHotUpdate(baseUrlRaw: String, force: Boolean): JSONObject {
        val baseUrl = baseUrlRaw.trim().trimEnd('/')
        val currentStatus = getStatusJson()
        val localVersion = currentStatus.optString("packVersion", "")
        return try {
            val remoteManifestRaw = fetchString("$baseUrl/current.json")
            val remoteManifest = JSONObject(remoteManifestRaw)
            val remoteVersion = remoteManifest.optString("pack_version", "")
            if (!force && remoteVersion.isNotBlank() && remoteVersion == localVersion) {
                return JSONObject().apply {
                    put("status", "up_to_date")
                    put("message", "資料包已是最新版本（$localVersion）")
                    put("pack", currentStatus)
                    put("remotePackVersion", remoteVersion)
                }
            }

            val fileNames = mutableListOf(
                remoteManifest.optString("catalog", "19.1-catalog.json"),
                remoteManifest.optString("rules", "19.1-rules.json"),
                remoteManifest.optString("comps", "19.1-comps.json"),
                remoteManifest.optString("live_stats", "19.1-live-stats.json"),
                remoteManifest.optString("fingerprints", "19.1-fingerprints.json")
            )
            val visionCfgFile = remoteManifest.optString("vision_config", "")
            if (visionCfgFile.isNotBlank()) fileNames.add(visionCfgFile)
            val uniqueFiles = fileNames.distinct()

            val stagingDir = File(context.filesDir, "s19-pack-staging")
            stagingDir.deleteRecursively()
            stagingDir.mkdirs()

            File(stagingDir, "current.json").writeText(remoteManifestRaw, Charsets.UTF_8)
            for (name in uniqueFiles) {
                val content = fetchString("$baseUrl/$name")
                JSONObject(content) // validate valid JSON
                File(stagingDir, name).writeText(content, Charsets.UTF_8)
            }

            hotDir.deleteRecursively()
            if (!stagingDir.renameTo(hotDir)) {
                stagingDir.copyRecursively(hotDir, overwrite = true)
                stagingDir.deleteRecursively()
            }

            val nextStatus = getStatusJson()
            JSONObject().apply {
                put("status", "updated")
                put("message", "已熱更新資料包至 $remoteVersion（免重裝 APK）")
                put("pack", nextStatus)
                put("remotePackVersion", remoteVersion)
            }
        } catch (e: Exception) {
            JSONObject().apply {
                put("status", "error")
                put("message", "資料包更新檢查失敗：${e.message ?: "網路錯誤"}")
                put("pack", currentStatus)
            }
        }
    }

    fun checkApkUpdate(): JSONObject {
        val local = getBuildInfoJson()
        val repo = local.optString("repo", "vbnmzxc9513/tft-mobile-coach")
        val releaseTag = "latest-android"
        val metaUrl = "https://github.com/$repo/releases/download/$releaseTag/latest-android-meta.json"
        val releasePage = "https://github.com/$repo/releases/tag/$releaseTag"

        return try {
            val raw = fetchString(metaUrl)
            val remote = JSONObject(raw)
            val remoteSha = remote.optString("gitSha", "")
            val localSha = local.optString("gitSha", "")
            val hasUpdate = remoteSha.isNotBlank() && localSha.isNotBlank() &&
                !remoteSha.equals(localSha, ignoreCase = true)

            JSONObject().apply {
                put("status", if (hasUpdate) "update_available" else "up_to_date")
                put(
                    "message",
                    if (hasUpdate) "發現 GitHub 新版 Android APK（$remoteSha），請點「下載頁」安裝更新！"
                    else "Android APK 已是最新版本（$localSha）"
                )
                put("local", local)
                put("remote", JSONObject().apply {
                    put("appVersion", remote.optString("appVersion", "0.1.0"))
                    put("gitSha", remoteSha)
                    put("builtAt", remote.optString("builtAt", ""))
                    put("exeName", remote.optString("apkName", "TFT-S19-Coach-Android.apk"))
                    put("sizeBytes", remote.optLong("sizeBytes", 0L))
                    put("sha256", remote.optString("sha256", ""))
                    put("releaseUrl", remote.optString("releaseUrl", releasePage))
                    put("downloadUrl", remote.optString("downloadUrl", releasePage))
                })
            }
        } catch (e: Exception) {
            JSONObject().apply {
                put("status", "error")
                put("message", "檢查新版 APK 失敗：${e.message ?: "請確認網路連線"}")
                put("local", local)
            }
        }
    }

    private fun fetchString(url: String): String {
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", "TFT-S19-Coach-Android/0.1.0")
            .build()
        http.newCall(req).execute().use { res ->
            if (!res.isSuccessful) throw RuntimeException("HTTP ${res.code}")
            return res.body?.string() ?: throw RuntimeException("Empty response")
        }
    }
}
