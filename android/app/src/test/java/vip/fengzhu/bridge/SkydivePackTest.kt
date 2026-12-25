package vip.fengzhu.bridge

import java.io.File
import java.util.Base64
import kotlin.math.PI
import kotlin.math.sin
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class SkydivePackTest {
    private fun tone(slot: Int, amplitude: Double) = ByteArray(SkyVoicePacker.BLOCK).also { pcm ->
        for (i in 0 until pcm.size / 2) {
            val t = slot * 960 + i
            val v = (amplitude * (sin(2 * PI * 220 * t / 16000) + .4 * sin(2 * PI * 1700 * t / 16000))).toInt()
            pcm[i * 2] = v.toByte()
            pcm[i * 2 + 1] = (v shr 8).toByte()
        }
    }

    private fun run(levels: List<Double>): List<Pair<Long, ByteArray>> {
        val sent = mutableListOf<Pair<Long, ByteArray>>()
        val packer = SkyVoicePacker { slot, data -> sent.add(slot to data) }
        levels.forEachIndexed { i, level -> packer.push(tone(i, level)) }
        return sent
    }

    @Test fun theComputerDecodesExactlyWhatThePhoneEncodes() {
        // fengzhu-connect/test/skydive-packed-voice.test.js reads the same file.
        val text = run(List(6) { 6000.0 }).joinToString("\n") { "${it.first} ${Base64.getEncoder().encodeToString(it.second)}" }
        val golden = File("../../fengzhu-connect/test/fixtures/skydive-packed-voice.txt")
        if (System.getenv("KH_WRITE_GOLDEN") != null) golden.writeText(text)
        assertEquals(golden.readText().trim().replace("\r", ""), text)
    }

    @Test fun continuousSpeechIsAQuarterOfItsSizeAndNothingIsMissing() {
        val sent = run(List(90) { 3000.0 })
        assertEquals((3L..90L step 3).toList(), sent.map { it.first })
        assertTrue(sent.all { it.second.size == 4 + 3 * 480 && it.second[3].toInt() == 3 })
    }

    @Test fun pausesOnlySendSignsOfLife() {
        val sent = run(List(12) { 3000.0 } + List(500) { 3.0 })
        val quiet = sent.filter { it.second.isEmpty() }
        val audio = sent.filter { it.second.isNotEmpty() }
        assertTrue("${audio.size}", audio.sumOf { it.second[3].toInt() } in 20..30)
        assertTrue("${quiet.size}", quiet.size in 17..21)
        // The computer closes a microphone that says nothing for four seconds.
        assertTrue(sent.zipWithNext().all { (a, b) -> b.first - a.first <= 26 })
    }

    @Test fun aSentenceKeepsItsFirstSyllableAndItsEnding() {
        val sent = run(List(60) { 3.0 } + List(20) { 2500.0 } + List(60) { 3.0 })
        val speech = sent.filter { it.second.isNotEmpty() && it.first > 30 }
        val from = speech.first().first - speech.first().second[3] + 1
        assertEquals(56L, from) // 300 ms before slot 61
        assertTrue(speech.last().first >= 90)
        assertEquals("no block is lost or sent twice", speech.last().first - from + 1,
            speech.sumOf { it.second[3].toLong() })
        assertTrue(speech.zipWithNext().all { (a, b) -> b.first - a.first == b.second[3].toLong() })
    }

    @Test fun softSpeechAndANoisyRoomAreNeverMistakenForAPause() {
        assertTrue(run(List(300) { 350.0 }).all { it.second.isNotEmpty() })
        val noisy = run(List(400) { 400.0 } + List(50) { 900.0 })
        assertTrue(noisy.all { it.second.isNotEmpty() })
    }

    private fun link(packed: Boolean, seen: MutableList<JSONObject>) = SkydiveLink(encode = { Base64.getEncoder().encodeToString(it) }) { p ->
        seen.add(p)
        when (p.getString("op")) {
            "begin" -> JSONObject().put("state", "sharing").put("lease", "test").put("voice", "ready")
                .put("frame", "one").put("allowed", JSONArray())
            "voiceOpen" -> JSONObject(p.toString()).also { if (packed) it.put("packed", 1) }
            else -> JSONObject(p.toString())
        }
    }

    @Test fun onlyAComputerThatOffersItGetsThePackedForm() = runBlocking {
        for (packed in listOf(true, false)) {
            val seen = java.util.concurrent.CopyOnWriteArrayList<JSONObject>()
            val link = link(packed, seen)
            link.next()
            link.streamVoice { send -> repeat(9) { send(tone(it, 3000.0)) } }
            val voice = seen.filter { it.getString("op") == "voice" }
            assertEquals(if (packed) 3 else 9, voice.size)
            assertEquals((1..voice.size).toList(), voice.map { it.getInt("n") })
            assertTrue(voice.all { it.has("adpcm") == packed && it.has("slot") == packed && it.has("pcm") != packed })
            if (packed) assertEquals(listOf(3, 6, 9), voice.map { it.getInt("slot") })
            else assertTrue(voice.all { it.getString("pcm").length == 2560 })
            link.close()
        }
    }

    @Test fun relayTrafficIsCountedInBothDirectionsAndReadsPlainly() = runBlocking {
        val sky = AccountSkydive()
        val frames = mutableListOf<JSONObject>()
        lateinit var reply: () -> Unit
        val link = sky.link("pc", "phone", { true }) { request ->
            frames.add(request)
            val args = request.getJSONObject("args")
            reply = {
                sky.receive(JSONObject().put("sourceDeviceId", "pc").put("targetDeviceId", "phone")
                    .put("ciphertext", "x".repeat(4000)),
                    JSONObject().put("requestId", request.getString("requestId")).put("ok", true)
                        .put("sessionId", args.getString("sessionId"))
                        .put("result", JSONObject().put("state", "pending").put("lease", "l").put("code", "123456"))) { _, _, _ -> ByteArray(0) }
            }
            Thread { Thread.sleep(20); reply() }.start()
        }
        assertEquals(0L, link.relayedBytes())
        link.next()
        val up = skyRelayBytes(frames.single().toString().toByteArray().size)
        assertEquals(up + 2 * 4330, link.relayedBytes())
        assertNull("a direct share uses no relay traffic", SkydiveLink { it }.relayedBytes())
        assertEquals("不到 0.1 MB", skyTraffic(50_000))
        assertEquals("3.2 MB", skyTraffic(3_355_443))
    }
}
