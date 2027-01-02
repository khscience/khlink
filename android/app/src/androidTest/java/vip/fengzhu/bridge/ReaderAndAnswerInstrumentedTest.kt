package vip.fengzhu.bridge

import android.accessibilityservice.AccessibilityServiceInfo
import android.graphics.Rect
import android.graphics.Bitmap
import android.os.Bundle
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.nio.charset.Charset
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Run on the separate demo package using a real IME and real touch input. */
@RunWith(AndroidJUnit4::class)
class ReaderAndAnswerInstrumentedTest {
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val app: FengzhuApplication get() = ApplicationProvider.getApplicationContext()
    private val display = InstrumentationRegistry.getArguments().getString("displayId")?.toInt() ?: 0
    private val ui get() = inst.uiAutomation

    private fun roots(): List<AccessibilityNodeInfo> {
        if (android.os.Build.VERSION.SDK_INT >= 33) ui.clearCache()
        return ui.windowsOnAllDisplays[display].orEmpty().mapNotNull { it.root }.filter { it.packageName?.toString() == app.packageName }
    }
    private fun all(node: AccessibilityNodeInfo): Sequence<AccessibilityNodeInfo> = sequence {
        yield(node)
        for (i in 0 until node.childCount) node.getChild(i)?.let { yieldAll(all(it)) }
    }
    private fun nodes() = roots().asSequence().flatMap(::all)
    private fun find(label: String) = nodes().firstOrNull { it.text?.toString() == label || it.contentDescription?.toString() == label }
    private fun waitFor(message: String, predicate: () -> Boolean) {
        val timeout = InstrumentationRegistry.getArguments().getString("waitMs")?.toLongOrNull()?.coerceIn(1000, 90000)
        val end = SystemClock.uptimeMillis() + (timeout ?: 16_000L)
        do { if (runCatching(predicate).getOrDefault(false)) return; SystemClock.sleep(150) } while (SystemClock.uptimeMillis() < end)
        fail("$message (display $display, roots ${ui.windowsOnAllDisplays[display].orEmpty().map { it.root?.packageName }}, visible ${nodes().mapNotNull { it.text?.toString()?.take(22) }.take(110).toList()})")
    }
    private fun shell(command: String) {
        android.os.ParcelFileDescriptor.AutoCloseInputStream(ui.executeShellCommand(command)).use { it.readBytes() }
    }
    private fun bounds(node: AccessibilityNodeInfo) = Rect().also { node.getBoundsInScreen(it) }
    private fun tap(label: String) {
        waitFor(label) { find(label) != null }
        val node = find(label)!!
        var button: AccessibilityNodeInfo? = node
        while (button != null && !button.isClickable) button = button.parent
        if (button != null && button.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return
        val r = bounds(node)
        shell("input -d $display tap ${r.centerX()} ${r.centerY()}")
    }
    private fun exercise(test: (MainActivity) -> Unit) {
        assumeTrue(BuildConfig.DEMO && android.os.Build.VERSION.SDK_INT >= 30)
        ui.serviceInfo = ui.serviceInfo.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
        app.repository.finishOnboarding()
        runBlocking { app.repository.recoverSessionOnStartup() }
        shell("am start --display $display -n ${app.packageName}/vip.fengzhu.bridge.MainActivity --es openThreadId demo-1")
        var current: MainActivity? = null
        waitFor("resumed demo activity") {
            inst.runOnMainSync {
                current = ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED).filterIsInstance<MainActivity>().firstOrNull()
            }
            current != null
        }
        val activity = requireNotNull(current)
        try {
            // The list also contains the thread title. Never dispatch Back there.
            waitFor("open demo chat") {
                find("给订单接口加一层缓存") != null && nodes().any { it.isEditable && it.isVisibleToUser }
            }
            test(activity)
        } finally {
            inst.runOnMainSync { activity.finishAndRemoveTask() }
        }
    }

    private fun liveQuestion(): String {
        val id = JSONArray().put("request_user_input_async").put(java.util.UUID.randomUUID().toString()).put(0).toString()
        val q = JSONObject().put("id", id).put("question", "今天的演示选哪个？").put("options", JSONArray().put("先看列表").put("先看预览"))
        val payload = JSONObject().put("pending", true).put("itemId", "qa-inline").put("questions", JSONArray().put(q))
            .put("askedAt", System.currentTimeMillis()).put("updatedAt", System.currentTimeMillis())
        app.repository.applyDemoFrame(JSONObject().put("sourceDeviceId", app.repository.selectedConnectorId.value), "codex.question.state", "demo-1", payload)
        return id
    }

    private fun pickHomeTab(prefix: String) {
        var label = ""
        waitFor("home tab $prefix") {
            label = nodes().mapNotNull { it.contentDescription?.toString() }.firstOrNull { it.startsWith(prefix) }.orEmpty()
            label.isNotEmpty()
        }
        tap(label)
    }

    private fun workbenchWebView(activity: MainActivity): WebView {
        fun browser(view: View): WebView? {
            if (view is WebView) return view
            if (view is ViewGroup) for (i in 0 until view.childCount) browser(view.getChildAt(i))?.let { return it }
            return null
        }
        var web: WebView? = null
        waitFor("native workbench WebView") {
            inst.runOnMainSync { web = browser(activity.window.decorView) }
            web != null
        }
        return requireNotNull(web)
    }

    private fun evaluateWeb(web: WebView, script: String): String {
        val latch = CountDownLatch(1)
        var result = ""
        inst.runOnMainSync { web.evaluateJavascript(script) { result = it; latch.countDown() } }
        assertTrue("WebView returned JavaScript result", latch.await(12, TimeUnit.SECONDS))
        return result
    }

    private fun screenshot(name: String) {
        val bitmap = requireNotNull(ui.takeScreenshot())
        File(app.getExternalFilesDir(null), name).outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }

    private fun screenshot(web: WebView, name: String) {
        val frame = CountDownLatch(1)
        inst.runOnMainSync {
            web.postVisualStateCallback(0, object: WebView.VisualStateCallback() {
                override fun onComplete(requestId: Long) {
                    web.invalidate()
                    web.postOnAnimation { web.postOnAnimation { frame.countDown() } }
                }
            })
        }
        assertTrue("WebView frame ready", frame.await(5,TimeUnit.SECONDS))
        screenshot(name)
    }

    private fun tapWeb(web: WebView, selector: String) {
        val pos = JSONArray(evaluateWeb(web, """(() => {
            const e = document.querySelector(${JSONObject.quote(selector)});
            const r = e.getBoundingClientRect();
            return [innerWidth, r.x + r.width / 2, r.y + r.height / 2];
        })()"""))
        val location = IntArray(2)
        inst.runOnMainSync { web.getLocationOnScreen(location) }
        val scale = web.width / pos.getDouble(0)
        shell("input -d $display tap ${location[0] + (pos.getDouble(1) * scale).toInt()} ${location[1] + (pos.getDouble(2) * scale).toInt()}")
    }

    private fun openWorkbenchIndex(activity: MainActivity, skin: String, groupId: String = "animation"): WebView {
        inst.runOnMainSync { KhThemeState.select(app, KhLinkSkinCatalog.byId(skin)) }
        shell("input -d $display keyevent 4")
        pickHomeTab("协作")
        val web = workbenchWebView(activity)
        waitFor("workbench renderer") { evaluateWeb(web, "typeof mobileBack === 'function'") == "true" }
        val fixture = inst.context.assets.open("workbench-index-fixture.js").bufferedReader().use { it.readText() }
        evaluateWeb(web, fixture.replace("id:'animation'", "id:'$groupId'"))
        waitFor("loaded group with a recent reply") { evaluateWeb(web, "!!document.querySelector('.wb-group-card[data-id=$groupId]')") == "true" }
        return web
    }

    @Test fun wechatGroupComposerWithKeyboard() = exercise { groupComposerWithKeyboard(it, "wechat") }
    @Test fun minimalGroupComposerWithKeyboard() = exercise { groupComposerWithKeyboard(it, "minimal") }
    @Test fun codexGroupComposerWithKeyboard() = exercise { groupComposerWithKeyboard(it, "codex") }

    @Test fun chooseGroupRecipientDuringKeyboardTransition() = exercise { groupComposerWithKeyboard(it, "wechat", multiline = false) }

