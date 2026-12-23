package vip.fengzhu.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File
import java.io.FileOutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

class CodexFileCitationAndXlsxTest {

    @Test
    fun standaloneCodexWorkbookDirectiveBecomesFileCard() {
        val raw = """
            完整的逐年收益、最大回撤发生日期、恢复日期及盘中风险对照，我都整理进了 Excel。

            :codex-file-citation{path="I:/qmt5/code/research/布鲁斯年度收益及回撤_20261215/outputs/01a27db1/布鲁斯策略收益与回撤.xlsx" artifact_kind="workbook" purpose="output"}
        """.trimIndent()

        val parts = splitChatMarkdownWithCitations(raw, linkifyInline = true)
        assertEquals(2, parts.size)
        assertTrue(parts[0] is ChatMarkdownPart.Markdown)
        assertEquals(
            "完整的逐年收益、最大回撤发生日期、恢复日期及盘中风险对照，我都整理进了 Excel。",
            (parts[0] as ChatMarkdownPart.Markdown).text,
        )
        val card = (parts[1] as ChatMarkdownPart.FileCard).citation
        assertEquals("布鲁斯策略收益与回撤.xlsx", card.displayName)
        assertTrue(card.isSpreadsheet)
        assertEquals("Excel", card.kindLabel)
        assertEquals("Excel", card.detailSubtitle)
        assertEquals(
            "I:\\qmt5\\code\\research\\布鲁斯年度收益及回撤_20261215\\outputs\\01a27db1\\布鲁斯策略收益与回撤.xlsx",
            resolveCitationComputerPath(card.path, ""),
        )
    }

    @Test
    fun inlineCitationAndFollowupRewriteOutsideCodeOnly() {
        val raw = buildString {
            appendLine("请看 :codex-file-citation{path=\"I:/proj/report.xlsx\" sheet=\"总览\" range=\"C27\"}，或者:codex-followup[展开年度明细]{prompt=\"展开年度明细\"}。")
            appendLine("示例代码：`:codex-file-citation{path=\"I:/proj/ignore.xlsx\"}`")
            appendLine("```markdown")
            appendLine(":codex-file-citation{path=\"I:/proj/in-fence.xlsx\" artifact_kind=\"workbook\"}")
            appendLine("```")
        }
        val parts = splitChatMarkdownWithCitations(raw, linkifyInline = true)
        assertEquals(1, parts.size)
        val md = (parts[0] as ChatMarkdownPart.Markdown).text
        assertTrue(md, md.contains("[report\\.xlsx \\(总览 · C27\\)](file:///I:/proj/report.xlsx)"))
        assertTrue(md, md.contains("或者展开年度明细。"))
        assertFalse(md, md.contains(":codex-followup"))
        assertTrue(md, md.contains("`:codex-file-citation{path=\"I:/proj/ignore.xlsx\"}`"))
        assertTrue(md, md.contains(":codex-file-citation{path=\"I:/proj/in-fence.xlsx\" artifact_kind=\"workbook\"}"))
    }

    @Test
    fun typewriterAndPreviewHandleCodexDirectivesAtomically() {
        val directive = ":codex-file-citation{path=\"I:/a/策略收益.xlsx\" artifact_kind=\"workbook\" purpose=\"output\"}"
        val text = "结果已整理：\n\n$directive"
        val startOfDirective = text.indexOf(directive)
        // Cutting anywhere inside the directive jumps straight to its end so raw syntax never flashes.
        for (cut in (startOfDirective + 1) until text.length) {
            assertEquals("cut=$cut", text.length, typewriterCut(text, cut))
        }
        val preview = plainPreviewText(text)
        assertEquals("结果已整理： 策略收益.xlsx", preview)
        assertFalse(preview.contains("codex-file-citation"))
    }

