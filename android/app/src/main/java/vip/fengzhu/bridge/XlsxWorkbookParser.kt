package vip.fengzhu.bridge

import org.w3c.dom.Element
import org.w3c.dom.Node
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.math.BigDecimal
import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone
import java.util.zip.ZipEntry
import java.util.zip.ZipFile
import javax.xml.parsers.DocumentBuilderFactory
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.roundToInt

/**
 * Pure-Kotlin, zero-dependency OOXML (.xlsx / .xlsm) workbook parser for
 * khLink's in-app spreadsheet preview. Reads sheets, shared & inline strings,
 * formula cached values, Excel dates, percentages, number formats, colors,
 * bold styles, column widths, and horizontal merged banner cells safely.
 */
internal data class XlsxCell(
    val text: String,
    val isNumber: Boolean = false,
    val isNegativeRed: Boolean = false,
    val isBold: Boolean = false,
    val fontSizeSp: Float? = null,
    val textColorArgb: Int? = null,
    val bgColorArgb: Int? = null,
    val alignRight: Boolean = false,
    val colSpan: Int = 1,
    val hiddenByMerge: Boolean = false,
)

internal data class XlsxRow(
    val rowNumber: Int,
    val cells: List<XlsxCell>,
    val isSpacer: Boolean = false,
)

internal data class XlsxSheet(
    val name: String,
    val rows: List<XlsxRow>,
    val colCount: Int,
    val colWidths: List<Float>,
    val truncatedRows: Boolean = false,
    val truncatedCols: Boolean = false,
)

internal data class XlsxWorkbook(val sheets: List<XlsxSheet>)

private const val XLSX_MAX_ENTRY_BYTES = 20 * 1024 * 1024 // 20 MB per XML entry
private const val XLSX_MAX_SHEETS = 30
private const val XLSX_MAX_ROWS = 2_000
private const val XLSX_MAX_COLS = 64

private data class XlsxFontStyle(
    val bold: Boolean = false,
    val sizePt: Float? = null,
    val colorArgb: Int? = null,
)

private data class XlsxCellStyle(
    val numFmtId: Int = 0,
    val formatCode: String? = null,
    val bold: Boolean = false,
    val fontSizePt: Float? = null,
    val textColorArgb: Int? = null,
    val bgColorArgb: Int? = null,
    val horizontalAlign: String? = null,
)

private data class XlsxStyles(
    val customNumFmts: Map<Int, String> = emptyMap(),
    val cellXfs: List<XlsxCellStyle> = emptyList(),
)

private data class MergeRange(val startRow: Int, val startCol: Int, val endRow: Int, val endCol: Int)

private val BUILTIN_NUM_FMTS = mapOf(
    0 to "General",
    1 to "0",
    2 to "0.00",
    3 to "#,##0",
    4 to "#,##0.00",
    9 to "0%",
    10 to "0.00%",
    11 to "0.00E+00",
    14 to "yyyy-mm-dd",
    15 to "yyyy-mm-dd",
    16 to "mm-dd",
    17 to "yyyy-mm",
    18 to "h:mm AM/PM",
    19 to "h:mm:ss AM/PM",
    20 to "HH:mm",
    21 to "HH:mm:ss",
    22 to "yyyy-mm-dd HH:mm",
    37 to "#,##0;(#,##0)",
    38 to "#,##0;[Red](#,##0)",
    39 to "#,##0.00;(#,##0.00)",
    40 to "#,##0.00;[Red](#,##0.00)",
    45 to "mm:ss",
    46 to "[h]:mm:ss",
    47 to "mm:ss.0",
)

