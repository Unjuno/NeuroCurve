"""Real Chromium acceptance: draw, save experiment, learn, transfer, and rerun.

No fake learning Worker. Native OS file sharing is disabled only in this test to
exercise the downloadable JSON fallback. Neither page contacts production Sites.
"""
import copy
import json
import os
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
HTML = (ROOT / 'dist/NeuroCurve-local.html').read_text(encoding='utf-8')

def open_learning(page):
    page.locator('[data-tab="learning"]').click()

def open_plan(page):
    details = page.locator('details.experiment-plan')
    if not details.evaluate('(e) => e.open'):
        details.locator('summary').click()

def save_json(page, selector):
    with page.expect_download(timeout=30000) as pending:
        page.locator(selector).click()
    return json.loads(Path(pending.value.path()).read_text(encoding='utf-8'))

def import_json(page, value):
    page.locator('#import-experiment-plan').set_input_files({
        'name': 'experiment.json',
        'mimeType': 'application/json',
        'buffer': json.dumps(value).encode('utf-8'),
    })

def run_core(page):
    page.locator('#start-training').click()
    expect(page.locator('#export-results')).to_be_enabled(timeout=240000)
    expect(page.locator('#workflow-evaluation')).to_have_text('評価完了')
    assert page.locator('#suite-score').inner_text().strip() not in ('', '—')
    result = save_json(page, '#export-results')
    assert result['verification']['matched'] is True, result.get('verification')
    assert result['verification']['complete'] is True, result.get('verification')
    assert result['score']['complete'] is True
    assert len(result['reports']) == 6
    assert sum(len(r['runs']) for r in result['reports']) == 24
    assert all(run['failed'] is False and run['backend'] == 'native-js-cpu'
               and run['dtype'] == 'float64' for r in result['reports'] for run in r['runs'])
    return result

def metrics(result):
    return [(r['dataset'], run['name'], run['seed'], run['test']['metric'])
            for r in result['reports'] for run in r['runs']]

with sync_playwright() as p:
    launch = {'headless': True, 'args': ['--no-sandbox', '--disable-dev-shm-usage']}
    chrome = os.environ.get('CHROMIUM_PATH')
    if not chrome and Path('/usr/bin/chromium').is_file():
        chrome = '/usr/bin/chromium'
    if chrome:
        launch['executable_path'] = chrome
    browser = p.chromium.launch(**launch)
    print('Browser engine:', browser.version, flush=True)
    errors = []
    desktop = browser.new_context(viewport={'width': 1300, 'height': 900}, accept_downloads=True)
    page = desktop.new_page()
    page.on('pageerror', lambda err: errors.append('desktop: ' + str(err)))
    page.set_content(HTML, wait_until='load')
    page.locator('[data-mode="sketch"]').click()
    canvas = page.locator('#curve-canvas')
    canvas.scroll_into_view_if_needed()
    bb = canvas.bounding_box()
    assert bb
    points = [(.15,.68),(.23,.53),(.38,.34),(.52,.50),(.63,.25),(.78,.40),(.86,.47)]
    page.mouse.move(bb['x'] + bb['width'] * points[0][0], bb['y'] + bb['height'] * points[0][1])
    page.mouse.down()
    for x, y in points[1:]:
        page.mouse.move(bb['x'] + bb['width'] * x, bb['y'] + bb['height'] * y, steps=8)
    page.mouse.up()
    expect(page.locator('#function-caption')).to_contain_text('PCHIP')
    open_learning(page)
    page.select_option('#evaluation-scope', 'core')
    page.select_option('#compute-backend', 'cpu')
    page.select_option('#benchmark-mode', 'quick')
    open_plan(page)
    plan = save_json(page, '#export-experiment-plan')
    spec = plan['experiment']
    assert spec['definition']['kind'] == 'sketch'
    assert spec['selection']['scope'] == 'core'
    assert spec['selection']['backend'] == 'cpu'
    assert len(spec['tasks']) == 6
    expect(page.locator('#export-results')).to_be_disabled()
    first = run_core(page)
    assert first['experiment'] == spec
    page.evaluate("Object.defineProperty(navigator,'canShare',{configurable:true,value:()=>false})")
    pack = save_json(page, '#share-score-pack')
    assert pack['format'] == 'neurocurve-share-pack-v2'
    assert pack['experiment'] == spec
    assert pack['environment']['backend'] == 'native-js-cpu'
    print('Desktop: actual 24 CPU runs and share-file export passed', flush=True)
    desktop.close()

    # Independent browser context at a phone-sized viewport; no account or storage.
    mobile = browser.new_context(viewport={'width': 390, 'height': 844}, accept_downloads=True)
    replay = mobile.new_page()
    replay.on('pageerror', lambda err: errors.append('mobile: ' + str(err)))
    replay.set_content(HTML, wait_until='load')
    open_learning(replay)
    open_plan(replay)
    bad = copy.deepcopy(plan)
    bad['experiment']['tasks'][0]['version'] = 'not-the-recorded-version'
    import_json(replay, bad)
    expect(replay.locator('#toast')).to_contain_text('一致しません')
    expect(replay.locator('#export-results')).to_be_disabled()

    # A claimed score in a transferred file is not an authorization to display it.
    pack['benchmark']['score']['overall'] = 100
    import_json(replay, pack)
    expect(replay.locator('#experiment-plan-status')).to_contain_text('点数は採用していません')
    expect(replay.locator('#compute-backend')).to_have_value('cpu')
    expect(replay.locator('#evaluation-scope')).to_have_value('core')
    expect(replay.locator('#benchmark-mode')).to_have_value('quick')
    expect(replay.locator('#export-results')).to_be_disabled()
    expect(replay.locator('#suite-score')).to_have_text('—')
    assert replay.evaluate('document.documentElement.scrollWidth <= innerWidth + 2')
    second = run_core(replay)
    assert second['experiment'] == spec
    assert metrics(first) == metrics(second), 'CPU replay returned different task metrics'
    assert first['score']['overall'] == second['score']['overall']
    replay.select_option('#benchmark-mode', 'full')
    expect(replay.locator('#suite-score')).to_have_text('—')
    expect(replay.locator('#share-score-pack')).to_be_disabled()
    assert not errors, errors
    print('PASS: desktop → JSON share → independent 390px context → actual CPU replay; 48/48 runs, identical task metrics; invalid plan rejected and imported score ignored', flush=True)
    mobile.close()
    browser.close()
