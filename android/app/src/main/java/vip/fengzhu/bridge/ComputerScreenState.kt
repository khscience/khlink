package vip.fengzhu.bridge

import org.json.JSONObject

data class ComputerScreenState(
    val supported: Boolean,
    val locked: Boolean?,
    val keepAwake: Boolean,
    val wakeActive: Boolean?,
    val wakeError: Boolean,
    val lockId: String?,
)

// Relay and direct presences can arrive out of order. Compare only each PC's own
// clock and expire the comparison after a gap longer than a full refresh (60s),
// so a PC clock correction cannot suppress future state changes indefinitely.
// Accessed under BridgeRepository.computerScreenLock.
internal class ComputerScreenOrder {
    private data class Sample(val sentAt: Long, val receivedAt: Long)
    private val latest = mutableMapOf<String, Sample>()

    fun accept(source: String, sentAt: Long, elapsed: Long): Boolean {
        val previous = latest[source]
        if (previous != null && elapsed - previous.receivedAt in 0L..90_000L && sentAt < previous.sentAt) return false
        if (sentAt > 0) latest[source] = Sample(sentAt, elapsed) else latest.remove(source)
        return true
    }

    fun clear() = latest.clear()
}

internal fun parseComputerScreen(value: JSONObject?): ComputerScreenState? {
    value ?: return null
    if (value.opt("supported") !is Boolean) return null
    fun optionalBoolean(key: String): Boolean? = value.opt(key) as? Boolean
    val locked = optionalBoolean("locked")
    return ComputerScreenState(value.optBoolean("supported"), locked, value.optBoolean("keepAwake"),
        optionalBoolean("wakeActive"), value.optBoolean("wakeError"), value.optString("lockId").takeIf { locked == true && it.isNotBlank() && it != "null" })
}

// Unknown is not unlocked: it must neither post a fresh alert nor clear one.
internal fun shouldNotifyComputerLock(state: ComputerScreenState, notifiedLockId: String?): Boolean =
    state.supported && state.locked == true && !state.lockId.isNullOrBlank() && state.lockId != notifiedLockId

internal fun selectedComputerScreen(id: String?, screens: Map<String, ComputerScreenState>): ComputerScreenState? =
    if (id.isNullOrBlank()) screens.values.singleOrNull() else screens[id]