internal fun parseXlsxWorkbook(file: File): XlsxWorkbook {
    ZipFile(file).use { zip ->
        val wbDoc = readXmlEntry(zip, "xl/workbook.xml")
            ?: throw IllegalArgumentException("无法读取工作簿结构（缺少 xl/workbook.xml）")
        val relsDoc = readXmlEntry(zip, "xl/_rels/workbook.xml.rels")
        val relTargets = parseRelationships(relsDoc)
        val date1904 = childElementsByLocalName(wbDoc.documentElement, "workbookPr")
            .firstOrNull()
            ?.getAttribute("date1904")
            ?.let { it == "1" || it.equals("true", ignoreCase = true) }
            ?: false

        val sharedStrings = parseSharedStrings(readXmlEntry(zip, "xl/sharedStrings.xml"))
        val styles = parseStyles(readXmlEntry(zip, "xl/styles.xml"))

        val sheetsNode = childElementsByLocalName(wbDoc.documentElement, "sheets").firstOrNull()
        val sheetElems = if (sheetsNode != null) childElementsByLocalName(sheetsNode, "sheet") else emptyList()
        val sheets = mutableListOf<XlsxSheet>()
        for ((idx, sheetEl) in sheetElems.take(XLSX_MAX_SHEETS).withIndex()) {
            val name = sheetEl.getAttribute("name").ifBlank { "Sheet${idx + 1}" }
            val rId = attributeByLocalName(sheetEl, "id")
            val target = rId?.let { relTargets[it] } ?: "xl/worksheets/sheet${idx + 1}.xml"
            val sheetDoc = readXmlEntry(zip, target) ?: continue
            sheets += parseWorksheet(name, sheetDoc.documentElement, sharedStrings, styles, date1904)
        }
        if (sheets.isEmpty()) throw IllegalArgumentException("工作簿中没有可显示的工作表")
        return XlsxWorkbook(sheets)
    }
}

private fun readXmlEntry(zip: ZipFile, rawPath: String): org.w3c.dom.Document? {
    val clean = rawPath.trimStart('/')
    if (clean.contains("..")) return null
    val entry: ZipEntry = zip.getEntry(clean) ?: return null
    val bytes = zip.getInputStream(entry).use { input ->
        val out = ByteArrayOutputStream()
        val buf = ByteArray(16_384)
        var total = 0
        while (true) {
            val n = input.read(buf)
            if (n <= 0) break
            total += n
            if (total > XLSX_MAX_ENTRY_BYTES) throw IllegalArgumentException("表格内容过大，建议用其他应用打开")
            out.write(buf, 0, n)
        }
        out.toByteArray()
    }
    val factory = DocumentBuilderFactory.newInstance().apply {
        isNamespaceAware = true
        runCatching { setFeature("http://apache.org/xml/features/disallow-doctype-decl", true) }
        runCatching { setFeature("http://xml.org/sax/features/external-general-entities", false) }
        runCatching { setFeature("http://xml.org/sax/features/external-parameter-entities", false) }
        runCatching { isXIncludeAware = false }
        runCatching { isExpandEntityReferences = false }
    }
    return factory.newDocumentBuilder().parse(ByteArrayInputStream(bytes))
}

private fun parseRelationships(doc: org.w3c.dom.Document?): Map<String, String> {
    val root = doc?.documentElement ?: return emptyMap()
    val out = LinkedHashMap<String, String>()
    for (el in childElementsByLocalName(root, "Relationship")) {
        val id = el.getAttribute("Id")
        val target = el.getAttribute("Target")
        if (id.isBlank() || target.isBlank()) continue
        val resolved = when {
            target.startsWith("/") -> target.trimStart('/')
            target.startsWith("xl/") -> target
            else -> "xl/${target.trimStart('/')}"
        }
        out[id] = resolved
    }
    return out
}

private fun parseSharedStrings(doc: org.w3c.dom.Document?): List<String> {
    val root = doc?.documentElement ?: return emptyList()
    val out = ArrayList<String>()
    for (si in childElementsByLocalName(root, "si")) {
        out += collectTextElements(si)
    }
    return out
}

