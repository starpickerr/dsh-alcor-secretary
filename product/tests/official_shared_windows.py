"""Exercise the Alcor rail and native sidebar in one disposable official Windows Profile."""
from package_names import PUBLIC_NAMES
import argparse
import json
import os
import re
import subprocess
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

from official_desktop_check import ROOT, digest, enter_workspace, redact, rpc
from playwright.sync_api import Error, expect, sync_playwright
from playwright.sync_api import TimeoutError as PlaywrightTimeout
from web_check import settings


def verify(app, *releases):
    binary_hash = digest(app).upper()
    release = next((item for item in releases if binary_hash == item['binarySha256']), None)
    assert release is not None, 'Unknown official executable'
    assert digest(app.parent / 'resources/app.asar').upper() == release['appAsarSha256']
    system = Path(os.environ['SystemRoot']) / 'System32/WindowsPowerShell/v1.0'
    command = ("$ErrorActionPreference='Stop';$s=Get-AuthenticodeSignature -LiteralPath $env:TEST_DSH_EXE;"
               "if ($s.Status -ne 'Valid') {throw $s.Status};$s.SignerCertificate.Thumbprint")
    thumbprint = subprocess.check_output([system / 'powershell.exe', '-NoProfile', '-NonInteractive',
                                         '-Command', command], text=True,
                                        env={**os.environ, 'PSModulePath': str(system / 'Modules'),
                                             'TEST_DSH_EXE': str(app)})
    assert thumbprint.strip() == release['signer']


def environment(home):
    allowed = {'PATH', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'SYSTEMDRIVE',
               'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY'}
    env = {key: value for key, value in os.environ.items() if key.upper() in allowed}
    for key, name in {'HOME': 'home', 'USERPROFILE': 'home', 'APPDATA': 'roaming',
                      'LOCALAPPDATA': 'local', 'TEMP': 'temp', 'TMP': 'temp', 'DSH_HOME': 'dsh'}.items():
        (home / name).mkdir(exist_ok=True)
        env[key] = str(home / name)
    return {**env, 'DSH_TELEMETRY_DISABLED': '1'}


@contextmanager
def desktop(pw, app, home, env, phase):
    print('Official Windows Desktop phase:', phase, flush=True)
    port = home / 'electron/DevToolsActivePort'
    port.unlink(missing_ok=True)
    with (home / (phase + '.log')).open('wb') as log:
        process = subprocess.Popen([app, '--user-data-dir=' + str(home / 'electron'),
                                    '--remote-debugging-port=0'], cwd=home, env=env, stdout=log, stderr=log)
    try:
        deadline = time.monotonic() + 45
        while not port.exists():
            assert process.poll() is None and time.monotonic() < deadline, 'Desktop startup failed'
            time.sleep(.1)
        browser = pw.chromium.connect_over_cdp('http://127.0.0.1:' + port.read_text().splitlines()[0])
        context = browser.contexts[0]
        errors = []
        context.on('weberror', lambda error: errors.append(str(error.error)))
        context.on('console', lambda msg: errors.append(msg.text) if 'slot entry crashed' in msg.text else None)
        # A retained Profile can expose its workspace renderer behind the welcome window.
        for welcome in context.pages:
            if welcome.url.startswith('file:') and welcome.url.endswith('/welcome.html'):
                key = welcome.get_by_role('button', name=re.compile(r'^(Add API Key|添加 API Key)$'))
                skip = welcome.get_by_role('button', name=re.compile(r'^(Set up later|稍后配置)$'))
                if key.is_visible():
                    key.click()
                if skip.is_visible():
                    skip.click()
        page = enter_workspace(context, process)
        page.on('crash', lambda _: errors.append('Renderer crashed'))
        for name in ('继续', 'Continue'):
            page.add_locator_handler(page.get_by_role('button', name=name, exact=True), lambda button: button.click())
        onboarding = page.get_by_role('heading', name='开始使用', exact=True)
        page.add_locator_handler(onboarding, lambda: page.get_by_role('button', name='关闭', exact=True).click())
        if phase in ('shared', 'restart'):
            from windows_caption_check import check_caption
            check_caption(page, process.pid, home, phase)
        yield page
        assert not errors, redact(str(errors))
        try:
            browser.new_browser_cdp_session().send('Browser.close')
        except Error:
            if browser.is_connected():
                raise
        assert process.wait(timeout=20) == 0, 'Desktop did not exit normally'
    except Exception:
        if 'page' in locals() and not page.is_closed():
            try:
                page.screenshot(path=home / f'{phase}-failure.png', timeout=3000)
                (home / f'{phase}-failure-ax.txt').write_text(redact(page.locator('body').aria_snapshot(timeout=3000)), encoding='utf8')
            except Error:
                pass
        raise
    finally:
        if process.poll() is None:
            process.terminate()
            process.wait(timeout=10)


