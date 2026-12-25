package vip.fengzhu.bridge

/**
 * Structured representation of a Codex Desktop `:codex-file-citation{...}`
 * directive emitted inside assistant messages for generated artifacts (Excel
 * workbooks, Word documents, PDFs, etc.) and cited source files.
 */
internal data class CodexFileCitation(
    val path: String,
    val label: String? = null,
    val artifactKind: String? = null,
    val purpose: String? = null,
    val sheet: String? = null,
    val range: String? = null,
    val pageNumber: String? = null,
) {
    val displayName: String
        get() = label?.trim()?.takeIf { it.isNotEmpty() } ?: computerFileName(path)

    val extension: String
        get() = displayName.substringAfterLast('.', "").lowercase()

    val isSpreadsheet: Boolean
        get() = artifactKind.equals("workbook", ignoreCase = true) ||
            extension in setOf("xlsx", "xlsm", "xls", "xlsb", "ods")

    val isWordDocument: Boolean
        get() = artifactKind.equals("document", ignoreCase = true) ||
            extension in setOf("docx", "doc", "rtf", "odt")

    val isPresentation: Boolean
        get() = artifactKind.equals("presentation", ignoreCase = true) ||
            extension in setOf("pptx", "ppt", "key", "odp")

    val isPdf: Boolean
        get() = artifactKind.equals("pdf", ignoreCase = true) || extension == "pdf"

    val kindLabel: String
        get() = when {
            isSpreadsheet -> "Excel"
            isWordDocument -> "Word"
            isPresentation -> "PowerPoint"
            isPdf -> "PDF"
            extension in setOf("csv", "tsv") -> "表格文件"
            computerFileKind(displayName) == ComputerFileKind.IMAGE -> "图片"
            computerFileKind(displayName) == ComputerFileKind.VIDEO -> "视频"
            computerFileKind(displayName) == ComputerFileKind.AUDIO -> "音频"
            computerFileKind(displayName) == ComputerFileKind.MARKDOWN -> "Markdown"
            computerFileKind(displayName) == ComputerFileKind.HTML -> "网页"
            else -> "文件"
        }

    val detailSubtitle: String
        get() = buildList {
            add(kindLabel)
            sheet?.trim()?.takeIf { it.isNotEmpty() }?.let { add(it) }
            range?.trim()?.takeIf { it.isNotEmpty() }?.let { add(it) }
            pageNumber?.trim()?.takeIf { it.isNotEmpty() }?.let { add("第 $it 页") }
        }.joinToString(" · ")

    val inlineLinkLabel: String
        get() {
            val loc = buildList {
                sheet?.trim()?.takeIf { it.isNotEmpty() }?.let { add(it) }
                range?.trim()?.takeIf { it.isNotEmpty() }?.let { add(it) }
                pageNumber?.trim()?.takeIf { it.isNotEmpty() }?.let { add("第 $it 页") }
            }.joinToString(" · ")
            return if (loc.isEmpty()) displayName else "$displayName ($loc)"
        }
}

internal sealed interface ChatMarkdownPart {
    data class Markdown(val text: String) : ChatMarkdownPart
    data class FileCard(val citation: CodexFileCitation) : ChatMarkdownPart
    data class Picture(val alt: String, val url: String) : ChatMarkdownPart
}

private val DIRECTIVE_FENCE_OPEN = Regex("""^\s*(?:>\s*)*(`{3,}|~{3,})""")
private val DIRECTIVE_FENCE_CLOSE = Regex("""^\s*(?:>\s*)*(`{3,}|~{3,})\s*$""")

private data class ParsedDirective(
    val name: String,
    val bracketText: String?,
    val attrs: Map<String, String>,
    val endIndex: Int,
)

/**
 * Parses a `:codex-file-citation[opt]{key="val"}` or `:codex-followup[text]{...}`
 * directive starting at [start] in [line]. Returns null if incomplete or invalid.
 */
