package vip.fengzhu.bridge

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import com.goterl.lazysodium.LazySodiumAndroid
import com.goterl.lazysodium.SodiumAndroid
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONObject
import java.nio.charset.StandardCharsets
import java.security.GeneralSecurityException
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.Mac
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

// The distribution's relay (khlink-official.properties for the official build,
// see build.gradle.kts). An open-source build has none: the user enters or scans one.
internal val DEFAULT_BRIDGE_SERVER: String = BuildConfig.BRIDGE_SERVER
private fun configList(value: String) = value.split(',').map(String::trim).filter(String::isNotEmpty)
// Earlier addresses of the same relay: same accounts and sessions.
private val LEGACY_BRIDGE_SERVERS = configList(BuildConfig.LEGACY_BRIDGE_SERVERS).toSet()
private val TRUSTED_BRIDGE_SERVERS = configList(BuildConfig.TRUSTED_BRIDGE_SERVERS)

/** Relay hosts the app accepts from a QR code or login; any https relay when the build names none. */
internal fun isTrustedBridgeServer(value: String, trusted: List<String> = TRUSTED_BRIDGE_SERVERS): Boolean {
    val url = value.trim().toHttpUrlOrNull() ?: return false
    if (url.scheme != "https") return false
    if (url.username.isNotEmpty() || url.password.isNotEmpty()) return false
    if (trusted.isEmpty()) return true
    val path = url.encodedPath.trimEnd('/')
    return trusted.any { entry ->
        val allowed = entry.trim().toHttpUrlOrNull() ?: return@any false
        if (allowed.scheme != "https") return@any false
        if (allowed.username.isNotEmpty() || allowed.password.isNotEmpty()) return@any false
        if (!url.host.equals(allowed.host, ignoreCase = true) || url.port != allowed.port) return@any false
        val prefix = allowed.encodedPath.trimEnd('/')
        prefix.isEmpty() || path == prefix || path.startsWith("$prefix/")
    }
}

internal fun normalizeBridgeServer(value: String, default: String = DEFAULT_BRIDGE_SERVER,
    legacy: Set<String> = LEGACY_BRIDGE_SERVERS): String {
    val raw = value.trim().ifBlank { default }
    val normalized = raw.replace("://", "\u0000").replace(Regex("/+"), "/").replace("\u0000", "://").trimEnd('/')
    return if (normalized in legacy) default else normalized
}

/**
 * The signed update manifest may name its packages on a legacy address
 * (connectors read it too). The phone fetches them from the same relay at its
 * current address; the SHA-256 in the manifest is still checked.
 */
internal fun rehomeBridgeUrl(value: String, default: String = DEFAULT_BRIDGE_SERVER,
    legacy: Set<String> = LEGACY_BRIDGE_SERVERS): String =
    legacy.firstOrNull { value.startsWith("$it/") }?.let { default + value.removePrefix(it) } ?: value

internal fun isRetryableKeystoreOperationFailure(error: Throwable): Boolean =
    generateSequence(error) { it.cause }.any { cause ->
        val message = cause.message.orEmpty()
        message.contains("Invalid operation handle", ignoreCase = true) ||
            message.contains("Call on finalized operation", ignoreCase = true) ||
            (message.contains("KeystoreOperation::finish", ignoreCase = true) &&
                message.contains("Pruned", ignoreCase = true))
    }

// The login a direct connection hands back to. Backups from before 0.1.282
// carry no version: an account login (v2) always has an account, a
// self-hosted relay's password login (v1) never does.
internal fun restoredProtocolVersion(stored: Int?, accountId: String?): Int =
    stored?.takeIf { it == 1 || it == 2 } ?: if (accountId.isNullOrBlank()) 1 else 2

internal const val PENDING_KHSCI_LOGIN_TTL_MS = 15 * 60_000L

internal data class PendingKhsciLogin(
    val server: String,
    val state: String,
    val codeVerifier: String,
    val redirectUri: String,
    val createdAt: Long,
)

internal fun encodePendingKhsciLogin(login: PendingKhsciLogin): String = JSONObject()
    .put("server", login.server)
    .put("state", login.state)
    .put("codeVerifier", login.codeVerifier)
    .put("redirectUri", login.redirectUri)
    .put("createdAt", login.createdAt)
    .toString()

internal fun decodePendingKhsciLogin(
    raw: String,
    now: Long = System.currentTimeMillis(),
    ttlMs: Long = PENDING_KHSCI_LOGIN_TTL_MS,
): PendingKhsciLogin? {
    val json = runCatching { JSONObject(raw) }.getOrNull() ?: return null
    val server = json.optString("server").trim()
    val state = json.optString("state").trim()
    val codeVerifier = json.optString("codeVerifier").trim()
    val redirectUri = json.optString("redirectUri").trim().ifBlank { "khlink://oauth/callback" }
    val createdAt = json.optLong("createdAt", 0L)
    if (server.isEmpty() || state.isEmpty() || codeVerifier.isEmpty() || createdAt <= 0L) return null
    val age = now - createdAt
    if (age < -60_000L || age > ttlMs) return null
    return PendingKhsciLogin(server, state, codeVerifier, redirectUri, createdAt)
}

