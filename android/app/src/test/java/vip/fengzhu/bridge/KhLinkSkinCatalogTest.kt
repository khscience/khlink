package vip.fengzhu.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class KhLinkSkinCatalogTest {
    @Test
    fun codexThemeCanBeRestoredWithoutChangingExistingThemes() {
        val theme = KhLinkSkinCatalog.byId("codex")
        assertEquals("Codex 风格主题", theme.name)
        assertTrue(theme.codexLayout)
        assertFalse(theme.chatLayout)
        assertEquals(KhLinkSkinCatalog.minimal, KhLinkSkinCatalog.byId(null))
        assertEquals(KhLinkSkinCatalog.wechat, KhLinkSkinCatalog.byId("wechat"))
        assertEquals(KhLinkSkinCatalog.minimal, KhLinkSkinCatalog.byId("sand"))
        assertEquals(KhLinkSkinCatalog.minimal, KhLinkSkinCatalog.byId("minimal"))
        assertEquals(KhLinkSkinCatalog.all.size, KhLinkSkinCatalog.all.map { it.id }.toSet().size)
    }

    @Test
    fun themesAreListedInTheChosenOrderAndEachLooksDifferent() {
        assertEquals(listOf("minimal", "codex", "wechat"), KhLinkSkinCatalog.all.map { it.id })
        assertEquals(KhLinkSkinCatalog.minimal, KhLinkSkinCatalog.byId("warm_code"))
        assertEquals(KhLinkSkinCatalog.minimal, KhLinkSkinCatalog.byId("unknown"))
        assertTrue(KhLinkSkinCatalog.minimal.flatLayout)
        assertFalse(KhLinkSkinCatalog.minimal.codexLayout)
    }
}