    private fun groupComposerWithKeyboard(activity: MainActivity, skin: String, multiline: Boolean = true) {
        val original = KhThemeState.current
        try {
            val groupId = "layout-" + java.util.UUID.randomUUID()
            val web = openWorkbenchIndex(activity, skin, groupId)
            fun js(s: String) = evaluateWeb(web,s)
            tapWeb(web, ".wb-group-card[data-id=$groupId]")
            waitFor("group timeline rendered") { js("document.body.dataset.detailKind === 'group' && document.querySelector('#wb-stream')?.textContent.includes('三个检查项') === true") == "true" }
            val input = "#wb-composer-input"
            val send = "[data-action=send-group]"
            val activeTarget = ".m-target-pill"
            fun reachable(selector: String) = js("""(() => {
                const el=document.querySelector(${JSONObject.quote(selector)});
                if (!el) return false;
                const rect=el.getBoundingClientRect();
                const top=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);
                return rect.height>0 && rect.bottom<=innerHeight+1 && rect.right<=innerWidth+1 && el.contains(top);
            })()""") == "true"
            screenshot(web, "wb-group-$skin.png")
            // A physical tap opens Gboard; UI hit testing must still resolve to both actions.
            tapWeb(web, input)
            waitFor("Gboard and active group composer") {
                activity.window.decorView.rootWindowInsets?.isVisible(android.view.WindowInsets.Type.ime()) == true &&
                    js("document.activeElement?.id==='wb-composer-input'") == "true"
            }
            shell("input -d $display text SVG")
            waitFor("draft and send action above keyboard") { js("document.querySelector('#wb-composer-input').value.endsWith('SVG')") == "true" && reachable(input) && reachable(send) }
            screenshot(web, "wb-group-$skin-ime.png")
            val draft = if (multiline) List(8) { "请核对第${it+1}项的验收记录。" }.joinToString("\n") else "SVG"
            if (multiline) {
                js("(() => {const f=document.querySelector('#wb-composer-input'); f.value=${JSONObject.quote(draft)}; f.dispatchEvent(new Event('input',{bubbles:true})); })()")
                waitFor("long draft leaves room to see chat and send") {
                    js("""(() => {
                        const stream=document.querySelector('#wb-stream'), field=document.querySelector('#wb-composer-input');
                        return stream?.clientHeight>=44 && field.scrollHeight>field.clientHeight+1 && getComputedStyle(field).overflowY==='auto';
                    })()""") == "true" && reachable(input) && reachable(send)
                }
                screenshot(web, "wb-group-$skin-long.png")
                js("""(() => {
                    const cv=document.createElement('canvas'); cv.width=2; cv.height=2;
                    cv.toBlob(blob=>{
                        const dt=new DataTransfer();
                        dt.items.add(new File([blob],'验收截图.png',{type:'image/png'}));
                        const input=document.querySelector('#wb-attach-input');
                        input.files=dt.files; input.dispatchEvent(new Event('change',{bubbles:true}));
                    });
                })()""")
                waitFor("attachment preview loaded") { js("document.querySelector('#wb-attach-chips img')?.naturalWidth===2") == "true" }
            }
            waitFor("visible recipient selector") { reachable(activeTarget) }
            js("""(() => {
                window.wbGroupTrace=[];
                for (const name of ['pointerdown','pointerup','click','resize']) {
                    (name==='resize'?window:document).addEventListener(name,e=>{
                        const b=document.querySelector('.m-target-pop [data-target=svg]')?.getBoundingClientRect();
                        wbGroupTrace.push([name,Math.round(performance.now()),e.target.dataset?.action,e.target.closest?.('button')?.dataset.target,innerHeight, b&&Math.round(b.y), e.clientY]);
                    },true);
                }
            })()""")
            tapWeb(web,activeTarget)
            val target = ".m-target-pop [data-target=svg]"
            waitFor("recipient choice reachable") { reachable(target) }
            tapWeb(web, target)
            try {
                waitFor("recipient control reflects the chosen member") { js("document.querySelector('.m-target-pill')?.getAttribute('aria-label')?.includes('发给 实现') && !!document.querySelector('.m-target-pop [data-target=svg].is-active')") == "true" }
            } catch (error: AssertionError) {
                throw AssertionError("Recipient events " + js("JSON.stringify(wbGroupTrace)"),error)
            }
            assertEquals(JSONObject.quote(draft), js("document.querySelector('#wb-composer-input').value"))
            if (!multiline) return
            assertEquals("first recipient keeps the image","true", js("document.querySelector('#wb-attach-chips img')?.naturalWidth===2"))
            js("KhWorkbench.closeComposerPopover()")
            if (activity.window.decorView.rootWindowInsets?.isVisible(android.view.WindowInsets.Type.ime()) == true) {
                shell("input -d $display keyevent 4")
                waitFor("keyboard dismissed before changing view") { activity.window.decorView.rootWindowInsets?.isVisible(android.view.WindowInsets.Type.ime()) == false }
            }
            val viewSwitch = "#mobile-group-layout .m-view-seg [data-mode=split]"
            waitFor("view switch reachable") { reachable(viewSwitch) }
            tapWeb(web, viewSwitch)
            val next = ".m-page-edge.next[data-id=review]"
            val previous = ".m-page-edge.prev[data-id=svg]"
            try {
                waitFor("first member has its addressed draft") {
                    js("document.querySelector('#wb-composer-input').value") == JSONObject.quote(draft) && reachable(next)
                }
            } catch (failure: AssertionError) {
                throw AssertionError("Split state " + js("""(() => {
                    const inp=document.querySelector('#wb-composer-input'), edge=document.querySelector('.m-page-edge');
                    return [document.querySelector('.m-view-seg .is-active')?.dataset.mode,inp?.placeholder,inp?.value,edge?.outerHTML,edge?.getBoundingClientRect(),[innerWidth,innerHeight]];
                })()"""),failure)
            }
            tapWeb(web, next)
            waitFor("second member's independent composer") {
                js("document.querySelector('#wb-composer-input').placeholder.includes('验收') && !document.querySelector('#wb-composer-input').value && !document.querySelector('#wb-attach-chips img')") == "true" && reachable(previous)
            }
            js("(() => {const f=document.querySelector('#wb-composer-input');f.value='单独核对验收结果';f.dispatchEvent(new Event('input',{bubbles:true}));})()")
            tapWeb(web, previous)
            waitFor("first member draft and image restored") { js("document.querySelector('#wb-composer-input').value") == JSONObject.quote(draft) && js("document.querySelector('#wb-attach-chips img')?.naturalWidth===2") == "true" }
            tapWeb(web, next)
            waitFor("second member draft restored") { js("document.querySelector('#wb-composer-input').value") == JSONObject.quote("单独核对验收结果") }
        } finally {
            inst.runOnMainSync { KhThemeState.select(app, original) }
        }
    }

    @Test fun createGroupFromNaturalLanguage() = exercise { activity ->
        val original = KhThemeState.current
        try {
            val web = openWorkbenchIndex(activity, "minimal")
            fun js(s: String) = evaluateWeb(web, s)
            val groupName = "海报交付测试群"
            val requirement = "制作一张海洋保护海报，请安排文案和审校两位成员。"
            js("""(() => {
                const fallback = request;
                const files = ['PLAN.md','group.json','COLLAB.md','log.jsonl','members/01-文案.md','members/02-审校.md'];
                const group = {id:'fixture-ai-poster',name:'$groupName',mode:'pipeline',members:[
                    {threadId:'review',role:'文案',backend:'codex'},{threadId:'svg',role:'审校',backend:'claude'}]};
                const id = 'android-fixture-plan';
                const preview = {spec:{name:group.name,mode:group.mode,goal:'交付海报文案'},plan:group.members.map(m=>({...m,agent:m.backend,note:m.role+'职责',scope:'海报',task:m.role+'起始任务'})),files};
                window.planCalls = {generate:0, create:0, opened:0};
                request = async (method, route, body) => {
                    if (method==='POST' && route==='/workbench/group-plans') {
                        planCalls.generate++; planCalls.body=body; return {id,status:'planning'};
                    }
                    if (route==='/workbench/group-plans/'+id+'/create') {
                        planCalls.create++; return {id,status:'creating'};
                    }
                    if (route==='/workbench/group-plans/'+id) return planCalls.create ?
                        {id,status:'created', result:{group,failed:[],files:{dir:'I:/khLink/.khlink/groups/poster',files}}} : {id,status:'ready',preview};
                    if (route.includes('/'+group.id+'/timeline?')) {
                        planCalls.opened++; return {group,members:group.members,entries:[]};
                    }
                    return fallback(method,route,body);
                };
            })()""")
            tap("新建")
            tap("AI 建群")
            waitFor("natural-language group form") { js("!!document.querySelector('#wb-plan-requirement')") == "true" }
            tapWeb(web,"#wb-plan-requirement")
            js("""(() => {const e=document.querySelector('#wb-plan-requirement');e.value=${JSONObject.quote(requirement)};e.dispatchEvent(new Event('input',{bubbles:true}))})()""")
            if (activity.window.decorView.rootWindowInsets?.isVisible(android.view.WindowInsets.Type.ime()) == true) shell("input -d $display keyevent 4")
            tap("生成方案")
            waitFor("review generated plan") { js("document.querySelector('#wb-form-group-plan')?.dataset.status==='ready'") == "true" }
            assertEquals(JSONObject.quote(requirement), js("planCalls.body.requirement"))
            assertEquals("one generation, no creation before review","[1,0]",js("[planCalls.generate,planCalls.create]"))
            assertEquals("true", js("document.querySelector('#wb-form-group-plan').innerText.includes('members/02-审校.md')"))
            screenshot(web, "wb-ai-group-preview.png")
            tap("确认创建")
            waitFor("files and real returned group in result") { js("document.querySelector('#wb-form-group-plan')?.dataset.status==='created'") == "true" }
            assertEquals("true", js("document.querySelector('#wb-form-group-plan').innerText.includes('I:/khLink/.khlink/groups/poster')"))
            waitFor("created group result is on the Android screen") { find("进入协作群") != null }
            ui.waitForIdle(300, 4000)
            screenshot(web, "wb-ai-group-created.png")
            tap("进入协作群")
            waitFor("opened returned group") { js("document.body.dataset.detailKind==='group' && planCalls.opened>0") == "true" }
            assertEquals("1", js("planCalls.create"))
        } finally {
            inst.runOnMainSync { KhThemeState.select(app, original) }
        }
    }

    @Test fun workbenchListActionsStayInTheirOwnPage() = exercise { activity ->
        val original = KhThemeState.current
        try {
            val web = openWorkbenchIndex(activity, "codex")
            fun js(s: String) = evaluateWeb(web,s)
            val refresh = bounds(requireNotNull(find("刷新")))
            val home = bounds(requireNotNull(find("会话列表")))
            val normalWidth = web.width
            js("""(() => {
                const previous=request;
                window.auditRefreshCount=0;
                request=(method,route,body) => {
                    if (!route.endsWith('/bootstrap')) return previous(method,route,body);
                    auditRefreshCount++;
                    return new Promise(resolve => { window.finishAuditRefresh=()=>resolve(previous(method,route,body)); });
                };
            })()""")
            tap("刷新")
            waitFor("native refresh started") { js("auditRefreshCount===1") == "true" }
            shell("input -d $display tap ${refresh.centerX()} ${refresh.centerY()}")
            inst.waitForIdleSync()
            assertEquals("refresh coalesced", "1", js("auditRefreshCount"))
            js("finishAuditRefresh()")
            waitFor("refresh action available again") { find("刷新") != null }
            tap("刷新")
            waitFor("second refresh completed independently") { js("auditRefreshCount===2") == "true" }
            js("finishAuditRefresh()")
            tap("新建")
            waitFor("native chooser opens above the aggregate list") { find("AI 建群") != null }
            shell("input -d $display tap ${home.centerX()} ${home.centerY()}")
            waitFor("tap outside only dismisses the menu") {
                find("AI 建群")==null && web.isAttachedToWindow &&
                    js("!document.body.classList.contains('detail') && !document.querySelector('#wb-modal-root').childElementCount") == "true"
            }
            tap("新建")
            tap("创建协作群")
            waitFor("group form gets the full pane") { js("!!document.querySelector('#wb-form-group')") == "true" && web.width > normalWidth && find("会话列表")==null }
            screenshot(web, "wb-group-form.png")
            assertTrue("group creation starts without the keyboard", activity.window.decorView.rootWindowInsets?.isVisible(android.view.WindowInsets.Type.ime()) == false)
            tapWeb(web, "#wb-ge-name")
            waitFor("tapping the name activates its keyboard") { activity.window.decorView.rootWindowInsets?.isVisible(android.view.WindowInsets.Type.ime()) == true }
            shell("input -d $display keyevent 4")
            waitFor("form keyboard dismissed") { activity.window.decorView.rootWindowInsets?.isVisible(android.view.WindowInsets.Type.ime()) == false }
            if (js("!!document.querySelector('#wb-form-group')") == "true") shell("input -d $display keyevent 4")
            waitFor("workbench navigation restored") { js("!document.querySelector('#wb-form-group')") == "true" && web.width==normalWidth && find("会话列表")!=null }
            tapWeb(web,".wb-thread-row[data-id=review]")
            waitFor("return led to an interactive aggregate list") { js("document.body.dataset.detailKind==='thread'") == "true" }
        } finally {
            inst.runOnMainSync { KhThemeState.select(app, original) }
        }
    }