private fun parseCodexDirectiveAt(line: String, start: Int): ParsedDirective? {
    var i = start
    if (i >= line.length || line[i] != ':') return null
    while (i < line.length && line[i] == ':' && i - start < 2) i++
    val nameStart = i
    if (!line.startsWith("codex-", nameStart, ignoreCase = true)) return null
    while (i < line.length && (line[i].isLetterOrDigit() || line[i] == '-' || line[i] == '_')) i++
    val name = line.substring(nameStart, i).lowercase()
    if (name != "codex-file-citation" && name != "codex-followup") return null

    var bracketText: String? = null
    if (i < line.length && line[i] == '[') {
        val close = line.indexOf(']', i + 1)
        if (close < 0) return null
        bracketText = line.substring(i + 1, close)
        i = close + 1
    }

    val attrs = LinkedHashMap<String, String>()
    if (i < line.length && line[i] == '{') {
        i++
        while (i < line.length) {
            while (i < line.length && line[i].isWhitespace()) i++
            if (i >= line.length) return null
            if (line[i] == '}') {
                i++
                return ParsedDirective(name, bracketText, attrs, i)
            }
            val keyStart = i
            while (i < line.length && (line[i].isLetterOrDigit() || line[i] == '_' || line[i] == '-')) i++
            if (i == keyStart) return null
            val key = line.substring(keyStart, i).lowercase()
            while (i < line.length && line[i].isWhitespace()) i++
            if (i < line.length && line[i] == '=') {
                i++
                while (i < line.length && line[i].isWhitespace()) i++
                if (i >= line.length) return null
                val value = if (line[i] == '"' || line[i] == '\'') {
                    val quote = line[i++]
                    val buf = StringBuilder()
                    var closed = false
                    while (i < line.length) {
                        val c = line[i++]
                        if (c == '\\' && i < line.length) {
                            val next = line[i]
                            if (next == quote || next == '\\') {
                                buf.append(next)
                                i++
                            } else {
                                // Keep Windows backslashes like `C:\dir\file.xlsx` intact.
                                buf.append(c)
                            }
                        } else if (c == quote) {
                            closed = true
                            break
                        } else {
                            buf.append(c)
                        }
                    }
                    if (!closed) return null
                    buf.toString()
                } else {
                    val vStart = i
                    while (i < line.length && !line[i].isWhitespace() && line[i] != '}') i++
                    line.substring(vStart, i)
                }
                attrs[key] = value
            } else {
                attrs[key] = "true"
            }
        }
        return null
    }
    return if (bracketText != null) ParsedDirective(name, bracketText, attrs, i) else null
}

private fun ParsedDirective.toFileCitation(): CodexFileCitation? {
    if (name != "codex-file-citation") return null
    val rawPath = attrs["path"]?.trim().orEmpty()
    if (rawPath.isEmpty()) return null
    val label = bracketText?.trim()?.takeIf { it.isNotEmpty() }
        ?: attrs["label"]?.trim()?.takeIf { it.isNotEmpty() }
        ?: attrs["title"]?.trim()?.takeIf { it.isNotEmpty() }
    return CodexFileCitation(
        path = rawPath,
        label = label,
        artifactKind = attrs["artifact_kind"] ?: attrs["kind"],
        purpose = attrs["purpose"],
        sheet = attrs["sheet"],
        range = attrs["range"],
        pageNumber = attrs["page_number"] ?: attrs["page"],
    )
}

private fun escapeCitationLinkText(text: String): String =
    text.replace(Regex("[!-/:-@\\[-`{-~]")) { "\\" + it.value }

/**
 * Scans a single non-fenced line outside inline code spans for standalone
 * `:codex-file-citation{...}` directives. Returns the list of citations if the
 * ENTIRE line consists only of file citations and whitespace, else null.
 */
private fun parseStandaloneCitationLine(line: String): List<CodexFileCitation>? {
    if (!line.contains("codex-file-citation", ignoreCase = true)) return null
    val results = mutableListOf<CodexFileCitation>()
    var i = 0
    while (i < line.length) {
        while (i < line.length && line[i].isWhitespace()) i++
        if (i >= line.length) break
        val parsed = parseCodexDirectiveAt(line, i) ?: return null
        val citation = parsed.toFileCitation() ?: return null
        results += citation
        i = parsed.endIndex
    }
    return results.takeIf { it.isNotEmpty() }
}

/**
 * Rewrites inline `:codex-file-citation{...}` into clickable Markdown links and
 * `:codex-followup[label]{...}` into plain visible phrases outside inline code.
 */
private fun rewriteInlineCodexDirectives(line: String, linkifyFiles: Boolean): String {
    if (!line.contains("codex-", ignoreCase = true)) return line
    val out = StringBuilder(line.length + 16)
    var i = 0
    while (i < line.length) {
        if (line[i] == '`') {
            var ticks = 0
            while (i + ticks < line.length && line[i + ticks] == '`') ticks++
            var close = i + ticks
            var found = -1
            while (close < line.length) {
                if (line[close] == '`') {
                    var run = 0
                    while (close + run < line.length && line[close + run] == '`') run++
                    if (run == ticks) { found = close; break }
                    close += run
                } else {
                    close++
                }
            }
            if (found >= 0) {
                out.append(line, i, found + ticks)
                i = found + ticks
            } else {
                out.append(line, i, i + ticks)
                i += ticks
            }
            continue
        }
        if (line[i] == ':') {
            val parsed = parseCodexDirectiveAt(line, i)
            if (parsed != null) {
                when (parsed.name) {
                    "codex-file-citation" -> {
                        val citation = parsed.toFileCitation()
                        if (citation != null) {
                            if (linkifyFiles) {
                                out.append('[')
                                    .append(escapeCitationLinkText(citation.inlineLinkLabel))
                                    .append("](")
                                    .append(computerFileUrl(citation.path))
                                    .append(')')
                            } else {
                                out.append(citation.inlineLinkLabel)
                            }
                            i = parsed.endIndex
                            continue
                        }
                    }
                    "codex-followup" -> {
                        val visible = parsed.bracketText?.trim().orEmpty()
                        if (visible.isNotEmpty()) out.append(visible)
                        i = parsed.endIndex
                        continue
                    }
                }
            }
        }
        out.append(line[i])
        i++
    }
    return out.toString()
}

