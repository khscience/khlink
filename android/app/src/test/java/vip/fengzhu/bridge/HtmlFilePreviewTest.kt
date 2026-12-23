package vip.fengzhu.bridge

import org.junit.Assert.*
import org.junit.Test
import java.nio.charset.Charset

class HtmlFilePreviewTest {
    @Test fun sourceReadsTheDeclaredChineseEncodingAndPrefersTheByteOrderMark() {
        val legacy = """<meta http-equiv="Content-Type" content="text/html; charset=gb2312">中文页面"""
        assertEquals(legacy, decodeHtmlSource(legacy.toByteArray(Charset.forName("GBK"))))
        assertEquals(legacy, decodeHtmlSource(("\uFEFF" + legacy).toByteArray()))
        assertEquals("中文", decodeHtmlSource("中文".toByteArray(Charsets.UTF_16)))
    }

    @Test fun companionsAreNamedFilesInsideTheDocumentDirectory() {
        assertEquals("C:\\work\\样式\\main.css", htmlResourcePath("C:\\work\\主页.html", listOf("样式", "main.css")))
        assertEquals("/work/app.mjs", htmlResourcePath("/work/index.htm", listOf("app.mjs")))
        for (parts in listOf(listOf("..", "x.js"), listOf("x/y.css"), listOf("C:\\x.js"), listOf(".private", "x.js"), listOf("note.txt"), listOf("index.html"))) {
            assertNull(htmlResourcePath("/work/index.html", parts))
        }
    }
}