private fun parseStyles(doc: org.w3c.dom.Document?): XlsxStyles {
    val root = doc?.documentElement ?: return XlsxStyles()
    val numFmts = LinkedHashMap<Int, String>()
    childElementsByLocalName(root, "numFmts").firstOrNull()?.let { container ->
        for (el in childElementsByLocalName(container, "numFmt")) {
            val id = el.getAttribute("numFmtId").toIntOrNull() ?: continue
            val code = el.getAttribute("formatCode")
            if (code.isNotBlank()) numFmts[id] = code
        }
    }
    val fonts = mutableListOf<XlsxFontStyle>()
    childElementsByLocalName(root, "fonts").firstOrNull()?.let { container ->
        for (fontEl in childElementsByLocalName(container, "font")) {
            val bold = childElementsByLocalName(fontEl, "b").any { it.getAttribute("val") != "0" }
            val sz = childElementsByLocalName(fontEl, "sz").firstOrNull()?.getAttribute("val")?.toFloatOrNull()
            val rgb = childElementsByLocalName(fontEl, "color").firstOrNull()?.getAttribute("rgb")
            fonts += XlsxFontStyle(bold, sz, parseArgbColor(rgb))
        }
    }
    val fills = mutableListOf<Int?>()
    childElementsByLocalName(root, "fills").firstOrNull()?.let { container ->
        for (fillEl in childElementsByLocalName(container, "fill")) {
            val pattern = childElementsByLocalName(fillEl, "patternFill").firstOrNull()
            val patternType = pattern?.getAttribute("patternType").orEmpty()
            val argb = if (patternType == "solid") {
                val fg = childElementsByLocalName(pattern!!, "fgColor").firstOrNull()?.getAttribute("rgb")
                parseArgbColor(fg)?.takeIf { (it and 0x00FFFFFF) != 0x00FFFFFF && (it ushr 24) != 0 }
            } else null
            fills += argb
        }
    }
    val cellXfs = mutableListOf<XlsxCellStyle>()
    childElementsByLocalName(root, "cellXfs").firstOrNull()?.let { container ->
        for (xf in childElementsByLocalName(container, "xf")) {
            val numFmtId = xf.getAttribute("numFmtId").toIntOrNull() ?: 0
            val fontId = xf.getAttribute("fontId").toIntOrNull() ?: 0
            val fillId = xf.getAttribute("fillId").toIntOrNull() ?: 0
            val font = fonts.getOrNull(fontId)
            val fill = fills.getOrNull(fillId)
            val align = childElementsByLocalName(xf, "alignment").firstOrNull()?.getAttribute("horizontal")?.takeIf { it.isNotBlank() }
            cellXfs += XlsxCellStyle(
                numFmtId = numFmtId,
                formatCode = numFmts[numFmtId] ?: BUILTIN_NUM_FMTS[numFmtId],
                bold = font?.bold == true,
                fontSizePt = font?.sizePt,
                textColorArgb = font?.colorArgb,
                bgColorArgb = fill,
                horizontalAlign = align,
            )
        }
    }
    return XlsxStyles(numFmts, cellXfs)
}

