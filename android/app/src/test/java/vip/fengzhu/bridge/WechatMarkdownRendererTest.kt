package vip.fengzhu.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WechatMarkdownRendererTest {

    @Test
    fun `theme enum includes wechat without disturbing existing themes`() {
        assertEquals(MarkdownReaderTheme.WECHAT, MarkdownReaderTheme.fromId("WECHAT"))
        assertEquals("科技蓝", MarkdownReaderTheme.WECHAT.title)
        assertEquals(MarkdownReaderTheme.FOLLOW_APP, MarkdownReaderTheme.fromId(null))
        assertEquals(MarkdownReaderTheme.PAPER, MarkdownReaderTheme.fromId("PAPER"))
        assertEquals(MarkdownReaderTheme.WARM, MarkdownReaderTheme.fromId("WARM"))
        assertEquals(MarkdownReaderTheme.NIGHT, MarkdownReaderTheme.fromId("NIGHT"))
    }

    @Test
    fun `renders tech blue styles headings blockquote inline code table divider and centered caption`() {
        val md = """
            # 主标题
            
            普通正文包含 **加粗变蓝** 和 `khTdxFormula` 行内代码。
            
            > 引用一段话
            
            ---
            
            ## 二级标题
            
            ### 三级标题
            
            #### 四级标题
            
            | 场景 | 1 个进程 | 4 个进程 |
            | --- | --- | --- |
            | 补日线 | 41 秒 | 27 秒 |
            | 首次导入 | 110 秒 | 48 秒 |
            
            ![](images/v34116/example-backtest-result-top.png)
            
            <div align="center">图 1 · 示例策略 2025 年回测结果</div>
        """.trimIndent()

        val doc = renderWechatMarkdownDocument(
            markdown = md,
            documentPath = """I:\qmt5\code\article\公众号文章_v3.4.1.16更新_策略里直接调用通达信公式.md""",
            originHost = "reader-test.invalid",
        )

        // Core Tech Blue CSS tokens locked to light theme
        assertTrue(doc.html.contains("--primary-color: #0078d4;"))
        assertTrue(doc.html.contains("--secondary-color: #f0f8ff;"))
        assertTrue(doc.html.contains("--text-main: #3a3f47;"))
        assertTrue(doc.html.contains("line-height: 1.8;"))
        assertTrue(doc.html.contains("text-align: justify;"))
        assertTrue(doc.html.contains("background-color: #eef1f4;"))
        assertTrue(doc.html.contains("color: #d6336c;"))
        assertTrue(doc.html.contains("width: 60%;"))
        assertTrue(doc.html.contains("""<meta name="color-scheme" content="light">"""))
        assertFalse(doc.html.contains("prefers-color-scheme: dark"))

        // Rendered semantic HTML
        assertTrue(doc.html.contains("<h1>主标题</h1>"))
        assertTrue(doc.html.contains("<h2>二级标题</h2>"))
        assertTrue(doc.html.contains("<h3>三级标题</h3>"))
        assertTrue(doc.html.contains("<h4>四级标题</h4>"))
        assertTrue(doc.html.contains("<strong>加粗变蓝</strong>"))
        assertTrue(doc.html.contains("<code>khTdxFormula</code>"))
        assertTrue(doc.html.contains("<blockquote>"))
        assertTrue(doc.html.contains("<hr"))
        assertTrue(doc.html.contains("""<div class="table-wrap"><table>"""))
        assertTrue(doc.html.contains("""<div align="center">图 1 · 示例策略 2025 年回测结果</div>"""))

        // Relative computer image mapped to isolated origin
        assertEquals(
            """I:\qmt5\code\article\images\v34116\example-backtest-result-top.png""",
            doc.localImages["/doc-img/img-0.png"],
        )
        assertTrue(doc.html.contains("""src="https://reader-test.invalid/doc-img/img-0.png""""))
        assertTrue(doc.html.contains("""data-orig-src="local:/doc-img/img-0.png""""))
    }

    @Test
    fun `renders mac code card with syntax highlighting and preserves raw code for copy`() {
        val md = """
            ```python
            from khQuantImport import *
            
            def khHandlebar(data):
                # 取通达信 MACD
                macd = khTdxFormula(data, '000001.SZ', 'MACD', '12,26,9')
                if macd['DIF'] is None:
                    return []
                return 0.3
            ```
        """.trimIndent()

        val doc = renderWechatMarkdownDocument(md, """I:\qmt5\code\article\test.md""", "code-test.invalid")

        assertEquals(1, doc.codeBlocks.size)
        assertTrue(doc.codeBlocks[0].startsWith("from khQuantImport import *"))
        assertTrue(doc.codeBlocks[0].contains("return 0.3"))

        assertTrue(doc.html.contains("""<div class="code-card">"""))
        assertTrue(doc.html.contains("""<span class="cd cd-r"></span><span class="cd cd-y"></span><span class="cd cd-g"></span>"""))
        assertTrue(doc.html.contains("""<span class="code-lang">PYTHON</span>"""))
        assertTrue(doc.html.contains("""<button type="button" class="code-copy" data-code-idx="0">复制</button>"""))
        assertTrue(doc.html.contains("""<span class="hljs-keyword">def</span> <span class="hljs-title function_">khHandlebar</span>"""))
        assertTrue(doc.html.contains("""<span class="hljs-comment"># 取通达信 MACD</span>"""))
        assertTrue(doc.html.contains("""<span class="hljs-string">'000001.SZ'</span>"""))
        assertTrue(doc.html.contains("""<span class="hljs-literal">None</span>"""))
        assertTrue(doc.html.contains("""<span class="hljs-number">0.3</span>"""))
    }

    @Test
    fun `sanitizes dangerous raw html while keeping code fence html examples intact`() {
        val md = """
            <script>alert(1)</script>
            <div align="center" onclick="evil()">安全图注</div>
            <a href="javascript:alert(2)">危险链接</a>
            
            ```html
            <script>console.log('example')</script>
            ```
        """.trimIndent()

        val doc = renderWechatMarkdownDocument(md, "/Users/test/doc.md", "safe.invalid")

        assertFalse(doc.html.contains("<script>alert(1)</script>"))
        assertFalse(doc.html.contains("onclick="))
        assertFalse(doc.html.contains("javascript:alert(2)"))
        assertTrue(doc.html.contains("""<div align="center">安全图注</div>"""))
        assertEquals("<script>console.log('example')</script>", doc.codeBlocks[0])
        assertTrue(doc.html.contains("&lt;script&gt;"))
    }
}
