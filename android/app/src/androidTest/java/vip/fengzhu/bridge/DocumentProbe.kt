package vip.fengzhu.bridge

import java.io.File
import kotlinx.coroutines.runBlocking
import org.json.JSONObject

/** Shell-only probe. No account, app data, microphone, display or UI access. */
object DocumentProbe {
    @JvmStatic fun main(args: Array<String>) {
        check(android.os.Process.myUid() == 2000)
        val dir = File(args.single()).canonicalFile
        check(dir.path.matches(Regex("/data/local/tmp/khlink-doc-[a-f0-9-]{36}")))
        val settings = JSONObject(File(dir, "case.json").readText())
        val file = File(dir, if (settings.getBoolean("empty")) "notes.txt" else "notes.md")
        val load = readDocumentEdit(file)
        val ack = File(dir, "receipt.json")
        val target = if (settings.getBoolean("empty")) "" else "# 手机保存\n一行文字 ☀\n"
        if (!ack.exists()) {
            check(!load.pending)
            val saved = saveLocalDocument(file, load, target)
            check(saved.pending && readDocumentEdit(file).text == target)
        }
        val edit = readDocumentEdit(file)
        check(edit.text == target && edit.pending)
        runBlocking {
            val result = runCatching {
                returnDocument(file, settings.getString("path"), "test-pc", edit) {
                    if (!ack.exists()) {
                        File(dir, "packet.json").writeText(it.toString())
                        error("no receipt")
                    }
                    val response = JSONObject(ack.readText())
                    if (!response.getBoolean("ok")) error(response.getString("error"))
                    response.getJSONObject("result")
                }
            }
            if (!ack.exists() || settings.getBoolean("conflict")) {
                check(result.isFailure && readDocumentEdit(file).pending && documentOriginal(file).isFile)
                if (ack.exists()) check(result.exceptionOrNull()?.message?.contains("已更改") == true)
                println(if (ack.exists()) "CONFLICT_OK" else "PACKET_OK")
            } else {
                val done = finishDocumentReturn(file, edit, File(dir, "meta.json"), JSONObject(), result.getOrThrow())
                check(!done.pending && done.text == target)
                println("RETURN_OK")
            }
        }
    }
}