def check_shared_settings(page, home):
    dialog = settings(page)
    dialog.get_by_role('button', name='设备同步', exact=True).click()
    expect(dialog.locator('[data-peer-sync]')).to_be_visible()
    page.screenshot(path=home / 'shared-settings.png')
    dialog.get_by_role('button', name=re.compile(r'^(Close|关闭)$')).click()


def check_current_window(page, home):
    page.get_by_role('button', name='首页', exact=True).click()
    page.get_by_role('button', name=re.compile(r'^(打开|收起)右侧边栏$')).wait_for()
    session = page.context.browser.new_browser_cdp_session()
    try:
        pid = next(row['id'] for row in session.send('SystemInfo.getProcessInfo')['processInfo']
                   if row['type'] == 'browser')
    finally:
        session.detach()
    from windows_window_interactions import check_window_interactions
    check_window_interactions(page, pid, home/'home/Documents/deepseek-harness/default-workspace', home)


def check_knowledge(page, home):
    page.get_by_role('button', name='知识库', exact=True).click()
    source = home / 'Windows 知识库验收.txt'
    source.write_text('Windows fixture: ALCOREDGE161', encoding='utf8')
    page.locator('input[type=file][accept*=".pdf"]').set_input_files(source)
    dialog = page.get_by_role('dialog')
    dialog.get_by_role('button', name='保存', exact=True).click()
    expect(dialog).to_be_hidden()
    search = page.get_by_label('搜索知识库')
    search.fill('ALCOREDGE161')
    page.get_by_role('button', name='文档 ' + source.name, exact=True).click()
    reader = page.get_by_role('article', name='资料详情')
    expect(reader.locator('mark')).to_contain_text('ALCOREDGE161')
    with page.expect_download() as downloaded:
        reader.get_by_role('link', name='下载原件').click()
    assert Path(downloaded.value.path()).read_bytes() == source.read_bytes()
    search.clear()
    directory = page.get_by_role('navigation', name='知识库目录')
    directory.get_by_role('button', name='新建文件', exact=True).click()
    dialog.get_by_label('标题', exact=True).fill('Windows 引用验收')
    dialog.get_by_label('笔记', exact=True).fill(f'参见 [[{source.name}]]')
    dialog.get_by_role('button', name='保存', exact=True).click()
    expect(dialog).to_be_hidden()
    page.get_by_role('tab', name='图谱', exact=True).click()
    graph = page.get_by_role('region', name='知识图谱')
    expect(graph.get_by_role('button', name='查看资料关系：' + source.name, exact=True)).to_be_visible()
    expect(graph.get_by_role('button', name='查看资料关系：Windows 引用验收', exact=True)).to_be_visible()
    expect(graph.locator('line')).to_have_count(1)
    page.screenshot(path=home / 'windows-knowledge-graph.png')
    return source.name