internal fun unwrapOrRegenerateDeviceKey(
    stored: String?,
    unwrap: (String) -> ByteArray,
    clearCorrupt: () -> Unit,
    generateAndSave: () -> ByteArray,
    expectedSize: Int = 32,
): ByteArray {
    if (stored != null) {
        val restored = try {
            unwrap(stored).takeIf { it.size == expectedSize } ?: run {
                clearCorrupt()
                null
            }
        } catch (_: GeneralSecurityException) {
            clearCorrupt()
            null
        } catch (_: IllegalArgumentException) {
            clearCorrupt()
            null
        }
        if (restored != null) return restored
    }
    return generateAndSave()
}

internal data class MutedThreadEntry(val muted: Boolean, val changedAt: Long)

internal const val MAX_MUTED_THREAD_ENTRIES = 500
internal const val UNMUTE_TOMBSTONE_TTL_MS = 30L * 24L * 60L * 60L * 1000L

internal fun pruneMutedThreadEntries(
    entries: Map<String, MutedThreadEntry>,
    now: Long = System.currentTimeMillis(),
): Map<String, MutedThreadEntry> {
    val filtered = entries.entries.filter { (id, entry) ->
        id.isNotBlank() && (entry.muted || (now - entry.changedAt) < UNMUTE_TOMBSTONE_TTL_MS)
    }
    return filtered.sortedWith(
        compareByDescending<Map.Entry<String, MutedThreadEntry>> { it.value.muted }
            .thenByDescending { it.value.changedAt }
    ).take(MAX_MUTED_THREAD_ENTRIES).associate { it.key to it.value }
}

internal fun parseMutedThreadEntriesJson(
    raw: String?,
    now: Long = System.currentTimeMillis(),
): Map<String, MutedThreadEntry> {
    if (raw.isNullOrBlank()) return emptyMap()
    val root = runCatching { JSONObject(raw) }.getOrNull() ?: return emptyMap()
    val entriesObj = root.optJSONObject("entries") ?: root
    val out = LinkedHashMap<String, MutedThreadEntry>()
    entriesObj.keys().forEach { key ->
        val id = key.trim()
        if (id.isEmpty()) return@forEach
        val value = entriesObj.optJSONObject(key) ?: return@forEach
        out[id] = MutedThreadEntry(value.optBoolean("muted", false), value.optLong("changedAt", 0L).coerceAtLeast(0L))
    }
    return pruneMutedThreadEntries(out, now)
}

internal fun encodeMutedThreadEntriesJson(
    entries: Map<String, MutedThreadEntry>,
    now: Long = System.currentTimeMillis(),
): String {
    val pruned = pruneMutedThreadEntries(entries, now)
    val map = JSONObject()
    pruned.forEach { (id, entry) ->
        map.put(id, JSONObject().put("muted", entry.muted).put("changedAt", entry.changedAt))
    }
    return JSONObject().put("version", 1).put("entries", map).toString()
}

internal data class MutedMergeResult(
    val merged: Map<String, MutedThreadEntry>,
    val newlyMuted: Set<String>,
    val toPushBack: List<Pair<String, MutedThreadEntry>>,
    val changed: Boolean,
)

/** Last-write-wins merge between phone and connector muted-thread entries. */
internal fun mergeMutedThreadEntries(
    local: Map<String, MutedThreadEntry>,
    remote: Map<String, MutedThreadEntry>,
    now: Long = System.currentTimeMillis(),
): MutedMergeResult {
    val merged = LinkedHashMap(local)
    val newlyMuted = LinkedHashSet<String>()
    val toPushBack = mutableListOf<Pair<String, MutedThreadEntry>>()
    var changed = false
    val allIds = LinkedHashSet<String>().apply { addAll(local.keys); addAll(remote.keys) }
    for (id in allIds) {
        val loc = local[id]
        val rem = remote[id]
        when {
            rem != null && (loc == null || rem.changedAt > loc.changedAt) -> {
                merged[id] = rem
                if (loc == null || loc.muted != rem.muted || loc.changedAt != rem.changedAt) changed = true
                if (rem.muted && loc?.muted != true) newlyMuted += id
            }
            loc != null && (rem == null || loc.changedAt > rem.changedAt) -> {
                if (rem == null) {
                    if (loc.muted) toPushBack += id to loc
                } else if (loc.muted != rem.muted) {
                    toPushBack += id to loc
                }
            }
        }
    }
    return MutedMergeResult(pruneMutedThreadEntries(merged, now), newlyMuted, toPushBack, changed)
}

class CryptoStore(private val context: Context) {
    private val prefs = context.getSharedPreferences("secure", Context.MODE_PRIVATE)
    private val sodium = LazySodiumAndroid(SodiumAndroid())
    private val keystoreLock = Any()
    private val readStateLock = Any()
    @Volatile private var cachedAccountKey: ByteArray? = null
    @Volatile private var cachedDevicePrivateKey: ByteArray? = null
    @Volatile private var cachedKeystoreKey: SecretKey? = null