    @Test fun codexWorkbenchListSearch() = exercise { workbenchListSearch(it, "codex") }
    @Test fun minimalWorkbenchListSearch() = exercise { workbenchListSearch(it, "minimal") }
    @Test fun wechatWorkbenchListSearch() = exercise { workbenchListSearch(it, "wechat") }

    private fun workbenchListSearch(activity: MainActivity, skin: String) {
        val originalSkin = KhThemeState.current
        try {
            inst.runOnMainSync { KhThemeState.select(app, KhLinkSkinCatalog.byId(skin)) }
            shell("input -d $display keyevent 4")
            pickHomeTab("协作")
            val fixture = inst.context.assets.open("workbench-index-fixture.js").bufferedReader().use { it.readText() }
            fun loadIndex(): WebView {
                val web = workbenchWebView(activity)
                waitFor("loaded $skin workbench") { evaluateWeb(web, "typeof mobileBack === 'function' && !!document.querySelector('#mobile-status')") == "true" }
                evaluateWeb(web, fixture)
                waitFor("initial $skin fixture") { evaluateWeb(web, "!!document.querySelector('[data-id=history-12]')") == "true" }
                return web
            }
            val web = loadIndex()
            fun js(script: String) = evaluateWeb(web, script)
            fun hiddenSearch() = js("document.querySelector('#wb-search').getBoundingClientRect().height === 0") == "true"
            fun rows() = js("Array.from(document.querySelectorAll('#wb-rail-scroll [data-action=select-thread],#wb-rail-scroll [data-action=select-group]'),r=>r.dataset.id).sort().join(',')")
            fun tapResult(id: String) {
                val bounds = JSONArray(js("""(() => {
                    const row = document.querySelector('#wb-rail-scroll [data-id="$id"]');
                    row.scrollIntoView({block:'center'});
                    const rect = row.getBoundingClientRect();
                    return [window.innerWidth,rect.x + rect.width / 3,rect.y + rect.height / 2];
                })()"""))
                val location = IntArray(2)
                inst.runOnMainSync { web.getLocationOnScreen(location) }
                val scale = web.width / bounds.getDouble(0)
                val x = location[0] + (bounds.getDouble(1) * scale).toInt()
                val y = location[1] + (bounds.getDouble(2) * scale).toInt()
                shell("input -d $display tap $x $y")
            }
            fun keyboard() = activity.window.decorView.rootWindowInsets?.isVisible(android.view.WindowInsets.Type.ime()) == true
            waitFor("native khLink wordmark and collapsed $skin search") {
                nodes().any { it.text?.toString()?.contains("khLink", ignoreCase = true) == true } && hiddenSearch()
            }
            val searchButton = bounds(requireNotNull(find("搜索会话")))
            val appBounds = Rect()
            inst.runOnMainSync { activity.window.decorView.getGlobalVisibleRect(appBounds) }
            if (skin == "codex") assertTrue("search belongs to the left rail: $searchButton", searchButton.centerX() < appBounds.width() / 5)
            else assertTrue("search belongs in the title bar: $searchButton", searchButton.centerX() > appBounds.width() / 2 && searchButton.top < appBounds.height() / 4)
            val createButtons = nodes().filter { it.contentDescription?.toString() == "新建" }.map(::bounds).toList()
            assertEquals("one create button on $skin", 1, createButtons.size)
            if (skin == "codex") assertNull("aggregate list has no duplicate rail pencil", find("新建对话"))
            val add = createButtons.single()
            assertTrue("creation belongs to the upper right: $add", add.centerX() > appBounds.centerX() && add.centerY() < appBounds.height() / 5)
            tap("新建")
            val choices = listOf("新任务", "创建协作群", "AI 建群")
            waitFor("all native creation actions on $skin") { choices.all { find(it) != null } && find("对比派单") == null && find("关闭") != null }
            waitFor("native create dialog centered on the whole display") {
                val pane = nodes().firstOrNull { it.paneTitle?.toString() == "新建" } ?: return@waitFor false
                val card = bounds(pane)
                val tolerance = (16 * activity.resources.displayMetrics.density).toInt()
                card.width() in 1 until appBounds.width() && card.height() in 1 until appBounds.height() &&
                    kotlin.math.abs(card.centerX()-appBounds.centerX()) <= tolerance && kotlin.math.abs(card.centerY()-appBounds.centerY()) <= tolerance
            }
            shell("input -d $display keyevent 4")
            waitFor("back dismisses only the native chooser") { find("AI 建群") == null && find("新建") != null && web.isAttachedToWindow }
            fun waitForPhotos() {
                if (skin != "wechat") return
                waitFor("list session and group photos decoded") {
                    js("""(() => {
                        const groups=Array.from(document.querySelectorAll('.wb-group-card .wx-row-av img')).slice(0,6);
                        const threads=Array.from(document.querySelectorAll('.wb-thread-row .wx-row-av img')).slice(0,4);
                        return groups.length>0 && threads.length>0 && [...groups,...threads].every(image=>image.complete && image.naturalWidth>0);
                    })()""") == "true"
                }
            }
            waitForPhotos()
            screenshot(web, "wb-index-$skin.png")
            val savedScroll = js("(() => {const s=document.querySelector('#wb-rail-scroll');s.scrollTop=250;return s.scrollTop})()").toDouble()
            assertTrue("fixture can scroll", savedScroll > 100)
            tap("搜索会话")
            waitFor("focused $skin search and visible IME") { js("document.activeElement.id === 'wb-search'") == "true" && keyboard() }
            shell("input -d $display text SVG")
            // The same SVG thread belongs to all three groups. Search covers member titles too.
            waitFor("search matches the thread and all groups containing it") { rows() == "\"animation,app,svg,todo\"" }
            waitForPhotos()
            screenshot(web, "wb-index-$skin-search.png")
            tapResult("svg")
            waitFor("opened thread detail") { js("document.body.dataset.detailKind === 'thread'") == "true" && !keyboard() }
            assertNull(find("搜索会话"))
            shell("input -d $display keyevent 4")
            waitFor("filtered results on return") {
                js("!document.body.classList.contains('detail') && document.querySelector('#wb-search').value === 'SVG'") == "true" && rows() == "\"animation,app,svg,todo\""
            }
            tapResult("animation")
            waitFor("opened group detail") { js("document.body.dataset.detailKind === 'group'") == "true" }
            shell("input -d $display keyevent 4")
            waitFor("group returns to filtered results") { js("!document.body.classList.contains('detail')") == "true" && rows() == "\"animation,app,svg,todo\"" }
            js("document.querySelector('#mobile-search-done').click()")
            waitFor("cancel restores the original list offset") {
                hiddenSearch() && rows().contains("history-12") && kotlin.math.abs(js("document.querySelector('#wb-rail-scroll').scrollTop").toDouble() - savedScroll) < 3
            }
            tap("搜索会话")
            waitFor("search keyboard on reopen") { keyboard() && js("document.activeElement.id === 'wb-search'") == "true" }
            shell("input -d $display text SVG")
            waitFor("filtered before destination change") { rows() == "\"animation,app,svg,todo\"" }
            inst.runOnMainSync {
                activity.getSystemService(android.view.inputmethod.InputMethodManager::class.java)?.hideSoftInputFromWindow(web.windowToken, 0)
            }
            waitFor("IME dismissed") { !keyboard() }
            if (skin == "codex") {
                tap("会话列表")
            } else {
                shell("input -d $display keyevent 4")
                waitFor("back closed search") { hiddenSearch() }
                pickHomeTab("Codex")
            }
            waitFor("native agent list has no workbench search") {
                !web.isAttachedToWindow && nodes().mapNotNull { it.contentDescription?.toString() }.any { it.startsWith("Codex") && it.contains("当前") }
            }
            pickHomeTab("协作")
            val reopened = loadIndex()
            waitFor("a different destination does not inherit workbench search") {
                evaluateWeb(reopened, "document.querySelector('#wb-search').value === '' && !document.body.classList.contains('list-search-open')") == "true"
            }
        } finally {
            inst.runOnMainSync { KhThemeState.select(app, originalSkin) }
        }
    }