def check_automation(page, navigation, home):
    # Each execution owns its fixtures, including when a retained Profile is upgraded.
    run_id = uuid4().hex[:10]
    native_title = f'Shared native fixture {run_id}'
    template_title = f'Shared Alcor template fixture {run_id}'
    manual_title = f'Shared manual Windows fixture {run_id}'

    native_task = rpc(page, 'schedule/create', {'request': {
        'title': native_title, 'prompt': 'Synthetic only',
        'timing': {'kind': 'at', 'at': '2099-01-01T00:00:00.000Z'},
        'target': {'kind': 'new_once'},
    }})
    expect(navigation.get_by_role('button', name='自动化', exact=True)).to_have_count(0)
    page.evaluate("window.dispatchEvent(new Event('alcor-fixture-open-automation'))")
    expect(page.get_by_text(native_title, exact=True)).to_be_visible()
    expect(page.get_by_role('heading', name='自动化任务', exact=True)).to_be_visible()
    scope = page.get_by_role('button', name='自动化范围', exact=True)
    scope.click()
    page.get_by_role('menuitem', name='仅显示 Alcor 任务', exact=True).click()
    expect(page.get_by_text(native_title, exact=True)).to_have_count(0)
    scope.click()
    page.get_by_role('menuitem', name='显示全部任务', exact=True).click()
    expect(page.get_by_text(native_title, exact=True)).to_be_visible()
    page.get_by_role('button', name='选择创建方式', exact=True).click()
    page.get_by_role('menuitem', name='每日简报', exact=True).click()
    expect(page.get_by_role('textbox', name='自动化任务名称', exact=True)).to_have_value('每日简报')
    expect(page.get_by_role('textbox', name='自动化任务内容', exact=True)).to_have_value('整理本机今日事务、日程和待处理账单，生成并保存今日简报，然后给我一段简短摘要。仅使用本机业务记录。')
    page.get_by_role('textbox', name='自动化任务名称', exact=True).fill(template_title)
    original_viewport = page.evaluate('({width:innerWidth,height:innerHeight})')
    page.set_viewport_size({'width': 1280, 'height': 540})
    zone = page.get_by_role('button', name=re.compile(r'^时区'))
    zone.evaluate("element => element.scrollIntoView({block:'center'})")
    zone_box = zone.bounding_box()
    assert 180 <= zone_box['y'] <= 420, zone_box
    zone.click()
    zone_menu = page.get_by_role('menu').filter(has=page.get_by_role('searchbox', name=re.compile('搜索 UTC')))
    expect(zone_menu).to_be_visible()
    page.screenshot(path=str(home / 'alcor-automation-zone-small.png'), scale='css')
    menu_box = zone_menu.bounding_box()
    assert 0 <= menu_box['y'] and menu_box['y'] + menu_box['height'] <= 540, menu_box
    assert 0 <= menu_box['x'] and menu_box['x'] + menu_box['width'] <= 1280, menu_box
    page.keyboard.press('Escape')
    expect(zone_menu).to_have_count(0)
    expect(zone).to_be_focused()
    page.set_viewport_size(original_viewport)
    page.get_by_role('textbox', name='自动化任务名称', exact=True).scroll_into_view_if_needed()
    page.screenshot(path=str(home / 'alcor-automation-template.png'), scale='css')
    page.get_by_role('button', name='创建', exact=True).click()
    expect(page.get_by_text(template_title, exact=True).first).to_be_visible()
    catalog = rpc(page, 'schedule/catalog')
    created = next(row for row in catalog if row['title'] == template_title)
    assert created['target']['create']['agentPreset'] == 'alcor'
    page.get_by_role('button', name='新建', exact=True).click()
    expect(page.get_by_role('button', name='关闭创建页', exact=True)).to_be_visible()
    page.get_by_role('textbox', name='自动化任务名称', exact=True).fill(manual_title)
    page.get_by_role('textbox', name='自动化任务内容', exact=True).fill('Synthetic only')
    page.get_by_role('button', name='创建', exact=True).click()
    expect(page.get_by_text(manual_title, exact=True).first).to_be_visible()
    manual = next(row for row in rpc(page, 'schedule/catalog') if row['title'] == manual_title)
    assert manual['target']['create']['agentPreset'] == 'alcor'
    assert any(row['id'] == native_task['id'] for row in rpc(page, 'schedule/catalog'))
    navigation.get_by_role('button', name='首页', exact=True).click()
    page.get_by_role('button', name='自动化任务', exact=True).click()
    expect(page.get_by_text(template_title, exact=True)).to_be_visible()
    expect(page.get_by_text(native_title, exact=True)).to_be_visible()
    expect(page.get_by_role('button', name='自动化范围')).to_have_count(0)
    expect(page.get_by_text(manual_title, exact=True)).to_be_visible()
    ids = {row['id'] for row in rpc(page, 'schedule/catalog')}
    assert {manual['id'], created['id'], native_task['id']} <= ids
    page.screenshot(path=home / 'native-schedule.png')
    page.evaluate("window.dispatchEvent(new Event('alcor-fixture-open-automation'))")
    expect(page.get_by_role('button', name='自动化范围')).to_be_visible()
    navigation.get_by_role('button', name='事务', exact=True).click()