    @Test
    fun spreadsheetExtensionsMapToSpreadsheetKind() {
        assertEquals(ComputerFileKind.SPREADSHEET, computerFileKind("布鲁斯策略收益与回撤.xlsx"))
        assertEquals(ComputerFileKind.SPREADSHEET, computerFileKind("MODEL.XLSM"))
        assertEquals(ComputerFileKind.OTHER, computerFileKind("legacy.xls"))
    }

    @Test
    fun parsesMultiSheetOoxmlWorkbookWithDatesFormulasPercentagesMergesAndStyles() {
        val xlsx = createTestWorkbookFile()
        try {
            val wb = parseXlsxWorkbook(xlsx)
            assertEquals(2, wb.sheets.size)

            val overview = wb.sheets[0]
            assertEquals("总览", overview.name)
            // Column A is an empty margin spacer (width 2.7), so visible columns start at B..E (4 columns).
            assertEquals(4, overview.colCount)
            assertFalse(overview.truncatedRows)
            assertFalse(overview.truncatedCols)

            // Row 2: merged title banner B2:E2 with dark navy fill + white bold text.
            val bannerRow = overview.rows[0]
            assertEquals(2, bannerRow.rowNumber)
            val bannerCell = bannerRow.cells[0]
            assertEquals("布鲁斯策略收益总览", bannerCell.text)
            assertEquals(4, bannerCell.colSpan)
            assertTrue(bannerCell.isBold)
            assertEquals(0xFF1B365D.toInt(), bannerCell.bgColorArgb)
            assertEquals(0xFFFFFFFF.toInt(), bannerCell.textColorArgb)
            assertTrue(bannerRow.cells[1].hiddenByMerge)

            // Row 3: header row (shared string + rich shared string + inlineStr + str).
            val headerRow = overview.rows[1]
            assertEquals(listOf("日期", "净值", "年化收益", "回撤天数"), headerRow.cells.map { it.text })

            // Row 4: Excel date 46371 -> 2026-12-15, grouped amount, negative red percentage, custom suffix "12 天".
            val dataRow = overview.rows[2]
            assertEquals("2026-12-15", dataRow.cells[0].text)
            assertEquals("413,785.09", dataRow.cells[1].text)
            assertTrue(dataRow.cells[1].alignRight)
            assertEquals("(11.24%)", dataRow.cells[2].text)
            assertTrue(dataRow.cells[2].isNegativeRed)
            assertEquals("12 天", dataRow.cells[3].text)

            // Sheet 2: formula cached value + 2019-01-02 date + positive percentage.
            val detail = wb.sheets[1]
            assertEquals("2019年起", detail.name)
            val detailRow = detail.rows[0]
            assertEquals("2019-01-02", detailRow.cells[0].text)
            assertEquals("23.95%", detailRow.cells[1].text)
            assertFalse(detailRow.cells[1].isNegativeRed)
        } finally {
            xlsx.delete()
        }
    }

    @Test
    fun corruptXlsxFailsGracefullyWithException() {
        val bad = File.createTempFile("bad-workbook", ".xlsx")
        try {
            bad.writeText("not a valid zip file")
            try {
                parseXlsxWorkbook(bad)
                fail("Expected corrupt xlsx to throw")
            } catch (_: Exception) {
                // Expected; SpreadsheetBody catches and shows fallback buttons.
            }
        } finally {
            bad.delete()
        }
    }

