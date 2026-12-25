package vip.fengzhu.bridge

import org.junit.Assert.assertEquals
import org.junit.Test

class ChatPicturesTest {
    private fun md(text: String) = ChatMarkdownPart.Markdown(text)
    private fun pic(alt: String, url: String) = ChatMarkdownPart.Picture(alt, url)

    @Test fun `a picture on its own line shows between the text around it`() {
        assertEquals(listOf(md("首页改好了："), pic("新版首页", "I:/site/preview/1440.png"), md("还要改哪里？")),
            splitChatPictures("首页改好了：\n\n![新版首页](I:/site/preview/1440.png)\n\n还要改哪里？", true))
    }

    @Test fun `light mode keeps every picture as a link`() {
        assertEquals(listOf(md("好了\n[🖼 图](I:/a/b.png)")), splitChatPictures("好了\n![图](I:/a/b.png)", false))
        assertEquals(listOf(md("[🖼 图](I:/a%20b/c%281%29.png)")), splitChatPictures("![图](<I:/a b/c(1).png>)", false))
    }

    @Test fun `angle brackets, spaces, brackets and titles in an address`() {
        assertEquals(listOf(pic("封面", "I:/my vid/key 50.png")), splitChatPictures("![封面](<I:/my vid/key 50.png>)", true))
        assertEquals(listOf(pic("", "I:/图 (1).png")), splitChatPictures("![](I:/图 (1).png)", true))
        assertEquals(listOf(pic("a", "images/cover.png")), splitChatPictures("![a](images/cover.png \"标题\")", true))
    }

    @Test fun `several pictures on one line and a video`() {
        assertEquals(listOf(pic("a", "I:/a.png"), pic("b", "I:/b.mp4")), splitChatPictures("![a](I:/a.png) ![b](I:/b.mp4)", true))
    }

    @Test fun `a picture inside a list or table shows after the block`() {
        assertEquals(listOf(md("- 首页 [🖼 a](I:/a.png)\n- 第二条"), pic("a", "I:/a.png"), md("结束")),
            splitChatPictures("- 首页 ![a](I:/a.png)\n- 第二条\n\n结束", true))
    }

    @Test fun `code, web pictures and other files stay as written`() {
        for (text in listOf("```md\n![a](I:/a.png)\n```", "写法是 `![a](I:/a.png)`", "![a](https://example.com/a.png)", "![a](I:/a.pdf)", "![还没写完](I:/a.p"))
            assertEquals(listOf(md(text)), splitChatPictures(text, true))
    }
}
