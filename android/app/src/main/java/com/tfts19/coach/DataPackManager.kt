package com.tfts19.coach

import android.content.Context
import androidx.core.content.pm.PackageInfoCompat
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.time.format.DateTimeParseException
import java.util.Locale
import java.util.concurrent.TimeUnit

class DataPackManager internal constructor(
    private val filesDir: File,
    private val installedVersionCode: Long = 0,
    private val readAsset: (String) -> ByteArray
) {
    @Suppress("DEPRECATION")
    constructor(context: Context) : this(
        context.filesDir,
        PackageInfoCompat.getLongVersionCode(context.packageManager.getPackageInfo(context.packageName, 0)),
        { assetPath -> context.assets.open(assetPath).use { it.readBytes() } }
    )

    private val http = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .build()

    private val hotDir: File
        get() = File(filesDir, "s19-pack")

    private fun readTextAsset(assetPath: String): String = readAsset(assetPath).toString(Charsets.UTF_8)

    companion object {
        private val packLock = Any()
        private val updateLock = Any()
    }

    private val previousDir get() = File(filesDir, "s19-pack-previous")
    private val bundledPack by lazy { ActivePack(PackManifest(readTextAsset("S19/current.json"))) }

    private data class ActivePack(
        val manifest: PackManifest,
        val hotFiles: Map<String, ByteArray>? = null,
        val hotPackError: String? = null
    )

    private fun getActivePack(): ActivePack {
        return try {
            if (!hotDir.exists() && previousDir.exists()) {
                check(previousDir.renameTo(hotDir)) { "無法復原上一份資料包" }
            }
            if (!hotDir.exists()) return bundledPack

            val manifest = PackManifest(File(hotDir, "current.json").readText(Charsets.UTF_8))
            if (manifest.updated < bundledPack.manifest.updated) return bundledPack

            val hotFiles = manifest.files.values.associateWith { name ->
                File(hotDir, name).readBytes().also { manifest.checkHash(name, it) }
            }
            ActivePack(manifest, hotFiles)
        } catch (e: Exception) {
            bundledPack.copy(hotPackError = e.message ?: "無法讀取熱更新資料包")
        }
    }

    private fun ActivePack.readJson(field: String): JSONObject? {
        val name = manifest.files[field] ?: return null
        val bytes = hotFiles?.getValue(name) ?: readAsset("S19/$name").also { manifest.checkHash(name, it) }
        return JSONObject(bytes.toString(Charsets.UTF_8))
    }

    fun getS19BundleJson(): JSONObject = synchronized(packLock) {
        val pack = getActivePack()
        JSONObject().apply {
            put("current", JSONObject(pack.manifest.raw))
            put("catalog", pack.readJson("catalog"))
            put("rules", pack.readJson("rules"))
            put("comps", pack.readJson("comps"))
        }
    }

    fun getLiveStatsJson(): JSONObject = synchronized(packLock) {
        requireNotNull(getActivePack().readJson("live_stats"))
    }

    fun getCompGuidesJson(): JSONObject = synchronized(packLock) {
        requireNotNull(getActivePack().readJson("comps"))
    }

    fun getVisualFingerprintsJson(): JSONObject? = synchronized(packLock) {
        runCatching { getActivePack().readJson("fingerprints") }.getOrNull()
    }

    fun getVisionConfigJson(): JSONObject? = synchronized(packLock) {
        runCatching { getActivePack().readJson("vision_config") }.getOrNull()
    }

    fun getStatusJson(): JSONObject = synchronized(packLock) {
        getActivePack().statusJson()
    }

    private fun ActivePack.statusJson(): JSONObject {
        val isHot = hotFiles != null
        val current = manifest.json
        val setNum = current.optInt("set", 19)
        val patch = manifest.patch
        return JSONObject().apply {
            put("source", if (isHot) "hot_update" else "bundled")
            put("set", setNum)
            put("setCode", current.optString("set_code", "TFTSet$setNum"))
            put("titleZhTw", current.optString("title_zh_tw", "稜鏡巡演"))
            put("patch", patch)
            put("livePatch", current.optString("live_patch", patch))
            put("dataDragonBuild", current.optString("data_dragon_build", ""))
            put("packVersion", manifest.version)
            put("updatedAt", manifest.updatedAt)
            put("activeDir", if (isHot) hotDir.absolutePath else "assets/S19 (內建快照)")
            put("hotPackError", hotPackError)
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

    fun checkAndHotUpdate(baseUrlRaw: String, force: Boolean): JSONObject = synchronized(updateLock) {
        val baseUrl = baseUrlRaw.trim().trimEnd('/')
        val localPack = synchronized(packLock) { getActivePack() }
        val currentStatus = localPack.statusJson()
        val localManifest = localPack.manifest
        val stagingDir = File(filesDir, "s19-pack-staging")
        try {
            val remoteManifest = PackManifest(fetchString("$baseUrl/current.json"))
            val remoteVersion = remoteManifest.version
            if (remoteManifest.updated < localManifest.updated ||
                (!force && localPack.hotPackError == null && remoteManifest.json.toString() == localManifest.json.toString())) {
                return@synchronized JSONObject().apply {
                    put("status", "up_to_date")
                    put("message", "資料包已是最新版本（${localManifest.version}）")
                    put("pack", currentStatus)
                    put("remotePackVersion", remoteVersion)
                }
            }

            check(stagingDir.deleteRecursively() && stagingDir.mkdirs()) { "無法建立資料包暫存區" }

            File(stagingDir, "current.json").writeText(remoteManifest.raw, Charsets.UTF_8)
            for (name in remoteManifest.files.values) {
                val bytes = fetchBytes("$baseUrl/$name")
                remoteManifest.checkHash(name, bytes)
                JSONObject(bytes.toString(Charsets.UTF_8))
                File(stagingDir, name).writeBytes(bytes)
            }

            synchronized(packLock) {
                if (hotDir.exists()) {
                    check(previousDir.deleteRecursively() && hotDir.renameTo(previousDir)) { "無法備份資料包" }
                }
                if (!stagingDir.renameTo(hotDir)) {
                    if (previousDir.exists()) check(previousDir.renameTo(hotDir))
                    error("無法啟用資料包")
                }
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
        } finally {
            stagingDir.deleteRecursively()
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
            val hasUpdate = isAndroidUpdateAvailable(installedVersionCode, remote.optLong("versionCode"), localSha, remoteSha)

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

    private fun fetchString(url: String): String = fetchBytes(url).toString(Charsets.UTF_8)

    private fun fetchBytes(url: String): ByteArray {
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", "TFT-S19-Coach-Android/0.1.0")
            .build()
        http.newCall(req).execute().use { res ->
            if (!res.isSuccessful) throw RuntimeException("HTTP ${res.code}")
            return res.body?.bytes() ?: throw RuntimeException("Empty response")
        }
    }
}

internal fun isAndroidUpdateAvailable(
    installedVersionCode: Long,
    remoteVersionCode: Long,
    installedSha: String,
    remoteSha: String
): Boolean {
    if (installedVersionCode > 0 && remoteVersionCode > 0) return remoteVersionCode > installedVersionCode
    return installedSha.isNotBlank() && remoteSha.isNotBlank() && !installedSha.equals(remoteSha, ignoreCase = true)
}

private class PackManifest(val raw: String) {
    val json = JSONObject(raw)
    val patch = (json.opt("patch") as? String).orEmpty()
    val version = json.optString("pack_version").ifBlank { "$patch-${json.optString("checked_on")}" }
    val updatedAt = json.optString("updated_at").ifBlank { json.optString("checked_on") }
    val updated: Instant = try {
        Instant.parse(updatedAt)
    } catch (_: DateTimeParseException) {
        LocalDate.parse(updatedAt).atStartOfDay().toInstant(ZoneOffset.UTC)
    }
    private val hashes = json.getJSONObject("sha256")
    val files: Map<String, String> = buildMap {
        require(patch.isNotBlank()) { "資料包缺少版號" }
        val names = mutableSetOf("current.json")
        for ((field, suffix) in fields) {
            val fallback = if (field == "vision_config") "vision-config.json" else "$patch-$suffix.json"
            val name = if (json.has(field)) json.opt(field) as? String
                else fallback.takeIf { field != "vision_config" || hashes.has(it) }
            if (!json.has(field) && name == null) continue
            require(name != null && packFilename.matches(name) &&
                !windowsDevice.matches(name.substringBefore('.')) &&
                names.add(name.lowercase(Locale.ROOT))) { "無效或重複的資料包檔名（$field）" }
            require((hashes.opt(name) as? String)?.matches(sha256) == true) { "$name 缺少有效的 SHA-256" }
            put(field, name)
        }
    }

    fun checkHash(name: String, bytes: ByteArray) {
        val actual = MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it) }
        require(actual.equals(hashes.getString(name), ignoreCase = true)) { "$name SHA-256 不符" }
    }

    companion object {
        private val packFilename = Regex("[A-Za-z0-9][A-Za-z0-9._-]*\\.json")
        private val windowsDevice = Regex("CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]", RegexOption.IGNORE_CASE)
        private val sha256 = Regex("[A-Fa-f0-9]{64}")
        private val fields = mapOf(
            "catalog" to "catalog",
            "rules" to "rules",
            "comps" to "comps",
            "live_stats" to "live-stats",
            "fingerprints" to "fingerprints",
            "vision_config" to "vision-config"
        )
    }
}
