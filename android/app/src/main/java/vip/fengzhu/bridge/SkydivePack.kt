package vip.fengzhu.bridge

import kotlin.math.sqrt

// Speech for computers that accept packed voice. Raw 16 kHz PCM cost about
// 10 MB a minute through the relay, silence included, which used up a free
// month in half an hour. IMA ADPCM keeps the speech at a quarter of the size,
// three 60 ms blocks share one message, and pauses are not sent at all.
internal class SkyVoicePacker(private val send: (slot: Long, data: ByteArray) -> Unit) {
    companion object {
        const val BLOCK = 1920          // 60 ms of 16 kHz mono PCM16
        const val BLOCKS = 3            // per message
        // A short dictation is one upload. Keep soft speech and pauses in it,
        // including the final partial group of 60 ms blocks.
        fun utterance(blocks: List<ByteArray>, encode: (ByteArray) -> String): org.json.JSONArray {
            require(blocks.size in 5..166 && blocks.all { it.size == BLOCK })
            val clips = org.json.JSONArray()
            val packer = SkyVoicePacker { _, data ->
                try { clips.put(encode(data)) } finally { data.fill(0) }
            }
            blocks.forEachIndexed { i, pcm -> packer.add(pcm, i + 1L) }
            if (packer.block.isNotEmpty()) packer.flush(blocks.size.toLong())
            return clips
        }

        private const val TAIL = 12     // 720 ms after the last sound, so a sentence is never cut
        private const val LEAD = 5      // 300 ms before it, so a soft first syllable survives
        private const val BEAT = 25     // 1.5 s between signs of life in a pause
        private const val LOUDEST_FLOOR = 100.0
        private val steps = intArrayOf(7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45,
            50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408,
            449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499,
            2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635,
            13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767)
        private val shift = intArrayOf(-1, -1, -1, -1, 2, 4, 6, 8)
    }

    private val lead = ArrayDeque<ByteArray>()
    private val block = ArrayList<ByteArray>(BLOCKS)
    private var slot = 0L
    private var lastSent = 0L
    private var floor = 40.0
    // The first moments always go out: they prove the computer really hears us.
    private var tail = TAIL
    private var predicted = 0
    private var index = 0

    // Compare with the quietest recent moment, never with a fixed level: rooms
    // and microphones differ. The cap keeps a noisy room sending rather than
    // ever taking quiet speech for noise.
    private fun speaking(pcm: ByteArray): Boolean {
        var energy = 0.0
        for (i in 0 until pcm.size - 1 step 2) {
            val sample = (pcm[i].toInt() and 255) or (pcm[i + 1].toInt() shl 8)
            energy += sample.toDouble() * sample
        }
        val level = sqrt(energy / (pcm.size / 2))
        floor = if (level < floor) maxOf(level, 8.0) else minOf(floor * 1.02, LOUDEST_FLOOR)
        return level > maxOf(45.0, floor * 2.2)
    }

    fun push(pcm: ByteArray) {
        slot++
        if (speaking(pcm)) tail = TAIL else if (tail > 0) tail--
        if (tail > 0) {
            while (lead.isNotEmpty()) add(lead.removeFirst(), slot - lead.size - 1)
            add(pcm.copyOf(), slot)
            return
        }
        if (block.isNotEmpty()) flush(slot - 1)
        lead.addLast(pcm.copyOf())
        if (lead.size > LEAD) lead.removeFirst().fill(0)
        if (slot - lastSent >= BEAT) { lastSent = slot; send(slot, ByteArray(0)) }
    }

    private fun add(pcm: ByteArray, at: Long) {
        block.add(pcm)
        if (block.size == BLOCKS) flush(at)
    }

    // Each message carries its own starting state: a dropped one costs its
    // 180 ms and nothing after it.
    private fun flush(at: Long) {
        val out = ByteArray(4 + block.size * BLOCK / 4)
        out[0] = predicted.toByte()
        out[1] = (predicted shr 8).toByte()
        out[2] = index.toByte()
        out[3] = block.size.toByte()
        var p = 8 // in half bytes, low half first
        for (pcm in block) {
            for (i in 0 until BLOCK step 2) {
                val code = encode((pcm[i].toInt() and 255) or (pcm[i + 1].toInt() shl 8))
                out[p shr 1] = (out[p shr 1].toInt() or (code shl ((p and 1) * 4))).toByte()
                p++
            }
            pcm.fill(0)
        }
        block.clear()
        lastSent = at
        send(at, out)
    }

    private fun encode(sample: Int): Int {
        val step = steps[index]
        var diff = sample - predicted
        var code = 0
        if (diff < 0) { code = 8; diff = -diff }
        var delta = step shr 3
        if (diff >= step) { code = code or 4; diff -= step; delta += step }
        if (diff >= step shr 1) { code = code or 2; diff -= step shr 1; delta += step shr 1 }
        if (diff >= step shr 2) { code = code or 1; delta += step shr 2 }
        predicted = (if (code and 8 != 0) predicted - delta else predicted + delta).coerceIn(-32768, 32767)
        index = (index + shift[code and 7]).coerceIn(0, 88)
        return code
    }
}

// What one encrypted message costs the account: the relay counts it coming in
// and going out. The envelope is ids, times and the encryption nonce.
internal fun skyRelayBytes(plain: Int): Long = 2L * (((plain + 18) / 3) * 4 + 330)

internal fun skyTraffic(bytes: Long): String =
    if (bytes < 1024 * 1024 / 10) "不到 0.1 MB" else String.format(java.util.Locale.US, "%.1f MB", bytes / 1048576.0)