private fun parseWorksheet(
    name: String,
    root: Element,
    sharedStrings: List<String>,
    styles: XlsxStyles,
    date1904: Boolean,
): XlsxSheet {
    // 1. Parse column width hints.
    val rawColWidths = HashMap<Int, Float>()
    childElementsByLocalName(root, "cols").firstOrNull()?.let { cols ->
        for (col in childElementsByLocalName(cols, "col")) {
            val min = col.getAttribute("min").toIntOrNull() ?: continue
            val max = col.getAttribute("max").toIntOrNull() ?: min
            val width = col.getAttribute("width").toFloatOrNull() ?: continue
            for (c in (min - 1)..minOf(max - 1, XLSX_MAX_COLS - 1)) {
                if (c >= 0) rawColWidths[c] = width
            }
        }
    }

    // 2. Parse merged cell ranges.
    val merges = mutableListOf<MergeRange>()
    childElementsByLocalName(root, "mergeCells").firstOrNull()?.let { mc ->
        for (cell in childElementsByLocalName(mc, "mergeCell")) {
            parseMergeRange(cell.getAttribute("ref"))?.let { merges += it }
        }
    }

    // 3. Parse rows and sparse cell map.
    val rowMap = LinkedHashMap<Int, MutableMap<Int, XlsxCell>>()
    var maxColObserved = -1
    var truncatedRows = false
    var truncatedCols = false
    val sheetData = childElementsByLocalName(root, "sheetData").firstOrNull()
    if (sheetData != null) {
        var rowIndexAuto = 0
        for (rowEl in childElementsByLocalName(sheetData, "row")) {
            val rowNum = rowEl.getAttribute("r").toIntOrNull() ?: (rowIndexAuto + 1)
            rowIndexAuto = rowNum
            if (rowMap.size >= XLSX_MAX_ROWS) {
                truncatedRows = true
                break
            }
            val cells = LinkedHashMap<Int, XlsxCell>()
            var colAuto = 0
            for (cEl in childElementsByLocalName(rowEl, "c")) {
                val ref = cEl.getAttribute("r")
                val colIdx = if (ref.isNotBlank()) parseColIndexFromRef(ref) ?: colAuto else colAuto
                colAuto = colIdx + 1
                if (colIdx >= XLSX_MAX_COLS) {
                    truncatedCols = true
                    continue
                }
                val parsed = parseCellElement(cEl, sharedStrings, styles, date1904)
                if (parsed.text.isNotEmpty() || parsed.bgColorArgb != null) {
                    cells[colIdx] = parsed
                    if (parsed.text.isNotEmpty() && colIdx > maxColObserved) maxColObserved = colIdx
                }
            }
            if (cells.isNotEmpty()) rowMap[rowNum] = cells
        }
    }

    // Also include right edges of merged cells that have non-empty anchors.
    for (m in merges) {
        val anchor = rowMap[m.startRow]?.get(m.startCol)
        if (anchor != null && anchor.text.isNotEmpty()) {
            val cappedEnd = minOf(m.endCol, XLSX_MAX_COLS - 1)
            if (cappedEnd > maxColObserved) maxColObserved = cappedEnd
        }
    }
    if (maxColObserved < 0) {
        return XlsxSheet(name, emptyList(), 0, emptyList(), truncatedRows, truncatedCols)
    }

    // Trim leading completely-empty spacer columns (common in styled report workbooks,
    // e.g. column A width <= 4 used purely as a margin).
    var minCol = 0
    while (minCol < maxColObserved) {
        val hasRealContent = rowMap.values.any { row ->
            val cell = row[minCol]
            val txt = cell?.text?.trim().orEmpty()
            txt.isNotEmpty() && !(rawColWidths[minCol]?.let { it <= 4f } == true && txt.length == 1 && (cell?.fontSizeSp ?: 10f) <= 8f)
        }
        if (hasRealContent) break
        minCol++
    }
    val colCount = (maxColObserved - minCol + 1).coerceAtLeast(1)

    // Index merges by row for fast horizontal span resolution.
    val mergeAnchors = HashMap<Pair<Int, Int>, MergeRange>()
    val coveredCells = HashSet<Pair<Int, Int>>()
    for (m in merges) {
        if (m.startCol < minCol) continue
        mergeAnchors[m.startRow to m.startCol] = m
        for (r in m.startRow..m.endRow) {
            for (c in m.startCol..minOf(m.endCol, maxColObserved)) {
                if (r != m.startRow || c != m.startCol) coveredCells += r to c
            }
        }
    }

    // Build dense rows, dropping leading/trailing empty rows and collapsing extra blanks.
    val sortedRowNums = rowMap.keys.sorted()
    val firstNonEmptyRow = sortedRowNums.firstOrNull { r ->
        rowMap[r].orEmpty().any { (c, cell) -> c >= minCol && cell.text.isNotEmpty() }
    } ?: return XlsxSheet(name, emptyList(), 0, emptyList(), truncatedRows, truncatedCols)
    val lastNonEmptyRow = sortedRowNums.lastOrNull { r ->
        rowMap[r].orEmpty().any { (c, cell) -> c >= minCol && cell.text.isNotEmpty() }
    } ?: firstNonEmptyRow

    val denseRows = mutableListOf<XlsxRow>()
    var prevWasSpacer = false
    for (r in firstNonEmptyRow..lastNonEmptyRow) {
        val sparse = rowMap[r]
        val hasText = sparse != null && sparse.any { (c, cell) -> c >= minCol && cell.text.isNotEmpty() }
        if (!hasText) {
            if (!prevWasSpacer) {
                denseRows += XlsxRow(r, emptyList(), isSpacer = true)
                prevWasSpacer = true
            }
            continue
        }
        prevWasSpacer = false
        val denseCells = ArrayList<XlsxCell>(colCount)
        for (c in minCol..maxColObserved) {
            val cell = sparse?.get(c) ?: XlsxCell("")
            val merge = mergeAnchors[r to c]
            val span = if (merge != null) (minOf(merge.endCol, maxColObserved) - c + 1).coerceAtLeast(1) else 1
            val hidden = (r to c) in coveredCells
            denseCells += cell.copy(colSpan = span, hiddenByMerge = hidden)
        }
        denseRows += XlsxRow(r, denseCells, isSpacer = false)
    }

    val colWidths = (minCol..maxColObserved).map { c -> (rawColWidths[c] ?: 13f).coerceIn(6f, 36f) }
    return XlsxSheet(name, denseRows, colCount, colWidths, truncatedRows, truncatedCols)
}

