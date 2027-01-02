package vip.fengzhu.bridge

import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CompletableDeferred
import org.json.JSONObject

/** One authenticated direct channel, shared by successive preview dialogs. */
internal class DirectSkydive(private val nonce: String, private val canCancelOpening: Boolean) {
    private val window = SkyOpeningWindow()

    fun link(
        peer: DirectTransport,
        reads: ConcurrentHashMap<String, CompletableDeferred<JSONObject>>,
        seal: (String, String?, String, JSONObject) -> Pair<String, String>,
        current: () -> Boolean,
    ): SkydiveLink {
        // Keep a dialog's own waiters separate from history and other previews.
        // Serialize dispatch and teardown so cancel can never overtake begin.
        val waiting = mutableMapOf<String, CompletableDeferred<JSONObject>>()
        var openingId: String? = null
        var retired = false
        fun retire() {
            retired = true
            for ((id, read) in waiting.toMap()) {
                if (reads.remove(id, read)) read.completeExceptionally(IllegalStateException("共享已结束"))
            }
        }
        fun dispatch(id: String, payload: JSONObject) {
            val kind = "direct.skydive"
            val encrypted = seal(kind, null, id, payload.put("nonce", nonce).put("requestId", id))
            val raw = JSONObject().put("id", id).put("kind", kind)
                .put("nonce", encrypted.first).put("ciphertext", encrypted.second).toString()
            check(current()) { "直连已切换" }
            check(peer.send(raw)) { "直连已断开" }
        }
        return SkydiveLink(opening = {
            check(current()) { "直连已切换" }
            window
        }, coldOpening = canCancelOpening, cancelOpening = {
            synchronized(waiting) {
                retire()
                val id = openingId
                if (id != null && canCancelOpening && current()) {
                    dispatch(UUID.randomUUID().toString(), JSONObject().put("op", "cancelOpening").put("openingId", id))
                }
            }
        }) { payload ->
            val id = UUID.randomUUID().toString()
            val request = CompletableDeferred<JSONObject>()
            val op = payload.getString("op")
            try {
                synchronized(waiting) {
                    check(!retired) { "共享已结束" }
                    if (op == "end") retire()
                    check(current()) { "直连已切换" }
                    waiting[id] = request
                    reads[id] = request
                    dispatch(id, payload)
                    if (op == "begin") openingId = id
                }
                request.await().also { check(current()) { "直连已切换" } }
            } finally {
                reads.remove(id, request)
                synchronized(waiting) { waiting.remove(id) }
            }
        }
    }
}