/**
 * Splits a chat Markdown string into interleaved Markdown chunks and native
 * [ChatMarkdownPart.FileCard] items for standalone `:codex-file-citation{...}`
 * lines, while turning inline citations into clickable file links. Fenced code
 * blocks and inline code spans are untouched.
 */
internal fun splitChatMarkdownWithCitations(raw: String, linkifyInline: Boolean = true): List<ChatMarkdownPart> {
    val normalized = raw.replace("\r\n", "\n")
    if (!normalized.contains("codex-", ignoreCase = true)) {
        return listOf(ChatMarkdownPart.Markdown(normalized))
    }
    val parts = mutableListOf<ChatMarkdownPart>()
    val mdBuf = StringBuilder()
    fun flushMarkdown() {
        val text = mdBuf.toString().trim('\n')
        if (text.isNotEmpty()) parts += ChatMarkdownPart.Markdown(text)
        mdBuf.clear()
    }
    var fence: String? = null
    val lines = normalized.split('\n')
    for (idx in lines.indices) {
        val line = lines[idx]
        val marker = DIRECTIVE_FENCE_OPEN.find(line)?.groupValues?.get(1)
        if (fence != null) {
            val close = DIRECTIVE_FENCE_CLOSE.find(line)?.groupValues?.get(1)
            if (close != null && close[0] == fence[0] && close.length >= fence.length) fence = null
            if (mdBuf.isNotEmpty()) mdBuf.append('\n')
            mdBuf.append(line)
            continue
        }
        if (marker != null) {
            fence = marker
            if (mdBuf.isNotEmpty()) mdBuf.append('\n')
            mdBuf.append(line)
            continue
        }
        val standalone = parseStandaloneCitationLine(line)
        if (standalone != null) {
            flushMarkdown()
            standalone.forEach { parts += ChatMarkdownPart.FileCard(it) }
        } else {
            if (mdBuf.isNotEmpty()) mdBuf.append('\n')
            mdBuf.append(rewriteInlineCodexDirectives(line, linkifyInline))
        }
    }
    flushMarkdown()
    return parts.ifEmpty { listOf(ChatMarkdownPart.Markdown(normalized)) }
}

/** Replaces Codex file/followup directives with clean human-readable labels for previews. */
internal fun stripCodexDirectivesForPreview(raw: String): String {
    if (!raw.contains("codex-", ignoreCase = true)) return raw
    return raw.replace("\r\n", "\n").split('\n').joinToString("\n") { line ->
        rewriteInlineCodexDirectives(line, linkifyFiles = false)
    }
}

/**
 * If [cut] lands inside a `:codex-file-citation{...}` or `:codex-followup[...]{...}`
 * directive on [lineStart]..end, returns the end index right after the directive
 * so typewriter animation never flashes raw directive syntax.
 */
internal fun codexDirectiveEndIfInside(text: String, lineStart: Int, cut: Int): Int? {
    val lineEnd = text.indexOf('\n', lineStart).let { if (it < 0) text.length else it }
    if (cut <= lineStart || cut >= lineEnd) return null
    val line = text.substring(lineStart, lineEnd)
    if (!line.contains("codex-", ignoreCase = true)) return null
    var search = 0
    while (search < line.length) {
        val colon = line.indexOf(':', search)
        if (colon < 0) break
        val parsed = parseCodexDirectiveAt(line, colon)
        if (parsed != null) {
            val absStart = lineStart + colon
            val absEnd = lineStart + parsed.endIndex
            if (cut in (absStart + 1) until absEnd) return absEnd
            search = parsed.endIndex
        } else {
            search = colon + 1
        }
    }
    return null
}

/**
 * Resolves a cited file [path] against the conversation [cwd], supporting both
 * Windows drive paths (`I:/...` / `I:\...`), POSIX paths (`/Users/...`), and
 * relative paths.
 */
internal fun resolveCitationComputerPath(path: String, cwd: String): String {
    val trimmed = path.trim()
    computerPathFromLink(trimmed, cwd)?.let { return it }
    if (trimmed.startsWith("/")) return trimmed
    if (cwd.startsWith("/") && trimmed.isNotEmpty()) {
        return cwd.trimEnd('/') + "/" + trimmed.trimStart('/')
    }
    return trimmed
}