    fun derive(password: CharArray, salt: ByteArray, iterations: Int): ByteArray =
        SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
            .generateSecret(PBEKeySpec(password, salt, iterations, 256)).encoded

    fun proof(key: ByteArray, challengeId: String, nonce: String): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        return b64(mac.doFinal("$challengeId|$nonce".toByteArray()))
    }

    fun saveAccountKey(key: ByteArray) {
        val stored = protectLocal(key)
        synchronized(keystoreLock) {
            prefs.edit().putString("account_key", stored).apply()
            cachedAccountKey = key.copyOf()
        }
    }

    fun accountKey(): ByteArray? {
        cachedAccountKey?.let { return it }
        return synchronized(keystoreLock) {
            cachedAccountKey?.let { return@synchronized it }
            val stored = prefs.getString("account_key", null) ?: return@synchronized null
            runCatching { unprotectLocalLocked(stored) }
                .onFailure { Log.e(LOG_TAG, "Unable to unwrap account key", it) }
                .getOrNull()
                ?.also { cachedAccountKey = it }
        }
    }

    private fun protectLocal(value: ByteArray): String {
        return synchronized(keystoreLock) { protectLocalLocked(value) }
    }

    private fun protectLocalLocked(value: ByteArray): String {
        return withKeystoreRetryLocked("wrap local value") {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, keystoreKeyLocked())
            b64(cipher.iv + cipher.doFinal(value))
        }
    }

    private fun unprotectLocal(value: String): ByteArray {
        return synchronized(keystoreLock) { unprotectLocalLocked(value) }
    }

    private fun unprotectLocalLocked(value: String): ByteArray {
        val packed = unb64(value)
        require(packed.size > 12) { "Invalid protected value" }
        return withKeystoreRetryLocked("unwrap local value") {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, keystoreKeyLocked(), GCMParameterSpec(128, packed.copyOfRange(0, 12)))
            cipher.doFinal(packed.copyOfRange(12, packed.size))
        }
    }

    fun devicePublicKey(): String {
        val privateKey = devicePrivateKey()
        val publicKey = ByteArray(32)
        check(sodium.cryptoScalarMultBase(publicKey, privateKey)) { "无法生成设备公钥" }
        return b64(publicKey)
    }

    private fun devicePrivateKey(): ByteArray {
        cachedDevicePrivateKey?.let { return it }
        return synchronized(keystoreLock) {
            cachedDevicePrivateKey?.let { return@synchronized it }
            val privateKey = unwrapOrRegenerateDeviceKey(
                stored = prefs.getString("v2_device_private", null),
                unwrap = ::unprotectLocalLocked,
                clearCorrupt = {
                    Log.w(LOG_TAG, "Unable to unwrap stored device private key; clearing and regenerating")
                    prefs.edit().remove("v2_device_private").apply()
                },
                generateAndSave = {
                    ByteArray(32).also(SecureRandom()::nextBytes).also {
                        prefs.edit().putString("v2_device_private", protectLocalLocked(it)).apply()
                    }
                },
            )
            cachedDevicePrivateKey = privateKey
            privateKey
        }
    }

    internal fun savePendingKhsciLogin(login: PendingKhsciLogin) {
        val protected = protectLocal(encodePendingKhsciLogin(login).toByteArray(StandardCharsets.UTF_8))
        prefs.edit().putString("pending_khsci_login", protected).apply()
    }

    internal fun loadPendingKhsciLogin(now: Long = System.currentTimeMillis()): PendingKhsciLogin? {
        val stored = prefs.getString("pending_khsci_login", null) ?: return null
        val raw = runCatching { String(unprotectLocal(stored), StandardCharsets.UTF_8) }.getOrElse {
            Log.w(LOG_TAG, "Unable to unwrap pending khsci login; clearing", it)
            clearPendingKhsciLogin()
            return null
        }
        val decoded = decodePendingKhsciLogin(raw, now)
        if (decoded == null) clearPendingKhsciLogin()
        return decoded
    }

    internal fun clearPendingKhsciLogin() {
        prefs.edit().remove("pending_khsci_login").apply()
    }

    fun unwrapPairingEnvelope(pairingId: String, envelopeValue: String): ByteArray {
        val envelope = JSONObject(envelopeValue)
        check(envelope.optInt("version") == 2) { "不支持的配对密钥版本" }
        val desktopPublicKey = unb64(envelope.getString("desktopPublicKey"))
        check(desktopPublicKey.size == 32) { "设备公钥无效" }
        val shared = ByteArray(32)
        check(sodium.cryptoScalarMult(shared, devicePrivateKey(), desktopPublicKey)) { "设备密钥协商失败" }
        val digest = MessageDigest.getInstance("SHA-256")
        digest.update("KH Link pairing v2".toByteArray(StandardCharsets.UTF_8))
        digest.update(shared)
        digest.update(pairingId.toByteArray(StandardCharsets.UTF_8))
        val key = digest.digest()
        val ciphertext = unb64(envelope.getString("ciphertext"))
        val nonce = unb64(envelope.getString("nonce"))
        check(ciphertext.size >= 16 && nonce.size == 24) { "配对密钥格式无效" }
        val output = ByteArray(ciphertext.size - 16)
        val aad = "kh-link-pairing-v2|$pairingId|${deviceId()}".toByteArray(StandardCharsets.UTF_8)
        val outputLength = LongArray(1)
        val ok = sodium.cryptoAeadXChaCha20Poly1305IetfDecrypt(
            output, outputLength, null, ciphertext, ciphertext.size.toLong(), aad, aad.size.toLong(),
            nonce, key,
        )
        check(ok) { "配对密钥验证失败" }
        return output
    }

    // Unwrap the account key the connector sealed to this phone after a khsci.com
    // login (device-key v3). Mirrors fengzhu-connect/src/device-key.js.
    fun unwrapDeviceKeyEnvelope(accountId: String, deviceId: String, envelopeValue: String): ByteArray {
        val envelope = JSONObject(envelopeValue)
        check(envelope.optInt("version") == 3) { "不支持的密钥信封版本" }
        val senderPublicKey = unb64(envelope.getString("senderPublicKey"))
        check(senderPublicKey.size == 32) { "设备公钥无效" }
        val shared = ByteArray(32)
        check(sodium.cryptoScalarMult(shared, devicePrivateKey(), senderPublicKey)) { "设备密钥协商失败" }
        val digest = MessageDigest.getInstance("SHA-256")
        digest.update("KH Link device-key v3".toByteArray(StandardCharsets.UTF_8))
        digest.update(shared)
        digest.update(deviceId.toByteArray(StandardCharsets.UTF_8))
        val key = digest.digest()
        val ciphertext = unb64(envelope.getString("ciphertext"))
        val nonce = unb64(envelope.getString("nonce"))
        check(ciphertext.size >= 16 && nonce.size == 24) { "密钥信封格式无效" }
        val output = ByteArray(ciphertext.size - 16)
        val aad = "kh-link-device-key-v3|$accountId|$deviceId".toByteArray(StandardCharsets.UTF_8)
        val outputLength = LongArray(1)
        val ok = sodium.cryptoAeadXChaCha20Poly1305IetfDecrypt(
            output, outputLength, null, ciphertext, ciphertext.size.toLong(), aad, aad.size.toLong(),
            nonce, key,
        )
        check(ok) { "密钥信封验证失败" }
        return output
    }

    fun encrypt(kind: String, threadId: String?, id: String, value: JSONObject): Pair<String, String> {
        return encryptWithKey(requireNotNull(accountKey()), kind, threadId, id, value)
    }

    internal fun encryptWithKey(key: ByteArray, kind: String, threadId: String?, id: String, value: JSONObject): Pair<String, String> {
        check(key.size == 32) { "Invalid encryption key" }
        val nonce = ByteArray(24).also(SecureRandom()::nextBytes)
        val plain = value.toString().toByteArray(StandardCharsets.UTF_8)
        val aad = "v1|$kind|${threadId.orEmpty()}|$id".toByteArray(StandardCharsets.UTF_8)
        val output = ByteArray(plain.size + 16)
        val outputLength = LongArray(1)
        val ok = sodium.cryptoAeadXChaCha20Poly1305IetfEncrypt(output, outputLength, plain, plain.size.toLong(), aad,
            aad.size.toLong(), null, nonce, key)
        check(ok) { "Encryption failed" }
        return b64(nonce) to b64(output)
    }

    fun wrapAccountKey(passwordKey: ByteArray): Pair<String, String> = encryptWithKey(passwordKey, "account.envelope", null, "master",
        JSONObject().put("key", b64(requireNotNull(accountKey()))))

    fun unwrapAccountKey(passwordKey: ByteArray, envelope: JSONObject): ByteArray {
        val cipher = unb64(envelope.getString("ciphertext"))
        val nonce = unb64(envelope.getString("nonce"))
        check(passwordKey.size == 32 && cipher.size >= 16 && nonce.size == 24) { "密码或密钥信封无效" }
        val output = ByteArray(cipher.size - 16)
        val aad = "v1|account.envelope||master".toByteArray(StandardCharsets.UTF_8); val length = LongArray(1)
        val ok = sodium.cryptoAeadXChaCha20Poly1305IetfDecrypt(output, length, null, cipher, cipher.size.toLong(), aad,
            aad.size.toLong(), nonce, passwordKey)
        check(ok) { "密码或密钥信封无效" }
        return unb64(JSONObject(String(output, StandardCharsets.UTF_8)).getString("key"))
    }

    fun decrypt(kind: String, threadId: String?, id: String, nonce: String, ciphertext: String): JSONObject {
        return decryptWithKey(requireNotNull(accountKey()), kind, threadId, id, nonce, ciphertext)
    }

    internal fun decryptWithKey(key: ByteArray, kind: String, threadId: String?, id: String, nonce: String, ciphertext: String): JSONObject {
        val cipher = unb64(ciphertext)
        val nonceBytes = unb64(nonce)
        check(key.size == 32 && cipher.size >= 16 && nonceBytes.size == 24) { "Authentication failed" }
        val output = ByteArray(cipher.size - 16)
        val aad = "v1|$kind|${threadId.orEmpty()}|$id".toByteArray(StandardCharsets.UTF_8)
        val outputLength = LongArray(1)
        val ok = sodium.cryptoAeadXChaCha20Poly1305IetfDecrypt(output, outputLength, null, cipher, cipher.size.toLong(), aad,
            aad.size.toLong(), nonceBytes, key)
        check(ok) { "Authentication failed" }
        return JSONObject(String(output, StandardCharsets.UTF_8))
    }

    /** A file chunk sent beside a frame's JSON as raw bytes, sealed with the frame id (see the connector's encryptBlob). */
    fun decryptBlob(id: String, nonce: String, blob: String): ByteArray =
        decryptBlobWithKey(requireNotNull(accountKey()), id, nonce, blob)

    internal fun decryptBlobWithKey(key: ByteArray, id: String, nonce: String, blob: String): ByteArray {
        val cipher = unb64(blob)
        val nonceBytes = unb64(nonce)
        check(key.size == 32 && cipher.size >= 16 && nonceBytes.size == 24) { "Authentication failed" }
        val output = ByteArray(cipher.size - 16)
        val aad = "v1|file.blob|$id".toByteArray(StandardCharsets.UTF_8)
        val ok = sodium.cryptoAeadXChaCha20Poly1305IetfDecrypt(output, LongArray(1), null, cipher, cipher.size.toLong(), aad,
            aad.size.toLong(), nonceBytes, key)
        check(ok) { "Authentication failed" }
        return output
    }

    fun verifyUpdateSignature(message: ByteArray, signature: ByteArray): Boolean = runCatching {
        // Production historically served the detached Ed25519 signature as
        // raw 64 bytes, while some mirrors expose Base64 text. Accept both
        // encodings so an updater check cannot silently fail on a valid release.
        val raw = signature.takeIf { it.size == 64 } ?: run {
            val text = String(signature, StandardCharsets.UTF_8).trim()
            Base64.decode(text, Base64.DEFAULT).takeIf { it.size == 64 }
                ?: error("Invalid update signature")
        }
        sodium.cryptoSignVerifyDetached(raw, message, message.size, unb64(BuildConfig.UPDATE_PUBLIC_KEY))
    }.getOrDefault(false)

    fun verifyUpdateSignature(message: ByteArray, signature: String): Boolean =
        verifyUpdateSignature(message, signature.toByteArray(StandardCharsets.UTF_8))

    fun saveSession(server: String, deviceId: String, access: String, refresh: String, expiresAt: Long) {
        prefs.edit().putString("server", normalizeBridgeServer(server)).putString("device_id", deviceId)
            .putString("access", access).putString("refresh", refresh).putLong("expires", expiresAt)
            .putInt("protocol_version", 1).remove("account_id").apply()
    }
    fun saveV2Session(server: String, accountId: String, deviceId: String, access: String, refresh: String, expiresAt: Long, resetSequence: Boolean = true) {
        val edit = prefs.edit().putString("server", normalizeBridgeServer(server)).putString("account_id", accountId)
            .putString("device_id", deviceId).putString("access", access).putString("refresh", refresh)
            .putLong("expires", expiresAt).putInt("protocol_version", 2).putBoolean("direct_mode", false)
        if (resetSequence) edit.putLong("event_sequence", 0)
        edit.apply()
    }
    fun directMode(): Boolean = prefs.getBoolean("direct_mode", false)
    fun saveDirectSession(pcId: String, pcName: String, key: ByteArray) {
        if (!directMode() && refresh() != null) {
            val backup = JSONObject()
            listOf("server", "account_id", "device_id", "access", "refresh", "account_key").forEach { name -> backup.put(name, prefs.getString(name, null)) }
            backup.put("expires", expires()).put("event_sequence", sequence()).put("protocol_version", protocolVersion())
            prefs.edit().putString("cloud_session_backup", protectLocal(backup.toString().toByteArray())).apply()
        }
        saveAccountKey(key)
        prefs.edit().putBoolean("direct_mode", true).putInt("protocol_version", 2).remove("direct_resume")
            .putString("account_id", "direct:$pcId").putString("direct_pc_name", pcName)
            .remove("access").remove("refresh").putLong("event_sequence", 0).apply()
        saveSelectedConnectorId(pcId)
    }
    /** The paired computer's id while in direct mode. */
    fun directPcId(): String? = prefs.getString("account_id", null)?.takeIf { directMode() && it.startsWith("direct:") }?.removePrefix("direct:")
    /** Where a paired computer listens for a LAN reconnect; kept with the pairing key. */
    data class DirectResumeInfo(val hosts: List<String>, val port: Int, val tunnel: String?)
    /**
     * A null port keeps the last known one; the tunnel is replaced by what the
     * computer reports (null when it no longer runs one).
     */
    fun saveDirectResume(hosts: List<String>, port: Int?, tunnel: String?) {
        val previous = directResume()
        val rows = org.json.JSONArray(); (hosts + previous?.hosts.orEmpty()).distinct().take(8).forEach { rows.put(it) }
        val value = JSONObject().put("port", port ?: previous?.port ?: 0).put("hosts", rows)
        if (tunnel != null) value.put("tunnel", tunnel)
        prefs.edit().putString("direct_resume", value.toString()).apply()
    }
    fun directResume(): DirectResumeInfo? {
        val value = runCatching { JSONObject(prefs.getString("direct_resume", null) ?: return null) }.getOrNull() ?: return null
        val rows = value.optJSONArray("hosts") ?: org.json.JSONArray()
        val tunnel = value.optString("tunnel").takeIf { it.isNotBlank() }
        val port = value.optInt("port")
        if (port !in 1024..65535 && tunnel == null) return null
        return DirectResumeInfo((0 until rows.length()).map { rows.getString(it) }, port, tunnel)
    }
    fun directPcName(): String? = prefs.getString("direct_pc_name", null)
    fun hasCloudSessionBackup(): Boolean = prefs.contains("cloud_session_backup")
    fun restoreCloudSession(): Boolean = synchronized(keystoreLock) {
        val stored = prefs.getString("cloud_session_backup", null) ?: return@synchronized false
        val backup = runCatching {
            JSONObject(String(unprotectLocalLocked(stored), StandardCharsets.UTF_8))
        }.getOrElse { error ->
            Log.w(LOG_TAG, "Unable to unwrap cloud session backup; clearing", error)
            prefs.edit().remove("cloud_session_backup").commit()
            return@synchronized false
        }
        val version = restoredProtocolVersion(
            if (backup.has("protocol_version")) backup.optInt("protocol_version") else null,
            if (backup.isNull("account_id")) null else backup.optString("account_id"),
        )
        val edit = prefs.edit().putBoolean("direct_mode", false).putInt("protocol_version", version).remove("direct_resume")
        listOf("server", "account_id", "device_id", "access", "refresh", "account_key").forEach { name ->
            if (backup.isNull(name)) edit.remove(name) else edit.putString(name, backup.getString(name))
        }
        edit.putLong("expires", backup.optLong("expires")).putLong("event_sequence", backup.optLong("event_sequence"))
            .remove("cloud_session_backup").commit()
        cachedAccountKey = null
        true
    }
    fun server(): String {
        val stored = prefs.getString("server", DEFAULT_BRIDGE_SERVER)
            ?: DEFAULT_BRIDGE_SERVER
        val normalized = normalizeBridgeServer(stored)
        if (stored != normalized) prefs.edit().putString("server", normalized).apply()
        return normalized
    }
    fun deviceId(): String = prefs.getString("device_id", null) ?: java.util.UUID.randomUUID().toString().also { prefs.edit().putString("device_id", it).apply() }
    fun access(): String? = prefs.getString("access", null)
    fun refresh(): String? = prefs.getString("refresh", null)
    fun expires(): Long = prefs.getLong("expires", 0)
    fun protocolVersion(): Int = prefs.getInt("protocol_version", 1)
    fun accountId(): String? = prefs.getString("account_id", null)
    fun lastViewedThreadId(): String? = prefs.getString("last_viewed_thread:${accountId() ?: "v1"}", null)
    fun homeBackend(): String = prefs.getString("home_backend", "codex")?.takeIf { it in HOME_AGENT_IDS } ?: "codex"
    fun saveHomeBackend(value: String) { prefs.edit().putString("home_backend", value.takeIf { it in HOME_AGENT_IDS } ?: "codex").apply() }
    fun skippedUpdateVersion(): Int = prefs.getInt("skipped_update_version", 0)
    fun saveSkippedUpdateVersion(versionCode: Int) = prefs.edit().putInt("skipped_update_version", versionCode).apply()
    fun visibleAgents(): Set<String> = visibleAgentOrder().toSet()
    fun visibleAgentOrder(): List<String> {
        val savedOrder = prefs.getString("visible_agents_order", null)
            ?.split(',')?.map(String::trim)?.filter(String::isNotEmpty)
        if (!savedOrder.isNullOrEmpty()) {
            // Hermes arrived with 0.1.264: shown once in a saved order, in
            // Antigravity's place (a read-only mirror) or in a free slot.
            if (!prefs.getBoolean("hermes_tab_added", false)) {
                val migrated = withHermesTab(normalizeHomeAgentOrder(savedOrder))
                prefs.edit().putBoolean("hermes_tab_added", true)
                    .putString("visible_agents_order", migrated.joinToString(","))
                    .putStringSet("visible_agents", migrated.toSet()).apply()
                return migrated
            }
            return normalizeHomeAgentOrder(savedOrder)
        }
        val saved = prefs.getStringSet("visible_agents", null)
        // New installs and untouched old defaults move to the four-tab default
        // (Pi is no longer shown until the user adds it from the tab menu).
        if (saved == null || saved == HOME_AGENT_IDS.toSet() || saved == setOf("codex", "claude", "pi", "antigravity")
            || saved == setOf("codex", "dsh", "claude", "antigravity")) {
            return DEFAULT_HOME_AGENT_ORDER
        }
        return normalizeHomeAgentOrder(HOME_AGENT_IDS.filter { it in saved })
    }
    fun saveAgentOrder(order: List<String>) {
        val normalized = normalizeHomeAgentOrder(order)
        prefs.edit()
            .putString("visible_agents_order", normalized.joinToString(","))
            .putStringSet("visible_agents", normalized.toSet())
            .apply()
    }
    fun saveVisibleAgents(values: Set<String>) {
        val current = visibleAgentOrder()
        saveAgentOrder(current.filter { it in values } + HOME_AGENT_IDS.filter { it in values && it !in current })
    }
    fun saveLastViewedThreadId(threadId: String) {
        prefs.edit().putString("last_viewed_thread:${accountId() ?: "v1"}", threadId).apply()
    }
    fun clearLastViewedThreadId() {
        prefs.edit().remove("last_viewed_thread:${accountId() ?: "v1"}").apply()
    }
    fun sequence(): Long = prefs.getLong("event_sequence", 0)
    fun saveSequence(value: Long) { prefs.edit().putLong("event_sequence", value).apply() }
    fun selectedConnectorId(): String? = prefs.getString("selected_connector_id:${accountId() ?: "v1"}", null)
    /** Sessions archived on this phone only (agents whose computer side has no archive). */
    fun phoneArchivedIds(): Set<String> = prefs.getStringSet("phone_archived:${accountId() ?: "v1"}", emptySet())?.toSet().orEmpty()
    fun savePhoneArchivedIds(ids: Set<String>) { prefs.edit().putStringSet("phone_archived:${accountId() ?: "v1"}", ids).apply() }
    /** Per-computer/tab manual conversation order created by drag-reordering on this phone. */
    fun customThreadOrders(): Map<String, CustomThreadOrder> =
        parseCustomThreadOrdersJson(prefs.getString("thread_custom_orders:${accountId() ?: "v1"}", null))
    fun saveCustomThreadOrders(orders: Map<String, CustomThreadOrder>) {
        val key = "thread_custom_orders:${accountId() ?: "v1"}"
        if (orders.isEmpty()) prefs.edit().remove(key).apply()
        else prefs.edit().putString(key, encodeCustomThreadOrdersJson(orders)).apply()
    }
    /** Conversations whose update reminders are muted on this account (LWW synced with connectors). */
    internal fun mutedThreadEntries(): Map<String, MutedThreadEntry> =
        parseMutedThreadEntriesJson(prefs.getString("muted_threads:${accountId() ?: "v1"}", null))
    fun mutedThreadIds(): Set<String> = mutedThreadEntries().filterValues { it.muted }.keys
    internal fun saveMutedThreadEntries(entries: Map<String, MutedThreadEntry>) {
        val key = "muted_threads:${accountId() ?: "v1"}"
        val pruned = pruneMutedThreadEntries(entries)
        if (pruned.isEmpty()) prefs.edit().remove(key).apply()
        else prefs.edit().putString(key, encodeMutedThreadEntriesJson(pruned)).apply()
    }
    /** The computer each agent tab looks at: a pick on one tab does not move the others. */
    fun agentConnectorId(agent: String): String? = prefs.getString("selected_connector_id:${accountId() ?: "v1"}:agent:$agent", null)
    fun saveAgentConnectorId(agent: String, value: String) {
        prefs.edit().putString("selected_connector_id:${accountId() ?: "v1"}:agent:$agent", value).apply()
    }
    fun saveSelectedConnectorId(value: String?) {
        val key = "selected_connector_id:${accountId() ?: "v1"}"
        if (value.isNullOrBlank()) prefs.edit().remove(key).apply() else prefs.edit().putString(key, value).apply()
    }
    /** The long Codex quota (week or month) and the 5-hour one, as last read. */
    fun quotaSnapshot(): Pair<QuotaSnapshot?, QuotaSnapshot?>? {
        val namespace = accountId() ?: return null
        fun read(key: String): QuotaSnapshot? = runCatching {
            val json = JSONObject(prefs.getString("$key:$namespace", null) ?: return null)
            QuotaSnapshot(
                json.getInt("remainingPercent").coerceIn(0, 100),
                json.optLong("resetAt").takeIf { it > 0 },
                json.optInt("windowMins"),
            )
        }.getOrNull()
        val long = read("quota_snapshot")
        val short = read("quota_snapshot_short")
        return if (long == null && short == null) null else long to short
    }
    fun saveQuotaSnapshot(long: QuotaSnapshot?, short: QuotaSnapshot?) {
        val namespace = accountId() ?: return
        prefs.edit().apply {
            for ((key, snapshot) in listOf("quota_snapshot" to long, "quota_snapshot_short" to short)) {
                if (snapshot == null) remove("$key:$namespace")
                else putString("$key:$namespace", JSONObject()
                    .put("remainingPercent", snapshot.remainingPercent.coerceIn(0, 100))
                    .put("resetAt", snapshot.resetAt ?: JSONObject.NULL)
                    .put("windowMins", snapshot.windowMins)
                    .toString())
            }
        }.apply()
    }
    fun legalAccepted(version: String): Boolean = prefs.getString("legal_version", null)
        .let { it == version || (version == LegalCopy.VERSION && it in LegalCopy.STILL_ACCEPTED) }
    /** Any version was ever accepted on this install. */
    fun legalConsentedBefore(): Boolean = prefs.getString("legal_version", null) != null
    fun saveLegalConsent(version: String, diagnostics: Boolean, analytics: Boolean) {
        prefs.edit().putString("legal_version", version)
            .putBoolean("diagnostics_opt_in", diagnostics)
            .putBoolean("analytics_opt_in", analytics)
            .apply()
    }

    fun threadReadSnapshot(): ThreadReadSnapshot = synchronized(readStateLock) {
        val values = prefs.getString(threadReadWatermarksKey(), null)?.let { encoded ->
            runCatching {
                val json = JSONObject(encoded)
                json.keys().asSequence().associateWith { id -> json.optLong(id) }
            }.getOrDefault(emptyMap())
        }.orEmpty()
        ThreadReadSnapshot(
            allReadAt = prefs.getLong(allThreadsReadAtKey(), 0),
            byThread = values,
        )
    }

    fun markThreadRead(threadId: String, updatedAt: Long) = synchronized(readStateLock) {
        if (threadId.isBlank() || updatedAt <= 0) return@synchronized
        val snapshot = threadReadSnapshot()
        val updated = (snapshot.byThread + (threadId to maxOf(snapshot.byThread[threadId] ?: 0, updatedAt)))
            .entries.sortedByDescending { it.value }.take(MAX_THREAD_READ_WATERMARKS)
        val json = JSONObject()
        updated.forEach { (id, value) -> json.put(id, value) }
        prefs.edit().putString(threadReadWatermarksKey(), json.toString()).apply()
    }

    fun markAllThreadsRead(updatedAt: Long) = synchronized(readStateLock) {
        prefs.edit().putLong(allThreadsReadAtKey(), maxOf(prefs.getLong(allThreadsReadAtKey(), 0), updatedAt)).apply()
    }
    fun clear() {
        synchronized(keystoreLock) {
            cachedAccountKey = null
            cachedDevicePrivateKey = null
            cachedKeystoreKey = null
            prefs.edit().clear().apply()
        }
    }

    fun clearSession() {
        synchronized(keystoreLock) {
            cachedAccountKey = null
            prefs.edit()
                .remove("account_key")
                .remove("access")
                .remove("refresh")
                .remove("expires")
                .remove("account_id")
                .remove("protocol_version")
                .remove("direct_mode")
                .remove("direct_resume")
                .remove("cloud_session_backup")
                .remove("pending_khsci_login")
                .apply()
        }
    }

    fun invalidateAccessToken() {
        prefs.edit()
            .remove("access")
            .remove("expires")
            .apply()
    }

    private inline fun <T> withKeystoreRetryLocked(operation: String, block: () -> T): T {
        return try {
            block()
        } catch (error: Exception) {
            if (!isRetryableKeystoreOperationFailure(error)) throw error
            Log.w(LOG_TAG, "Android Keystore pruned $operation; retrying once", error)
            cachedKeystoreKey = null
            block()
        }
    }

    private fun keystoreKeyLocked(): SecretKey {
        cachedKeystoreKey?.let { return it }
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey("fengzhu_account_wrap", null) as? SecretKey)?.let {
            cachedKeystoreKey = it
            return it
        }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(KeyGenParameterSpec.Builder("fengzhu_account_wrap", KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        return generator.generateKey().also { cachedKeystoreKey = it }
    }

    companion object {
        private const val LOG_TAG = "KHLinkCrypto"
        private const val MAX_THREAD_READ_WATERMARKS = 1_000
        fun b64(value: ByteArray): String = Base64.encodeToString(value, Base64.NO_WRAP)
        fun unb64(value: String): ByteArray = Base64.decode(value, Base64.NO_WRAP)
        fun b64Url(value: ByteArray): String = Base64.encodeToString(value, Base64.NO_WRAP or Base64.URL_SAFE or Base64.NO_PADDING)
    }

    private fun readStateNamespace(): String = accountId() ?: "v1"
    private fun threadReadWatermarksKey(): String = "thread_read_watermarks:${readStateNamespace()}"
    private fun allThreadsReadAtKey(): String = "all_threads_read_at:${readStateNamespace()}"
}
