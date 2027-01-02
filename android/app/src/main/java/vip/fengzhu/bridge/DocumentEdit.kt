package vip.fengzhu.bridge

import java.io.File
import java.nio.ByteBuffer
import java.security.MessageDigest
import org.json.JSONObject

internal const val DOCUMENT_EDIT_BYTES = 512 * 1024
private val documentTypes = "txt md markdown html htm csv tsv json jsonl yaml yml xml toml log css tex rst".split(" ").toSet()
internal fun editableDocument(name: String) = name.substringAfterLast('.', "").lowercase() in documentTypes
internal fun documentBackup(folder: File) = File(folder, ".khlink-edit-base-v1")
internal fun documentOriginal(file: File) = documentBackup(checkNotNull(file.parentFile))
internal fun documentDigest(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes)
    .joinToString("") { "%02x".format(it) }

private fun readDocumentBytes(file: File): ByteArray {
    check(file.isFile && editableDocument(file.name)) { "请重新取回可编辑的文档" }
    check(file.length() <= DOCUMENT_EDIT_BYTES) { "超过 512 KB，仅支持阅读和下载" }
    return file.readBytes().also { check(it.size <= DOCUMENT_EDIT_BYTES) { "文件太大，无法编辑" } }
}

internal data class DocumentEdit(
    val text: String,
    val sha: String,
    val bom: Boolean,
    val lineEnding: String,
    val pending: Boolean,
) {
    fun encode(value: String): ByteArray {
        check('\u0000' !in value) { "文本不能包含空字符" }
        val normalized = value.replace("\r\n", "\n").replace('\r', '\n')
        val raw = (if (bom) "\uFEFF" else "") + normalized.replace("\n", lineEnding)
        val bytes = raw.toByteArray(Charsets.UTF_8)
        check(bytes.size <= DOCUMENT_EDIT_BYTES) { "保存后不能超过 512 KB，请缩短内容" }
        check(String(bytes, Charsets.UTF_8) == raw) { "文字编码异常，请检查后重试" }
        return bytes
    }
}

internal fun readDocumentEdit(file: File): DocumentEdit {
    val bytes = readDocumentBytes(file)
    val raw = runCatching { Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString() }.getOrNull()
    check(raw != null && '\u0000' !in raw) { "仅支持 UTF-8 纯文本，请在电脑上转换编码后重试" }
    val text = raw.removePrefix("\uFEFF")
    val lineEnding = when {
        "\r\n" in text -> "\r\n"
        '\r' in text -> "\r"
        else -> "\n"
    }
    return DocumentEdit(text.replace("\r\n", "\n").replace('\r', '\n'), documentDigest(bytes),
        raw.startsWith('\uFEFF'), lineEnding, documentOriginal(file).isFile)
}

// API 24/25 use Android's rename(2). The Windows JVM test runner needs Files.move.
@android.annotation.SuppressLint("NewApi")
internal fun writeDocumentAtomically(file: File, bytes: ByteArray) {
    val temp = File.createTempFile("kh-edit-", ".tmp", file.parentFile)
    try {
        temp.outputStream().use { it.write(bytes); it.fd.sync() }
        if (android.os.Build.VERSION.SDK_INT >= 26 || File.separatorChar == '\\') {
            java.nio.file.Files.move(temp.toPath(), file.toPath(), java.nio.file.StandardCopyOption.ATOMIC_MOVE,
                java.nio.file.StandardCopyOption.REPLACE_EXISTING)
        } else check(temp.renameTo(file)) { "无法保存手机副本" }
    } finally { temp.delete() }
}

// The original and the editable copy live in the same account/computer-scoped
// download folder. Only the first edit takes a snapshot, even across restarts.
internal fun saveLocalDocument(file: File, edit: DocumentEdit, text: String): DocumentEdit {
    val previous = readDocumentBytes(file)
    check(documentDigest(previous) == edit.sha) { "手机副本已变化，请重新打开" }
    val next = edit.encode(text)
    val original = documentOriginal(file)
    if (!previous.contentEquals(next)) {
        val first = !original.exists()
        if (first) writeDocumentAtomically(original, previous)
        try { writeDocumentAtomically(file, next) }
        catch (error: Exception) {
            if (first) original.delete()
            throw error
        }
    }
    if (original.isFile && original.readBytes().contentEquals(next)) original.delete()
    return readDocumentEdit(file)
}

internal fun restoreDocument(file: File, edit: DocumentEdit) {
    val original = documentOriginal(file)
    check(original.isFile && documentDigest(readDocumentBytes(file)) == edit.sha) { "副本已变化，请重新打开" }
    writeDocumentAtomically(file, original.readBytes())
    check(original.delete()) { "无法清除待回传状态" }
}

internal suspend fun returnDocument(
    file: File, path: String, computer: String, edit: DocumentEdit,
    send: suspend (JSONObject) -> JSONObject,
): JSONObject {
    val original = documentOriginal(file)
    check(edit.pending && original.isFile) { "请先保存修改" }
    val bytes = readDocumentBytes(file)
    check(documentDigest(bytes) == edit.sha) { "手机副本已变化，请重新核对" }
    val packet = JSONObject().put("path", path).put("computer", computer)
        .put("baseSha256", documentDigest(original.readBytes())).put("sha256", edit.sha)
        .put("data", kotlin.io.encoding.Base64.encode(bytes))
    val receipt = send(packet)
    check(receipt.optString("sha256") == edit.sha && receipt.optLong("total", -1L) == bytes.size.toLong()
        && receipt.optLong("modifiedAt", -1L) >= 0) { "未收到完整的电脑保存回执，请核对后重试" }
    return receipt
}

internal fun finishDocumentReturn(file: File, edit: DocumentEdit, metadata: File, meta: JSONObject, reply: JSONObject): DocumentEdit {
    check(file.isFile && documentDigest(file.readBytes()) == edit.sha) { "手机副本已变化，请重新核对" }
    meta.put("total", reply.getLong("total")).put("modifiedAt", reply.getLong("modifiedAt"))
        .put("fetchedAt", System.currentTimeMillis())
    writeDocumentAtomically(metadata, meta.toString().toByteArray())
    check(documentOriginal(file).delete()) { "电脑已保存，手机状态未能更新，请重新核对" }
    return readDocumentEdit(file)
}
