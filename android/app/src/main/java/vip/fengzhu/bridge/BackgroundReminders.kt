package vip.fengzhu.bridge

/** A missing start is common after standby. Only a real, fresh completion can
 * substitute for it. Re-indexing, silence and old replay pages are not proof. */
internal fun recoverCompletionNotice(
    status: String, quiet: Boolean, fromEvent: Boolean, eventAt: Long, now: Long,
    newCompletion: Boolean, observedRunning: Boolean, readAt: Long,
): Boolean = fromEvent && !quiet && status.equals("completed", ignoreCase = true) &&
    (newCompletion || observedRunning) && eventAt > maxOf(0L, readAt) &&
    eventAt <= now + 60_000 && !isStaleStatusEvent(eventAt, now)

// Short replies are still replies. Let a confirmed end settle briefly, but
// keep the longer window for errors that the agent might recover from.
internal fun reminderDelayMs(status: String, elapsedMs: Long, confirmed: Boolean): Long? = when {
    status == "completed" && confirmed -> 1_500L
    status != "failed" && elapsedMs < 3_000L -> null
    else -> 20_000L
}

// ColorOS can freeze even an exempt foreground service. Android's standard
// battery permission cannot attest to the separate per-app vendor switch.
internal fun needsPowerGuide(brand: String, manufacturer: String) =
    listOf(brand, manufacturer).any { it.lowercase() in setOf("oppo", "oneplus", "realme", "oplus") }

internal val showPowerGuide by lazy { needsPowerGuide(android.os.Build.BRAND, android.os.Build.MANUFACTURER) }
internal const val POWER_GUIDE = "锁屏后收不到消息？请在「耗电管理」选择「完全允许后台行为」，可能增加耗电。"

internal enum class EventAlerts { APP_DISABLED, CHANNEL_DISABLED, SILENT, ENABLED }

internal fun eventAlerts(appEnabled: Boolean, importance: Int?): EventAlerts = when {
    !appEnabled -> EventAlerts.APP_DISABLED
    importance == 0 -> EventAlerts.CHANNEL_DISABLED
    importance != null && importance in 1..2 -> EventAlerts.SILENT
    else -> EventAlerts.ENABLED
}

internal fun android.content.Context.eventAlerts(): EventAlerts {
    val manager = getSystemService(android.app.NotificationManager::class.java)
    return eventAlerts(manager?.areNotificationsEnabled() == true,
        if (android.os.Build.VERSION.SDK_INT >= 26) manager?.getNotificationChannel(BridgeService.CHANNEL_EVENTS)?.importance else null)
}

internal fun android.content.Context.eventSettingsIntent(state: EventAlerts): android.content.Intent {
    return when {
        android.os.Build.VERSION.SDK_INT >= 26 && state != EventAlerts.APP_DISABLED &&
            getSystemService(android.app.NotificationManager::class.java)?.getNotificationChannel(BridgeService.CHANNEL_EVENTS) != null ->
            android.content.Intent(android.provider.Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, packageName)
                .putExtra(android.provider.Settings.EXTRA_CHANNEL_ID, BridgeService.CHANNEL_EVENTS)
        android.os.Build.VERSION.SDK_INT >= 26 -> android.content.Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, packageName)
        else -> android.content.Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, android.net.Uri.parse("package:$packageName"))
    }
}