    @Test fun sameTextReceiptsAndPendingUploadRespectOwner() = exercise { activity ->
        val originalSkin = KhThemeState.current
        try {
            val web = openWorkbenchIndex(activity, "minimal")
            fun js(script: String) = evaluateWeb(web, script)
            fun verify(label: String, expression: String) = waitFor(label) { js(expression) == "true" }
            js("""(() => {
              const original = request, history = [];
              window.trial = {owner:'A', calls:[], history};
              KhMobileWorkbench.historyScope = () => trial.owner;
              request = async (method, route, body) => {
                if (route.endsWith('/bootstrap')) {
                  const data = await original(method, route, body);
                  data.threads.find(t => t.id === 'review').status='idle';
                  return data;
                }
                if (route.includes('/items?')) return {items:history.slice()};
                if (route === '/workbench/attachments') return new Promise(resolve => {
                  trial.release = () => resolve({path:'test.txt',name:'test.txt',kind:'file'});
                });
                if (route === '/workbench/command') {
                  trial.calls.push(body.args.requestId);
                  return {result:{accepted:true}};
                }
                return original(method,route,body);
              };
              trial.echo = requestId => {
                history.push({id:requestId, requestId, type:'userMessage', text:'重复文本',createdAt:Date.now()});
                KhWorkbench.refreshCurrent();
              };
              trial.input = () => {
                const input = document.querySelector('#wb-composer-input');
                input.value='重复文本';
                input.dispatchEvent(new Event('input',{bubbles:true}));
                return input;
              };
              KhWorkbench.reloadIndex().then(() => KhWorkbench.selectThread('review'));
            })()""")
            verify("open idle conversation", "!!document.querySelector('[data-action=send-message]')")
            js("trial.input() && true")
            verify("ready", "!!document.querySelector('[data-action=send-message]:enabled')")
            tapWeb(web, "[data-action=send-message]")
            verify("submitted", "trial.calls.length===1 && document.querySelector('.wb-outgoing-status')?.textContent==='已提交'")
            js("trial.echo('other')")
            verify("other receipt rendered", "document.querySelectorAll('#wb-stream .is-user').length===2")
            assertTrue("pending message still present", js("!!document.querySelector('.wb-outgoing')") == "true")
            js("trial.echo(trial.calls[0])")
            verify("correct receipt", "!document.querySelector('.wb-outgoing') && document.querySelectorAll('#wb-stream .is-user').length===2")
            js("""(() => {
              const data = new DataTransfer();
              data.items.add(new File(['abc'],'test.txt',{type:'text/plain'}));
              trial.input().dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));
            })()""")
            verify("upload started", "!!trial.release && !!document.querySelector('[data-action=send-message]:enabled')")
            tapWeb(web, "[data-action=send-message]")
            verify("waiting for attachment", "document.querySelector('.wb-outgoing-status')?.textContent==='正在发送'")
            js("""trial.owner='B'; KhWorkbench.reloadIndex().then(() => {
                trial.owner='A'; return KhWorkbench.reloadIndex();
              }).then(() => { trial.release(); setTimeout(() => trial.finished=true,200); })""")
            verify("old upload completed", "trial.finished===true")
            assertTrue("old upload cannot send on new visit", js("trial.calls.length===1 && !document.body.classList.contains('detail')") == "true")
        } finally {
            inst.runOnMainSync { KhThemeState.select(app, originalSkin) }
        }
    }

    @Test fun claudeDesktopQueueReplacesOnlyMatchingMessage() = exercise { activity ->
        val originalSkin = KhThemeState.current
        try {
            val expected = InstrumentationRegistry.getArguments().getString("releaseJsSha256")
            expected?.let {
                val digest = app.assets.open("workbench/workbench.js").use { asset ->
                    java.security.MessageDigest.getInstance("SHA-256").digest(asset.readBytes())
                }.joinToString("") { byte -> "%02x".format(byte) }
                assertTrue("workbench.js matches the trial APK", digest.equals(it, ignoreCase = true))
            }
            val web = openWorkbenchIndex(activity, "codex")
            fun js(script: String) = evaluateWeb(web, script)
            fun verify(label: String, expression: String) = waitFor(label) { js(expression) == "true" }
            val fixture = inst.context.assets.open("workbench-claude-duplicate-fixture.js").bufferedReader().use { it.readText() }
            js(fixture)
            verify("running Claude conversation", "!!document.querySelector('[data-action=send-queue]')")
            js("""(() => { const input = document.querySelector('#wb-composer-input');
                input.value='进展怎么样了'; input.dispatchEvent(new Event('input',{bubbles:true})); })()""".trimIndent())
            verify("send mode toggle ready", "!!document.querySelector('[data-action=set-send-mode][data-steer=\"1\"]')")
            tapWeb(web, "[data-action=set-send-mode][data-steer='1']")
            verify("immediate submission ready", "!!document.querySelector('[data-action=send-steer]:enabled')")
            tapWeb(web, "[data-action=send-steer]")
            verify("desktop submission requested", "duplicateQueuePhoneTest.submitted")
            js("duplicateQueuePhoneTest.acknowledge()")
            verify("submitted message is visible while awaiting the queue", "document.querySelector('#wb-stream .wb-outgoing')?.innerText.includes('已提交') === true")
            js("duplicateQueuePhoneTest.receiveQueue()")
            verify("only the matching submitted bubble moved to the queue", """(() => {
                const p = document.querySelector('.wb-queue-panel');
                if (p && !p.open) p.open = true;
                return !!p && p.querySelectorAll('.wb-queue-row').length === 2 &&
                    !document.querySelector('#wb-stream .wb-outgoing');
            })()""".trimIndent())
            screenshot(web, "claude-desktop-queue-deduplicated.png")
            js("duplicateQueuePhoneTest.deliver()")
            verify("history wins over a stale queue snapshot", """(() => {
                const p = document.querySelector('.wb-queue-panel');
                return document.querySelectorAll('#wb-stream .is-user').length === 1 &&
                    p?.querySelectorAll('.wb-queue-row').length === 1 &&
                    !document.querySelector('#wb-stream .wb-outgoing');
            })()""".trimIndent())
        } finally {
            inst.runOnMainSync { KhThemeState.select(app, originalSkin) }
        }
    }

    @Test fun queuedPhotosStayInExpandableWorkbenchTray() = exercise { activity ->
        val originalSkin = KhThemeState.current
        try {
            val args = InstrumentationRegistry.getArguments()
            for ((asset, argument) in listOf("workbench.js" to "releaseJsSha256", "workbench.css" to "releaseCssSha256", "mobile.css" to "releaseMobileCssSha256")) {
                args.getString(argument)?.let { expected ->
                    val digest = app.assets.open("workbench/$asset").use {
                        java.security.MessageDigest.getInstance("SHA-256").digest(it.readBytes())
                    }.joinToString("") { "%02x".format(it) }
                    assertTrue("$asset matches the release APK", digest.equals(expected, ignoreCase = true))
                }
            }
            val web = openWorkbenchIndex(activity, "codex")
            fun js(script: String) = evaluateWeb(web, script)
            fun verify(label: String, expression: String) = waitFor(label) { js(expression) == "true" }
            val fixture = inst.context.assets.open("workbench-queue-fixture.js").bufferedReader().use { it.readText() }
            js(fixture)
            verify("queue-enabled conversation", "!!document.querySelector('[data-action=send-queue]')")
            js("queuePhoneTest.attach()")
            verify("both selected images ready", "queuePhoneTest.files.size === 2 && document.querySelectorAll('#wb-attach-chips img').length === 2")
            tapWeb(web, "[data-action=send-queue]")
            val noBubble = "!document.querySelector('#wb-stream').innerText.includes('请核对这两张图片') && !document.querySelector('#wb-stream .wb-outgoing')"
            verify("queue visible while waiting for the computer", "queuePhoneTest.canAcknowledge && !!document.querySelector('.wb-queue-panel > summary img') && $noBubble")
            tapWeb(web, ".wb-queue-panel > summary")
            verify("expanded before acknowledgement", "document.querySelector('.wb-queue-panel').open")
            js("queuePhoneTest.acknowledge()")
            verify("entire message and both images remain in expanded tray", """
                (() => {
                    const p = document.querySelector('.wb-queue-panel[open]');
                    const text = p?.querySelector('.wb-queue-text');
                    const pictures = Array.from(p?.querySelectorAll('.wb-queue-images img') || []);
                    return !!text && text.textContent === queuePhoneTest.text &&
                        p.querySelector('.wb-queue-state')?.textContent === '已排队' &&
                        text.clientWidth >= p.querySelector('.wb-queue-row').clientWidth * .92 &&
                        pictures.length === 2 && pictures.every(i => i.complete && i.naturalWidth > 0) && $noBubble;
                })()
            """.trimIndent())
            js("document.querySelector('.wb-queue-images button').scrollIntoView({block:'nearest'})")
            screenshot(web, "workbench-queue-expanded.png")
            tapWeb(web, ".wb-queue-images button")
            verify("landscape original image", "document.querySelector('.wb-lb-img')?.naturalWidth === 1600")
            assertEquals("landscape photo fits and controls stay on one line", "[]", js("queuePhoneTest.lightboxProblems()"))
            tapWeb(web, ".wb-lb-next")
            verify("portrait original image", "document.querySelector('.wb-lb-img')?.naturalWidth === 900")
            assertEquals("portrait photo fits and controls stay on one line", "[]", js("queuePhoneTest.lightboxProblems()"))
            screenshot(web, "workbench-queue-second-image.png")
            tapWeb(web, ".wb-lightbox-backdrop [data-action=close-modal]")
            verify("gallery closed before tapping the tray", "!document.querySelector('.wb-lightbox-backdrop')")
            js("document.querySelector('.wb-queue-panel > summary').scrollIntoView({block:'nearest', behavior:'instant'})")
            verify("tray title can receive the tap", """
                (() => {
                    const title = document.querySelector('.wb-queue-panel[open] > summary');
                    if (!title) return false;
                    const r = title.getBoundingClientRect();
                    return title.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
                })()
            """.trimIndent())
            tapWeb(web, ".wb-queue-panel > summary")
            verify("collapsed tray displays the first landscape photo", """
                (() => {
                    const gallery = document.querySelector('.wb-queue-panel:not([open]) > summary .wb-queue-collapsed-gallery');
                    const thumbs = Array.from(gallery?.querySelectorAll('.wb-img-thumb') || []);
                    const cover = thumbs[0]?.querySelector('img');
                    return thumbs.length === 2 && !thumbs[1].getClientRects().length &&
                        !!cover && cover.complete && cover.clientWidth > 0 && cover.clientHeight > 0 &&
                        cover.naturalWidth > 0 && cover.naturalHeight > 0 &&
                        Math.abs(cover.naturalWidth / cover.naturalHeight - 16/9) < 0.04;
                })()
            """.trimIndent())
            tapWeb(web, ".wb-queue-collapsed-gallery [data-action=open-lightbox]")
            verify("collapsed preview opens the first original without expanding the tray",
                "document.querySelector('.wb-lb-img')?.naturalWidth === 1600 && !!document.querySelector('.wb-queue-panel:not([open])')")
            tapWeb(web, ".wb-lb-next")
            verify("second original available from collapsed preview", "document.querySelector('.wb-lb-img')?.naturalWidth === 900")
            tapWeb(web, ".wb-lightbox-backdrop [data-action=close-modal]")
            verify("queue remains collapsed after closing preview",
                "!document.querySelector('.wb-lightbox-backdrop') && !!document.querySelector('.wb-queue-panel:not([open])')")
            js("queuePhoneTest.deliver()")
            verify("receipt replaced by one real message with both images", """
                (() => {
                    const history = document.querySelector('#wb-stream');
                    const messages = history.querySelectorAll('.is-user');
                    return !document.querySelector('.wb-queue-panel') && messages.length === 1 &&
                        messages[0].innerText.includes('检查右下角日期') && messages[0].querySelectorAll('img').length === 2 &&
                        !history.querySelector('.wb-outgoing');
                })()
            """.trimIndent())
            js("queuePhoneTest.receiveRemoteQueue()")
            verify("queue restored from computer", "!!document.querySelector('.wb-queue-panel > summary img')")
            if (js("document.querySelector('.wb-queue-panel').open") == "false") tapWeb(web, ".wb-queue-panel > summary")
            verify("both remote pictures ready", "Array.from(document.querySelectorAll('.wb-queue-images img')).filter(i => i.naturalWidth > 0).length === 2")
            tapWeb(web, ".wb-queue-images button")
            verify("remote gallery includes file size", "document.querySelector('.wb-lb-img')?.naturalWidth === 1600 && document.querySelectorAll('.wb-lb-meta span').length === 3")
            assertEquals("remote metadata leaves room for every action", "[]", js("queuePhoneTest.lightboxProblems()"))
            tapWeb(web, ".wb-lightbox-backdrop [data-action=close-modal]")
        } finally {
            inst.runOnMainSync { KhThemeState.select(app, originalSkin) }
        }
    }

