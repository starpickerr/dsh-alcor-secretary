"""Check Alcor sidebar disclosures and workspace scrolling in a disposable official Desktop."""
import json
import os
import re
import threading
from http.server import ThreadingHTTPServer
from uuid import uuid4
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

import official_desktop_check as desktop
from fresh_profile_fixture import fresh_test_home, initialize_fresh
from web_check import Provider


def seed_workspace_history(page, home):
    # New workspaces appear first; the oldest workspace contains the target conversation.
    target_id = None
    for index in range(18):
        path = home / f'测试工作区-{index:02}'
        path.mkdir()
        workspace = desktop.rpc(page, 'workspace/create', {'request': {'path': str(path)}})['workspace']
        if index == 0:
            created = desktop.rpc(page, 'session/create', {
                'request': {'workspaceId': workspace['workspaceId'], 'agentPreset': 'alcor'},
            })
            target_id = created['sessionId']
            desktop.rpc(page, 'session/prompt', {'request': {
                'sessionId': target_id, 'requestId': str(uuid4()), 'mode': 'queue', 'clientTimeZone': 'Asia/Shanghai',
                'content': [{'type': 'text', 'text': '独立侧栏验收'}],
            }})
            desktop.rpc(page, 'session/rename', {'request': {'sessionId': target_id, 'title': '归档整理会话-00'}})
    return target_id


def scroll_to(page, header, row, delta=2400):
    # Wheel inside the list, never focus/scroll the target locator programmatically.
    box = header.bounding_box()
    page.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] + 28)
    page.mouse.wheel(0, delta)
    expect(row).to_be_in_viewport(timeout=5000)


def native_home_controls(page, rail):
    leading = page.locator('[data-shell-leading]')
    opener = leading.locator('[data-sidebar-opener]')
    new_chat = leading.get_by_role('button', name=re.compile(r'^(新建会话|New session)$', re.I))
    expect(page.locator('[data-sidebar-collapsed][data-animating]')).to_have_count(0)
    toolbar = leading.bounding_box()
    assert toolbar['x'] >= rail.bounding_box()['width'], toolbar
    assert 10 <= toolbar['y'] <= 12 and toolbar['height'] == 28, toolbar
    for control in (opener, new_chat):
        expect(control).to_be_in_viewport()
        control.click(trial=True)
    return opener, new_chat


def check_page_without_conversations(page, rail, heading):
    sidebar = page.locator('[class$="_sidebarCol"]')
    main = page.locator('[class$="_centerCol"]')
    expect(heading).to_be_visible()
    expect(sidebar).to_be_hidden()
    expect(page.locator('[data-shell-leading]')).to_be_hidden()
    assert abs(main.bounding_box()['x'] - rail.bounding_box()['width']) < 1
    assert page.locator('body').evaluate('e => e.scrollWidth <= e.clientWidth')


def check_rail_account(page, rail, *, open_menu=False):
    account = page.get_by_role('button', name=re.compile(r'^(Account menu|账号菜单)$'))
    expect(account).to_have_count(1)
    try:
        expect(account).to_be_in_viewport(ratio=1)
    except AssertionError:
        print(account.evaluate("""e => {
          const rows = [];
          for (let n = e; n && n !== document.body; n = n.parentElement) {
            const s = getComputedStyle(n), b = n.getBoundingClientRect();
            rows.push([n.className, n.getAttribute('data-slot'), b.x, b.y, b.width, b.height,
                       s.position, s.transform, s.overflow, s.visibility, s.opacity, n.inert]);
          }
          return rows;
        }"""), flush=True)
        raise
    box, column = account.bounding_box(), rail.bounding_box()
    assert column['x'] < box['x'] < box['x'] + box['width'] < column['x'] + column['width'], (box, column)
    assert 4 <= column['y'] + column['height'] - box['y'] - box['height'] <= 10, (box, column)
    assert not account.inner_text().strip()
    if open_menu:
        account.press('Enter')
        item = page.get_by_role('menuitem', name=re.compile(r'^(Settings|设置)'))
        expect(item).to_be_visible()
        item.click()
        dialog = page.get_by_role('dialog', name=re.compile(r'^(Settings|设置)$'))
        expect(dialog).to_be_visible()
        dialog.get_by_role('button', name=re.compile(r'^(Close|关闭)$')).click()
        expect(account).to_be_focused()


