package vip.fengzhu.bridge

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.withStyle
import com.mikepenz.markdown.model.markdownAnnotator
import org.intellij.markdown.MarkdownElementTypes
import org.intellij.markdown.MarkdownTokenTypes
import org.intellij.markdown.ast.ASTNode
import org.intellij.markdown.flavours.gfm.GFMElementTypes
import org.intellij.markdown.flavours.gfm.GFMTokenTypes

// GFM tokenizes ~ separately even inside code spans. The stock renderer
// drops every tilde. Only the two delimiters on each side of a strike
// should be invisible. Leave link destinations and source text untouched.
internal fun khLinkMarkdownAnnotator(fade: Float?, ink: Color) = markdownAnnotator { content, child ->
    val type = child.type
    if (type == GFMTokenTypes.TILDE) {
        val parent = child.parent
        val delimiter = parent?.type == GFMElementTypes.STRIKETHROUGH &&
            (child.startOffset < parent.startOffset + 2 || child.endOffset > parent.endOffset - 2)
        if (!delimiter) append('~')
        return@markdownAnnotator true
    }
    // Only the newest plain text in a streaming reply fades in.
    if (fade == null || (type != MarkdownTokenTypes.TEXT && type != MarkdownTokenTypes.WHITE_SPACE))
        return@markdownAnnotator false
    val end = content.length
    if (end - child.endOffset >= FADE_CHARS) return@markdownAnnotator false
    for (offset in child.startOffset until child.endOffset) {
        val alpha = typingAlpha(end - offset, fade)
        if (alpha >= 1f) append(content[offset])
        else withStyle(SpanStyle(color = ink.copy(alpha = ink.alpha * alpha))) { append(content[offset]) }
    }
    true
}

/**
 * The code inside a fenced (```) or indented code block, without the fences,
 * the language name or the indent: what the copy button copies.
 */
fun markdownCodeText(node: ASTNode, content: String): String = when (node.type) {
    MarkdownElementTypes.CODE_FENCE -> {
        val lines = node.children.filter { it.type == MarkdownTokenTypes.CODE_FENCE_CONTENT }
        if (lines.isEmpty()) "" else content.substring(lines.first().startOffset, lines.last().endOffset)
    }
    MarkdownElementTypes.CODE_BLOCK -> {
        val lines = node.children.filter { it.type == MarkdownTokenTypes.CODE_LINE }
        if (lines.isEmpty()) "" else content.substring(lines.first().startOffset, lines.last().endOffset)
            .lines().joinToString("\n") { line -> line.removePrefix("    ").removePrefix("\t") }
    }
    else -> content.substring(node.startOffset, node.endOffset)
}.trimEnd('\n', '\r')

/** The language named after the opening fence (```powershell), if any. */
fun markdownFenceLanguage(node: ASTNode, content: String): String? {
    if (node.type != MarkdownElementTypes.CODE_FENCE) return null
    val lang = node.children.firstOrNull { it.type == MarkdownTokenTypes.FENCE_LANG } ?: return null
    return content.substring(lang.startOffset, lang.endOffset).trim().split(Regex("\\s+")).firstOrNull()?.takeIf { it.isNotBlank() }
}