def automation_fixture(home):
    fixture = home / 'shared-automation-fixture'
    fixture.mkdir()
    (fixture / 'package.json').write_text(json.dumps({
        'name': 'alcor-shared-automation-fixture', 'version': '1.0.0', 'type': 'module',
        'exports': {'.': './index.js', './client': './client.js', './package.json': './package.json'},
        'dsh': {'bundle': {'patch': './cordis.patch.yml'}, 'client': {'platform': 'web', 'inject': ['layout']}},
    }), encoding='utf-8')
    (fixture / 'cordis.patch.yml').write_text('- insert:\n    - id: shared-automation-fixture\n      name: alcor-shared-automation-fixture\n')
    (fixture / 'index.js').write_text('export function apply() {}')
    (fixture / 'client.js').write_text("""window.__ModuleLoader__.load({id:'alcor-shared-automation-fixture',factory(){
      return {inject:['layout'],apply(ctx){
        const open=()=>ctx.layout.selectPanel('alcor-schedules');
        window.addEventListener('alcor-fixture-open-automation',open);
        ctx.effect(()=>()=>window.removeEventListener('alcor-fixture-open-automation',open));
      }};}});""")
    return fixture


def bundle_state(rows):
    return {row['name']: (row.get('version'), row['enabled'], (row.get('error') or {}).get('code')) for row in rows}


