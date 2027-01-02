package vip.fengzhu.bridge

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlin.math.log10
import kotlin.math.sqrt

// PCM16 little-endian. Map -54 .. -9 dBFS to a visual envelope, without
// changing the audio sent to the computer or retaining any samples.
internal fun skyVoiceLevel(bytes: ByteArray): Float {
    if (bytes.size < 2) return 0f
    var energy = 0.0
    for (i in 0 until bytes.lastIndex step 2) {
        val sample = (bytes[i].toInt() and 255) or (bytes[i + 1].toInt() shl 8)
        energy += sample * sample
    }
    if (energy == 0.0) return 0f
    val db = 20 * log10(sqrt(energy / (bytes.size / 2)) / 32768.0)
    return ((db + 54) / 45).toFloat().coerceIn(0f, 1f)
}

internal fun Context.hasSkyMicrophone() =
    checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

// 60 ms mono PCM16 in one reused buffer: `send` must copy what it keeps.
// A blocking read completes once per packet. Never write to a
// file, use a foreground service, or capture while waiting for computer approval.
internal suspend fun Context.captureSkyVoice(stop: () -> Boolean = { false }, send: (ByteArray, Float) -> Unit) {
    check(checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
        "请允许使用手机麦克风"
    }
    val rate = 16000
    val channel = AudioFormat.CHANNEL_IN_MONO
    val format = AudioFormat.ENCODING_PCM_16BIT
    val minimum = AudioRecord.getMinBufferSize(rate, channel, format)
    check(minimum > 0) { "手机不支持此录音格式" }
    val bytes = ByteArray(1920)
    val mic = AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, rate, channel, format,
        maxOf(minimum * 2, bytes.size * 3))
    try {
        currentCoroutineContext().ensureActive()
        check(mic.state == AudioRecord.STATE_INITIALIZED) { "无法初始化麦克风" }
        mic.startRecording()
        check(mic.recordingState == AudioRecord.RECORDSTATE_RECORDING) { "麦克风不可用，请检查手机权限" }
        while (currentCoroutineContext().isActive && !stop()) {
            var used = 0
            while (used < bytes.size) {
                val count = mic.read(bytes, used, bytes.size - used)
                check(count > 0) { "手机麦克风采集已中断" }
                used += count
            }
            currentCoroutineContext().ensureActive()
            send(bytes, skyVoiceLevel(bytes))
        }
    } finally {
        try {
            if (mic.recordingState == AudioRecord.RECORDSTATE_RECORDING) mic.stop()
        } finally {
            mic.release()
            bytes.fill(0)
        }
    }
}
