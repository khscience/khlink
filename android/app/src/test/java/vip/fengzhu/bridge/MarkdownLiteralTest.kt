package vip.fengzhu.bridge

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextDecoration
import com.mikepenz.markdown.annotator.buildMarkdownAnnotatedString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkdownLiteralTest {
    private fun render(raw: String, fade: Float? = null) = raw.buildMarkdownAnnotatedString(
        style = TextStyle.Default,
        annotatorSettings = com.mikepenz.markdown.annotator.DefaultAnnotatorSettings(
            androidx.compose.ui.text.TextLinkStyles(), androidx.compose.ui.text.SpanStyle(),
            khLinkMarkdownAnnotator(fade, Color.Black), null, null,
        ),
    )

    @Test fun homeDirectoryAndWindowsShortNamesKeepEveryTilde() {
        for (path in listOf("~/Documents/报告.md", "~/.codex/config.toml", "C:\\PROGRA~1\\TOOLS~2", "a~~b", "~")) {
            for (fade in listOf(null, 0.5f)) {
                assertEquals(path, render("`$path`", fade).text.trim())
            }
        }
    }

    @Test fun plainPathsAndCodesInsideStrikethroughKeepTheirTildes() {
        assertEquals("~/Desktop", render("~/Desktop").text)
        assertEquals("~", render("\\~").text)
        val result = render("~~旧路径 `~/a`~~")
        assertEquals("旧路径~/a", result.text.replace(" ", ""))
        assertTrue(result.spanStyles.any { it.item.textDecoration == TextDecoration.LineThrough })
        assertEquals("a ~ b", render("~~a ~ b~~").text)
    }

    @Test fun linkTextAndLinkTargetStaySeparate() {
        val result = render("[`~/home.md`](https://example.org/~user/home.md)")
        assertEquals("~/home.md", result.text.trim())
        val link = result.getLinkAnnotations(0, result.length).single().item as androidx.compose.ui.text.LinkAnnotation.Url
        assertEquals("https://example.org/~user/home.md", link.url)
    }
}