private fun parseCellElement(
    cEl: Element,
    sharedStrings: List<String>,
    styles: XlsxStyles,
    date1904: Boolean,
): XlsxCell {
    val styleIdx = cEl.getAttribute("s").toIntOrNull()
    val style = styleIdx?.let { styles.cellXfs.getOrNull(it) }
    val cellType = cEl.getAttribute("t")
    val vText = childElementsByLocalName(cEl, "v").firstOrNull()?.textContent
    val isElem = childElementsByLocalName(cEl, "is").firstOrNull()

    var display = ""
    var isNumber = false
    var isNegRed = false
    when (cellType) {
        "s" -> {
            val idx = vText?.trim()?.toIntOrNull()
            display = if (idx != null) sharedStrings.getOrNull(idx).orEmpty() else ""
        }
        "inlineStr" -> display = if (isElem != null) collectTextElements(isElem) else ""
        "str", "e" -> display = vText.orEmpty()
        "b" -> display = if (vText?.trim() == "1" || vText.equals("true", ignoreCase = true)) "TRUE" else "FALSE"
        else -> {
            val num = vText?.trim()?.toDoubleOrNull()
            if (num != null) {
                isNumber = true
                val formatted = formatExcelNumber(num, style?.formatCode, date1904)
                display = formatted.first
                isNegRed = formatted.second
            } else {
                display = vText.orEmpty()
            }
        }
    }

    val alignRight = when (style?.horizontalAlign) {
        "right" -> true
        "left", "center" -> false
        else -> isNumber
    }
    return XlsxCell(
        text = display.trimEnd('\r', '\n'),
        isNumber = isNumber,
        isNegativeRed = isNegRed,
        isBold = style?.bold == true,
        fontSizeSp = style?.fontSizePt,
        textColorArgb = style?.textColorArgb,
        bgColorArgb = style?.bgColorArgb,
        alignRight = alignRight,
    )
}

/**
 * Formats an Excel numeric cell value according to OOXML [formatCode].
 * Returns `(formattedText, isRedNegative)`.
 */
