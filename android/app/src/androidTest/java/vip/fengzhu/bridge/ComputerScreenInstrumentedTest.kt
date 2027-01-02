package vip.fengzhu.bridge

import android.Manifest
import android.app.NotificationManager
import android.content.Intent
import android.os.Build
import android.os.SystemClock
import androidx.core.content.ContextCompat
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID

/** Runs only in the separate demo package; no real account or computer is touched. */
@RunWith(AndroidJUnit4::class)
class ComputerScreenInstrumentedTest {
    @Test fun logoutWithdrawsOldAccountAlertsButKeepsTheUpdateNotice() = runBlocking {
        assumeTrue(BuildConfig.DEMO && InstrumentationRegistry.getArguments().getString("isolatedAvd") == "yes")
        val app = ApplicationProvider.getApplicationContext<FengzhuApplication>()
        if (Build.VERSION.SDK_INT >= 33) InstrumentationRegistry.getInstrumentation().uiAutomation
            .grantRuntimePermission(app.packageName, Manifest.permission.POST_NOTIFICATIONS)
        val repo = app.repository
        repo.recoverSessionOnStartup()
        app.startActivity(Intent(app, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        ContextCompat.startForegroundService(app, Intent(app, BridgeService::class.java))
        fun awaitState(predicate: () -> Boolean): Boolean {
            repeat(50) { if (predicate()) return true else SystemClock.sleep(100) }
            return predicate()
        }
        val manager = app.getSystemService(NotificationManager::class.java)
        val tags = setOf("computer-lock:demo-pc", "thread:demo-task", "codex-question:demo-ask")
        fun alerts() = manager.activeNotifications.filter { it.tag in tags || (it.tag == null && it.id == 1101) }
        try {
            assertTrue(awaitState { repo.codexQuestionNotificationSink != null })
            repo.computerLockNotificationSink!!.invoke("demo-pc", "测试电脑", true)
            repo.threadNotificationSink!!.invoke("demo-task", "测试任务", "已完成", false, ThreadNoticeKind.TERMINAL)
            repo.codexQuestionNotificationSink!!.invoke("demo-ask", "等待回答", "测试问题", true)
            repo.notificationSink!!.invoke("等待输入", "测试审批", true)
            val update = androidx.core.app.NotificationCompat.Builder(app, BridgeService.CHANNEL_EVENTS)
                .setSmallIcon(R.mipmap.ic_launcher).setContentTitle("测试更新").build()
            manager.notify(1201, update)
            assertTrue("alerts should appear before logout", awaitState { alerts().size == 4 })
            repo.logout()
            val cleared = awaitState { alerts().isEmpty() }
            assertTrue("old alerts after logout: " + alerts().map { it.tag ?: it.id }, cleared)
            assertTrue(manager.activeNotifications.any { it.tag == null && it.id == 1201 })
        } finally {
            alerts().forEach { manager.cancel(it.tag, it.id) }
            manager.cancel(1201)
            app.stopService(Intent(app, BridgeService::class.java))
        }
    }

    @Test fun simulatedLockShowsAndDeduplicatesTheRealPhoneNotification() = runBlocking {
        assumeTrue(BuildConfig.DEMO)
        val app = ApplicationProvider.getApplicationContext<FengzhuApplication>()
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        if (Build.VERSION.SDK_INT >= 33) instrumentation.uiAutomation.grantRuntimePermission(app.packageName, Manifest.permission.POST_NOTIFICATIONS)
        val repo = app.repository
        repo.recoverSessionOnStartup()
        val pc = repo.selectedConnectorId.value ?: error("demo computer missing")
        val launch = Intent(app, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        app.startActivity(launch)
        ContextCompat.startForegroundService(app, Intent(app, BridgeService::class.java))
        for (attempt in 0 until 50) {
            if (repo.computerLockNotificationSink != null) break
            SystemClock.sleep(100)
        }
        assertNotNull(repo.computerLockNotificationSink)

        fun send(locked: Boolean?, id: String?, sentAt: Long = System.currentTimeMillis()) {
            val screen = JSONObject().put("supported", true).put("locked", locked ?: JSONObject.NULL)
                .put("keepAwake", false).put("wakeActive", false).put("lockId", id ?: JSONObject.NULL)
            val frame = JSONObject().put("sourceDeviceId", pc).put("createdAt", System.currentTimeMillis())
            val payload = JSONObject().put("connectorId", pc).put("deviceName", "测试电脑").put("sentAt", sentAt).put("screen", screen)
            repo.applyDemoFrame(frame, "connector.presence", null, payload)
        }
        val manager = app.getSystemService(NotificationManager::class.java)
        val tag = "computer-lock:$pc"
        fun notices() = manager.activeNotifications.filter { it.tag == tag }
        fun waitUntil(predicate: () -> Boolean): Boolean {
            repeat(150) { if (predicate()) return true else SystemClock.sleep(100) }
            return predicate()
        }
        val firstId = UUID.randomUUID().toString()
        try {
            send(false, null); send(true, firstId)
            assertTrue("lock notification should arrive", waitUntil { notices().size == 1 })
            assertEquals(true, repo.computerScreens.value[pc]?.locked)
            assertEquals(1, notices().size)
            val whenFirst = notices().single().notification.`when`
            val delayed = System.currentTimeMillis() - 60_000
            send(false, null, delayed)
            assertEquals("late unlock must not cancel a new lock", true, repo.computerScreens.value[pc]?.locked)
            send(null, null); send(true, firstId); SystemClock.sleep(300)
            assertEquals(whenFirst, notices().single().notification.`when`)
            send(false, null)
            assertTrue("unlock should remove the notification", waitUntil { notices().isEmpty() })
            send(true, UUID.randomUUID().toString(), delayed)
            assertEquals("late lock must not replace an unlock", false, repo.computerScreens.value[pc]?.locked)
            SystemClock.sleep(300)
            assertTrue("late lock must not repost a notification", notices().isEmpty())
            send(true, UUID.randomUUID().toString())
            assertTrue("a new lock should generate a new notification", waitUntil { notices().size == 1 })
        } finally {
            send(false, null); app.stopService(Intent(app, BridgeService::class.java))
        }
    }
}