    @Test fun workbenchConversationUsesNativeQuotaAndUsage() = exercise { activity ->
        val originalSkin = KhThemeState.current
        try {
            inst.runOnMainSync { KhThemeState.select(app, KhLinkSkinCatalog.codex) }
            shell("input -d $display keyevent 4")
            pickHomeTab("协作")
            val web = workbenchWebView(activity)
            fun js(script: String) = evaluateWeb(web, script)
            waitFor("bundled workbench") { js("typeof mobileBack === 'function' && !!document.querySelector('#mobile-status')") == "true" }
            // Only emulate the selected computer's read responses. The real Android
            // JavaScript bridge continues to measure usage and draw the native rail.
            val fixture = inst.context.assets.open("workbench-thread-fixture.js").bufferedReader().use { it.readText() }
            val source = JSONArray(js("""(() => {
                const window = {};
                $fixture
                request = (method, route, body) => new Promise((resolve,reject) => {
                    const id = ++nextId;
                    requests.set(id,{resolve,reject});
                    window.KhAndroid.send(id,method,route,JSON.stringify(body || {}));
                });
                for (const id of requests.keys()) window.KhAndroid.send(id,'GET','/workbench/bootstrap','{}');
                KhWorkbench.reload().then(() => KhWorkbench.selectThread(thread.id));
                return items;
            })()"""))
            try {
                waitFor("activity rows from the shared fixture") { js("document.querySelectorAll('#wb-stream .m-process').length === 2") == "true" }
            } catch (e: AssertionError) {
                throw AssertionError("Workbench DOM: " + js("({ url: location.href, detail: document.body.className, text: document.body.innerText.slice(0,500), rows: document.querySelectorAll('#wb-stream > *').length })"), e)
            }
            val end = js("String(new Date(2026,10,30,23,34).getTime())").trim('"').toLong()
            val output = 8064L
            val duration = 360000L
            val total = 5715700L
            val turn = CompletedTurnTokenUsage("fixture-turn", end - duration, end, end, "final",
                ConversationTokenCounts(total - output, output, total))
            val cumulative = 1170889900L
            val stats = JSONObject().put("schemaVersion", 1).put("backend", "codex").put("status", "ready")
                .put("totals", JSONObject().put("input", cumulative - output).put("output", output).put("total", cumulative))
                .put("updatedAt", end).put("usageUpdatedAt", end).put("turnActive", false)
                .put("completedTurns", JSONArray().put(JSONObject(turn.toFields())))
            val apply = BridgeRepository::class.java.getDeclaredMethod("applyConversationUsage", String::class.java, JSONObject::class.java)
            apply.isAccessible = true
            apply.invoke(app.repository, "sample", stats)
            waitFor("native usage footer") {
                js("document.querySelector('.m-foot.has-usage .m-usage')?.textContent?.includes('22.4 Token/秒') === true") == "true"
            }
            val rail = "本周额度 剩余 68%"
            waitFor("native weekly quota rail") { find(rail) != null }
            js("document.querySelector('#wb-stream').scrollTop = document.querySelector('#wb-stream').scrollHeight")
            inst.waitForIdleSync()
            screenshot("wb-conversation.png")
            tap(rail)
            waitFor("native quota detail popup") { nodes().any { it.text?.toString()?.contains("剩余 68%") == true } }
            screenshot("wb-quota-popup.png")
            shell("input -d $display keyevent 4")
            app.repository.clearDraft("demo-1")
            shell("am start --display $display -n ${app.packageName}/vip.fengzhu.bridge.MainActivity --es openThreadId demo-1")
            waitFor("native single-agent chat") { find("给订单接口加一层缓存") != null }
            @Suppress("UNCHECKED_CAST")
            val threads = BridgeRepository::class.java.getDeclaredField("_threads").apply { isAccessible = true }
                .get(app.repository) as kotlinx.coroutines.flow.MutableStateFlow<List<ThreadSummary>>
            threads.value = threads.value.map { if (it.id == "demo-1") it.copy(title = "12 KH Link（续）", model = "gpt-6.2-astra", status = "idle") else it }
            @Suppress("UNCHECKED_CAST")
            val settings = BridgeRepository::class.java.getDeclaredField("_threadSettings").apply { isAccessible = true }
                .get(app.repository) as kotlinx.coroutines.flow.MutableStateFlow<Map<String, ThreadSettings>>
            settings.value += "demo-1" to ThreadSettings(model = "gpt-6.2-astra", effort = "ultra")
            @Suppress("UNCHECKED_CAST")
            val rows = BridgeRepository::class.java.getDeclaredField("_items").apply { isAccessible = true }
                .get(app.repository) as kotlinx.coroutines.flow.MutableStateFlow<List<HistoryItem>>
            // The normal encrypted phone history decoder discards hidden markers.
            rows.value = (0 until source.length()).mapNotNull { index ->
                val item = source.getJSONObject(index)
                if (item.getString("type") == "hidden") null else
                    HistoryItem(item.getString("id"), item.getLong("order"), item.getString("type"),
                        item.getString("text"), item.optString("status").ifEmpty { null }, false, createdAt = item.getLong("createdAt"))
            }
            apply.invoke(app.repository, "demo-1", stats)
            waitFor("single-agent folded commands") { find("执行过程 · 8 条命令") != null }
            // Existing demo installations can restore a saved composer draft on open.
            nodes().firstOrNull { it.isEditable }?.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, "")
            })
            waitFor("empty single-agent composer") { find("和 Codex 一起工作") != null }
            inst.waitForIdleSync()
            screenshot("wb-native-reference.png")
        } finally {
            inst.runOnMainSync { KhThemeState.select(app, originalSkin) }
        }
    }

    @Test fun claudePresetSendsOnTapWhileCustomAnswerWaits() = exercise {
        shell("am start --display $display -n ${app.packageName}/vip.fengzhu.bridge.MainActivity --es openThreadId demo-c1")
        waitFor("Claude question is ready") { find("回调处理") != null }
        assertNull(find("提交回答"))
        tap("其他")
        waitFor("custom answer can be edited before sending") { find("写下你的回答") != null }
        assertNotNull(app.repository.threads.value.single { it.id == "demo-c1" }.waiting)
        tap("对账脚本")
        waitFor("one tap delivered the selection to the demo connector") {
            app.repository.threads.value.single { it.id == "demo-c1" }.waiting == null
        }
        waitFor("connector responded to the selected option") {
            nodes().any { it.text?.toString()?.contains("先重写对账脚本") == true }
        }
    }

    @Test fun connectorUpgradeNoticeFollowsTheSelectedComputer() = exercise {
        val repo = app.repository
        fun presence(id: String, version: String) {
            val meta = JSONObject().put("connectorId", id).put("agents", JSONObject()).put("sentAt", System.currentTimeMillis())
                .put("system", JSONObject().put("platform", "win32")).put("connectorVersion", version)
            repo.applyDemoFrame(JSONObject().put("sourceDeviceId", id), "connector.presence", null, meta)
        }
        tap("返回")
        presence(DemoData.PC, "0.2.187")
        presence(DemoData.PC2, "0.2.189")
        tap("请更新电脑连接器")
        waitFor("correct PC and versions") {
            find("家里的电脑") != null && nodes().any { it.text?.contains("0.2.187") == true && it.text?.contains("0.2.188") == true }
        }
        tap("知道了")
        inst.runOnMainSync { repo.selectConnector(DemoData.PC2) }
        waitFor("no warning on compatible PC") { find("请更新电脑连接器") == null }
        inst.runOnMainSync { repo.selectConnector(DemoData.PC) }
        waitFor("warning returns on original PC") { find("请更新电脑连接器") != null }
        presence(DemoData.PC, "0.2.189")
        waitFor("upgrade clears warning") { find("请更新电脑连接器") == null }
    }

    @Test fun userPicturesStayWithTheirCaptionAcrossThemesAndHistoryFormats() = exercise {
        // A picked picture while the message is pending, and the same picture
        // as a cached history reference after the computer acknowledges it.
        val bytes = android.util.Base64.decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAYAAAAECAIAAAAiZtkUAAAAFElEQVR4nGN83avBgAqY0PhECwEAen8BqBvF+zQAAAAASUVORK5CYII=",
            android.util.Base64.DEFAULT)
        val ref = HistoryImageRef(sha256Hex(bytes), "image/png", bytes.size.toLong())
        val cached = File(File(app.cacheDir, "history-images").apply { mkdirs() }, ref.ref).apply { writeBytes(bytes) }
        val uri = android.net.Uri.fromFile(cached).toString()
        @Suppress("UNCHECKED_CAST")
        val rows = BridgeRepository::class.java.getDeclaredField("_items").apply { isAccessible = true }
            .get(app.repository) as kotlinx.coroutines.flow.MutableStateFlow<List<HistoryItem>>
        val caption = "看一下这张图的颜色"
        val message = HistoryItem("qa-image", System.currentTimeMillis() * 1000, "userMessage", caption, null, false)
        val priorSkin = KhThemeState.current
        try {
            for (theme in listOf("wechat", "warm_code", "sand")) {
                inst.runOnMainSync { KhThemeState.select(app, KhLinkSkinCatalog.byId(theme)) }
                rows.value = listOf(message.copy(localImages = listOf(uri), status = "sending"))
                waitFor("local picture with caption in $theme") { find(caption) != null && find("你发的图片 1") != null }
                rows.value = listOf(message.copy(imageRefs = listOf(ref)))
                waitFor("history reference with caption in $theme") { find(caption) != null && find("电脑端图像 1，点击查看") != null }
                tap("电脑端图像 1，点击查看")
                waitFor("full-screen picture") { find("关闭图像") != null }
                tap("关闭图像")
            }
        } finally {
            inst.runOnMainSync { KhThemeState.select(app, priorSkin) }
        }
    }

    @Test fun skippedQuestionIsAcknowledgedAndRemovedFromPending() = exercise {
        val id = liveQuestion()
        waitFor("skip or jump to card") { find("跳过") != null || find("回答") != null }
        if (find("跳过") == null) tap("回答")
        tap("跳过")
        waitFor("skip receipt saved") { id in app.repository.skippedQuestionIds("demo-1") }
        waitFor("no outstanding question banner") { find("等待你回答") == null }
        assertNull(find("已回答：跳过"))
    }

    @Test fun liveQuestionStaysInlineAndCustomReplyRemainsAboveIme() = exercise {
        liveQuestion()
        waitFor("question received") { find("其他回答…") != null || find("回答") != null }
        if (find("其他回答…") == null) tap("回答")
        waitFor("inline question card") { find("其他回答…") != null }
        assertNull(find("稍后"))
        assertNotNull(find("跳过"))
        assertEquals(1, nodes().count { it.text?.toString() == "先看列表" })
        tap("其他回答…")
        val field = { nodes().firstOrNull { it.className == "android.widget.EditText" && it.isEditable && it.isVisibleToUser } }
        waitFor("custom field") { find("回答 Codex") != null && field() != null }
        val box = bounds(field()!!)
        shell("input -d $display tap ${box.centerX()} ${box.centerY()}")
        val ime = { ui.windowsOnAllDisplays[display].orEmpty().firstOrNull { it.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD } }
        waitFor("IME visible on the test display") { ime() != null }
        val input = field()!!
        assertTrue(input.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, "先听说明") }))
        val keyboard = Rect().also { ime()!!.getBoundsInScreen(it) }
        waitFor("input and send above keyboard") { val b = bounds(find("发送")!!); b.bottom <= keyboard.top && b.height() > 0 && bounds(field()!!).bottom <= keyboard.top }
        val before = bounds(find("发送")!!).bottom
        val handle = bounds(find("上下拖动回复框")!!)
        shell("input -d $display swipe ${handle.centerX()} ${handle.centerY()} ${handle.centerX()} ${maxOf(1, handle.top - 160)} 350")
        waitFor("drag lifts the send button") { bounds(find("发送")!!).bottom < before - 20 }
        tap("发送")
        waitFor("custom editor dismissed by send") { find("回答 Codex") == null }
        assertNull(find("稍后"))
    }

    @Test fun completeHtmlIsDecodedByWebViewAndLoadsAnApprovedRelativeScript() = exercise { activity ->
        val repo = app.repository
        val scope = repo.javaClass.getDeclaredMethod("fetchedScope", String::class.java).apply { isAccessible = true }.invoke(repo, "demo-1") as String
        val account = repo.javaClass.getDeclaredMethod("fetchedAccountScope").apply { isAccessible = true }.invoke(repo) as String
        fun file(path: String, bytes: ByteArray): File {
            val dir = File(File(app.filesDir, "fetched"), fetchedFileKey(scope, path)).apply { mkdirs() }
            val target = File(dir, path.substringAfterLast('/')).apply { writeBytes(bytes) }
            File(dir, ".khlink-fetched.json").writeText(JSONObject().put("scope", scope).put("accountScope", account).put("path", path).put("name", target.name).toString())
            return target
        }
        val html = """<!doctype html><meta charset=gbk><meta name=viewport content="width=device-width"><!--""" + " ".repeat(2*1024*1024) +
            """--><p>完整中文页面</p><p id="out">等待脚本</p><script src="./assets/app.js"></script>"""
        val path = "/qa/index.html"
        val doc = file(path, html.toByteArray(Charset.forName("GBK")))
        file("/qa/assets/app.js", "document.getElementById('out').textContent='Relative script loaded'".toByteArray())
        inst.runOnMainSync { ViewModelProvider(activity)[BridgeViewModel::class.java].showFetchedFile(FetchedFile(doc, path, 1, "demo-1")) }
        waitFor("GBK text beyond 2 MiB") { find("完整中文页面") != null }
        waitFor("local reference offered") { nodes().any { it.text?.startsWith("加载页面引用") == true } }
        tap(nodes().first { it.text?.startsWith("加载页面引用") == true }.text.toString())
        waitFor("named resource") { find("assets/app.js") != null }
        tap("加载")
        waitFor("JS executed") { find("Relative script loaded") != null }
    }

    @Test fun mobileGroupOpensHomeFileInTheMembersConversation() = exercise { activity ->
        val original = KhThemeState.current
        try {
            val group = "paths-" + java.util.UUID.randomUUID()
            val web = openWorkbenchIndex(activity, "wechat", group)
            tapWeb(web, ".wb-group-card[data-id=$group]")
            waitFor("group timeline") {
                evaluateWeb(web, "document.querySelector('#wb-stream')?.textContent.includes('三个检查项')") == "true"
            }
            val tapped = evaluateWeb(web, """(() => {
                const row = document.createElement('div');
                row.dataset.sourceCwd = '/Users/demo/docs';
                row.dataset.sourceThread = 'demo-1';
                row.innerHTML = KhWorkbenchMd.renderMarkdown('`~/Documents/图表 1.png` 和 `~/Documents`');
                document.querySelector('#wb-stream').append(row);
                const files = row.querySelectorAll('[data-open-path]');
                if (files.length !== 1 || files[0].dataset.openPath !== '~/Documents/图表 1.png') return false;
                files[0].click();
                return true;
            })()""")
            assertEquals("true", tapped)
            lateinit var vm: BridgeViewModel
            inst.runOnMainSync { vm = ViewModelProvider(activity)[BridgeViewModel::class.java] }
            waitFor("member file and original thread") {
                vm.computerFile.value?.let {
                    !it.confirmed && it.path == "~/Documents/图表 1.png" && it.threadId == "demo-1"
                } == true
            }
        } finally {
            inst.runOnMainSync { KhThemeState.select(app, original) }
        }
    }

    @Test fun editSaveReopenConfirmCancelAndDiscard() = exercise { activity ->
        val repo = app.repository
        @Suppress("UNCHECKED_CAST")
        val selected = repo.javaClass.getDeclaredField("_selectedConnectorId").apply { isAccessible = true }
            .get(repo) as kotlinx.coroutines.flow.MutableStateFlow<String?>
        val was = selected.value
        val id = was?.takeIf { it.isNotBlank() } ?: "document-test"
        val account = repo.javaClass.getDeclaredMethod("fetchedAccountScope").apply { isAccessible = true }.invoke(repo) as String
        val scope = checkNotNull(fetchedFileScope(account, id))
        val path = "/Users/demo/notes-${java.util.UUID.randomUUID()}.md"
        val folder = File(File(app.filesDir, "fetched"), fetchedFileKey(scope, path))
        check(folder.mkdirs())
        try {
            selected.value = id
            val doc = File(folder, "notes.md").apply { writeText("# original") }
            File(folder, ".khlink-fetched.json").writeText(JSONObject().put("path", path).put("name", doc.name)
                .put("scope", scope).put("accountScope", account).put("fetchedAt", 1).toString())
            inst.runOnMainSync {
                ViewModelProvider(activity)[BridgeViewModel::class.java].showFetchedFile(FetchedFile(doc, path, 1))
            }
            tap("编辑")
            waitFor("editable text") { nodes().any { it.isEditable && it.text?.contains("original") == true } }
            val input = nodes().first { it.isEditable && it.text?.contains("original") == true }
            assertTrue(input.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, "# 新标题\n手机编辑")
            }))
            waitFor("dirty") { find("有未保存的修改") != null }
            tap("返回阅读")
            tap("取消")
            tap("保存")
            waitFor("saved") { find("已存手机 · 待回传") != null }
            assertEquals("# 新标题\n手机编辑", doc.readText())
            assertEquals("# original", documentOriginal(doc).readText())
            assertTrue(repo.fetchedFiles().any { it.file == doc && it.pendingEdit })
            assertEquals(doc, runBlocking { repo.currentCachedComputerFile(path) })
            assertTrue(runCatching { runBlocking { repo.fetchComputerFile(path, force = true) } }.isFailure)
            tap("返回阅读")
            tap("待回传")
            waitFor("reopened") { find("已存手机 · 待回传") != null }
            if (InstrumentationRegistry.getArguments().getString("documentShot") == "1") screenshot("document-edit.png")
            tap("回传电脑")
            waitFor("correct path") { nodes().any { it.text?.contains(path) == true } }
            tap("取消")
            assertTrue(documentOriginal(doc).isFile)
            tap("放弃手机修改")
            tap("放弃修改")
            waitFor("restored") { find("编辑") != null && !documentOriginal(doc).isFile }
            assertEquals("# original", doc.readText())
        } finally {
            selected.value = was
            folder.deleteRecursively()
        }
    }

    @Test fun markdownPreviewKeepsHomePathsAndRequestsTheRightFile() = exercise { activity ->
        val doc = File(app.cacheDir, "home-path-check.md")
        doc.writeText("""
            行内 `~/Documents/说明.md`

            `C:\PROGRA~1\TOOLS~2`

            ~~旧名~~ 和 新名

            | 位置 |
            | --- |
            | `~/Pictures/demo.png` |

            [打开样例](~/Documents/test%20case.md)
        """.trimIndent())
        app.getSharedPreferences("markdown-reader", android.content.Context.MODE_PRIVATE)
            .edit().putString("theme", MarkdownReaderTheme.PAPER.name).commit()
        lateinit var vm: BridgeViewModel
        inst.runOnMainSync {
            vm = ViewModelProvider(activity)[BridgeViewModel::class.java]
            vm.showFetchedFile(FetchedFile(doc, "/Users/demo/docs/example.md", 1, "demo-1"))
        }
        waitFor("visible home path, short filename, strike and table") {
            val text = nodes().mapNotNull { it.text?.toString() }.joinToString("\n")
            text.contains("~/Documents/说明.md") && text.contains("PROGRA~1") &&
                text.contains("旧名") && !text.contains("~~旧名~~") && text.contains("~/Pictures/demo.png")
        }
        tap("打开样例")
        waitFor("file request without a download") {
            vm.computerFile.value?.let { !it.confirmed && it.path == "~/Documents/test case.md" } == true
        }
    }

    @Test fun markdownSelectionCanBeDraggedAcrossParagraphs() = exercise { activity ->
        val doc = File(app.cacheDir, "selection-check.md")
        doc.writeText((1..90).joinToString("\n\n") { "Paragraph $it contains several words for selecting text." })
        inst.runOnMainSync { ViewModelProvider(activity)[BridgeViewModel::class.java].showFetchedFile(FetchedFile(doc, "/qa/selection.md", 1, "demo-1")) }
        val paragraph = { i: Int -> nodes().firstOrNull { it.text?.startsWith("Paragraph $i contains") == true } }
        waitFor("rendered paragraphs") { paragraph(1) != null && paragraph(4) != null }
        val top = bounds(paragraph(1)!!); val bottom = bounds(paragraph(4)!!)
        val x = top.left + top.width() / 4
        shell("input -d $display motionevent DOWN $x ${top.centerY()}")
        SystemClock.sleep(750)
        for (step in 1..10) {
            val y = top.centerY() + (bottom.centerY()-top.centerY())*step/10
            shell("input -d $display motionevent MOVE $x $y")
        }
        shell("input -d $display motionevent UP $x ${bottom.centerY()}")
        waitFor("selection remains active") { nodes().any { it.textSelectionEnd > it.textSelectionStart && it.textSelectionStart >= 0 } ||
            ui.windowsOnAllDisplays[display].orEmpty().any { w -> w.root?.let { all(it).any { n -> n.text?.toString() in setOf("复制","Copy","COPY") } } == true } }
        tap("源码")
        waitFor("source view") { nodes().any { it.text?.toString() == "1" } }
        tap("预览")
        waitFor("viewer stays open") { paragraph(1) != null }
    }

    @Test fun wechatMarkdownThemeRendersArticleAndSwitchesThemes() = exercise { activity ->
        val repo = app.repository
        val scope = repo.javaClass.getDeclaredMethod("fetchedScope", String::class.java).apply { isAccessible = true }.invoke(repo, "demo-1") as String
        val account = repo.javaClass.getDeclaredMethod("fetchedAccountScope").apply { isAccessible = true }.invoke(repo) as String
        fun putFetched(path: String, bytes: ByteArray): File {
            val dir = File(File(app.filesDir, "fetched"), fetchedFileKey(scope, path)).apply { mkdirs() }
            val name = path.substringAfterLast('\\').substringAfterLast('/')
            val target = File(dir, name).apply { writeBytes(bytes) }
            File(dir, ".khlink-fetched.json").writeText(
                JSONObject().put("scope", scope).put("accountScope", account).put("path", path).put("name", name).toString(),
            )
            return target
        }

        val realArticle = File("/data/local/tmp/wechat-article/article.md")
        val realImg1 = File("/data/local/tmp/wechat-article/img1.png")
        val realImg2 = File("/data/local/tmp/wechat-article/img2.png")
        val docPath = """I:\qmt5\code\article\公众号文章_v3.4.1.16更新_策略里直接调用通达信公式.md"""
        val tinyPng = android.util.Base64.decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAYAAAAECAIAAAAiZtkUAAAAFElEQVR4nGN83avBgAqY0PhECwEAen8BqBvF+zQAAAAASUVORK5CYII=",
            android.util.Base64.DEFAULT,
        )
        val mdBytes = if (realArticle.isFile) realArticle.readBytes() else """
            # 测试公众号文章
            
            正文含 **蓝色加粗** 和 `khTdxFormula`。
            
            > 引用块示例
            
            ---
            
            ```python
            from khQuantImport import *
            def khHandlebar(data):
                return []
            ```
            
            | 场景 | 1 个进程 | 4 个进程 |
            | --- | --- | --- |
            | 补日线 | 41 秒 | 27 秒 |
            
            ![](images/v34116/example-backtest-result-top.png)
            
            <div align="center">图 1 · 示例策略 2025 年回测结果</div>
        """.trimIndent().toByteArray(Charsets.UTF_8)

        val docFile = putFetched(docPath, mdBytes)
        putFetched("""I:\qmt5\code\article\images\v34116\example-backtest-result-top.png""", if (realImg1.isFile) realImg1.readBytes() else tinyPng)
        putFetched("""I:\qmt5\code\article\images\v34116\tdx-dialog-workers.png""", if (realImg2.isFile) realImg2.readBytes() else tinyPng)

        val shotsDir = "/data/local/tmp/wechat-shots"
        shell("mkdir -p $shotsDir")
        fun shot(name: String) {
            SystemClock.sleep(500)
            shell("screencap -p $shotsDir/$name.png")
        }

        // Start from PAPER so we explicitly verify switching via the Theme picker dialog.
        app.getSharedPreferences("markdown-reader", android.content.Context.MODE_PRIVATE)
            .edit().putString("theme", MarkdownReaderTheme.PAPER.name).commit()

        inst.runOnMainSync {
            ViewModelProvider(activity)[BridgeViewModel::class.java].showFetchedFile(FetchedFile(docFile, docPath, 1, "demo-1"))
        }
        waitFor("markdown viewer opened") { find("主题") != null && find("源码") != null }

        // 1. Open theme picker & verify all 5 themes, then select 科技蓝.
        tap("主题")
        waitFor("all 5 reader themes listed") {
            find("跟随应用") != null && find("素白") != null && find("暖纸") != null && find("夜间") != null && find("科技蓝") != null
        }
        shot("01-theme-picker")
        tap("科技蓝")
        tap("完成")

        // 2. Verify WebView rendered top section (H1, blockquote, divider, H2).
        waitFor("tech blue webview rendered") {
            nodes().any { (it.text?.toString().orEmpty() + it.contentDescription?.toString().orEmpty()).contains("通达信") }
        }
        SystemClock.sleep(900)
        shot("02-techblue-top")

        fun findOnScreen(contains: String): AccessibilityNodeInfo? = nodes().firstOrNull {
            val txt = it.text?.toString().orEmpty()
            val desc = it.contentDescription?.toString().orEmpty()
            if (!txt.contains(contains) && !desc.contains(contains)) return@firstOrNull false
            val b = bounds(it)
            b.height() > 0 && b.top >= 120 && b.bottom <= 2360
        }
        fun scrollUntilVisible(contains: String, maxSwipes: Int = 18): AccessibilityNodeInfo? {
            for (step in 0..maxSwipes) {
                val hit = findOnScreen(contains)
                if (hit != null) return hit
                shell("input -d $display swipe 540 1850 540 950 320")
                SystemClock.sleep(450)
            }
            return findOnScreen(contains)
        }

        // 3. Push document up -> verify minimalist header & toolbar auto-collapse!
        val copyNode = scrollUntilVisible("复制", maxSwipes = 6)
        assertNotNull("copy button should scroll into view", copyNode)
        waitFor("markdown top chrome collapses while pushing document up") { find("源码") == null }
        shot("03-techblue-collapsed-code")

        // Light pull down (~68dp < 150dp) MUST keep header collapsed (not overly sensitive)!
        shell("input -d $display swipe 540 1000 540 1180 260")
        SystemClock.sleep(450)
        assertNull("light downward pull must not pop collapsed header open", find("源码"))

        // Deliberate pull down (~285dp > 150dp) -> verify overlay header smoothly reappears without jitter!
        shell("input -d $display swipe 540 900 540 1650 320")
        waitFor("markdown top chrome reappears on deliberate pull down") { find("源码") != null && find("主题") != null }
        shot("04-techblue-chrome-revealed")

        // Tap Copy button if still visible, else scroll back slightly to it.
        val copyVisible = findOnScreen("复制") ?: scrollUntilVisible("复制", maxSwipes = 3)
        assertNotNull("copy button visible", copyVisible)
        val copyRect = bounds(copyVisible!!)
        shell("input -d $display tap ${copyRect.centerX()} ${copyRect.centerY()}")
        SystemClock.sleep(500)
        val clipText = run {
            var value = ""
            inst.runOnMainSync {
                val cm = app.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
                value = cm.primaryClip?.getItemAt(0)?.text?.toString().orEmpty()
            }
            value
        }
        assertTrue("expected copied python code, got: $clipText", clipText.contains("khQuantImport") || clipText.contains("khHandlebar"))

        // 4. Scroll to Image 1 + centered caption ("图 1").
        val cap1 = scrollUntilVisible("图 1", maxSwipes = 14)
        assertNotNull("caption 1 should scroll into view", cap1)
        SystemClock.sleep(700)
        shot("05-techblue-image1-caption")

        // 5. Deliberate pull down to reveal toolbar, switch to 素白, then 源码, then back to 科技蓝.
        shell("input -d $display swipe 540 900 540 1650 320")
        waitFor("toolbar revealed before switching theme") { find("主题") != null }
        tap("主题")
        waitFor("theme picker reopened") { find("素白") != null }
        tap("素白")
        tap("完成")
        waitFor("paper compose theme active") {
            nodes().any { it.text?.toString()?.contains("通达信") == true }
        }
        shot("06-paper-modern-header")

        tap("源码")
        waitFor("source view active") { nodes().any { it.text?.toString() == "1" } }
        shot("07-source-view")
        tap("预览")
        tap("主题")
        waitFor("theme picker for restore") { find("科技蓝") != null }
        tap("科技蓝")
        tap("完成")
        waitFor("returned to tech blue theme") {
            nodes().any { (it.text?.toString().orEmpty() + it.contentDescription?.toString().orEmpty()).contains("通达信") }
        }
    }

    @Test fun homeListToolsStayHiddenUntilPulledAtTop() = exercise {
        val repo = app.repository
        val priorSkin = KhThemeState.current
        val priorLoad = repo.showPcLoad.value
        val shotsDir = "/data/local/tmp/wechat-shots"
        shell("mkdir -p $shotsDir")
        fun shot(name: String) {
            SystemClock.sleep(450)
            shell("screencap -p $shotsDir/$name.png")
        }
        try {
            // Switch to Claude Code style (non-WeChat theme) with PC load enabled & multi-PC present.
            inst.runOnMainSync {
                KhThemeState.select(app, KhLinkSkinCatalog.byId("warm_code"))
                repo.saveShowPcLoad(true)
            }
            val load = JSONObject().put("cpu", 35).put("gpu", 12).put("mem", 58).put("at", System.currentTimeMillis())
            val meta = JSONObject().put("connectorId", DemoData.PC).put("agents", JSONObject().put("codex", true)).put("sentAt", System.currentTimeMillis())
                .put("system", JSONObject().put("platform", "win32")).put("pcLoad", load)
            repo.applyDemoFrame(JSONObject().put("sourceDeviceId", DemoData.PC), "connector.presence", null, meta)

            tap("返回")
            waitFor("home list shown") { nodes().any { it.text?.toString()?.contains("清理旧的测试数据") == true } }
            SystemClock.sleep(500)

            // 1. At initial top of list, PC switcher, CPU load, and quota strip MUST be hidden!
            assertNull("computer switcher must be hidden initially at top", find("公司电脑"))
            assertFalse("CPU load must be hidden initially at top", nodes().any { it.text?.toString()?.contains("CPU") == true })
            assertFalse("quota strip must be hidden initially at top", nodes().any { it.text?.toString()?.contains("5 小时") == true || it.text?.toString()?.contains("本周剩余") == true || it.text?.toString()?.contains("剩余用量") == true })
            shot("08-list-top-tools-hidden")

            // 2. Scroll down the list, then pull all the way back to top in ONE swipe -> tools MUST stay hidden!
            shell("input -d $display swipe 540 1750 540 700 300")
            SystemClock.sleep(450)
            shell("input -d $display swipe 540 700 540 2050 380")
            SystemClock.sleep(600)
            assertNull("computer switcher stays hidden after scrolling back to top", find("公司电脑"))
            assertFalse("CPU load stays hidden after scrolling back to top", nodes().any { it.text?.toString()?.contains("CPU") == true })

            // 3. Pull down while ALREADY resting at top -> utility tools smoothly expand!
            shell("input -d $display swipe 540 700 540 1650 400")
            waitFor("utility tools revealed on pull at top") {
                find("公司电脑") != null || nodes().any { it.text?.toString()?.contains("CPU") == true || it.text?.toString()?.contains("5 小时") == true }
            }
            SystemClock.sleep(400)
            shot("09-list-tools-revealed")

            // 4. Push up -> utility tools collapse again!
            shell("input -d $display swipe 540 1650 540 800 350")
            waitFor("utility tools collapsed when pushing up") {
                find("公司电脑") == null && nodes().none { it.text?.toString()?.contains("CPU") == true }
            }
            shot("10-list-tools-collapsed")
        } finally {
            inst.runOnMainSync {
                repo.saveShowPcLoad(priorLoad)
                KhThemeState.select(app, priorSkin)
            }
        }
    }

    @Test fun antigravitySupportsImageAndFileAttachMenu() = exercise {
        val priorSkin = KhThemeState.current
        val shotsDir = "/data/local/tmp/ag-attach-shots"
        shell("mkdir -p $shotsDir")
        fun shot(name: String) {
            SystemClock.sleep(400)
            shell("screencap -p $shotsDir/$name.png")
        }
        try {
            // Open Antigravity demo thread in Studio (CodexComposer) layout
            inst.runOnMainSync { KhThemeState.select(app, KhLinkSkinCatalog.byId("warm_code")) }
            shell("am start --display $display -n ${app.packageName}/vip.fengzhu.bridge.MainActivity --es openThreadId demo-a1")
            waitFor("antigravity thread open in studio layout") { find("做一个番茄钟网页") != null }
            tap("添加图片或文件")
            waitFor("studio attach menu shows image and file") { find("图片") != null && find("文件") != null }
            assertNull("old desktop-only hint must be gone", find("图片与文件请在电脑端操作"))
            assertTrue("图片 item enabled", find("图片")!!.isEnabled || find("图片")!!.parent?.isEnabled == true)
            assertTrue("文件 item enabled", find("文件")!!.isEnabled || find("文件")!!.parent?.isEnabled == true)
            shot("01-ag-attach-studio")
            shell("input -d $display keyevent 4")
            SystemClock.sleep(300)

            // Switch to WeChat (ChatLayout) layout and verify "+" attach menu
            inst.runOnMainSync { KhThemeState.select(app, KhLinkSkinCatalog.byId("wechat")) }
            waitFor("antigravity thread in wechat layout") { find("做一个番茄钟网页") != null && find("添加图片或文件") != null }
            tap("添加图片或文件")
            waitFor("wechat attach menu shows image and file") { find("图片") != null && find("文件") != null }
            assertNull("old desktop-only hint must be gone in wechat", find("图片与文件请在电脑端操作"))
            shot("02-ag-attach-wechat")
            shell("input -d $display keyevent 4")
        } finally {
            inst.runOnMainSync { KhThemeState.select(app, priorSkin) }
        }
    }

    @Test fun codexListPinnedSortMovesToTitleBarWithNoEmptyRow() = exercise {
        val priorSkin = KhThemeState.current
        val shotsDir = "/data/local/tmp/codex-pin-shots"
        shell("mkdir -p $shotsDir")
        fun shot(name: String) {
            SystemClock.sleep(450)
            shell("screencap -p $shotsDir/$name.png")
        }
        try {
            inst.runOnMainSync { KhThemeState.select(app, KhLinkSkinCatalog.byId("codex")) }
            shell("input -d $display keyevent 4")
            waitFor("codex home list visible") { find("清理旧的测试数据") != null }
            SystemClock.sleep(400)
            // Old blank horizontal row holding "置顶按完成时间" must be gone!
            assertNull("lonely full-width pin sort text row must be gone", find("置顶按完成时间"))
            assertNotNull("compact pin sort button lives in title bar", find("置顶按完成时间排序"))
            shot("01-codex-list-clean")

            // Tapping title-bar sort icon activates completion-time sort with slim balanced status bar
            tap("置顶按完成时间排序")
            waitFor("slim sorted banner shown") { find("置顶已按完成时间排序") != null && find("恢复原顺序") != null }
            shot("02-codex-list-sorted")

            // Restoring removes the banner cleanly
            tap("恢复原顺序")
            waitFor("sorted banner removed") { find("置顶已按完成时间排序") == null }
        } finally {
            inst.runOnMainSync { KhThemeState.select(app, priorSkin) }
        }
    }

    @Test fun antigravityShowsQueuedSendNowAndSendModeToggle() = exercise {
        val repo = app.repository
        val priorSkin = KhThemeState.current
        val shotsDir = "/data/local/tmp/ag-queue-shots"
        shell("mkdir -p $shotsDir")
        fun shot(name: String) {
            SystemClock.sleep(400)
            shell("screencap -p $shotsDir/$name.png")
        }
        try {
            inst.runOnMainSync { KhThemeState.select(app, KhLinkSkinCatalog.byId("codex")) }
            shell("am start --display $display -n ${app.packageName}/vip.fengzhu.bridge.MainActivity --es openThreadId demo-a1")
            waitFor("antigravity thread open") { find("做一个番茄钟网页") != null }

            // Inject two desktop-originated Antigravity queued messages (like 小海 with background task)
            val connectorId = repo.selectedConnectorId.value
            val q1 = JSONObject()
                .put("id", "ag-winq-1").put("requestId", "ag-winq-1").put("threadId", "demo-a1")
                .put("text", "现在声纹识别能做了吗？").put("createdAt", System.currentTimeMillis() - 10_000)
                .put("state", "desktop_queued").put("origin", "desktop").put("blocking", true)
                .put("reason", "已进入反重力等待队列，当前任务完成后自动发送").put("backend", "antigravity")
            val q2 = JSONObject()
                .put("id", "ag-winq-2").put("requestId", "ag-winq-2").put("threadId", "demo-a1")
                .put("text", "声纹识别能做到了吗？").put("createdAt", System.currentTimeMillis() - 5_000)
                .put("state", "desktop_queued").put("origin", "desktop").put("blocking", true)
                .put("reason", "已进入反重力等待队列，当前任务完成后自动发送").put("backend", "antigravity")
            repo.applyDemoFrame(JSONObject().put("sourceDeviceId", connectorId), "followup.queued", "demo-a1", q1)
            repo.applyDemoFrame(JSONObject().put("sourceDeviceId", connectorId), "followup.queued", "demo-a1", q2)

            // An unrelated row with an unresolved delivery is now the preview.
            // A tap on its collapsed header must not promote the two later rows.
            // A cancelled request is deliberately suppressed across process restarts.
            val issueId = "review-" + java.util.UUID.randomUUID()
            val issue = JSONObject(q1.toString()).put("id", issueId).put("requestId", issueId)
                .put("text", "这条消息需要核对").put("state", "uncertain")
                .put("createdAt", System.currentTimeMillis() - 60_000).put("reason", "请核对")
            repo.applyDemoFrame(JSONObject().put("sourceDeviceId", connectorId), "followup.queued", "demo-a1", issue)
            waitFor("mixed queue preview hides actions targeting other rows") {
                find("需确认 · 3 条") != null && find("这条消息需要核对") != null && find("全部立即发送") == null
            }
            shot("00-ag-queue-review")
            tap("展开待发送")
            waitFor("expanded mixed queue still permits batch delivery") {
                find("全部立即发送") != null && find("收起待发送") != null
            }
            tap("收起待发送")
            waitFor("back to mixed preview") { find("展开待发送") != null && find("全部立即发送") == null }
            repo.applyDemoFrame(JSONObject().put("sourceDeviceId", connectorId), "followup.cancelled", "demo-a1", issue)
            waitFor("antigravity desktop queue card and send-now action visible") {
                find("全部立即发送") != null && find("电脑待发 · 2 条") != null
            }
            shot("01-ag-queue-collapsed")

            // Expand queue card and verify per-item 立即发送 & 取消待发送 buttons
            tap("展开待发送")
            waitFor("expanded queue items with per-item send-now") {
                find("立即发送 1") != null && find("立即发送 2") != null && find("取消待发送 1") != null
            }
            shot("02-ag-queue-expanded")

            // Type text into composer -> SendModeToggle (排队 / 立即发送) MUST appear for Antigravity!
            val input = find("输入消息")
            assertNotNull("composer input exists", input)
            val b = bounds(input!!)
            shell("input -d $display tap ${b.centerX()} ${b.centerY()}")
            SystemClock.sleep(250)
            shell("input -d $display text hello")
            waitFor("send mode toggle visible for antigravity") {
                find("排队") != null && find("立即发送") != null
            }
            shot("03-ag-send-mode-toggle")
        } finally {
            inst.runOnMainSync { KhThemeState.select(app, priorSkin) }
        }
    }
}
