package vip.fengzhu.bridge

// Pictures an agent puts in its reply as ![alt](path on the computer). The
// desktop apps show them in place, so the phone does too, unless light mode
// keeps them on the computer; then each stays a link that fetches on a tap.

private val picture = Regex("""!\[([^\]\n]*)]\((<[^<>\n]+>|[^()\n]*(?:\([^()\n]*\)[^()\n]*)*)\)""")
private val pictureTitle = Regex("""\s+(?:"[^"]*"|'[^']*')$""")
private val pictureFence = Regex("""^\s*(?:>\s*)*(`{3,}|~{3,})(.*)$""")
private val codeSpan = Regex("""(`+)(?!`).*?(?<!`)\1(?!`)""")

/** The computer file a picture's address names, or null for a web address or another kind of file. */
private fun pictureTarget(raw: String): String? {
    val url = raw.trim().replace(pictureTitle, "").trim().removeSurrounding("<", ">").trim()
    if (Regex("^(https?|data|content|blob):", RegexOption.IGNORE_CASE).containsMatchIn(url)) return null
    val kind = computerFileKind(url)
    return url.takeIf { kind == ComputerFileKind.IMAGE || kind == ComputerFileKind.VIDEO }
}

private fun pictureLink(alt: String, url: String): String {
    val label = alt.ifBlank { "图片" }.replace("[", "\\[").replace("]", "\\]")
    return "[🖼 $label](${url.replace(" ", "%20").replace("(", "%28").replace(")", "%29")})"
}

/**
 * Splits a reply into text and pictures. A line holding only pictures becomes
 * those pictures. One inside a sentence, list or table keeps a link there and
 * shows after that block, so the text around it stays whole. Code is left alone.
 */
internal fun splitChatPictures(text: String, show: Boolean): List<ChatMarkdownPart> {
    if (!text.contains("![")) return listOf(ChatMarkdownPart.Markdown(text))
    val parts = mutableListOf<ChatMarkdownPart>()
    val lines = mutableListOf<String>()
    val waiting = mutableListOf<ChatMarkdownPart.Picture>()
    fun flush() {
        val block = lines.joinToString("\n").trim('\n')
        if (block.isNotBlank()) parts += ChatMarkdownPart.Markdown(block)
        lines.clear(); parts += waiting; waiting.clear()
    }
    var fence: String? = null
    for (line in text.split('\n')) {
        val mark = pictureFence.find(line)
        val open = fence
        if (open != null) {
            val close = mark?.groupValues?.get(1)
            if (close != null && close[0] == open[0] && close.length >= open.length && mark.groupValues[2].isBlank()) fence = null
            lines += line; continue
        }
        if (mark != null) { fence = mark.groupValues[1]; lines += line; continue }
        if (line.isBlank() && waiting.isNotEmpty()) { flush(); continue }
        if (!line.contains("![")) { lines += line; continue }
        val code = codeSpan.findAll(line).map { it.range }.toList()
        val found = mutableListOf<ChatMarkdownPart.Picture>()
        var rest = ""; var linked = ""; var at = 0
        for (match in picture.findAll(line)) {
            if (code.any { match.range.first in it }) continue
            val url = pictureTarget(match.groupValues[2]) ?: continue
            found += ChatMarkdownPart.Picture(match.groupValues[1].trim(), url)
            val before = line.substring(at, match.range.first)
            rest += before; linked += before + pictureLink(match.groupValues[1].trim(), url)
            at = match.range.last + 1
        }
        rest += line.substring(at); linked += line.substring(at)
        when {
            found.isEmpty() -> lines += line
            !show -> lines += linked
            rest.isBlank() -> { flush(); parts += found }
            else -> { lines += linked; waiting += found }
        }
    }
    flush()
    return parts.ifEmpty { listOf(ChatMarkdownPart.Markdown(text)) }
}

/** Decoded pictures and their shapes, so one scrolled back into view keeps its place and does not flash. */
internal object ChatPictureMemory {
    const val AUTO_LOAD_BYTES = 12L * 1024 * 1024
    private const val RECHECK_MS = 30_000L
    private val bitmaps = object : android.util.LruCache<String, android.graphics.Bitmap>(48 * 1024 * 1024) {
        override fun sizeOf(key: String, value: android.graphics.Bitmap) = value.byteCount
    }
    private val shapes = java.util.concurrent.ConcurrentHashMap<String, Pair<Int, Int>>()
    private val checked = java.util.concurrent.ConcurrentHashMap<String, Long>()

    private fun key(file: java.io.File) = "${file.absolutePath}|${file.length()}|${file.lastModified()}"
    fun bitmap(file: java.io.File): android.graphics.Bitmap? = bitmaps.get(key(file))
    /** Width and height last shown, which the same place keeps while the picture loads again. */
    fun shape(id: String): Pair<Int, Int>? = shapes[id]
    fun keep(id: String, file: java.io.File, bitmap: android.graphics.Bitmap) {
        bitmaps.put(key(file), bitmap); shapes[id] = bitmap.width to bitmap.height
    }
    /** An agent often writes a new picture over the old path: ask again, but not on every scroll. */
    fun shouldRecheck(id: String, now: Long = android.os.SystemClock.elapsedRealtime()): Boolean {
        val last = checked[id]
        if (last != null && now - last < RECHECK_MS) return false
        checked[id] = now; return true
    }
}
