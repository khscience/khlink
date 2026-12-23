package vip.fengzhu.bridge

import org.intellij.markdown.flavours.gfm.GFMFlavourDescriptor
import org.intellij.markdown.html.HtmlGenerator
import org.intellij.markdown.parser.MarkdownParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WebUrlLinkifyTest {
    private fun renderHtml(markdown: String): String {
        val processed = fixCjkEmphasis(linkifyWebUrls(markdown))
        val flavour = GFMFlavourDescriptor()
        val tree = MarkdownParser(flavour).buildMarkdownTreeFromString(processed)
        return HtmlGenerator(processed, tree, flavour, false).generateHtml()
    }

    @Test
    fun backtickUrlFollowedByChinesePunctuationBecomesCleanClickableLink() {
        val raw = "现在刷新浏览器里的 `https://khsci.vip/xiaopai-admin/`（手机端等待自动更新到 v2.3.1 或点「检查新版本」），就可以直接体验全部功能了。"
        val html = renderHtml(raw)
        assertTrue(html, html.contains("""<a href="https://khsci.vip/xiaopai-admin/">https://khsci.vip/xiaopai-admin/</a>（手机端等待自动更新到 v2.3.1"""))
        assertFalse("must not leak leading backtick", html.contains("`<a"))
        assertFalse("must not swallow CJK into href", html.contains("xiaopai-admin/`"))
    }

    @Test
    fun bareUrlFollowedByChineseTextOrFullWidthPunctuationStopsAtAsciiBoundary() {
        val raw = "请访问 https://khsci.vip/xiaopai-admin/（手机端查看）或 https://example.com/a?x=1&y=2，然后登录。"
        val html = renderHtml(raw)
        assertTrue(html, html.contains("""<a href="https://khsci.vip/xiaopai-admin/">https://khsci.vip/xiaopai-admin/</a>（手机端查看）"""))
        assertTrue(html, html.contains("""<a href="https://example.com/a?x=1&amp;y=2">https://example.com/a?x=1&amp;y=2</a>，然后登录。"""))
    }

    @Test
    fun balancedAndSurroundingParenthesesAreHandledAccurately() {
        val raw = "参考 (https://en.wikipedia.org/wiki/Rust_(programming_language)) 和 (https://example.com/test)."
        val html = renderHtml(raw)
        assertTrue(html, html.contains("""(<a href="https://en.wikipedia.org/wiki/Rust_%28programming_language%29">https://en.wikipedia.org/wiki/Rust_(programming_language)</a>)"""))
        assertTrue(html, html.contains("""(<a href="https://example.com/test">https://example.com/test</a>)."""))
    }

    @Test
    fun existingLinksImagesAutolinksAndFencedCodeStayIntact() {
        val existing = "[官网](https://khsci.vip/a) 和 ![图](https://khsci.vip/b.png) 和 <https://khsci.vip/c>"
        assertEquals(existing, linkifyWebUrls(existing))

        val fenced = "```bash\ncurl https://khsci.vip/xiaopai-admin/\n```"
        assertEquals(fenced, linkifyWebUrls(fenced))

        val wssCode = "公网 `wss://khsci.vip/xiaopai-admin/api/remote-view/ws/` WebSocket 握手成功"
        assertEquals(wssCode, linkifyWebUrls(wssCode))
    }

    @Test
    fun underscoresInUrlsDoNotTriggerItalicEmphasis() {
        val raw = "查看 `https://example.com/a_b_c/d_e`（说明）"
        val html = renderHtml(raw)
        assertTrue(html, html.contains("""<a href="https://example.com/a_b_c/d_e">https://example.com/a_b_c/d_e</a>（说明）"""))
        assertFalse(html, html.contains("<em>"))
    }

    @Test
    fun emphasisStrikethroughAndIpv6UrlsStayValid() {
        val bold = "打开 **https://khsci.vip/xiaopai-admin/** 和 ~~https://khsci.vip/old~~ 以及 _https://khsci.vip/doc_。"
        val boldHtml = renderHtml(bold)
        assertTrue(boldHtml, boldHtml.contains("""<strong><a href="https://khsci.vip/xiaopai-admin/">https://khsci.vip/xiaopai-admin/</a></strong>"""))
        assertTrue(boldHtml, boldHtml.contains("""<span class="user-del"><a href="https://khsci.vip/old">https://khsci.vip/old</a></span>""") ||
            boldHtml.contains("""<del><a href="https://khsci.vip/old">https://khsci.vip/old</a></del>"""))
        assertTrue(boldHtml, boldHtml.contains("""<em><a href="https://khsci.vip/doc">https://khsci.vip/doc</a></em>"""))

        val ipv6 = "本机 http://[::1]:8080/health（测试）"
        val ipv6Html = renderHtml(ipv6)
        assertTrue(ipv6Html, ipv6Html.contains("""<a href="http://[::1]:8080/health">http://[::1]:8080/health</a>（测试）"""))
    }

    @Test
    fun inlineCodeCommandWithUrlFollowedByCjkDoesNotBreakBackticks() {
        val raw = "运行 `curl https://khsci.vip/api`（测试）即可。"
        val html = renderHtml(raw)
        assertTrue(html, html.contains("<code>curl https://khsci.vip/api</code>（测试）"))
        assertFalse("must not leak backtick", html.contains("api`"))
    }

    @Test
    fun bareWwwUrlFollowedByCjkStopsAtAsciiBoundary() {
        val raw = "打开 www.khsci.vip/admin（查看）即可。"
        val html = renderHtml(raw)
        assertTrue(html, html.contains("""<a href="https://www.khsci.vip/admin">www.khsci.vip/admin</a>（查看）""") ||
            html.contains("""<a href="http://www.khsci.vip/admin">www.khsci.vip/admin</a>（查看）"""))
        assertFalse("must not swallow CJK", html.contains("admin（"))
    }

    @Test
    fun referenceLinksCitationsBlockquotedFencesAndIndentedCodeStayIntact() {
        val ref = "[https://example.com][1]\n\n[1]: https://example.com/ref"
        assertEquals(ref, linkifyWebUrls(ref))

        val citation = "来源 https://example.com/doc[1]"
        val citationHtml = renderHtml(citation)
        assertTrue(citationHtml, citationHtml.contains("""<a href="https://example.com/doc">https://example.com/doc</a>[1]"""))

        val quotedFence = "> ```bash\n> curl https://example.com/api\n> ```"
        assertEquals(quotedFence, linkifyWebUrls(quotedFence))

        val indentedCode = "示例：\n\n    curl https://example.com/api\n    curl https://example.com/v2"
        assertEquals(indentedCode, linkifyWebUrls(indentedCode))

        val wechat = renderWechatMarkdownDocument("这是**「重点」**和**说明。**然后查看 [上级](../README.md)", "I:\\project\\docs\\guide.md", "test.invalid")
        assertTrue(wechat.html, wechat.html.contains("<strong>「重点」</strong>"))
        assertTrue(wechat.html, wechat.html.contains("<strong>说明。</strong>"))
        assertTrue(wechat.html, wechat.html.contains("openLink"))
    }

    @Test
    fun fenceClosingRejectsInfoStringAndDoubleBacktickEmphasisAndCodeImagesStayIntact() {
        val nestedFence = "````markdown\n```python\nprint('https://example.com/inside')\n```\n````"
        assertEquals(nestedFence, linkifyWebUrls(nestedFence))

        val doubleTick = "示例代码 ``**重点。**`` 之后是**重点。**正文"
        val fixed = fixCjkEmphasis(doubleTick)
        assertTrue(fixed, fixed.contains("``**重点。**``"))
        assertFalse("must not insert hair space inside double-backtick code span", fixed.contains("``**重点。** ``"))

        val codeImages = "行内 `![alt](local.png)`\n```md\n![alt](fenced.png)\n```\n![图](real.png)"
        val compacted = compactLocalMarkdownImages(codeImages)
        assertTrue(compacted, compacted.contains("`![alt](local.png)`"))
        assertTrue(compacted, compacted.contains("![alt](fenced.png)"))
        assertTrue(compacted, compacted.contains("[🖼 图](real.png)"))
    }

    @Test
    fun mergeLatestHistoryPageRetiresSupersededRowsAtSameOrder() {
        val oldItem = HistoryItem(id = "live-1", type = "agentMessage", order = 10L, text = "draft", status = "completed", truncated = false)
        val keptOld = HistoryItem(id = "u-1", type = "userMessage", order = 9L, text = "hi", status = "completed", truncated = false)
        val newItem = HistoryItem(id = "stored-1", type = "agentMessage", order = 10L, text = "final", status = "completed", truncated = false)
        val merged = mergeLatestHistoryPage(listOf(keptOld, oldItem), listOf(newItem)).items
        assertEquals(listOf("u-1", "stored-1"), merged.map { it.id })
    }
}
