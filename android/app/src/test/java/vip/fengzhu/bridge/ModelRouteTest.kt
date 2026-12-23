package vip.fengzhu.bridge

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ModelRouteTest {
    private val now = 1_800_000_000_000L

    @Test fun aServedModelReadsAsNormalOrRerouted() {
        val ok = parseModelRouteCheck(JSONObject().put("requested", "gpt-6.3-astra").put("servedModel", "gpt-6.3-astra").put("verdict", "ok").put("checkedAt", now - 30_000))
        assertEquals("正常 · 请求 gpt-6.3-astra → 实际 gpt-6.3-astra · 刚刚", modelRouteLine(ModelRouteState(last = ok), now))
        val moved = parseModelRouteCheck(JSONObject().put("requested", "gpt-6.3-astra").put("servedModel", "gpt-5.6-luna").put("verdict", "rerouted").put("checkedAt", now - 5 * 60_000))
        assertEquals("被改道 · 请求 gpt-6.3-astra → 实际 gpt-5.6-luna · 5 分钟前", modelRouteLine(ModelRouteState(last = moved), now))
    }

    @Test fun anUnreadableResultSaysWhyAndARunningCheckSaysSo() {
        val unknown = parseModelRouteCheck(JSONObject().put("requested", "x").put("servedModel", JSONObject.NULL).put("verdict", "unknown").put("note", "没有读到服务器返回的模型名称").put("checkedAt", now))
        assertTrue(modelRouteLine(ModelRouteState(last = unknown), now).startsWith("无法确认 · 没有读到服务器返回的模型名称"))
        assertEquals("正在检测，大约 20 秒…", modelRouteLine(ModelRouteState(running = true, last = unknown), now))
        assertEquals("刚检测过，请 30 秒后再试", modelRouteLine(ModelRouteState(error = "刚检测过，请 30 秒后再试"), now))
        assertNull(parseModelRouteCheck(JSONObject().put("requested", "x")))
    }

    @Test fun reroutedTurnsAreKeptPerConversationWithoutRepeats() {
        val notice = parseModelRouteNotice(JSONObject().put("turnId", "u1").put("text", "本轮由 a 改为 b 回答（涉及高风险网络安全内容）").put("at", now), "t1")!!
        val once = ModelRouteState().withNotice(notice)
        val twice = once.withNotice(notice)
        assertEquals(1, twice.notices["t1"]!!.size)
        assertNull(parseModelRouteNotice(JSONObject().put("text", ""), "t1"))
    }
}