    private fun createTestWorkbookFile(): File {
        val file = File.createTempFile("test-workbook", ".xlsx")
        val entries = linkedMapOf(
            "xl/workbook.xml" to """
                <?xml version="1.0" encoding="UTF-8"?>
                <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
                          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
                  <workbookPr date1904="0"/>
                  <sheets>
                    <sheet name="总览" sheetId="1" r:id="rId1"/>
                    <sheet name="2019年起" sheetId="2" r:id="rId2"/>
                  </sheets>
                </workbook>
            """.trimIndent(),
            "xl/_rels/workbook.xml.rels" to """
                <?xml version="1.0" encoding="UTF-8"?>
                <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
                  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet1.xml"/>
                  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
                </Relationships>
            """.trimIndent(),
            "xl/sharedStrings.xml" to """
                <?xml version="1.0" encoding="UTF-8"?>
                <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2">
                  <si><t>日期</t></si>
                  <si><r><t>净</t></r><r><t>值</t></r></si>
                </sst>
            """.trimIndent(),
            "xl/styles.xml" to """
                <?xml version="1.0" encoding="UTF-8"?>
                <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
                  <numFmts count="4">
                    <numFmt numFmtId="200" formatCode="#,##0.00;[Red](#,##0.00);0.00"/>
                    <numFmt numFmtId="201" formatCode="0.00%;[Red](0.00%);0.00%"/>
                    <numFmt numFmtId="202" formatCode="yyyy-mm-dd"/>
                    <numFmt numFmtId="203" formatCode="0&quot; 天&quot;"/>
                  </numFmts>
                  <fonts count="2">
                    <font><sz val="10"/><color rgb="FF1F2937"/></font>
                    <font><b/><sz val="13"/><color rgb="FFFFFFFF"/></font>
                  </fonts>
                  <fills count="3">
                    <fill><patternFill patternType="none"/></fill>
                    <fill><patternFill patternType="gray125"/></fill>
                    <fill><patternFill patternType="solid"><fgColor rgb="FF1B365D"/></patternFill></fill>
                  </fills>
                  <cellXfs count="6">
                    <xf numFmtId="0" fontId="0" fillId="0"/>
                    <xf numFmtId="0" fontId="1" fillId="2"/>
                    <xf numFmtId="202" fontId="0" fillId="0"/>
                    <xf numFmtId="200" fontId="0" fillId="0"/>
                    <xf numFmtId="201" fontId="0" fillId="0"/>
                    <xf numFmtId="203" fontId="0" fillId="0"/>
                  </cellXfs>
                </styleSheet>
            """.trimIndent(),
            "xl/worksheets/sheet1.xml" to """
                <?xml version="1.0" encoding="UTF-8"?>
                <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
                  <cols>
                    <col min="1" max="1" width="2.7"/>
                    <col min="2" max="5" width="14"/>
                  </cols>
                  <sheetData>
                    <row r="2">
                      <c r="B2" t="str" s="1"><v>布鲁斯策略收益总览</v></c>
                    </row>
                    <row r="3">
                      <c r="B3" t="s"><v>0</v></c>
                      <c r="C3" t="s"><v>1</v></c>
                      <c r="D3" t="inlineStr"><is><t>年化收益</t></is></c>
                      <c r="E3" t="str"><v>回撤天数</v></c>
                    </row>
                    <row r="4">
                      <c r="B4" s="2"><v>46371</v></c>
                      <c r="C4" s="3"><f>SUM(1,2)</f><v>413785.09</v></c>
                      <c r="D4" s="4"><v>-0.1124</v></c>
                      <c r="E4" s="5"><v>12</v></c>
                    </row>
                  </sheetData>
                  <mergeCells count="1">
                    <mergeCell ref="B2:E2"/>
                  </mergeCells>
                </worksheet>
            """.trimIndent(),
            "xl/worksheets/sheet2.xml" to """
                <?xml version="1.0" encoding="UTF-8"?>
                <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
                  <sheetData>
                    <row r="1">
                      <c r="A1" s="2"><v>43467</v></c>
                      <c r="B1" s="4"><f>0.2395</f><v>0.2395</v></c>
                    </row>
                  </sheetData>
                </worksheet>
            """.trimIndent(),
        )
        ZipOutputStream(FileOutputStream(file)).use { zip ->
            for ((name, xml) in entries) {
                zip.putNextEntry(ZipEntry(name))
                zip.write(xml.toByteArray(Charsets.UTF_8))
                zip.closeEntry()
            }
        }
        return file
    }
}
