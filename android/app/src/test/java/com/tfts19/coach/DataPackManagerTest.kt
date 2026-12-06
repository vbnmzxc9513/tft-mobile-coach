package com.tfts19.coach

import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okio.Buffer
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.security.MessageDigest
import java.util.Collections

class DataPackManagerTest {
    @Test fun anOlderPublicReleaseIsNotOfferedAsAnUpdateToACandidate() {
        assertFalse(isAndroidUpdateAvailable(21, 20, "candidate", "release"))
        assertFalse(isAndroidUpdateAvailable(21, 21, "candidate", "different-commit"))
        assertTrue(isAndroidUpdateAvailable(21, 22, "same-commit", "same-commit"))
        assertTrue(isAndroidUpdateAvailable(21, 0, "legacy-local", "legacy-remote"))
    }
    @get:Rule val temp = TemporaryFolder()

    private val suffixes = linkedMapOf(
        "catalog" to "catalog",
        "rules" to "rules",
        "comps" to "comps",
        "live_stats" to "live-stats",
        "fingerprints" to "fingerprints",
        "vision_config" to "vision-config"
    )

    private class Fixture(val manifest: JSONObject, val contents: MutableMap<String, ByteArray>) {
        fun bytes(name: String) = if (name == "current.json") manifest.toString().toByteArray() else contents[name]
    }

