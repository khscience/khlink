package vip.fengzhu.bridge

private const val UPLOAD_UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"
private val attachmentMetadata = Regex(
    """^\[(kh ?Link 图片附件|风筑附件|附件)] ([^\r\n]*?)(?: \((\d+) bytes\))?(?:\r?\n)(?:路径：([^\r\n]+)|附件编号：($UPLOAD_UUID)(?=\r?$))""",
    setOf(RegexOption.MULTILINE, RegexOption.IGNORE_CASE),
)
private val internalUploadPath = Regex(
    """^(?:[a-z]:[\\/]|\\\\|/).*?[\\/]FengzhuAgentBridge[\\/]uploads[\\/].+[\\/]$UPLOAD_UUID-[^\\/]+$""",
    RegexOption.IGNORE_CASE,
)
private val generatedAttachmentBlock = Regex(
    """^\[(?:khLink 图片附件|风筑附件|附件)] [^\r\n]*(?:\r?\n)(?:路径：([^\r\n]+)|附件编号：$UPLOAD_UUID)$""",
    RegexOption.IGNORE_CASE,
)
private val imageAttachmentExtension = Regex("""\.(?:png|jpe?g|webp|gif|bmp|heic|heif)$""", RegexOption.IGNORE_CASE)

/** One sent file as people read it: "附件：清单.txt（59 B）". */
internal fun attachmentLabel(name: String, size: Long, image: Boolean = false): String =
    (if (image) "图片" else "附件") + "：" + name.ifBlank { "未命名" } + (if (size > 0) "（${formatBytes(size)}）" else "")

/** Show khLink's generated upload note as a plain label; ordinary user paths stay visible. */
internal fun displayUploadReferences(text: String): String = attachmentMetadata.replace(text) { match ->
    val (kind, name, size, path, id) = match.destructured
    if (id.isNotEmpty() || internalUploadPath.matches(path.trim()))
        attachmentLabel(name, size.toLongOrNull() ?: 0L, image = kind.endsWith("图片附件")) else match.value
}

/** An attachment-only queued message still needs an identifiable row. */
internal fun queuedInstructionDisplay(item: QueuedInstruction): String {
    val text = displayUploadReferences(questionReplyDisplay(item.text) ?: item.text)
    if (text.isNotBlank()) return text
    return item.attachments.joinToString("、") { it.name.ifBlank { "附件" } }
        .takeIf { it.isNotBlank() }?.let { "附件：$it" }.orEmpty()
}

/** The queue renders attachments alongside this text, including picture-only sends. */
internal fun queuedInstructionBody(item: QueuedInstruction): String {
    val text = if (item.attachments.isEmpty()) item.text else retryInstructionText(item)
    return displayUploadReferences(questionReplyDisplay(text) ?: text)
}

internal fun isQueuedImageAttachment(attachment: QueuedAttachment): Boolean =
    attachment.mimeType?.startsWith("image/", ignoreCase = true) == true ||
        imageAttachmentExtension.containsMatchIn(attachment.name)

/** Compact summary for queued/failed rows that carry images or files. */
internal fun queuedInstructionAttachmentsSummary(attachments: List<QueuedAttachment>): String? {
    if (attachments.isEmpty()) return null
    val imageCount = attachments.count(::isQueuedImageAttachment)
    val fileCount = attachments.size - imageCount
    return when {
        imageCount > 0 && fileCount > 0 -> "含 $imageCount 张图片、$fileCount 个附件"
        imageCount > 1 -> "含 $imageCount 张图片"
        imageCount == 1 -> "含 1 张图片"
        fileCount == 1 -> "含附件：${attachments.first().name.ifBlank { "附件" }}"
        else -> "含 $fileCount 个附件"
    }
}

/**
 * Recover the original user message text for resending a failed instruction
 * without duplicating khLink-generated attachment reference blocks or the
 * phone's placeholder "图片附件" text.
 */
internal fun retryInstructionText(item: QueuedInstruction): String {
    val raw = item.text.trim()
    if (item.attachments.isEmpty()) return raw
    val cleaned = raw.split(Regex("""\r?\n\r?\n"""))
        .map { it.trim() }
        .filter { part ->
            if (part.isEmpty()) return@filter false
            val match = generatedAttachmentBlock.matchEntire(part) ?: return@filter true
            val path = match.groupValues[1].trim()
            if (path.isNotEmpty() && !internalUploadPath.matches(path)) return@filter true
            false
        }
        .joinToString("\n\n")
        .trim()
    return if (cleaned == "图片附件") "" else cleaned
}

internal data class RetryAttachmentResolution(
    val attachments: List<AttachmentUpload>,
    val reusedExistingAttachmentId: Boolean,
)

/**
 * Resolve attachments when retrying a failed queued instruction:
 * - If a readable local URI is available, re-upload it so the retry gets a
 *   fresh connector attachmentId (survives >24h TTL, connector restarts, and
 *   cancelling the previous failed queue row).
 * - Otherwise, if an existing attachmentId is present, reuse it.
 * - Otherwise, fail clearly so the user knows which attachment must be re-picked.
 */
internal suspend fun resolveRetryAttachments(
    attachments: List<QueuedAttachment>,
    canReadLocal: (String) -> Boolean,
    reupload: suspend (QueuedAttachment, String) -> AttachmentUpload,
    newLocalId: () -> String = { java.util.UUID.randomUUID().toString() },
): RetryAttachmentResolution {
    if (attachments.isEmpty()) return RetryAttachmentResolution(emptyList(), reusedExistingAttachmentId = false)
    val resolved = mutableListOf<AttachmentUpload>()
    var reusedExisting = false
    for (item in attachments) {
        val localUri = item.localUri?.takeIf { it.isNotBlank() }
        if (localUri != null && canReadLocal(localUri)) {
            resolved += reupload(item, localUri)
        } else if (!item.attachmentId.isNullOrBlank()) {
            reusedExisting = true
            resolved += AttachmentUpload(
                id = newLocalId(),
                name = item.name.ifBlank { "附件" },
                localUri = item.localUri.orEmpty(),
                path = null,
                size = item.size,
                mimeType = item.mimeType,
                state = "uploaded",
                attachmentId = item.attachmentId,
            )
        } else {
            throw IllegalStateException("附件「${item.name.ifBlank { "附件" }}」已无法读取，请重新选择后发送")
        }
    }
    return RetryAttachmentResolution(resolved, reusedExisting)
}