internal fun formatExcelNumber(value: Double, formatCode: String?, date1904: Boolean = false): Pair<String, Boolean> {
    if (!value.isFinite()) return value.toString() to false
    val rawCode = formatCode?.trim().orEmpty()
    if (rawCode.isEmpty() || rawCode.equals("General", ignoreCase = true) || rawCode == "@") {
        return formatPlainDouble(value) to false
    }
    val sections = splitFormatSections(rawCode)
    val section = when {
        value < 0.0 && sections.size >= 2 -> sections[1]
        value == 0.0 && sections.size >= 3 -> sections[2]
        else -> sections[0]
    }
    val isRed = value < 0.0 && section.contains("[Red]", ignoreCase = true)
    val useAbs = value < 0.0 && sections.size >= 2
    val v = if (useAbs) abs(value) else value

    // Strip bracketed conditions/colors, escape chars, and spacing directives.
    val cleaned = stripExcelFormatDecorations(section)
    if (isExcelDateFormat(cleaned) && value >= 0.0 && value < 2_958_466.0) {
        return formatExcelDate(value, cleaned, date1904) to false
    }

    val isPercent = cleaned.contains('%')
    val scaled = if (isPercent) v * 100.0 else v

    // Extract optional quoted text/currency prefix and suffix around numeric pattern.
    val numStart = cleaned.indexOfFirst { it == '0' || it == '#' || it == '?' }
    val numEnd = cleaned.indexOfLast { it == '0' || it == '#' || it == '?' || it == '%' }
    if (numStart < 0 || numEnd < numStart) {
        return formatPlainDouble(value) to isRed
    }
    val prefix = cleaned.substring(0, numStart).replace("\"", "")
    val core = cleaned.substring(numStart, numEnd + 1)
    val suffix = cleaned.substring(numEnd + 1).replace("\"", "")

    val coreNoPct = core.replace("%", "")
    val hasGrouping = coreNoPct.contains(',')
    val dotIdx = coreNoPct.indexOf('.')
    val decimals = if (dotIdx >= 0) coreNoPct.substring(dotIdx + 1).count { it == '0' || it == '#' } else 0

    val pattern = buildString {
        if (hasGrouping) append("#,##0") else append("0")
        if (decimals > 0) {
            append('.')
            repeat(decimals) { append('0') }
        }
    }
    val df = DecimalFormat(pattern, DecimalFormatSymbols(Locale.US))
    val formattedNum = df.format(scaled)
    val sign = if (value < 0.0 && !useAbs && !formattedNum.startsWith("-")) "-" else ""
    val pct = if (isPercent) "%" else ""
    val result = "$sign$prefix$formattedNum$pct$suffix"
    return result to isRed
}

private fun formatPlainDouble(value: Double): String {
    if (abs(value) < 1e15 && value == floor(value)) return value.toLong().toString()
    return runCatching {
        BigDecimal.valueOf(value).stripTrailingZeros().toPlainString()
    }.getOrDefault(value.toString())
}

private fun splitFormatSections(code: String): List<String> {
    val parts = mutableListOf<String>()
    val cur = StringBuilder()
    var inQuotes = false
    for (c in code) {
        if (c == '"') { inQuotes = !inQuotes; cur.append(c) }
        else if (c == ';' && !inQuotes) { parts += cur.toString(); cur.clear() }
        else cur.append(c)
    }
    parts += cur.toString()
    return parts
}

private fun stripExcelFormatDecorations(section: String): String {
    val out = StringBuilder(section.length)
    var i = 0
    var inQuotes = false
    while (i < section.length) {
        val c = section[i]
        when {
            c == '"' -> { inQuotes = !inQuotes; out.append(c); i++ }
            !inQuotes && c == '[' -> {
                val close = section.indexOf(']', i + 1)
                if (close > i) i = close + 1 else { out.append(c); i++ }
            }
            !inQuotes && (c == '_' || c == '*') && i + 1 < section.length -> i += 2
            !inQuotes && c == '\\' && i + 1 < section.length -> { out.append(section[i + 1]); i += 2 }
            else -> { out.append(c); i++ }
        }
    }
    return out.toString().trim()
}

private fun isExcelDateFormat(cleaned: String): Boolean {
    // Strip quoted text before checking date tokens so `"天"` or `"my"` isn't confused.
    val unquoted = cleaned.replace(Regex("\"[^\"]*\""), "")
    if (unquoted.any { it == '0' || it == '#' || it == '%' }) return false
    return unquoted.contains('y', ignoreCase = true) ||
        unquoted.contains('d', ignoreCase = true) ||
        unquoted.contains("mm", ignoreCase = true) ||
        unquoted.contains("hh", ignoreCase = true)
}