    private fun fixture(patch: String, date: String, legacy: Boolean = false, vision: Boolean = true): Fixture {
        val hashes = JSONObject()
        val manifest = JSONObject().put("set", 19).put("patch", patch)
            .put(if (legacy) "checked_on" else "updated_at", date).put("sha256", hashes)
        val contents = mutableMapOf<String, ByteArray>()
        for ((field, suffix) in suffixes) {
            if (field == "vision_config" && !vision) continue
            val name = when {
                !legacy -> "snapshot-$suffix-$patch.json"
                field == "vision_config" -> "vision-config.json"
                else -> "$patch-$suffix.json"
            }
            val bytes = JSONObject().put("marker", "$patch/$field").toString().toByteArray()
            if (!legacy) manifest.put(field, name)
            hashes.put(name, MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) })
            contents[name] = bytes
        }
        return Fixture(manifest, contents)
    }

    private fun manager(files: File, bundle: Fixture): DataPackManager = DataPackManager(files) { path ->
        require(path.startsWith("S19/"))
        requireNotNull(bundle.bytes(path.removePrefix("S19/"))) { "Unexpected bundled asset $path" }
    }

    private fun serve(fixture: Fixture, test: (String, List<String>) -> Unit) {
        val requests = Collections.synchronizedList(mutableListOf<String>())
        MockWebServer().use { server ->
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    val name = request.path.orEmpty().removePrefix("/")
                    requests.add(name)
                    val bytes = fixture.bytes(name) ?: return MockResponse().setResponseCode(404)
                    return MockResponse().setBody(Buffer().write(bytes))
                }
            }
            test(server.url("/").toString(), requests)
        }
    }

    private fun assertPack(manager: DataPackManager, patch: String, vision: Boolean = true) {
        val bundle = manager.getS19BundleJson()
        assertEquals(patch, bundle.getJSONObject("current").getString("patch"))
        for (field in listOf("catalog", "rules", "comps")) {
            assertEquals("$patch/$field", bundle.getJSONObject(field).getString("marker"))
        }
        assertEquals("$patch/live_stats", manager.getLiveStatsJson().getString("marker"))
        assertEquals("$patch/fingerprints", manager.getVisualFingerprintsJson()?.getString("marker"))
        if (vision) {
            assertEquals("$patch/vision_config", manager.getVisionConfigJson()?.getString("marker"))
        } else {
            assertNull(manager.getVisionConfigJson())
        }
    }

    @Test fun manifestNamesDriveBundledReadsDownloadAndRestart() {
        val bundle = fixture("19.2", "2026-12-06T08:00:00Z")
        val newer = fixture("19.3", "2026-12-07T08:00:00Z")
        val files = temp.newFolder()
        val manager = manager(files, bundle)
        assertPack(manager, "19.2")
        serve(newer) { url, requests ->
            val result = manager.checkAndHotUpdate(url, false)
            assertEquals(result.toString(), "updated", result.getString("status"))
            assertEquals("hot_update", result.getJSONObject("pack").getString("source"))
            assertEquals(setOf("current.json") + newer.contents.keys, requests.toSet())
            assertEquals(requests.toSet().size, requests.size)
        }
        assertPack(manager(files, bundle), "19.3")
    }

    @Test fun oldManifestDerivesSignedNamesAndMayOmitVisionConfig() {
        val bundle = fixture("19.2", "2026-12-06T08:00:00Z")
        val manager = manager(temp.newFolder(), bundle)
        for ((patch, date, vision) in listOf(Triple("19.3", "2026-12-07", false), Triple("19.4", "2026-12-08", true))) {
            val legacy = fixture(patch, date, legacy = true, vision = vision)
            serve(legacy) { url, requests ->
                val result = manager.checkAndHotUpdate(url, false)
                assertEquals(result.toString(), "updated", result.getString("status"))
                assertEquals(setOf("current.json") + legacy.contents.keys, requests.toSet())
            }
            assertPack(manager, patch, vision)
        }
    }

    @Test fun malformedManifestsStopBeforeAnyFilesAreDownloaded() {
        val bundle = fixture("19.2", "2026-12-06T08:00:00Z")
        val manager = manager(temp.newFolder(), bundle)
        val invalid = listOf(
            "../rules.json", "dir\\rules.json", "%2Fescape.json", "Current.json", "CON.json",
            "SNAPSHOT-CATALOG-19.3.json", "snapshot-catalog-19.3.json", "rules.json\n", "", JSONObject.NULL
        )
        for (filename in invalid) {
            val remote = fixture("19.3", "2026-12-07T08:00:00Z")
            remote.manifest.put("rules", filename)
            serve(remote) { url, requests ->
                assertEquals("error", manager.checkAndHotUpdate(url, false).getString("status"))
                assertEquals(listOf("current.json"), requests.toList())
            }
        }
        val missing = fixture("19.3", "2026-12-07T08:00:00Z")
        missing.manifest.remove("comps")
        serve(missing) { url, requests ->
            assertEquals("error", manager.checkAndHotUpdate(url, false).getString("status"))
            assertEquals(listOf("current.json"), requests.toList())
        }
        assertPack(manager, "19.2")
    }

    @Test fun interruptedAndCorruptedPacksNeverMixWithBundledFiles() {
        val bundle = fixture("19.2", "2026-12-06T08:00:00Z")
        val active = fixture("19.3", "2026-12-07T08:00:00Z")
        val files = temp.newFolder()
        val manager = manager(files, bundle)
        serve(active) { url, _ -> assertEquals("updated", manager.checkAndHotUpdate(url, false).getString("status")) }

        val next = fixture("19.4", "2026-12-08T08:00:00Z")
        next.contents.remove(next.manifest.getString("vision_config"))
        serve(next) { url, _ -> assertEquals("error", manager.checkAndHotUpdate(url, false).getString("status")) }
        assertFalse(File(files, "s19-pack-staging").exists())
        assertPack(manager, "19.3")

        val hot = File(files, "s19-pack")
        assertTrue(hot.renameTo(File(files, "s19-pack-previous")))
        assertPack(manager(files, bundle), "19.3")
        val fingerprints = File(hot, active.manifest.getString("fingerprints"))
        fingerprints.writeBytes(requireNotNull(bundle.bytes(bundle.manifest.getString("fingerprints"))))
        assertPack(manager, "19.2")
        val status = manager.getStatusJson()
        assertEquals("bundled", status.getString("source"))
        assertTrue(status.getString("hotPackError").contains("SHA-256"))

        serve(bundle) { url, _ -> assertEquals("updated", manager.checkAndHotUpdate(url, false).getString("status")) }
        assertFalse(manager.getStatusJson().has("hotPackError"))
        assertPack(manager, "19.2")
    }
}