def profile_commands(app, home, env):
    profile = Path(env['DSH_HOME']) / 'profiles/desktop'
    manifest = profile / 'package.json'
    modules = app.parent / 'resources/app.asar/dsh/node_modules/@deepseek-ai'
    node_env = {**env, 'ELECTRON_RUN_AS_NODE': '1', 'npm_config_ignore_scripts': 'true'}
    def plugin_cli(*arguments):
        result = subprocess.run([app, '--expose-internals', modules / 'dsh-desktop-host/lib/cli.js', 'plugin',
                                 '--profile', 'desktop', *arguments],
                                cwd=home, env=node_env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=180)
        if result.returncode:
            raise RuntimeError('Official Windows plugin CLI failed: ' + redact(result.stdout.decode('utf-8', 'replace'))[-4000:])
    def select_bundle(enabled, position):
        module = (modules / 'dsh-app-boot/lib/index.js').as_uri()
        script = f"""import {{readProfileManifest,writeProfileBundles}} from {json.dumps(module)};
            const dir=process.argv[1], name='@starpickerr/dsh-alcor-secretary', manifest=readProfileManifest('dsh',dir);
            const bundles=manifest.dsh.profile.bundles.filter(x=>x!==name);
            if ({json.dumps(enabled)}) bundles.splice({position},0,name);
            writeProfileBundles(dir,manifest,bundles);"""
        subprocess.run([app, '--input-type=module', '-e', script, profile], cwd=home, env=node_env, check=True)
        assert ('@starpickerr/dsh-alcor-secretary' in json.loads(manifest.read_text())['dsh']['profile']['bundles']) == enabled

    return plugin_cli, select_bundle


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('app', 'package', 'aurabot'):
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--mail', type=Path)
    parser.add_argument('--elearning', type=Path)
    parser.add_argument('--upgrade-app', type=Path, help='Optional pinned newer official executable')
    parser.add_argument('--expect-compatible-upgrade', action='store_true',
                        help='Require the same business row on the newer host with a compatible plugin build')
    parser.add_argument('--artifacts', type=Path, default=ROOT / '.local/official-shared-windows')
    args = parser.parse_args()
    if args.expect_compatible_upgrade and not args.upgrade_app:
        parser.error('--expect-compatible-upgrade needs --upgrade-app')
    app = args.app.resolve(strict=True)
    release = json.loads((ROOT / 'product/desktop-release.lock.json').read_text())['windows']
    upgrade_releases = [release['upgradeProbe'], *release.get('compatibleReleases', [])]
    verify(app, release, *upgrade_releases)
    if args.upgrade_app:
        args.upgrade_app = args.upgrade_app.resolve(strict=True)
        verify(args.upgrade_app, *upgrade_releases)
    args.artifacts.mkdir(parents=True, exist_ok=True)
    home = Path(tempfile.mkdtemp(prefix='run-', dir=args.artifacts.resolve()))
    print('Synthetic Profile and acceptance evidence:', home, flush=True)
    env = environment(home)
    profile = home / 'dsh/profiles/desktop'
    profile.mkdir(parents=True)
    manifest = profile / 'package.json'
    manifest.write_text(json.dumps({'private': True, 'dsh': {'profile': {
        'bundles': ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']}}}))
    (profile / 'cordis.patch.yml').write_text('- id: ui-settings-models\n  config:\n    credentialOnboarding: false\n')
    plugin_cli, select_bundle = profile_commands(app, home, env)
    for package in (args.package, args.aurabot, args.mail, args.elearning, automation_fixture(home)):
        if package:
            plugin_cli('add', package.resolve(strict=True), '--ignore-scripts')
    secretary_position = json.loads(manifest.read_text())['dsh']['profile']['bundles'].index('@starpickerr/dsh-alcor-secretary')

    with sync_playwright() as pw:
        with desktop(pw, app, home, env, 'shared') as page:
            directory = home / 'shared-workspace'
            directory.mkdir()
            request = {'request': {'path': str(directory)}}
            created = rpc(page, 'workspace/create', request)
            assert created['created']
            nav = page.get_by_role('navigation', name='Alcor 应用导航', exact=True)
            tasks = nav.get_by_role('button', name='事务', exact=True)
            tasks.focus()
            tasks.press('Enter')
            expect(page.get_by_role('heading', name='事务', exact=True)).to_be_visible()
            expect(tasks).to_have_attribute('aria-current', 'page')
            expect(page.get_by_role('button', name='切换使用模式', exact=False)).to_have_count(0)
            page.get_by_role('button', name='清单管理', exact=True).click()
            expect(page.get_by_role('dialog', name='清单管理', exact=True)).to_be_visible()
            try:
                nav.get_by_role('button', name='日程', exact=True).click(trial=True, timeout=800)
            except PlaywrightTimeout:
                pass
            else:
                raise AssertionError('The open dialog must block background navigation')
            page.keyboard.press('Escape')
            assert isinstance(rpc(page, 'alcorOrganizer/business',
                                  {'request': {'domain': 'tasks', 'method': 'categories'}}), list)
            task = rpc(page, 'alcorOrganizer/business', {'request': {'domain': 'tasks', 'method': 'create_todo',
                       'arguments': {'payload': {'title': 'Synthetic Windows lifecycle'}}}})
            workspace = page.get_by_role('tree', name='会话', exact=True)
            for title in ('默认工作区', 'shared-workspace'):
                expect(workspace.get_by_role('treeitem', name=title, exact=True)).to_be_visible()
            expect(nav.get_by_role('button', name='Aurabot', exact=True)).to_have_count(0)
            page.screenshot(path=home / 'original-alcor-tasks.png')
            knowledge_filename = check_knowledge(page, home)
            check_automation(page, nav, home)
            check_shared_settings(page, home)
            nav.get_by_role('button', name='简报', exact=True).click()
            expect(page.get_by_role('heading', name='简报', exact=True)).to_be_visible()
            page.get_by_role('button', name='简报设置', exact=True).click()
            page.get_by_role('button', name='返回简报', exact=True).click()
            page.get_by_role('button', name='Aurabot', exact=True).click()
            expect(page.get_by_role('heading', name='大肥鱼', exact=True)).to_be_visible()
            page.screenshot(path=home / 'shared-aurabot.png')
            (home / 'alcor-ax.txt').write_text(redact(page.locator('body').aria_snapshot()), encoding='utf8')
            page.get_by_role('button', name='插件', exact=True).click()
            expect(page.get_by_role('heading', name='插件', exact=True)).to_be_visible()
            bundles = rpc(page, 'pluginManager/listBundles')
            for name, package in [('mail', args.mail), ('elearning', args.elearning)]:
                if package:
                    bundle = next(row for row in bundles if row['name'] == PUBLIC_NAMES[name])
                    assert bundle['enabled'] and not bundle.get('error'), bundle
                    endpoint = 'alcorMail/state' if name == 'mail' else 'alcorSchool/elearningAccount'
                    status = rpc(page, endpoint, {'request': {}})
                    assert status['installed'] and not status['configured'] and not status['connected'], name
                    if name == 'mail':
                        assert status['accounts'] == []
            existing = rpc(page, 'workspace/create', request)
            assert not existing['created'] and existing['workspace']['workspaceId'] == created['workspace']['workspaceId']
            expect(workspace.get_by_role('treeitem', name='shared-workspace', exact=True)).to_be_visible()
            for enabled in (False, True):
                result = rpc(page, 'pluginManager/setBundleEnabled', {'name': '@starpickerr/dsh-alcor-secretary', 'enabled': enabled})
                assert result['application'] == 'applied', result
                expect(nav).to_have_count(int(enabled))
                expect(page.get_by_role('button', name='Aurabot', exact=True)).to_be_visible()
                expect(workspace).to_be_visible()
            assert bundle_state(rpc(page, 'pluginManager/listBundles')) == bundle_state(bundles)
        with desktop(pw, app, home, env, 'restart') as page:
            expect(page.get_by_role('navigation', name='Alcor 应用导航')).to_be_visible()
        select_bundle(False, secretary_position)
        with desktop(pw, app, home, env, 'disabled') as page:
            page.get_by_role('button', name='Aurabot', exact=True).click()
            expect(page.get_by_role('heading', name='大肥鱼', exact=True)).to_be_visible()
            expect(page.get_by_role('navigation', name='Alcor 应用导航')).to_have_count(0)
        select_bundle(True, secretary_position)
        with desktop(pw, app, home, env, 'restored') as page:
            expect(page.get_by_role('navigation', name='Alcor 应用导航')).to_be_visible()
            restored = rpc(page, 'pluginManager/listBundles')
            (home / 'catalogs.json').write_text(json.dumps([bundles, restored], ensure_ascii=False), encoding='utf8')
            assert bundle_state(restored) == bundle_state(bundles)
            expect(page.get_by_role('treeitem', name='shared-workspace', exact=True)).to_be_visible()
        plugin_cli('remove', '@starpickerr/dsh-alcor-secretary')
        with desktop(pw, app, home, env, 'removed') as page:
            expect(page.get_by_role('navigation', name='Alcor 应用导航')).to_have_count(0)
            expect(page.get_by_role('treeitem', name='shared-workspace', exact=True)).to_be_visible()
        plugin_cli('add', args.package.resolve(strict=True), '--ignore-scripts')
        with desktop(pw, app, home, env, 'reinstalled') as page:
            records = rpc(page, 'alcorOrganizer/business', {'request': {'domain': 'tasks', 'method': 'list_todos'}})
            assert any(row['id'] == task['id'] and row['title'] == task['title'] for row in records)
            print('PASS native lifecycle, independent panels, restart and reinstated business data', flush=True)
            check_current_window(page, home)
        if args.upgrade_app:
            config = profile / 'cordis.patch.yml'
            original = config.read_bytes()
            with desktop(pw, args.upgrade_app, home, env, 'official-upgrade') as page:
                catalog = rpc(page, 'pluginManager/listBundles')
                entry = next(b for b in catalog if b['name'] == '@starpickerr/dsh-alcor-secretary')
                if args.expect_compatible_upgrade:
                    assert not entry.get('error'), entry
                    expect(page.get_by_role('navigation', name='Alcor 应用导航')).to_be_visible()
                    rows = rpc(page, 'alcorOrganizer/business', {'request': {'domain': 'tasks', 'method': 'list_todos'}})
                    assert any(row['id'] == task['id'] and row['title'] == task['title'] for row in rows)
                    expect(page.get_by_role('treeitem', name='shared-workspace', exact=True)).to_be_visible()
                    page.get_by_role('button', name='知识库', exact=True).click()
                    page.get_by_label('搜索知识库').fill('ALCOREDGE161')
                    expect(page.get_by_role('button', name='文档 ' + knowledge_filename, exact=True)).to_be_visible()
                    check_current_window(page, home)
                else:
                    assert entry['error']['code'] == 'incompatible-version'
                    expect(page.get_by_role('navigation', name='Alcor 应用导航')).to_have_count(0)
                    page.get_by_role('button', name='插件', exact=True).click()
                    expect(page.get_by_role('heading', name='插件', exact=True)).to_be_visible()
                assert rpc(page, 'agentPresets/list')['presets']
                page.screenshot(path=home / 'official-upgrade.png')
            with desktop(pw, app, home, env, 'compatible-recovery') as page:
                rows = rpc(page, 'alcorOrganizer/business', {'request': {'domain': 'tasks', 'method': 'list_todos'}})
                assert any(row['id'] == task['id'] and row['title'] == task['title'] for row in rows)
                assert config.read_bytes() == original
            print('PASS official host upgrade and recovery: DSH available, task and profile configuration retained')
    print('PASS shared official Windows desktop: app rail, AuraBot, workspace, catalog, restart, disable, reinstall and retention')


if __name__ == '__main__':
    main()
