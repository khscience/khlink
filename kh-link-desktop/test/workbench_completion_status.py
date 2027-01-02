"""Desktop completion dot lights up for background completions and clears immediately once viewed."""
from pathlib import Path
import sys

from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'android/test'))
from workbench_latest_anchor import enter, split_view, wait_until


with sync_playwright() as manager:
    browser = manager.chromium.launch(channel='msedge')
    page = browser.new_page(viewport={'width': 1440, 'height': 900}, reduced_motion='reduce')
    enter(page, 'desktop', """
        window.indexStatus = (id, status, updatedAt) => {
            const t = threads.find(x => x.id === id);
            t.status = status;
            if (updatedAt !== undefined) t.updatedAt = updatedAt;
        };
    """)
    wait_until(page, '()=>pollReady()')
    rail = page.locator('#wb-rail-scroll')
    editor = rail.locator('[data-action=select-thread][data-id=editor]')
    reviewer = rail.locator('[data-action=select-thread][data-id=reviewer]')
    done = '.wb-pulse-dot.done[title="已完成"]'

    # 1) Initial idle thread has no green dot; running thread finishing in the background shows green dot.
    expect(reviewer.locator('.wb-pulse-dot.done')).to_have_count(0)
    reviewer.click()

    # A silent scheduled turn retires the timer with unknown. Neither the
    # event nor the next index snapshot should light a completion dot.
    page.evaluate("changeStatus('editor','desktop_running')")
    expect(editor.locator('.wb-pulse-dot.running')).to_be_visible()
    page.evaluate("changeStatus('editor','unknown')")
    expect(editor.locator('.wb-pulse-dot.running')).to_have_count(0)
    expect(editor.locator(done)).to_have_count(0)
    page.evaluate("async()=>{await KhWorkbench.reloadIndex()}")
    expect(editor.locator(done)).to_have_count(0)
    page.evaluate("changeStatus('editor','running')")
    expect(editor.locator('.wb-pulse-dot.running')).to_be_visible()
    page.evaluate("changeStatus('editor','idle')")
    expect(editor.locator(done)).to_be_visible()

    # 2) Clicking into the completed thread immediately clears the green dot (rail + stage header),
    #    and switching away or refreshing index with status='completed' does NOT resurrect it.
    editor.click()
    expect(editor.locator(done)).to_have_count(0)
    expect(page.locator('#wb-stage-head ' + done)).to_have_count(0)
    reviewer.click()
    page.evaluate("async()=>{ indexStatus('editor','completed', Date.now() - 5000); await KhWorkbench.reloadIndex(); }")
    expect(editor.locator(done)).to_have_count(0)

    # 3) Currently open thread finishing does not leave a stuck green dot.
    editor.click()
    page.evaluate("changeStatus('editor','running')")
    expect(page.locator('#wb-stage-head .wb-pulse-dot.running')).to_be_visible()
    page.evaluate("changeStatus('editor','completed')")
    expect(editor.locator(done)).to_have_count(0)
    expect(page.locator('#wb-stage-head ' + done)).to_have_count(0)

    # 4) Stopped / failed tasks do not get a green dot; background index refresh running->idle does.
    reviewer.click()
    page.evaluate("changeStatus('editor','running')")
    expect(editor.locator('.wb-pulse-dot.running')).to_be_visible()
    page.evaluate("changeStatus('editor','stopped')")
    expect(editor.locator(done)).to_have_count(0)

    page.evaluate("changeStatus('editor','running')")
    page.evaluate("async()=>{ indexStatus('editor','idle', Date.now()); await KhWorkbench.reloadIndex(); }")
    expect(editor.locator(done)).to_be_visible()
    editor.click()
    expect(editor.locator(done)).to_have_count(0)

    # 5) Collaboration group: tabs mode clears green dot when selecting that member's tab.
    group = rail.locator('[data-action=select-group][data-id=journal]')
    group.click()
    page.locator('[data-action=group-mode][data-mode=tabs]').click()
    tab_editor = page.locator('.wb-group-tabs [data-action=group-tab][data-id=editor]')
    tab_reviewer = page.locator('.wb-group-tabs [data-action=group-tab][data-id=reviewer]')
    tab_editor.click()
    page.evaluate("changeStatus('reviewer','running')")
    expect(tab_reviewer.locator('.wb-pulse-dot.running')).to_be_visible()
    page.evaluate("changeStatus('reviewer','completed')")
    expect(tab_reviewer.locator(done)).to_be_visible()
    expect(group).to_contain_text('已完成 1/2')
    tab_reviewer.click()
    expect(tab_reviewer.locator(done)).to_have_count(0)
    expect(group.locator('.wb-attn-chip.is-done')).to_have_count(0)

    # 6) Collaboration group: split panes mode shows green dot on unfocused pane finishing,
    #    clears it when focusing that pane, and keeps error dot distinct.
    split_view(page, 'desktop')
    pane_editor = page.locator('.wb-member-window[data-source-thread=editor]')
    pane_reviewer = page.locator('.wb-member-window[data-source-thread=reviewer]')
    pane_editor.locator('.wb-pane-input').click()
    page.evaluate("changeStatus('reviewer','running')")
    expect(pane_reviewer.locator('.wb-pulse-dot.running')).to_be_visible()
    page.evaluate("changeStatus('reviewer','completed')")
    expect(pane_reviewer.locator(done)).to_be_visible()
    expect(group).to_contain_text('已完成 1/2')
    pane_reviewer.locator('.wb-pane-input').click()
    expect(pane_reviewer.locator(done)).to_have_count(0)
    expect(group.locator('.wb-attn-chip.is-done')).to_have_count(0)

    page.evaluate("changeStatus('reviewer','failed')")
    expect(pane_reviewer.locator(done)).to_have_count(0)
    expect(pane_reviewer.locator('.wb-pulse-dot.error')).to_be_visible()

    # 7) Focused split pane finishing in front of the user must NOT get a stuck green dot.
    pane_editor.locator('.wb-pane-input').click()
    page.evaluate("changeStatus('editor','running')")
    expect(pane_editor.locator('.wb-pulse-dot.running')).to_be_visible()
    page.evaluate("changeStatus('editor','completed')")
    expect(pane_editor.locator(done)).to_have_count(0)
    expect(group.locator('.wb-attn-chip.is-done')).to_have_count(0)

    # 8) If the focused split pane finishes while workbench is hidden (e.g. on Settings),
    #    it DOES light up; returning and clicking directly inside that already-front pane clears it immediately.
    page.evaluate("document.getElementById('workbench-view').classList.add('hidden')")
    page.evaluate("changeStatus('editor','running')")
    page.evaluate("changeStatus('editor','completed')")
    expect(pane_editor.locator(done)).to_have_count(1)
    page.evaluate("document.getElementById('workbench-view').classList.remove('hidden')")
    # Reproduce the late timeline/index reads even when the machine is very fast.
    page.evaluate("async()=>{await KhWorkbench.refreshCurrent(); await KhWorkbench.reloadIndex()}")
    expect(pane_editor.locator(done)).to_be_visible()
    page.evaluate("changeStatus('editor','idle')")
    expect(pane_editor.locator(done)).to_be_visible()
    pane_editor.locator('.wb-pane-input').click()
    expect(pane_editor.locator(done)).to_have_count(0)
    expect(group.locator('.wb-attn-chip.is-done')).to_have_count(0)

    # 9) Single thread finishing while workbench is hidden lights up; returning and clicking directly
    #    inside the chat composer (without clicking the sidebar row) clears both rail & header green dots.
    editor.click()
    page.evaluate("document.getElementById('workbench-view').classList.add('hidden')")
    page.evaluate("changeStatus('editor','running')")
    page.evaluate("changeStatus('editor','completed')")
    expect(editor.locator(done)).to_be_visible()
    page.evaluate("document.getElementById('workbench-view').classList.remove('hidden')")
    page.evaluate("KhWorkbench.reloadIndex()")
    expect(editor.locator(done)).to_be_visible()
    page.locator('#wb-composer-input').click()
    expect(editor.locator(done)).to_have_count(0)
    expect(page.locator('#wb-stage-head ' + done)).to_have_count(0)

    # 10) Routine updatedAt jitter on status='completed' or completed->idle settlement after viewing
    #     must NOT resurrect the green dot.
    reviewer.click()
    page.evaluate("async()=>{ indexStatus('editor','completed', Date.now() + 5000); await KhWorkbench.reloadIndex(); }")
    expect(editor.locator(done)).to_have_count(0)
    page.evaluate("changeStatus('editor','idle')")
    expect(editor.locator(done)).to_have_count(0)

    # 11) Entering a group card in split mode with completed members MUST keep their green dots
    #     until the user specifically clicks each member's sub-card pane.
    group.click()
    split_view(page, 'desktop')
    reviewer.click()
    page.evaluate("changeStatus('editor','running')")
    page.evaluate("changeStatus('editor','completed')")
    expect(group).to_contain_text('已完成 1/2')
    group.click()
    # Just opening the group card must NOT clear editor's green dot.
    expect(pane_editor.locator(done)).to_be_visible()
    expect(group).to_contain_text('已完成 1/2')
    expect(group.locator('.wb-group-member-chip[data-thread-id=editor] ' + done)).to_be_visible()
    # Clicking into reviewer's sub-card must NOT clear editor's green dot either.
    pane_reviewer.locator('.wb-pane-input').click()
    expect(pane_editor.locator(done)).to_be_visible()
    expect(group).to_contain_text('已完成 1/2')
    # Only specifically clicking editor's sub-card clears editor's green dot.
    pane_editor.locator('.wb-pane-input').click()
    expect(pane_editor.locator(done)).to_have_count(0)
    expect(group.locator('.wb-attn-chip.is-done')).to_have_count(0)

    # 12) Entering a group card in tabs mode with a completed default-active tab MUST keep its
    #     green dot until clicking that member's tab or sub-card body; switching layout also keeps dots.
    page.locator('[data-action=group-mode][data-mode=tabs]').click()
    tab_editor.click()
    reviewer.click()
    page.evaluate("changeStatus('editor','running')")
    page.evaluate("changeStatus('editor','completed')")
    group.click()
    expect(tab_editor.locator(done)).to_be_visible()
    expect(group).to_contain_text('已完成 1/2')
    # Switching tabs -> split must NOT auto-clear editor's green dot.
    split_view(page, 'desktop')
    expect(pane_editor.locator(done)).to_be_visible()
    page.locator('[data-action=group-mode][data-mode=tabs]').click()
    expect(tab_editor.locator(done)).to_be_visible()
    # Clicking directly inside editor's tab sub-card body clears editor's green dot.
    page.locator('#wb-composer-input').click()
    expect(tab_editor.locator(done)).to_have_count(0)
    expect(group.locator('.wb-attn-chip.is-done')).to_have_count(0)

    browser.close()
    print('PASS desktop completion dot: group entry preserves dots until sub-card click, split/tabs/hidden/no-resurrection')
