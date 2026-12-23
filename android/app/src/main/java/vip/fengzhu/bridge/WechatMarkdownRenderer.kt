package vip.fengzhu.bridge

import org.intellij.markdown.flavours.gfm.GFMFlavourDescriptor
import org.intellij.markdown.html.HtmlGenerator
import org.intellij.markdown.parser.MarkdownParser
import java.security.SecureRandom
import java.util.Locale

internal data class WechatMarkdownDocument(
    val html: String,
    val localImages: Map<String, String>,
    val codeBlocks: List<String>,
    val scriptNonce: String = "",
)

private val WECHAT_NONCE_RANDOM = SecureRandom()

internal fun generateWechatScriptNonce(): String {
    val bytes = ByteArray(18)
    WECHAT_NONCE_RANDOM.nextBytes(bytes)
    return bytes.joinToString("") { "%02x".format(it) }
}

internal fun wechatArticleCspHeader(host: String, scriptNonce: String): String =
    "default-src 'none'; img-src https://$host https: data:; style-src 'unsafe-inline'; script-src 'nonce-$scriptNonce'"

private val CODE_FENCE_REGEX = Regex(
    """<pre><code(?:\s+class="language-([^"]+)")?>([\s\S]*?)</code></pre>""",
    RegexOption.IGNORE_CASE,
)
private val STANDALONE_PRE_REGEX = Regex(
    """<pre><code>([\s\S]*?)</code></pre>""",
    RegexOption.IGNORE_CASE,
)
private val IMG_TAG_REGEX = Regex("""(?is)<img\b([^>]*)/?>""")
private val TABLE_BLOCK_REGEX = Regex("""(?is)<table\b[^>]*>[\s\S]*?</table>""")
private val ATTR_REGEX = Regex("""(?i)\b([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))""")

private val ALLOWED_HTML_TAGS = setOf(
    "p", "br", "hr",
    "h1", "h2", "h3", "h4", "h5", "h6",
    "strong", "b", "em", "i", "u", "s", "del",
    "code", "pre", "blockquote",
    "ul", "ol", "li",
    "table", "thead", "tbody", "tr", "th", "td",
    "a", "img",
    "span", "div", "section", "figure", "figcaption",
    "sup", "sub", "mark", "details", "summary",
)
private val VOID_HTML_TAGS = setOf("br", "hr", "img")
private val RAW_DROP_CONTENT_TAGS = setOf(
    "script", "style", "iframe", "noscript", "textarea", "title", "xmp", "noembed", "noframes",
)
private val NESTED_DROP_CONTENT_TAGS = setOf(
    "object", "embed", "template", "svg", "math", "form", "applet",
)
private val ALLOWED_ALIGN_VALUES = setOf("left", "center", "right", "justify")
private val ALLOWED_DIR_VALUES = setOf("ltr", "rtl", "auto")
private val SAFE_LANG_REGEX = Regex("""^[a-zA-Z0-9-]{1,32}$""")
private val SAFE_DIM_REGEX = Regex("""^\d{1,5}(?:px|%)?$""", RegexOption.IGNORE_CASE)
private val SAFE_DATA_IMAGE_REGEX = Regex(
    """^data:image/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$""",
    RegexOption.IGNORE_CASE,
)
private val ALLOWED_STYLE_PROPERTIES = setOf(
    "color", "background-color", "text-align", "font-weight", "font-style",
    "text-decoration", "font-size", "line-height", "vertical-align",
    "white-space", "width", "max-width",
)
private val SAFE_STYLE_VALUE_REGEX = Regex("""^[a-zA-Z0-9#%.,()+\s-]+$""")
private val DANGEROUS_STYLE_TOKENS = listOf(
    "url", "expression", "import", "behavior", "binding", "javascript", "vbscript", "data:",
)
private val NAMED_HTML_ENTITIES = mapOf(
    "amp" to "&",
    "lt" to "<",
    "gt" to ">",
    "quot" to "\"",
    "apos" to "'",
    "nbsp" to " ",
    "tab" to "\t",
    "newline" to "\n",
    "colon" to ":",
    "sol" to "/",
    "bsol" to "\\",
    "lpar" to "(",
    "rpar" to ")",
    "semi" to ";",
    "num" to "#",
    "excl" to "!",
    "quest" to "?",
    "equals" to "=",
    "commat" to "@",
    "percnt" to "%",
    "plus" to "+",
    "period" to ".",
    "comma" to ",",
    "hyphen" to "-",
    "lowbar" to "_",
)

