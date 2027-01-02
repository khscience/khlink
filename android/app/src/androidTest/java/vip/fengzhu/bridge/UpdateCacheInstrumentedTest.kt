package vip.fengzhu.bridge

import androidx.test.core.app.ApplicationProvider
import java.io.File
import kotlinx.coroutines.runBlocking
import java.security.MessageDigest
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Uses only synthetic bytes in the disposable demo cache. No OS installer or network. */
class UpdateCacheInstrumentedTest {
    @Test
    fun cachedPackageMustMatchTheExactOffer() {
        assumeTrue(BuildConfig.DEMO)
        val app = ApplicationProvider.getApplicationContext<FengzhuApplication>()
        val repo = app.repository
        val bytes = "test upgrade fixture".toByteArray()
        val hash = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        val cached = UpdateInfo("0.4.37", 990507, "https://example.invalid/app.apk", hash)
        val file = File(File(app.cacheDir, "updates"), "fengzhu-codex-${cached.versionCode}.apk")
        file.parentFile!!.mkdirs()
        check(file.createNewFile())
        try {
            file.writeBytes(bytes)
            assertTrue(repo.restoreDownloadedUpdate(cached))
            assertTrue(repo.updateReadyFor(cached.copy(sha256 = hash.uppercase(), url = "https://other.invalid")))
            assertFalse("same name, different build", repo.updateReadyFor(cached.copy(versionCode = 990508)))
            assertFalse("same build, different file", repo.updateReadyFor(cached.copy(sha256 = "0".repeat(64))))
            assertFalse("different name", repo.updateReadyFor(cached.copy(versionName = "0.4.38")))
            assertTrue(repo.updateReadyFor(cached))
            runBlocking {
                assertFalse(repo.installDownloadedUpdate(cached.copy(versionCode = 990508)))
                assertTrue(repo.updateReadyFor(cached))
                file.writeText("changed after validation")
                assertFalse(repo.installDownloadedUpdate(cached))
            }
            assertFalse(repo.updateReadyFor(cached))
            assertFalse(file.exists())
            assertTrue(repo.updateDownload.value is UpdateDownloadState.Failed)
        } finally {
            file.delete()
        }
    }
}
