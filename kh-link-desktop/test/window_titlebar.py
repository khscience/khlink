"""Check real titlebar hit targets with Playwright and the installed Edge browser."""
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(channel="msedge")
    page = browser.new_page(viewport={"width": 1240, "height": 780})
    page.add_init_script("""window.actions = [];
        window.__TAURI__ = {event:{listen:async()=>()=>{}},app:{getVersion:async()=>''},core:{invoke:async(cmd,args)=>{
          if(cmd==='workbench_window_action') actions.push(args.action);
          return {};
        }}};""")
    page.goto((ROOT / "kh-link-desktop/src/index.html").as_uri())
    page.wait_for_function("actions.includes('is_maximized')")
    bar = page.locator('#app-titlebar')
    # Model two quota buttons; the account data is installed asynchronously in production.
    bar.locator('#chrome-quotas').evaluate("""host => {
      host.innerHTML = '<button type="button">5h</button><button type="button">周</button>';
    }""")
    points = bar.evaluate("""bar => {
      const found = new Map(), r=bar.getBoundingClientRect();
      for(let y=Math.ceil(r.top)+1;y<r.bottom-1;y++)
        for(let x=Math.ceil(r.left)+1;x<r.right-1;x++) {
          const el=document.elementFromPoint(x,y);
          if(!el || !bar.contains(el) || el.closest('button,a,input,select,textarea')) continue;
          const container=el.closest('.tb-tools, .tb-quotas, .tb-left, .tb-right, .tb-drag-spacer, .tb-win-controls, header');
          const key=container.classList[0]; if (!found.has(key)) found.set(key,[x,y]);
        }
      return Object.fromEntries(found);
    }""")
    assert {'tb-tools','tb-left','tb-right','tb-drag-spacer','tb-quotas'} <= set(points), points
    for xy in points.values():
        page.evaluate('actions.length=0')
        page.mouse.click(*xy)
        assert page.evaluate('actions') == ['start_dragging'], xy
    page.evaluate('actions.length=0')
    page.mouse.dblclick(*points['tb-tools'])
    assert page.evaluate('actions') == ['start_dragging','toggle_maximize']
    page.evaluate('actions.length=0')
    page.mouse.click(*points['tb-quotas'], button='right')
    bar.locator('#win-min-btn').click()
    assert page.evaluate('actions') == ['minimize']
    print('PASS caption gaps, double-click, secondary button and window control', sorted(points), flush=True)

    # Verify Usage Overview button sits to the left of top-right quota pills,
    # opens as a floating window (not a page switch), and shows all-agent remaining quotas.
    usage_page = browser.new_page(viewport={"width": 1280, "height": 820})
    usage_page.add_init_script("""
        const now = Date.now();
        window.__TAURI__ = {
          event: { listen: async () => () => {} },
          app: { getVersion: async () => '0.4.1' },
          core: {
            invoke: async (cmd) => {
              if (cmd === 'token_dashboard') {
                return {
                  scanning: false,
                  agents: ['codex', 'claude', 'antigravity', 'dsh', 'pi'],
                  totals: { today: { input: 120000, cached: 480000, output: 35000, reasoning: 15000, total: 650000 } },
                  yesterdaySameTime: 520000,
                  agentTotals: { codex: 280000, claude: 190000, antigravity: 120000, dsh: 45000, pi: 15000 },
                  live: { running: ['codex', 'antigravity'], perMinute: 4200, spark: [10, 22, 18, 35, 42] },
                  quotas: {
                    codex: { plan: 'Pro', fiveHour: { remainingPercent: 82, resetsAt: now + 3 * 3600e3, observedAt: now - 60e3 }, sevenDay: { remainingPercent: 64, resetsAt: now + 4 * 86400e3, observedAt: now - 60e3 } },
                    claude: { fiveHour: { remainingPercent: 45, resetsAt: now + 2 * 3600e3, observedAt: now - 120e3 }, sevenDay: { remainingPercent: 71, resetsAt: now + 5 * 86400e3, observedAt: now - 120e3 } },
                    antigravity: {
                      plan: 'Ultra',
                      observedAt: now - 30e3,
                      groups: [
                        { name: 'Gemini 3 Pro', fiveHour: { remainingPercent: 90, resetsAt: now + 4 * 3600e3 }, sevenDay: { remainingPercent: 84, resetsAt: now + 6 * 86400e3 } },
                        { name: 'Gemini 3 Flash', fiveHour: { remainingPercent: 100, resetsAt: now + 4 * 3600e3 } },
                        { name: 'Claude / GPT', fiveHour: { remainingPercent: 28, resetsAt: now + 1.5 * 3600e3 } },
                      ],
                    },
                    dsh: { balance: 48.6, today: 2.35, currency: 'CNY' },
                  },
                  series: Array.from({ length: 24 }, (_, i) => ({ label: String(i), codex: i * 900, claude: i * 600, antigravity: i * 400, dsh: i * 150 })),
                  projects: [{ name: 'fengzhu-agent-bridge', total: 480000, agent: 'codex' }, { name: 'khQuant', total: 170000, agent: 'claude' }],
                  composition: { input: 120000, cached: 480000, output: 35000, reasoning: 15000 },
                  models: [{ model: 'gpt-5.3-codex', agg: { total: 280000 } }, { model: 'claude-opus-4-6', agg: { total: 190000 } }],
                  heat: Array.from({ length: 365 }, (_, i) => (i % 7) * 80000),
                };
              }
              return {};
            },
          },
        };
    """)
    usage_page.goto((ROOT / "kh-link-desktop/src/index.html").as_uri())
    usage_page.evaluate("""() => {
      KhProfiles.navigate('workbench');
      window.dispatchEvent(new CustomEvent('kh-workbench-context', {
        detail: {
          cwd: 'C:/lab',
          threads: [],
          backends: [
            { id: 'codex', installed: true },
            { id: 'claude', installed: true },
            { id: 'antigravity', installed: true },
            { id: 'dsh', installed: true },
            { id: 'pi', installed: true },
            { id: 'hermes', installed: true },
          ],
        },
      }));
    }""")
    usage_page.wait_for_selector('#chrome-quotas .tb-quota-pill')
    assert usage_page.locator('#nav-usage').is_hidden(), 'Old left-rail nav-usage should be hidden'
    usage_btn = usage_page.locator('#chrome-usage-btn')
    assert usage_btn.is_visible(), '#chrome-usage-btn should be visible in titlebar'
    pos = usage_page.evaluate("""() => {
      const u = document.getElementById('chrome-usage-btn').getBoundingClientRect();
      const q = document.getElementById('chrome-quotas').getBoundingClientRect();
      return { uRight: u.right, qLeft: q.left };
    }""")
    assert pos['uRight'] <= pos['qLeft'] + 1, f'Usage button must sit to the left of quota pills: {pos}'

    # Click top-right usage button -> opens floating overlay while keeping workbench page active.
    usage_btn.click()
    usage_page.wait_for_selector('#usage-view.td-floating-open')
    usage_page.wait_for_selector('#td-quota .td-qcoll-card[data-qagent="antigravity"]')
    assert usage_page.evaluate("document.body.dataset.page") == 'workbench'
    assert usage_page.locator('#chrome-usage-backdrop').is_visible()
    assert usage_page.locator('#usage-view').evaluate("el => getComputedStyle(el).position") == 'fixed'

    # All 6 agents are aggregated in the quota collection, including all 3 Antigravity model groups.
    agents_rendered = usage_page.locator('#td-quota .td-qcoll-card').evaluate_all("els => els.map(e => e.dataset.qagent)")
    assert agents_rendered == ['codex', 'claude', 'antigravity', 'dsh', 'pi', 'hermes'], agents_rendered
    ag_text = usage_page.locator('#td-quota .td-qcoll-card[data-qagent="antigravity"]').inner_text()
    for label in ('Gemini 3 Pro', 'Gemini 3 Flash', 'Claude / GPT'):
        assert label in ag_text, ag_text
    assert '已汇总 4 家额度' in usage_page.locator('#td-quota .td-qcoll-summary').inner_text()

    shot_dir = ROOT / '.build' / 'member452'
    shot_dir.mkdir(parents=True, exist_ok=True)
    usage_page.screenshot(path=str(shot_dir / 'desktop-usage-floating-overview.png'))

    # Close via close button, re-open from individual quota popover link, close via Escape.
    usage_page.locator('#td-float-close').click()
    assert usage_page.locator('#usage-view').is_hidden()
    usage_page.locator('#chrome-quotas .tb-quota-pill[data-quota-id="codex"]').click()
    usage_page.locator('#chrome-quota-pop [data-qpop="open-usage"]').click()
    usage_page.wait_for_selector('#usage-view.td-floating-open')
    usage_page.keyboard.press('Escape')
    assert usage_page.locator('#usage-view').is_hidden()
    usage_page.close()
    print('PASS top-right usage trigger, floating overview popover, and all-agent quota collection', flush=True)
    browser.close()