def check_shared_page_ui(page):
    rail = page.get_by_role('navigation', name='Alcor 应用导航')
    views = {'事务': '事务视图', '日程': '日历视图', '简报': None, '账单': '账单视图', '知识库': '知识库视图'}
    for width, theme in [(1130, 'light'), (390, 'dark')]:
        page.set_viewport_size({'width': width, 'height': 690})
        page.emulate_media(color_scheme=theme)
        page.wait_for_function('dark => document.body.hasAttribute("data-ds-dark-theme") === dark', arg=theme == 'dark')
        style = None
        for title, tab_name in views.items():
            rail.get_by_role('button', name=title, exact=True).click()
            heading = page.locator('.alcor-app-header').get_by_role('heading', name=title, exact=True)
            expect(heading).to_be_visible()
            current = heading.evaluate("""e => {
                const header = getComputedStyle(e.closest('header'));
                return [header.backgroundColor, header.paddingBlockStart, header.paddingInlineStart, getComputedStyle(e).fontSize];
            }""")
            if style is None:
                style = current
            assert current == style, (width, theme, title, current, style)
            assert page.locator('body').evaluate('e => e.scrollWidth <= e.clientWidth')
            if tab_name:
                tabs = page.get_by_role('tablist', name=tab_name, exact=True)
                expect(tabs).to_have_class(re.compile(r'\balcor-view-switch\b'))
                assert tabs.get_by_role('tab').first.bounding_box()['height'] == 28
        knowledge = page.get_by_role('tablist', name='知识库视图')
        knowledge.get_by_role('tab', name='文档').press('ArrowRight')
        expect(knowledge.get_by_role('tab', name='图谱')).to_have_attribute('aria-selected', 'true')
        expect(page.get_by_role('tabpanel', name='图谱')).to_be_visible()


def check_sidebar(page, home):
    page.set_viewport_size({'width': 1130, 'height': 690})
    rail = page.get_by_role('navigation', name='Alcor 应用导航')
    expect(rail).to_be_visible()
    expect(page.get_by_role('button', name=re.compile('切换使用模式'))).to_have_count(0)
    expect(rail.get_by_role('button', name='日志', exact=True)).to_have_count(0)
    home_button = rail.get_by_role('button', name='首页', exact=True)
    bear = rail.get_by_role('button', name='新建 Alcor 对话', exact=True)
    expect(bear).to_be_visible()
    assert bear.bounding_box()['y'] < home_button.bounding_box()['y']
    home_button.click()
    expect(page.locator('[data-composer-input]')).to_be_visible()
    target_id = seed_workspace_history(page, home)
    work = page.get_by_role('button', name='工作区', exact=True)
    header = page.locator('[data-sidebar-workspace-header]')
    tree = page.get_by_role('tree', name='会话')
    tasks = rail.get_by_role('button', name='事务', exact=True)
    calendar = rail.get_by_role('button', name='日程', exact=True)
    rail_box = page.get_by_role('complementary', name='Alcor', exact=True)
    workspace_box = header.locator('xpath=ancestor::*[contains(@class,"_sidebarCol")][1]')
    expect(work).to_have_attribute('aria-expanded', 'true')
    expect(home_button).to_have_attribute('aria-current', 'page')
    left, middle = [element.bounding_box() for element in [rail_box, workspace_box]]
    assert 0 <= left['x'] < 1 and abs(left['width'] - middle['x']) <= 1
    check_rail_account(page, rail_box)
    for theme in ['dark', 'light']:
        page.emulate_media(color_scheme=theme)
        page.wait_for_function('dark => document.body.hasAttribute("data-ds-dark-theme") === dark', arg=theme == 'dark')
        paint = '(el) => [getComputedStyle(el).backgroundImage, getComputedStyle(el).backgroundColor]'
        assert rail_box.evaluate(paint) == workspace_box.evaluate(paint), theme
        page.screenshot(path=str(desktop.ARTIFACTS / f'alcor-home-{theme}.png'), scale='css')
    tasks.click()
    heading = page.get_by_role('heading', name='事务', exact=True)
    check_page_without_conversations(page, rail_box, heading)
    home_button.click()
    expect(work).to_be_visible()
    page.locator('[data-sidebar-toggle]:visible').first.click()
    opener, new_chat = native_home_controls(page, rail_box)
    new_chat.click()
    expect(page.locator('[data-composer-input]')).to_be_visible()
    opener.click()
    expect(header).to_be_visible()
    list_area = page.locator('[data-sidebar-list-area]')
    def geometry():
        return list_area.evaluate('el=>({height:el.clientHeight, maxScrollTop:el.scrollHeight-el.clientHeight, scrollTop:el.scrollTop})')
    work.press('Space')
    expect(work).to_have_attribute('aria-expanded', 'false')
    expect(tree).to_be_hidden()
    for label in ['搜索会话', '视图选项', '添加工作区']:
        expect(header.get_by_role('button', name=label, exact=True)).to_be_in_viewport()

    page.reload()
    expect(work).to_have_attribute('aria-expanded', 'false')
    search = header.get_by_role('button', name='搜索会话', exact=True)
    for folded in (True, False):
        if work.get_attribute('aria-expanded') != str(not folded).lower():
            work.click()
        search.click()
        field = header.get_by_placeholder('搜索会话名称')
        field.fill('归档整理会话-00')
        expect(page.get_by_role('treeitem', name='归档整理会话-00')).to_be_visible()
        field.press('Escape')
    if work.get_attribute('aria-expanded') == 'false':
        work.click()
    expect(tree).to_be_visible()

    page.set_viewport_size({'width': 1130, 'height': 520})
    expect(tasks).to_be_visible()
    expect(calendar).to_be_visible()
    expect(work).to_be_in_viewport()
    footer = page.locator('[class$="_footArea"]').get_by_role('button', name=re.compile('^(更多|账号菜单|More|Account menu)$')).last
    expect(footer).to_be_in_viewport()
    old_workspace = tree.get_by_role('treeitem', name='测试工作区-00', exact=True)
    scroll_to(page, header, old_workspace)
    expect(work).to_be_in_viewport()
    expect(footer).to_be_in_viewport()
    print('520px workspace after wheel:', geometry(), flush=True)
    page.screenshot(path=str(desktop.ARTIFACTS / 'sidebar-short-open.png'), scale='css')
    scroll_to(page, header, tree.get_by_role('treeitem', name=re.compile(r'^测试工作区-17')), delta=-2400)
    expect(work).to_be_in_viewport()

    scroll_to(page, header, old_workspace)
    if old_workspace.get_attribute('aria-expanded') == 'false':
        old_workspace.click()
    session_row = tree.locator(f'[data-row-key="session:{target_id}"]')
    scroll_to(page, header, session_row)
    expect(work).to_be_in_viewport()
    page.screenshot(path=str(desktop.ARTIFACTS / 'sidebar-short-scrolled.png'), scale='css')
    print('520px after wheel:', geometry(), flush=True)
    session_row.click()
    expect(session_row).to_have_attribute('aria-selected', 'true')

    page.set_viewport_size({'width': 720, 'height': 620})
    expect(rail).to_be_in_viewport()
    calendar.click()
    calendar_heading = page.get_by_role('heading', name='日程', exact=True)
    check_page_without_conversations(page, rail_box, calendar_heading)
    page.keyboard.press('Meta+b')
    check_page_without_conversations(page, rail_box, calendar_heading)
    page.set_viewport_size({'width':390, 'height':620})
    check_page_without_conversations(page, rail_box, calendar_heading)
    check_rail_account(page, rail_box, open_menu=True)
    page.screenshot(path=str(desktop.ARTIFACTS / 'alcor-page-compact.png'), scale='css')
    page.set_viewport_size({'width':720, 'height':620})
    home_button.click()
    expect(page.locator('[data-composer-input]')).to_be_visible()
    opener, _ = native_home_controls(page, rail_box)
    opener.click()
    expect(work).to_be_in_viewport()
    check_rail_account(page, rail_box)
    work.click()
    expect(tree).to_be_hidden()
    work.click()
    expect(tree).to_be_visible()
    page.screenshot(path=str(desktop.ARTIFACTS / 'alcor-left-rail-drawer.png'), scale='css')
    page.keyboard.press('Escape')
    expect(page.locator('[data-shortcut-modal="sidebar"][aria-modal="true"]')).to_have_count(0)
    tasks.click()
    expect(page.get_by_role('heading', name='事务', exact=True)).to_be_visible()
    page.set_viewport_size({'width': 1130, 'height': 690})
    desktop.rpc(page, 'pluginManager/setBundleEnabled', {'name': '@starpickerr/dsh-alcor-secretary', 'enabled': False})
    expect(rail).to_have_count(0)
    expect(tree).to_be_visible()
    desktop.rpc(page, 'pluginManager/setBundleEnabled', {'name': '@starpickerr/dsh-alcor-secretary', 'enabled': True})
    expect(rail).to_be_visible()
    home_button.click()
    expect(tree).to_be_visible()


