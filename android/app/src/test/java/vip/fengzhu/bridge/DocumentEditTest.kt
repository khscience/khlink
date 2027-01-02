package vip.fengzhu.bridge

import java.io.File
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class DocumentEditTest {
    @get:Rule val tmp = TemporaryFolder()
    private fun file(text: String) = tmp.newFile("测试.md").apply { writeText(text) }

    @Test fun savedDraftSurvivesReopenAndKeepsOriginalVersionAcrossEdits() = runBlocking {
        val original = "\uFEFF一\r\n二\r\n"
        val file = file(original)
        val start = readDocumentEdit(file)
        assertEquals("一\n二\n", start.text)
        saveLocalDocument(file, start, "甲\n乙\n")
        val reopened = readDocumentEdit(file)
        assertTrue(reopened.pending)
        val last = saveLocalDocument(file, reopened, "甲\n乙\n新 🦋")
        assertEquals(original, documentOriginal(file).readText())
        assertEquals("\uFEFF甲\r\n乙\r\n新 🦋", file.readText())
        val reply = returnDocument(file, "/Users/me/测试.md", "pc", last) {
            assertEquals("pc", it.getString("computer"))
            assertEquals("/Users/me/测试.md", it.getString("path"))
            assertEquals(start.sha, it.getString("baseSha256"))
            assertArrayEquals(file.readBytes(), java.util.Base64.getDecoder().decode(it.getString("data")))
            JSONObject().put("sha256", last.sha).put("total", file.length()).put("modifiedAt", 12)
        }
        val metadata = File(tmp.root, "meta.json")
        val done = finishDocumentReturn(file, last, metadata, JSONObject().put("scope", "a"), reply)
        assertFalse(done.pending)
        assertEquals("a", JSONObject(metadata.readText()).getString("scope"))
        assertEquals(12L, JSONObject(metadata.readText()).getLong("modifiedAt"))
        assertFalse(documentOriginal(file).exists())
    }

    @Test fun undoRestoresBytesAndUnmodifiedSavesDoNotCreatePending() {
        val file = file("abc")
        val first = readDocumentEdit(file)
        assertFalse(saveLocalDocument(file, first, "abc").pending)
        val empty = saveLocalDocument(file, first, "")
        assertEquals(0L, file.length())
        assertTrue(empty.pending)
        restoreDocument(file, empty)
        assertEquals("abc", file.readText())
        assertFalse(readDocumentEdit(file).pending)
        val second = saveLocalDocument(file, first, "abcde")
        assertFalse(saveLocalDocument(file, second, "abc").pending)
    }

    @Test fun staleSaveAndBadReceiptsNeverLoseLocalChanges() = runBlocking {
        val file = file("old")
        val initial = readDocumentEdit(file)
        val edit = saveLocalDocument(file, initial, "我的修改")
        assertThrows(IllegalStateException::class.java) { saveLocalDocument(file, initial, "过时") }
        for (bad in listOf(null, JSONObject(), JSONObject().put("sha256", edit.sha).put("total", file.length()),
            JSONObject().put("sha256", "bad").put("total", file.length()).put("modifiedAt", 1))) {
            val failure = runCatching { returnDocument(file, "a.md", "PC", edit) { bad ?: error("offline") } }
            assertTrue(failure.isFailure)
            assertTrue(readDocumentEdit(file).pending)
            assertEquals("我的修改", file.readText())
            assertEquals("old", documentOriginal(file).readText())
        }
    }

    @Test fun rejectsInvalidEncodingAndOversizeBeforeSnapshot() {
        val file = file("")
        for (invalid in listOf(byteArrayOf(-1), byteArrayOf(0), ByteArray(DOCUMENT_EDIT_BYTES + 1))) {
            file.writeBytes(invalid)
            assertThrows(IllegalStateException::class.java) { readDocumentEdit(file) }
        }
        file.writeText("小")
        val edit = readDocumentEdit(file)
        assertThrows(IllegalStateException::class.java) { saveLocalDocument(file, edit, "文".repeat(180000)) }
        assertFalse(documentOriginal(file).exists())
        assertEquals("小", file.readText())
    }

    @Test fun viewerAndEditorAgreeOnTypes() {
        for (ext in "TXT md markdown html htm csv tsv json jsonl yaml yml xml toml log css tex rst".split(" ")) {
            assertTrue(editableDocument("a.$ext"))
            assertTrue(computerFileKind("a.$ext") in setOf(ComputerFileKind.MARKDOWN, ComputerFileKind.TEXT, ComputerFileKind.HTML))
        }
        for (name in listOf("a.exe", "a.pdf", "a.docx", "a.xlsx", "a.jpg", "a.md.exe", "foo")) assertFalse(editableDocument(name))
    }
}