internal fun renderWechatMarkdownDocument(
    markdown: String,
    documentPath: String,
    originHost: String,
    topPaddingPx: Int = 20,
    scriptNonce: String = generateWechatScriptNonce(),
): WechatMarkdownDocument {
    val safeNonce = scriptNonce
        .filter { it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it == '-' || it == '_' }
        .ifBlank { generateWechatScriptNonce() }
    val normalized = fixCjkEmphasis(linkifyWebUrls(markdown.replace("\r\n", "\n")))
    val flavour = GFMFlavourDescriptor()
    val tree = MarkdownParser(flavour).buildMarkdownTreeFromString(normalized)
    val generated = HtmlGenerator(normalized, tree, flavour, false).generateHtml()
    val rawBody = generated
        .removePrefix("<body>")
        .removeSuffix("</body>")

    val codeBlocks = mutableListOf<String>()
    val codeCardPlaceholders = mutableListOf<String>()
    val placeholderSeed = generateWechatScriptNonce()

    fun registerCodeCard(rawLang: String?, escapedCode: String): String {
        val index = codeBlocks.size
        val rawCode = decodeHtmlEntities(escapedCode).removeSuffix("\n")
        codeBlocks += rawCode
        val lang = rawLang?.trim().orEmpty()
        val highlighted = highlightWechatCode(rawCode, lang)
        val langHtml = if (lang.isNotEmpty()) {
            """<span class="code-lang">${escapeHtmlText(lang.uppercase(Locale.ROOT))}</span>"""
        } else {
            """<span class="code-lang"></span>"""
        }
        val cardHtml = buildString {
            append("""<div class="code-card">""")
            append("""<div class="code-bar">""")
            append("""<span class="cd cd-r"></span><span class="cd cd-y"></span><span class="cd cd-g"></span>""")
            append(langHtml)
            append("""<button type="button" class="code-copy" data-code-idx="$index">复制</button>""")
            append("""</div>""")
            append("""<pre><code>""")
            append(highlighted)
            append("""</code></pre></div>""")
        }
        val token = "KHLINKCODECARD${placeholderSeed}X${index}END"
        codeCardPlaceholders += cardHtml
        return token
    }

    // 1. Extract code blocks first so HTML sanitization never mutates code examples.
    var body = CODE_FENCE_REGEX.replace(rawBody) { match ->
        registerCodeCard(match.groupValues[1], match.groupValues[2])
    }
    body = STANDALONE_PRE_REGEX.replace(body) { match ->
        registerCodeCard(null, match.groupValues[1])
    }

    // 2. Sanitize dangerous raw HTML while keeping safe layout tags like <div align="center">.
    body = sanitizeWechatHtml(body)

    // 3. Wrap tables in horizontal-scroll container for narrow phone screens.
    body = TABLE_BLOCK_REGEX.replace(body) { match ->
        """<div class="table-wrap">${match.value}</div>"""
    }

    // 4. Rewrite <img> tags so local computer relative paths load via isolated origin.
    val localImages = linkedMapOf<String, String>()
    var imageCounter = 0
    body = IMG_TAG_REGEX.replace(body) { match ->
        val rawAttrs = match.groupValues[1]
        val attrs = parseHtmlAttributes(rawAttrs)
        val rawSrc = decodeHtmlEntities(attrs["src"].orEmpty()).trim()
        val alt = escapeHtmlAttr(decodeHtmlEntities(attrs["alt"].orEmpty()))
        val title = attrs["title"]?.let { escapeHtmlAttr(decodeHtmlEntities(it)) }
        val titlePart = if (!title.isNullOrBlank()) """ title="$title"""" else ""
        val safeDataUrl = sanitizeDataImageUrl(rawSrc)
        if (safeDataUrl != null) {
            """<img src="${escapeHtmlAttr(safeDataUrl)}" alt="$alt"$titlePart />"""
        } else when (val source = markdownImageSource(rawSrc, documentPath)) {
            is MarkdownImageSource.Computer -> {
                val ext = source.path.substringAfterLast('.', "png")
                    .lowercase(Locale.ROOT)
                    .filter { it in 'a'..'z' || it in '0'..'9' }
                    .ifBlank { "png" }
                val tokenPath = "/doc-img/img-${imageCounter++}.$ext"
                localImages[tokenPath] = source.path
                val safeUrl = "https://$originHost$tokenPath"
                """<img src="$safeUrl" data-orig-src="local:$tokenPath" alt="$alt"$titlePart />"""
            }
            is MarkdownImageSource.Web -> {
                val safeUrl = escapeHtmlAttr(source.url)
                """<img src="$safeUrl" data-orig-src="$safeUrl" alt="$alt"$titlePart />"""
            }
            null -> {
                val label = if (alt.isNotBlank()) "图片地址不可用：$alt" else "图片地址不可用"
                """<div class="img-notice">$label</div>"""
            }
        }
    }

    // 5. Restore code cards.
    for (index in codeCardPlaceholders.indices) {
        body = body.replace("KHLINKCODECARD${placeholderSeed}X${index}END", codeCardPlaceholders[index])
    }

    val fullHtml = buildString(body.length + WECHAT_TECH_BLUE_CSS.length + 1024) {
        append("<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">")
        append("<meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0, maximum-scale=3.0\">")
        append("<meta name=\"color-scheme\" content=\"light\">")
        append("<style>")
        append(WECHAT_TECH_BLUE_CSS)
        if (topPaddingPx != 20) append("body{padding-top:${topPaddingPx.coerceAtLeast(0)}px;}")
        append("</style></head><body>")
        append(body)
        append("""<script nonce="$safeNonce">""")
        append(WECHAT_READER_SCRIPT)
        append("</script></body></html>")
    }
    return WechatMarkdownDocument(
        html = fullHtml,
        localImages = localImages,
        codeBlocks = codeBlocks,
        scriptNonce = safeNonce,
    )
}

internal fun sanitizeWechatHtml(html: String): String {
    if (html.isEmpty()) return ""
    val out = StringBuilder(html.length)
    val len = html.length
    var i = 0
    while (i < len) {
        val ch = html[i]
        if (ch != '<') {
            out.append(ch)
            i++
            continue
        }
        // HTML comment <!-- ... -->
        if (html.startsWith("<!--", i)) {
            val end = html.indexOf("-->", i + 4)
            i = if (end >= 0) end + 3 else len
            continue
        }
        // Doctype, CDATA, processing instruction <! ... > or <? ... >
        if (i + 1 < len && (html[i + 1] == '!' || html[i + 1] == '?')) {
            val end = html.indexOf('>', i + 2)
            i = if (end >= 0) end + 1 else len
            continue
        }
        // Closing tag </name ...>
        if (i + 1 < len && html[i + 1] == '/') {
            val nameStart = i + 2
            var nameEnd = nameStart
            while (nameEnd < len && isTagNameChar(html[nameEnd])) nameEnd++
            val closeGt = html.indexOf('>', nameEnd)
            if (closeGt < 0) {
                // Unclosed tag at EOF: drop it.
                i = len
                continue
            }
            val tagName = html.substring(nameStart, nameEnd).lowercase(Locale.ROOT)
            if (tagName in ALLOWED_HTML_TAGS && tagName !in VOID_HTML_TAGS) {
                out.append("</").append(tagName).append('>')
            }
            i = closeGt + 1
            continue
        }
        // Opening tag <name ...>
        if (i + 1 < len && html[i + 1].isAsciiLetter()) {
            val nameStart = i + 1
            var cursor = nameStart
            while (cursor < len && isTagNameChar(html[cursor])) cursor++
            val tagName = html.substring(nameStart, cursor).lowercase(Locale.ROOT)
            val attrs = linkedMapOf<String, String?>()
            var selfClosing = false
            var closed = false
            var abortedBeforeNewTag = false
            while (cursor < len) {
                while (cursor < len && (html[cursor].isHtmlSpace() || html[cursor] == '/')) {
                    if (html[cursor] == '/' && cursor + 1 < len && html[cursor + 1] == '>') {
                        selfClosing = true
                    }
                    cursor++
                }
                if (cursor >= len) break
                val c = html[cursor]
                if (c == '>') {
                    closed = true
                    cursor++
                    break
                }
                if (c == '<') {
                    // Malformed unclosed tag colliding with a new `<`: drop it and parse from `<`.
                    abortedBeforeNewTag = true
                    break
                }
                val attrNameStart = cursor
                while (cursor < len && !html[cursor].isHtmlSpace() && html[cursor] != '=' &&
                    html[cursor] != '>' && html[cursor] != '/' && html[cursor] != '<'
                ) {
                    cursor++
                }
                val rawAttrName = html.substring(attrNameStart, cursor).lowercase(Locale.ROOT)
                while (cursor < len && html[cursor].isHtmlSpace()) cursor++
                var attrValue: String? = null
                if (cursor < len && html[cursor] == '=') {
                    cursor++
                    while (cursor < len && html[cursor].isHtmlSpace()) cursor++
                    if (cursor < len && (html[cursor] == '"' || html[cursor] == '\'')) {
                        val quote = html[cursor++]
                        val valStart = cursor
                        while (cursor < len && html[cursor] != quote) cursor++
                        attrValue = html.substring(valStart, cursor)
                        if (cursor < len && html[cursor] == quote) cursor++
                    } else {
                        val valStart = cursor
                        while (cursor < len && !html[cursor].isHtmlSpace() && html[cursor] != '>' && html[cursor] != '<') {
                            if (html[cursor] == '/' && cursor + 1 < len && html[cursor + 1] == '>') break
                            cursor++
                        }
                        attrValue = html.substring(valStart, cursor)
                    }
                }
                if (rawAttrName.isNotEmpty() && rawAttrName !in attrs) {
                    attrs[rawAttrName] = attrValue
                }
            }
            if (abortedBeforeNewTag) {
                i = cursor
                continue
            }
            if (!closed) {
                // Unclosed tag reaching EOF: discard.
                i = len
                continue
            }
            i = cursor
            if (tagName in RAW_DROP_CONTENT_TAGS) {
                if (!selfClosing) i = skipRawTagContent(html, i, tagName)
                continue
            }
            if (tagName in NESTED_DROP_CONTENT_TAGS) {
                if (!selfClosing) i = skipNestedTagContent(html, i, tagName)
                continue
            }
            if (tagName !in ALLOWED_HTML_TAGS) continue

            val cleanAttrs = sanitizeTagAttributes(tagName, attrs)
            out.append('<').append(tagName)
            for ((attrName, attrVal) in cleanAttrs) {
                if (attrVal == null) {
                    out.append(' ').append(attrName)
                } else {
                    out.append(' ').append(attrName).append("=\"").append(escapeHtmlAttr(attrVal)).append('"')
                }
            }
            if (tagName in VOID_HTML_TAGS && selfClosing) {
                out.append(" />")
            } else {
                out.append('>')
            }
            continue
        }
        // Stray '<' that does not begin a tag: escape so WebView cannot re-parse it as markup.
        out.append("&lt;")
        i++
    }
    return out.toString()
}

private fun Char.isAsciiLetter(): Boolean = this in 'a'..'z' || this in 'A'..'Z'
private fun Char.isHtmlSpace(): Boolean = this == ' ' || this == '\t' || this == '\n' || this == '\r' || this == '\u000C'
private fun isTagNameChar(c: Char): Boolean = c.isAsciiLetter() || c in '0'..'9' || c == '-' || c == ':'

private fun skipRawTagContent(html: String, start: Int, tagName: String): Int {
    val len = html.length
    var cursor = start
    while (cursor < len) {
        val lt = html.indexOf('<', cursor)
        if (lt < 0) return len
        if (lt + 2 + tagName.length <= len && html[lt + 1] == '/' &&
            html.regionMatches(lt + 2, tagName, 0, tagName.length, ignoreCase = true)
        ) {
            val after = lt + 2 + tagName.length
            if (after == len || html[after].isHtmlSpace() || html[after] == '>' || html[after] == '/') {
                val gt = html.indexOf('>', after)
                return if (gt >= 0) gt + 1 else len
            }
        }
        cursor = lt + 1
    }
    return len
}

private fun skipNestedTagContent(html: String, start: Int, tagName: String): Int {
    val len = html.length
    var cursor = start
    var depth = 1
    while (cursor < len && depth > 0) {
        val lt = html.indexOf('<', cursor)
        if (lt < 0) return len
        if (lt + 2 + tagName.length <= len && html[lt + 1] == '/' &&
            html.regionMatches(lt + 2, tagName, 0, tagName.length, ignoreCase = true)
        ) {
            val after = lt + 2 + tagName.length
            if (after == len || html[after].isHtmlSpace() || html[after] == '>' || html[after] == '/') {
                val gt = html.indexOf('>', after)
                depth--
                cursor = if (gt >= 0) gt + 1 else len
                continue
            }
        } else if (lt + 1 + tagName.length <= len &&
            html.regionMatches(lt + 1, tagName, 0, tagName.length, ignoreCase = true)
        ) {
            val after = lt + 1 + tagName.length
            if (after == len || html[after].isHtmlSpace() || html[after] == '>' || html[after] == '/') {
                val gt = html.indexOf('>', after)
                if (gt < 0) return len
                val isSelfClosing = gt > lt + 1 && html[gt - 1] == '/'
                if (!isSelfClosing) depth++
                cursor = gt + 1
                continue
            }
        }
        cursor = lt + 1
    }
    return cursor
}

private fun sanitizeTagAttributes(tagName: String, attrs: Map<String, String?>): List<Pair<String, String?>> {
    val result = mutableListOf<Pair<String, String?>>()
    for ((name, rawValue) in attrs) {
        if (name.startsWith("on") || name == "srcdoc" || name == "formaction" || name.contains(':')) continue
        val decoded = rawValue?.let(::decodeHtmlEntities)
        when (name) {
            "align" -> {
                val clean = decoded?.trim()?.lowercase(Locale.ROOT)
                if (clean != null && clean in ALLOWED_ALIGN_VALUES) result += "align" to clean
            }
            "dir" -> {
                val clean = decoded?.trim()?.lowercase(Locale.ROOT)
                if (clean != null && clean in ALLOWED_DIR_VALUES) result += "dir" to clean
            }
            "lang" -> {
                val clean = decoded?.trim()
                if (clean != null && SAFE_LANG_REGEX.matches(clean)) result += "lang" to clean
            }
            "title" -> {
                if (decoded != null) result += "title" to decoded
            }
            "style" -> {
                val cleanStyle = decoded?.let(::sanitizeInlineStyle)
                if (!cleanStyle.isNullOrEmpty()) result += "style" to cleanStyle
            }
            "href" -> if (tagName == "a" && decoded != null) {
                sanitizeWechatUrl(decoded, allowDataImage = false, allowMailto = true, allowFragment = true)
                    ?.let { result += "href" to it }
            }
            "src" -> if (tagName == "img" && decoded != null) {
                sanitizeWechatUrl(decoded, allowDataImage = true, allowMailto = false, allowFragment = false)
                    ?.let { result += "src" to it }
            }
            "alt" -> if (tagName == "img" && decoded != null) {
                result += "alt" to decoded
            }
            "width", "height" -> if (tagName == "img") {
                val clean = decoded?.trim()
                if (clean != null && SAFE_DIM_REGEX.matches(clean)) result += name to clean
            }
            "colspan", "rowspan" -> if (tagName == "th" || tagName == "td") {
                val n = decoded?.trim()?.toIntOrNull()
                if (n != null && n in 1..100) result += name to n.toString()
            }
            "start" -> if (tagName == "ol") {
                val n = decoded?.trim()?.toIntOrNull()
                if (n != null && n in 0..100_000) result += "start" to n.toString()
            }
            "open" -> if (tagName == "details") {
                result += "open" to null
            }
        }
    }
    return result
}

private fun sanitizeInlineStyle(rawStyle: String): String {
    if ('\u0000' in rawStyle || '\\' in rawStyle || "/*" in rawStyle || "*/" in rawStyle) return ""
    val kept = mutableListOf<String>()
    for (part in rawStyle.split(';')) {
        val colon = part.indexOf(':')
        if (colon <= 0) continue
        val prop = part.substring(0, colon).trim().lowercase(Locale.ROOT)
        if (prop !in ALLOWED_STYLE_PROPERTIES) continue
        val value = part.substring(colon + 1).trim()
        if (value.isEmpty() || value.length > 128) continue
        val lowerVal = value.lowercase(Locale.ROOT)
        if (DANGEROUS_STYLE_TOKENS.any { it in lowerVal }) continue
        if (!SAFE_STYLE_VALUE_REGEX.matches(value)) continue
        kept += "$prop: $value"
    }
    return kept.joinToString("; ")
}

private fun sanitizeDataImageUrl(decoded: String): String? {
    val compact = decoded.filterNot { it.isWhitespace() }
    return compact.takeIf { SAFE_DATA_IMAGE_REGEX.matches(it) }
}

internal fun sanitizeWechatUrl(
    rawValue: String,
    allowDataImage: Boolean,
    allowMailto: Boolean = true,
    allowFragment: Boolean = true,
): String? {
    val decoded = decodeHtmlEntities(rawValue)
    if ('\u0000' in decoded) return null
    val cleaned = decoded
        .filterNot { it == '\t' || it == '\n' || it == '\r' }
        .trim { it <= '\u0020' }
    if (cleaned.isEmpty()) return null
    if (cleaned.startsWith("//") || cleaned.startsWith("\\\\")) return null
    if (cleaned.startsWith("#")) return if (allowFragment) cleaned else null

    val colonIdx = cleaned.indexOf(':')
    val delimIdx = cleaned.indexOfAny(charArrayOf('/', '?', '#'))
    if (colonIdx >= 0 && (delimIdx < 0 || colonIdx < delimIdx)) {
        val scheme = cleaned.substring(0, colonIdx).lowercase(Locale.ROOT)
        return when (scheme) {
            "https", "http" -> {
                val prefix = "$scheme://"
                if (cleaned.startsWith(prefix, ignoreCase = true) && cleaned.length > prefix.length) cleaned else null
            }
            "mailto" -> if (allowMailto && cleaned.length > "mailto:".length) cleaned else null
            "data" -> if (allowDataImage) sanitizeDataImageUrl(cleaned) else null
            else -> null
        }
    }
    return cleaned
}

private fun parseHtmlAttributes(raw: String): Map<String, String> =
    ATTR_REGEX.findAll(raw).associate { m ->
        val name = m.groupValues[1].lowercase(Locale.ROOT)
        val value = m.groupValues.drop(2).firstOrNull { it.isNotEmpty() }.orEmpty()
        name to value
    }

internal fun escapeHtmlText(value: String): String = buildString(value.length + 16) {
    for (ch in value) {
        when (ch) {
            '&' -> append("&amp;")
            '<' -> append("&lt;")
            '>' -> append("&gt;")
            else -> append(ch)
        }
    }
}

private fun escapeHtmlAttr(value: String): String =
    escapeHtmlText(value).replace("\"", "&quot;").replace("'", "&#39;")

internal fun decodeHtmlEntities(value: String): String {
    if ('&' !in value) return value
    val out = StringBuilder(value.length)
    val len = value.length
    var i = 0
    while (i < len) {
        if (value[i] != '&') {
            out.append(value[i++])
            continue
        }
        if (i + 2 < len && value[i + 1] == '#') {
            val isHex = value[i + 2] == 'x' || value[i + 2] == 'X'
            var cursor = if (isHex) i + 3 else i + 2
            val digitsStart = cursor
            while (cursor < len && cursor - digitsStart < 10 &&
                if (isHex) (value[cursor] in '0'..'9' || value[cursor] in 'a'..'f' || value[cursor] in 'A'..'F')
                else (value[cursor] in '0'..'9')
            ) {
                cursor++
            }
            if (cursor > digitsStart) {
                val digits = value.substring(digitsStart, cursor)
                if (cursor < len && value[cursor] == ';') cursor++
                val cp = digits.toIntOrNull(if (isHex) 16 else 10)
                if (cp != null && cp in 0..Character.MAX_CODE_POINT && cp !in 0xD800..0xDFFF) {
                    if (cp == 0) out.append('\u0000') else out.append(Character.toChars(cp))
                } else {
                    out.append('\uFFFD')
                }
                i = cursor
                continue
            }
        }
        var cursor = i + 1
        while (cursor < len && cursor - (i + 1) < 16 && value[cursor].isAsciiLetter()) cursor++
        if (cursor > i + 1 && cursor < len && value[cursor] == ';') {
            val name = value.substring(i + 1, cursor).lowercase(Locale.ROOT)
            val replacement = NAMED_HTML_ENTITIES[name]
            if (replacement != null) {
                out.append(replacement)
                i = cursor + 1
                continue
            }
        }
        out.append(value[i++])
    }
    return out.toString()
}

private val PYTHON_KEYWORDS = setOf(
    "and", "as", "assert", "async", "await", "break", "class", "continue", "def",
    "del", "elif", "else", "except", "finally", "for", "from", "global", "if",
    "import", "in", "is", "lambda", "nonlocal", "not", "or", "pass", "raise",
    "return", "try", "while", "with", "yield",
)
private val PYTHON_LITERALS = setOf(
    "True", "False", "None", "self", "cls", "len", "range", "print", "int",
    "float", "str", "list", "dict", "set", "tuple", "bool", "min", "max",
    "sum", "abs", "round", "enumerate", "zip", "isinstance", "type",
)
private val CLANG_KEYWORDS = setOf(
    "abstract", "as", "async", "await", "break", "case", "catch", "class",
    "const", "continue", "data", "default", "do", "else", "enum", "export",
    "extends", "final", "finally", "fn", "for", "fun", "func", "function",
    "if", "implements", "import", "in", "interface", "internal", "is", "let",
    "match", "new", "object", "override", "package", "private", "protected",
    "pub", "public", "return", "sealed", "static", "struct", "super", "suspend",
    "switch", "throw", "try", "type", "val", "var", "void", "when", "while",
)
private val CLANG_LITERALS = setOf(
    "true", "false", "null", "nil", "undefined", "this", "super", "NaN", "Infinity",
)
private val SHELL_KEYWORDS = setOf(
    "if", "then", "else", "elif", "fi", "for", "in", "do", "done", "while",
    "case", "esac", "function", "local", "export", "return", "exit", "set",
)
private val SQL_KEYWORDS = setOf(
    "SELECT", "FROM", "WHERE", "JOIN", "LEFT", "RIGHT", "INNER", "OUTER", "ON",
    "GROUP", "BY", "ORDER", "ASC", "DESC", "LIMIT", "OFFSET", "INSERT", "INTO",
    "VALUES", "UPDATE", "SET", "DELETE", "CREATE", "TABLE", "INDEX", "DROP",
    "ALTER", "AS", "AND", "OR", "NOT", "IN", "IS", "NULL", "DISTINCT", "UNION",
    "HAVING", "CASE", "WHEN", "THEN", "ELSE", "END", "COUNT", "SUM", "AVG",
)

private val TOKEN_REGEX = Regex(
    buildString {
        append("""(?<triple>\"\"\"[\s\S]*?\"\"\"|'''[\s\S]*?''')""")
        append("""|(?<comment>#[^\n]*|//[^\n]*|/\*[\s\S]*?\*/|--\s[^\n]*)""")
        append("""|(?<string>[fFrRbBuU]{0,2}"(?:\\.|[^"\\\n])*"|[fFrRbBuU]{0,2}'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)""")
        append("""|(?<number>\b0[xX][0-9a-fA-F_]+\b|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)""")
        append("""|(?<ident>\b[A-Za-z_][A-Za-z0-9_]*\b)""")
    },
)

/**
 * Lightweight single-pass syntax highlighter outputting Tech Blue's exact
 * `.hljs-*` span classes so code blocks match khMarkdown's WeChat output.
 */
internal fun highlightWechatCode(code: String, language: String): String {
    if (code.isEmpty()) return ""
    val lang = language.trim().lowercase(Locale.ROOT)
    val isJson = lang == "json" || lang == "jsonc"
    val isPython = lang == "python" || lang == "py" || lang == "python3"
    val isShell = lang in setOf("bash", "sh", "shell", "zsh", "powershell", "ps1")
    val isSql = lang == "sql"
    val isGenericCode = lang in setOf(
        "js", "javascript", "ts", "typescript", "jsx", "tsx", "kt", "kotlin",
        "java", "c", "cpp", "c++", "h", "hpp", "go", "rust", "rs", "swift", "cs", "csharp",
    )
    if (lang in setOf("text", "txt", "plain", "plaintext", "markdown", "md")) {
        return escapeHtmlText(code)
    }
    val keywords = when {
        isPython -> PYTHON_KEYWORDS
        isShell -> SHELL_KEYWORDS
        isSql -> SQL_KEYWORDS
        isGenericCode -> CLANG_KEYWORDS
        isJson -> emptySet()
        else -> PYTHON_KEYWORDS + CLANG_KEYWORDS
    }
    val literals = when {
        isPython -> PYTHON_LITERALS
        isJson -> setOf("true", "false", "null")
        else -> CLANG_LITERALS + PYTHON_LITERALS
    }

    val out = StringBuilder(code.length + 64)
    var cursor = 0
    var expectFuncName = false
    for (match in TOKEN_REGEX.findAll(code)) {
        val start = match.range.first
        if (start > cursor) {
            val gap = code.substring(cursor, start)
            out.append(escapeHtmlText(gap))
            if (gap.any { !it.isWhitespace() }) expectFuncName = false
        }
        val text = match.value
        val escaped = escapeHtmlText(text)
        when {
            match.groups["comment"] != null -> {
                val isHash = text.startsWith('#')
                val isDoubleDash = text.startsWith("--")
                val validComment = when {
                    isHash -> !isGenericCode && !isJson && !isSql
                    isDoubleDash -> isSql
                    else -> !isPython && !isShell
                }
                if (validComment) {
                    out.append("""<span class="hljs-comment">""").append(escaped).append("</span>")
                } else {
                    out.append(escaped)
                }
                expectFuncName = false
            }
            match.groups["triple"] != null -> {
                out.append("""<span class="hljs-string">""").append(escaped).append("</span>")
                expectFuncName = false
            }
            match.groups["string"] != null -> {
                val nextNonSpace = code.drop(match.range.last + 1).firstOrNull { !it.isWhitespace() }
                val cls = if (isJson && nextNonSpace == ':') "hljs-attr" else "hljs-string"
                out.append("""<span class="$cls">""").append(escaped).append("</span>")
                expectFuncName = false
            }
            match.groups["number"] != null -> {
                out.append("""<span class="hljs-number">""").append(escaped).append("</span>")
                expectFuncName = false
            }
            match.groups["ident"] != null -> {
                val lookup = if (isSql) text.uppercase(Locale.ROOT) else text
                when {
                    expectFuncName -> {
                        out.append("""<span class="hljs-title function_">""").append(escaped).append("</span>")
                        expectFuncName = false
                    }
                    lookup in keywords -> {
                        out.append("""<span class="hljs-keyword">""").append(escaped).append("</span>")
                        expectFuncName = text in setOf("def", "function", "fun", "func", "fn", "class")
                    }
                    text in literals -> {
                        out.append("""<span class="hljs-literal">""").append(escaped).append("</span>")
                        expectFuncName = false
                    }
                    else -> {
                        out.append(escaped)
                        expectFuncName = false
                    }
                }
            }
            else -> {
                out.append(escaped)
                expectFuncName = false
            }
        }
        cursor = match.range.last + 1
    }
    if (cursor < code.length) out.append(escapeHtmlText(code.substring(cursor)))
    return out.toString()
}

// Ported directly from I:\vs插件开发\markdown-desktop\renderer\markdown-default.css (Tech Blue),
// locked to light mode for WeChat Official Account fidelity on mobile screens.
private val WECHAT_TECH_BLUE_CSS = """
:root {
  --primary-color: #0078d4;
  --secondary-color: #f0f8ff;
  --text-main: #3a3f47;
  --text-secondary: #6b7280;
  --heading-color: #1f2329;
  --border-color: #ebedf0;
  --code-bg: #f9f9f9;
  --table-head-bg: #0078d4;
  --table-head-text: #ffffff;
  --table-row-even: #f7f9fb;
}
* { box-sizing: border-box; }
html, body {
  background-color: #ffffff;
  color: var(--text-main);
  margin: 0;
  padding: 0;
  -webkit-text-size-adjust: 100%;
}
body {
  font-family: -apple-system, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  font-size: 16px;
  line-height: 1.8;
  max-width: 760px;
  margin: 0 auto;
  padding: 20px 18px 44px;
  letter-spacing: 0.01em;
  word-wrap: break-word;
  overflow-wrap: break-word;
}
h1, h2, h3, h4, h5, h6 {
  color: var(--heading-color);
  font-weight: 700;
  margin-top: 1.8em;
  margin-bottom: 0.7em;
  line-height: 1.35;
  position: relative;
}
h1:first-child, h2:first-child, h3:first-child { margin-top: 0.2em; }
h1 {
  font-size: 1.55em;
  padding-left: 14px;
  border-left: 5px solid var(--primary-color);
}
h2 {
  font-size: 1.28em;
  padding-left: 12px;
  border-left: 4px solid var(--primary-color);
}
h3 {
  font-size: 1.12em;
  padding-left: 10px;
  border-left: 3px solid var(--primary-color);
}
h4 {
  font-size: 1.02em;
  padding-left: 9px;
  border-left: 3px solid var(--primary-color);
  color: var(--text-main);
}
p {
  margin: 0 0 1.1em;
  text-align: justify;
}
div[align="center"], section[align="center"], p[align="center"] {
  text-align: center !important;
  margin-bottom: 1.1em;
}
div[align="center"] > p, section[align="center"] > p {
  text-align: center !important;
  text-indent: 0 !important;
}
p + div[align="center"], p + p[align="center"] {
  font-size: 13.5px;
  color: var(--text-secondary);
  margin-top: -0.45em;
  margin-bottom: 1.4em;
  line-height: 1.5;
}
ul, ol {
  margin: 0 0 1.2em;
  padding-left: 1.65em;
}
li {
  margin-bottom: 0.5em;
  color: var(--text-main);
  text-align: justify;
}
li > p { margin-bottom: 0.45em; }
strong, b {
  color: var(--primary-color);
  font-weight: 700;
}
a {
  color: var(--primary-color);
  text-decoration: none;
  font-weight: 500;
}
blockquote {
  margin: 1.4em 0;
  padding: 0.85em 1.1em;
  background-color: var(--secondary-color);
  border-left: 4px solid var(--primary-color);
  border-radius: 0 6px 6px 0;
  color: var(--text-secondary);
}
blockquote p:last-child { margin-bottom: 0; }
.code-card {
  margin: 1.5em 0;
  background-color: #fafbfc;
  border: 1px solid #e7e9ec;
  border-radius: 8px;
  box-shadow: 0 3px 14px rgba(0, 0, 0, 0.07);
  overflow: hidden;
}
.code-bar {
  display: flex;
  align-items: center;
  height: 36px;
  padding: 0 12px 0 14px;
  background: #f1f2f4;
  border-bottom: 1px solid #e7e9ec;
}
.code-bar .cd {
  display: inline-block;
  width: 11px;
  height: 11px;
  border-radius: 50%;
  margin-right: 7px;
  flex-shrink: 0;
}
.code-bar .cd-r { background: #ff5f56; }
.code-bar .cd-y { background: #ffbd2e; }
.code-bar .cd-g { background: #27c93f; }
.code-bar .code-lang {
  margin-left: auto;
  font-family: "SFMono-Regular", Consolas, Menlo, monospace;
  font-size: 11.5px;
  color: #8a8f98;
  letter-spacing: 0.04em;
  margin-right: 10px;
}
.code-copy {
  appearance: none;
  border: 1px solid #d8dde4;
  background: #ffffff;
  color: #4b5563;
  font-size: 11.5px;
  line-height: 1;
  padding: 5px 9px;
  border-radius: 5px;
  cursor: pointer;
}
.code-copy.copied {
  border-color: var(--primary-color);
  color: var(--primary-color);
  background: #f0f8ff;
}
.code-card pre {
  margin: 0;
  border: 0;
  border-radius: 0;
  box-shadow: none;
  background: transparent;
}
pre {
  background-color: #fafbfc;
  border: 1px solid #e7e9ec;
  border-top: 3px solid var(--primary-color);
  border-radius: 8px;
  box-shadow: 0 3px 14px rgba(0, 0, 0, 0.07);
  margin: 1.5em 0;
  padding: 0;
  overflow: hidden;
}
pre code {
  display: block;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  white-space: pre;
  padding: 14px 16px !important;
  background-color: transparent !important;
  border: none !important;
  color: #383a42;
  font-family: "SFMono-Regular", "Cascadia Code", Consolas, "Liberation Mono", Menlo, monospace;
  font-size: 13.5px;
  line-height: 1.7;
  tab-size: 4;
}
:not(pre) > code {
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", Menlo, Courier, monospace;
  font-size: 0.88em;
  background-color: #eef1f4;
  color: #d6336c;
  padding: 2px 6px;
  border-radius: 5px;
  margin: 0 2px;
  word-break: break-word;
}
.hljs-keyword, .hljs-selector-tag, .hljs-title, .hljs-section, .hljs-doctag, .hljs-name, .hljs-strong {
  color: #a626a4;
  font-weight: normal;
}
.hljs-literal, .hljs-built_in, .hljs-builtin-name { color: #a626a4; }
.hljs-string, .hljs-symbol, .hljs-bullet, .hljs-addition, .hljs-variable, .hljs-template-tag, .hljs-template-variable {
  color: #50a14f;
}
.hljs-comment, .hljs-quote, .hljs-meta {
  color: #a0a1a7;
  font-style: italic;
}
.hljs-number, .hljs-regexp, .hljs-link { color: #986801; }
.hljs-title.function_ { color: #4078f2; }
.hljs-attr, .hljs-attribute { color: #e45649; }
.table-wrap {
  width: 100%;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  margin: 1.4em 0;
  border-radius: 6px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.05);
  border: 1px solid var(--border-color);
}
table {
  width: 100%;
  border-collapse: collapse;
  margin: 0;
  font-size: 0.92em;
  background: #ffffff;
}
thead { background-color: var(--table-head-bg); }
th {
  color: var(--table-head-text);
  background-color: var(--table-head-bg);
  font-weight: 600;
  text-align: left;
  padding: 8px 11px;
  border-bottom: 2px solid var(--primary-color);
  white-space: nowrap;
}
td {
  padding: 7px 11px;
  border-bottom: 1px solid var(--border-color);
  color: var(--text-secondary);
  vertical-align: top;
}
tr:last-child td { border-bottom: none; }
tr:nth-child(even) { background-color: var(--table-row-even); }
hr {
  border: 0;
  height: 1px;
  width: 60%;
  background: var(--primary-color);
  opacity: 0.22;
  margin: 2.2em auto;
}
img {
  display: block;
  max-width: 100%;
  height: auto;
  margin: 0.4em auto;
  border-radius: 8px;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.10);
  border: 1px solid var(--border-color);
  cursor: pointer;
}
img.img-failed {
  min-height: 44px;
  padding: 12px;
  background: #f3f5f8;
  box-shadow: none;
}
.img-notice {
  margin: 1em 0;
  padding: 12px 14px;
  border-radius: 8px;
  background: #f3f5f8;
  color: #6b7280;
  font-size: 13.5px;
  text-align: center;
}
""".trimIndent()

private val WECHAT_READER_SCRIPT = """
(function() {
  document.addEventListener('click', function(ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('.code-copy') : null;
    if (btn) {
      var idx = parseInt(btn.getAttribute('data-code-idx') || '-1', 10);
      if (idx >= 0 && window.KhWechatReader && window.KhWechatReader.copyCode) {
        window.KhWechatReader.copyCode(idx);
        btn.textContent = '已复制';
        btn.classList.add('copied');
        clearTimeout(btn._t);
        btn._t = setTimeout(function() {
          btn.textContent = '复制';
          btn.classList.remove('copied');
        }, 1600);
      }
      return;
    }
    var img = ev.target && ev.target.tagName === 'IMG' ? ev.target : null;
    if (img) {
      if (img.classList.contains('img-failed')) {
        img.classList.remove('img-failed');
        var base = img.getAttribute('data-retry-base') || img.src;
        base = base.replace(/([?&])_r=\d+(&?)/g, function(_, p, t) { return t ? p : ''; }).replace(/[?&]$/, '');
        img.src = base + (base.indexOf('?') >= 0 ? '&' : '?') + '_r=' + Date.now();
        return;
      }
      var token = img.getAttribute('data-orig-src') || img.src;
      if (token && window.KhWechatReader && window.KhWechatReader.openImage) {
        window.KhWechatReader.openImage(token);
      }
      return;
    }
    var a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
    if (a && window.KhWechatReader && window.KhWechatReader.openLink) {
      var rawHref = (a.getAttribute('href') || '').trim();
      if (rawHref && rawHref.charAt(0) !== '#') {
        ev.preventDefault();
        window.KhWechatReader.openLink(rawHref);
      }
    }
  });
  var imgs = document.querySelectorAll('img');
  for (var i = 0; i < imgs.length; i++) {
    (function(el) {
      el.setAttribute('data-retry-base', el.src);
      el.addEventListener('error', function() {
        el.classList.add('img-failed');
        if (!el.getAttribute('alt')) el.setAttribute('alt', '图片加载失败，点按重试');
      });
    })(imgs[i]);
  }
})();
""".trimIndent()
