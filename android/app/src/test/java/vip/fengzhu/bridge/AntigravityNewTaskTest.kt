package vip.fengzhu.bridge

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AntigravityNewTaskTest {
    @Test
    fun parseAntigravityProjectsReadsNamesFallbackAndDeduplicates() {
        val json = JSONObject().put(
            "projects",
            JSONArray()
                .put(JSONObject().put("id", "b5b23028-9a82-473d-9567-8629683a200e").put("name", "fengzhu-agent-bridge").put("cwd", "I:\\work\\fengzhu-agent-bridge"))
                .put(JSONObject().put("id", "B5B23028-9A82-473D-9567-8629683A200E").put("name", "dup").put("cwd", "I:\\dup"))
                .put(JSONObject().put("id", "58f06aee-2f0c-4617-9d8c-54fb371d94a2").put("name", "").put("cwd", "I:\\qmt5\\code"))
                .put(JSONObject().put("id", "").put("name", "missing").put("cwd", "I:\\bad")),
        )
        val projects = parseAntigravityProjects(json)
        assertEquals(2, projects.size)
        assertEquals("fengzhu-agent-bridge", projects[0].name)
        assertEquals("I:\\work\\fengzhu-agent-bridge", projects[0].cwd)
        assertEquals("code", projects[1].name)
        assertEquals("58f06aee-2f0c-4617-9d8c-54fb371d94a2", projects[1].id)
    }

    @Test
    fun parseAntigravityNewTaskModelsReadsEffortsAndDefault() {
        val json = JSONObject().put(
            "models",
            JSONArray()
                .put(
                    JSONObject()
                        .put("id", "antigravity/Gemini 3.8 Flash")
                        .put("label", "Gemini 3.8 Flash")
                        .put("defaultEffort", "High")
                        .put(
                            "efforts",
                            JSONArray()
                                .put(JSONObject().put("id", "Low").put("name", "低"))
                                .put(JSONObject().put("id", "High").put("name", "高")),
                        ),
                )
                .put(JSONObject().put("id", "antigravity/Claude Sonnet 4.6").put("label", "")),
        )
        val models = parseAntigravityNewTaskModels(json)
        assertEquals(2, models.size)
        assertEquals("antigravity/Gemini 3.8 Flash", models[0].id)
        assertEquals("High", models[0].defaultEffort)
        assertEquals(listOf("Low" to "低", "High" to "高"), models[0].efforts)
        assertEquals("Claude Sonnet 4.6", models[1].label)
        assertTrue(models[1].efforts.isEmpty())
    }

    @Test
    fun antigravityProjectsFromThreadsFiltersAndDeduplicates() {
        val threads = listOf(
            ThreadSummary("1", "codex", "I:\\codex", "completed", 500, false, "", false, -1, false, "codex"),
            ThreadSummary("2", "ag1", "I:\\qmt5\\code", "completed", 300, false, "", false, -1, false, "antigravity"),
            ThreadSummary("3", "ag2", "I:\\work\\fengzhu-agent-bridge", "completed", 900, false, "", false, -1, false, "antigravity"),
            ThreadSummary("4", "ag3", "i:\\qmt5\\code\\", "completed", 100, false, "", false, -1, false, "antigravity"),
            ThreadSummary("5", "ag4", "", "completed", 950, false, "", false, -1, false, "antigravity"),
        )
        val projects = antigravityProjectsFromThreads(threads)
        assertEquals(listOf("fengzhu-agent-bridge", "code"), projects.map { it.name })
        assertEquals(listOf("I:\\work\\fengzhu-agent-bridge", "I:\\qmt5\\code"), projects.map { it.cwd })
    }

    @Test
    fun confirmsNewTaskStartAcceptsAntigravityCreatedResponse() {
        val ok = JSONObject()
            .put("threadId", "aaaaaaaa-1111-4111-8111-111111111111")
            .put("accepted", true)
            .put("deliveredTo", "desktop")
            .put("backend", "antigravity")
        assertTrue(confirmsNewTaskStart(ok))

        val failed = JSONObject()
            .put("threadId", "aaaaaaaa-1111-4111-8111-111111111111")
            .put("failed", true)
        assertFalse(confirmsNewTaskStart(failed))
    }
}