private fun formatExcelDate(serial: Double, cleaned: String, date1904: Boolean): String {
    val wholeDays = floor(serial).toInt()
    val fracSeconds = ((serial - wholeDays) * 86_400.0).roundToInt()
    val cal = Calendar.getInstance(TimeZone.getTimeZone("UTC"), Locale.US)
    cal.clear()
    if (date1904) {
        cal.set(1904, Calendar.JANUARY, 1, 0, 0, 0)
        cal.add(Calendar.DAY_OF_YEAR, wholeDays)
    } else {
        // Excel 1900 date system treats 1900 as a leap year (day 60 = 1900-02-29),
        // so days >= 60 align with 1899-12-30 + serial.
        cal.set(1899, Calendar.DECEMBER, 30, 0, 0, 0)
        cal.add(Calendar.DAY_OF_YEAR, if (wholeDays in 1..59) wholeDays + 1 else wholeDays)
    }
    cal.add(Calendar.SECOND, fracSeconds)
    val y = cal.get(Calendar.YEAR)
    val m = cal.get(Calendar.MONTH) + 1
    val d = cal.get(Calendar.DAY_OF_MONTH)
    val hh = cal.get(Calendar.HOUR_OF_DAY)
    val mm = cal.get(Calendar.MINUTE)
    val hasYear = cleaned.contains('y', ignoreCase = true)
    val hasDay = cleaned.contains('d', ignoreCase = true)
    val hasTime = cleaned.contains('h', ignoreCase = true)
    return when {
        hasYear && hasDay && hasTime -> "%04d-%02d-%02d %02d:%02d".format(Locale.US, y, m, d, hh, mm)
        hasYear && hasDay -> "%04d-%02d-%02d".format(Locale.US, y, m, d)
        hasYear -> "%04d-%02d".format(Locale.US, y, m)
        hasDay -> "%02d-%02d".format(Locale.US, m, d)
        hasTime -> "%02d:%02d".format(Locale.US, hh, mm)
        else -> "%04d-%02d-%02d".format(Locale.US, y, m, d)
    }
}

private fun parseArgbColor(rgb: String?): Int? {
    val hex = rgb?.trim()?.removePrefix("#").orEmpty()
    if (hex.length == 8) return hex.toLongOrNull(16)?.toInt()
    if (hex.length == 6) return (0xFF000000L or (hex.toLongOrNull(16) ?: return null)).toInt()
    return null
}

private fun parseColIndexFromRef(ref: String): Int? {
    var col = 0
    var seen = false
    for (c in ref) {
        if (c in 'A'..'Z') { col = col * 26 + (c - 'A' + 1); seen = true }
        else if (c in 'a'..'z') { col = col * 26 + (c - 'a' + 1); seen = true }
        else break
    }
    return if (seen) col - 1 else null
}

private fun parseRowFromRef(ref: String): Int? =
    ref.dropWhile { it.isLetter() }.toIntOrNull()

private fun parseMergeRange(ref: String): MergeRange? {
    val parts = ref.split(':')
    if (parts.size != 2) return null
    val sc = parseColIndexFromRef(parts[0]) ?: return null
    val sr = parseRowFromRef(parts[0]) ?: return null
    val ec = parseColIndexFromRef(parts[1]) ?: return null
    val er = parseRowFromRef(parts[1]) ?: return null
    return MergeRange(minOf(sr, er), minOf(sc, ec), maxOf(sr, er), maxOf(sc, ec))
}

private fun childElementsByLocalName(parent: Element, localName: String): List<Element> {
    val out = ArrayList<Element>()
    var node: Node? = parent.firstChild
    while (node != null) {
        if (node is Element) {
            val ln = node.localName ?: node.nodeName.substringAfter(':')
            if (ln == localName) out += node
        }
        node = node.nextSibling
    }
    return out
}

private fun attributeByLocalName(el: Element, localName: String): String? {
    val attrs = el.attributes ?: return null
    for (i in 0 until attrs.length) {
        val attr = attrs.item(i)
        val ln = attr.localName ?: attr.nodeName.substringAfter(':')
        if (ln == localName) return attr.nodeValue
    }
    return null
}

private fun collectTextElements(el: Element): String {
    val out = StringBuilder()
    fun walk(node: Node) {
        if (node is Element) {
            val ln = node.localName ?: node.nodeName.substringAfter(':')
            if (ln == "t") {
                out.append(node.textContent.orEmpty())
                return
            }
            if (ln == "rPh") return // Ignore phonetic ruby guides
        }
        var child = node.firstChild
        while (child != null) {
            walk(child)
            child = child.nextSibling
        }
    }
    walk(el)
    return out.toString()
}