def main():
    desktop.verify_release()
    desktop.ARTIFACTS.mkdir(parents=True, exist_ok=True)
    pack = Path(os.environ.get('STELLA_SECRETARY_REVIEW_PACK', desktop.PACK)).resolve(strict=True)
    with ThreadingHTTPServer(('127.0.0.1', 0), Provider) as server, fresh_test_home('alcor-sidebar-sections-') as temporary, sync_playwright() as playwright:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        home = Path(temporary)
        desktop.environment(home)
        profile = home / 'dsh/profiles/desktop'
        profile.mkdir(parents=True)
        initialize_fresh(temporary, home / 'dsh', profile)
        (profile / 'package.json').write_text(json.dumps({
            'name': 'alcor-sidebar-check', 'private': True,
            'dsh': {'profile': {'bundles': ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']}},
        }))
        (profile / 'cordis.patch.yml').write_text(f"""- id: agent-default-model
  config:
    provider: synthetic
    model: sidebar
- id: llm-pi-ai
  config:
    providers:
      synthetic:
        api: openai-completions
        apiKeyEnv: SIDEBAR_TEST_KEY
        baseURL: http://127.0.0.1:{server.server_port}/v1
        models:
          - id: sidebar
            name: Sidebar test
            contextWindow: 32000
""")
        credential = home / 'dsh/.credentials.yaml'
        credential.write_text('version: 1\nrefs:\n  SIDEBAR_TEST_KEY: synthetic-test-key\n')
        credential.chmod(0o600)
        desktop.native_cli(home, 'sidebar-install', 'add', str(pack), '--ignore-scripts')
        try:
            with desktop.desktop(playwright, home, 'sidebar-sections') as (page, errors):
                check_sidebar(page, home)
                check_shared_page_ui(page)
                assert not errors, errors
        finally:
            server.shutdown()
    print('PASS: sidebar disclosure, persistence, workspace search, short-window scrolling and selection')


if __name__ == '__main__':
    main()
