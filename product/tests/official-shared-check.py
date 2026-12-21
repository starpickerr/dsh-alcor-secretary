"""Official dual-sidebar and shared-profile acceptance with disposable data only."""

import json
import re
from pathlib import Path

import official_desktop_check as d
from fresh_profile_fixture import fresh_test_home
from playwright.sync_api import (
    expect,
    sync_playwright,
)

d.ARTIFACTS.mkdir(parents=True, exist_ok=True)
d.verify_release()
with fresh_test_home("alcor-official-shared-") as temp, sync_playwright() as pw:
    home = Path(temp)
    d.environment(home)
    with d.desktop(pw, home, "baseline") as (page, errors):
        pass
    d.native_cli(home, "install", "add", str(d.PACK), "--ignore-scripts")
    fixture = home / "shared-panel-fixture"
    fixture.mkdir()
    (fixture / "package.json").write_text(
        json.dumps(
            {
                "name": "alcor-shared-panel-fixture",
                "version": "1.0.0",
                "type": "module",
                "exports": {
                    ".": "./index.js",
                    "./client": "./client.js",
                    "./package.json": "./package.json",
                },
                "dsh": {
                    "bundle": {"patch": "./cordis.patch.yml"},
                    "client": {
                        "platform": "web",
                        "inject": ["slots"],
                        "external": ["react"],
                    },
                },
            }
        )
    )
    (fixture / "cordis.patch.yml").write_text(
        "- insert:\n    - id: shared-panel-fixture\n      name: alcor-shared-panel-fixture\n"
    )
    (fixture / "index.js").write_text("export function apply() {}")
    (
        fixture / "client.js"
    ).write_text("""window.__ModuleLoader__.load({id:'alcor-shared-panel-fixture',factory(require){
      const React=require('react');return {inject:['slots','layout'],apply(ctx){
        const openAutomation = () => ctx.layout.selectPanel('alcor-schedules');
        window.addEventListener('alcor-fixture-open-automation', openAutomation);
        ctx.effect(() => () => window.removeEventListener('alcor-fixture-open-automation', openAutomation));
        ctx.slots.inject('sidebar.panellist',()=>ctx.slots.register({name:'sidebar.panellist',id:'shared-panel-fixture',label:()=> 'Ecosystem fixture'},()=>null));
        ctx.slots.inject('main',()=>ctx.slots.register({name:'main',key:'shared-panel-fixture'},()=>React.createElement('h1',null,'Shared ecosystem page')));
      }};}});""")
    d.native_cli(home, "fixture-install", "add", str(fixture), "--ignore-scripts")
    with d.desktop(pw, home, "shared") as (page, errors):
        expect(
            page.get_by_role("treeitem", name="默认工作区", exact=True)
        ).to_be_visible(timeout=30000)
        directory = home / "shared-workspace"
        directory.mkdir()
        workspace_request = {"request": {"path": str(directory)}}
        workspace = d.rpc(page, "workspace/create", workspace_request)["workspace"]
        created = d.rpc(page, "session/create", {
            "request": {"workspaceId": workspace["workspaceId"], "agentPreset": "alcor-briefing"},
        })
        assert created["sessionId"]
        rail = page.get_by_role("navigation", name="Alcor 应用导航", exact=True)
        expect(rail).to_be_visible()
        expect(rail.get_by_role('button', name='自动化', exact=True)).to_have_count(0)
        expect(page.get_by_role("button", name=re.compile("切换使用模式"))).to_have_count(0)
        tasks = rail.get_by_role("button", name="事务", exact=True)
        home_button = rail.get_by_role("button", name="首页", exact=True)
        tasks.focus()
        tasks.press("Enter")
        expect(page.get_by_role("heading", name="事务", exact=True)).to_be_visible()
        expect(tasks).to_have_attribute("aria-current", "page")
        workspace_tree = page.get_by_role("tree", name="会话", exact=True)
        expect(workspace_tree).to_be_hidden()
        home_button.click()
        for title in ("默认工作区", "shared-workspace"):
            expect(workspace_tree.get_by_role("treeitem", name=title, exact=True)).to_be_visible()
        existing = d.rpc(page, "workspace/create", workspace_request)
        assert (
            not existing["created"]
            and existing["workspace"]["workspaceId"] == workspace["workspaceId"]
        )
        native_task = d.rpc(page, 'schedule/create', {'request': {
            'title': 'Shared native fixture', 'prompt': 'Synthetic only',
            'timing': {'kind': 'at', 'at': '2099-01-01T00:00:00.000Z'},
            'target': {'kind': 'new_once'},
        }})
        page.evaluate("window.dispatchEvent(new Event('alcor-fixture-open-automation'))")
        expect(page.locator('.alcor-app-header').get_by_role('heading', name='自动化任务', exact=True)).to_be_visible()
        expect(page.get_by_text('Shared native fixture', exact=True)).to_be_visible()
        header = page.locator('.alcor-app-header')
        assert header.bounding_box()['height'] == 64
        expect(header.get_by_role('button', name='自动化范围')).to_have_count(0)
        header.get_by_role('button', name='刷新自动化', exact=True).click()
        scope = page.get_by_role('button', name='自动化范围', exact=True)
        scope.click()
        page.get_by_role('menuitem', name='仅显示 Alcor 任务', exact=True).click()
        expect(page.get_by_text('Shared native fixture', exact=True)).to_have_count(0)
        scope.click()
        page.get_by_role('menuitem', name='显示全部任务', exact=True).click()
        expect(page.get_by_text('Shared native fixture', exact=True)).to_be_visible()
        page.get_by_role('button', name='新建', exact=True).click()
        page.get_by_role('menuitem', name='每日简报', exact=True).click()
        expect(page.get_by_role('textbox', name='自动化任务名称', exact=True)).to_have_value('每日简报')
        expect(page.get_by_role('textbox', name='自动化任务内容', exact=True)).to_have_value('整理本机今日事务、日程和待处理账单，生成并保存今日简报，然后给我一段简短摘要。仅使用本机业务记录。')
        page.get_by_role('textbox', name='自动化任务名称', exact=True).fill('Shared Alcor template fixture')
        original_viewport = page.evaluate('({width:innerWidth,height:innerHeight})')
        page.set_viewport_size({'width': 1280, 'height': 540})
        zone = page.get_by_role('button', name=re.compile(r'^时区'))
        zone.evaluate("element => element.scrollIntoView({block:'center'})")
        zone_box = zone.bounding_box()
        assert 180 <= zone_box['y'] <= 420, zone_box
        zone.click()
        zone_menu = page.get_by_role('menu').filter(has=page.get_by_role('searchbox', name=re.compile('搜索 UTC')))
        expect(zone_menu).to_be_visible()
        page.screenshot(path=str(d.ARTIFACTS / 'alcor-automation-zone-small.png'), scale='css')
        menu_box = zone_menu.bounding_box()
        assert 0 <= menu_box['y'] and menu_box['y'] + menu_box['height'] <= 540, menu_box
        assert 0 <= menu_box['x'] and menu_box['x'] + menu_box['width'] <= 1280, menu_box
        page.keyboard.press('Escape')
        expect(zone_menu).to_have_count(0)
        expect(zone).to_be_focused()
        page.set_viewport_size(original_viewport)
        page.get_by_role('textbox', name='自动化任务名称', exact=True).scroll_into_view_if_needed()
        page.screenshot(path=str(d.ARTIFACTS / 'alcor-automation-template.png'), scale='css')
        page.get_by_role('button', name='创建', exact=True).click()
        expect(page.get_by_text('Shared Alcor template fixture', exact=True).first).to_be_visible()
        catalog = d.rpc(page, 'schedule/catalog')
        created = next(row for row in catalog if row['title'] == 'Shared Alcor template fixture')
        assert created['target']['create']['agentPreset'] == 'alcor'
        page.get_by_role('button', name='新建', exact=True).click()
        page.get_by_role('menuitem', name='手动创建', exact=True).click()
        expect(page.get_by_role('button', name='关闭创建页', exact=True)).to_be_visible()
        page.get_by_role('button', name='关闭创建页', exact=True).click()
        assert any(row['id'] == native_task['id'] for row in d.rpc(page, 'schedule/catalog'))
        home_button.click()
        page.get_by_role('button', name='自动化任务', exact=True).click()
        expect(page.get_by_text('Shared Alcor template fixture', exact=True)).to_be_visible()
        expect(page.get_by_text('Shared native fixture', exact=True)).to_be_visible()
        expect(page.get_by_role('button', name='自动化范围')).to_have_count(0)
        page.evaluate("window.dispatchEvent(new Event('alcor-fixture-open-automation'))")
        expect(page.get_by_role('button', name='自动化范围')).to_be_visible()
        home_button.click()
        d.check_settings(page)
        ecosystem = page.get_by_role("button", name="Ecosystem fixture", exact=True)
        expect(ecosystem).to_be_visible()
        expect(rail.get_by_role("button", name="Ecosystem fixture", exact=True)).to_have_count(0)
        page.screenshot(path=str(d.ARTIFACTS / "shared.png"))
        (d.ARTIFACTS / "shared-ax.txt").write_text(page.locator("body").aria_snapshot())
        tasks.click()
        gear = page.get_by_role("button", name="事务设置", exact=True)
        gear.click()
        expect(page.get_by_role("heading", name="事务设置", exact=True)).to_be_visible()
        expect(page.get_by_role("button", name="新建事务", exact=True)).to_have_count(0)
        page.get_by_role("button", name="返回事务", exact=True).click()
        expect(gear).to_be_focused()
        home_button.click()
        page.set_viewport_size({"width": 720, "height": 600})
        expect(rail).to_be_in_viewport()
        opener = page.locator('[data-sidebar-opener]')
        opener.click()
        expect(workspace_tree).to_be_in_viewport()
        page.keyboard.press("Escape")
        expect(page.locator('[data-shortcut-modal="sidebar"][aria-modal="true"]')).to_have_count(0)
        page.set_viewport_size({"width": 1280, "height": 900})
        ecosystem.click()
        expect(page.get_by_role("heading", name="Shared ecosystem page", exact=True)).to_be_visible()
        home_button.click()
        plugins = page.get_by_role("button", name="插件", exact=True)
        plugins.click()
        expect(page.get_by_role("heading", name="插件", exact=True)).to_be_visible()
        package = "@starpickerr/dsh-alcor-secretary"
        page.locator(f'[data-plugin-package="{package}"]').get_by_role("button", name=re.compile(r"^查看 ")).click()
        rows = page.locator(f'[data-plugin-detail="{package}"] [data-plugin-row]')
        expect(rows).to_have_count(3)
        for component in ("alcor-organizer", "alcor-secretary", "alcor-tools"):
            expect(rows.get_by_text(component, exact=True)).to_be_visible()
        expect(page.get_by_text("共 3 个 · 3 运行中", exact=True)).to_be_visible()
        page.screenshot(path=str(d.ARTIFACTS / "alcor-installed-components.png"))
        bundles = d.rpc(page, "pluginManager/listBundles")
        tasks.click()
        assert d.rpc(page, "pluginManager/listBundles") == bundles
        expect(workspace_tree).to_be_hidden()
        home_button.click()
        expect(workspace_tree.get_by_role("treeitem", name="shared-workspace", exact=True)).to_be_visible()
        for enabled in (False, True):
            result = d.rpc(page, 'pluginManager/setBundleEnabled', {'name':'@starpickerr/dsh-alcor-secretary','enabled':enabled})
            assert result['application'] == 'applied', result
            expect(rail).to_have_count(int(enabled))
            expect(ecosystem).to_be_visible()
            expect(workspace_tree).to_be_visible()
        page.evaluate("window.dispatchEvent(new Event('alcor-fixture-open-automation'))")
        expect(page.get_by_text('Shared native fixture', exact=True)).to_be_visible()
        assert not errors, errors
    with d.desktop(pw, home, "shared-restart") as (page, errors):
        expect(page.get_by_role("navigation", name="Alcor 应用导航")).to_be_visible()
        expect(page.get_by_role("treeitem", name="shared-workspace", exact=True)).to_be_visible()
        page.get_by_role("button", name="插件", exact=True).click()
        expect(page.get_by_role("heading", name="插件", exact=True)).to_be_visible()
        assert not errors, errors
    d.select_bundle(home, False)
    with d.desktop(pw, home, "disabled") as (page, errors):
        expect(page.get_by_role("navigation", name="Alcor 应用导航")).to_have_count(0)
        expect(page.get_by_role("treeitem", name="shared-workspace", exact=True)).to_be_visible()
        expect(page.get_by_role("button", name="Ecosystem fixture", exact=True)).to_be_visible()
        assert not errors, errors
print("PASS: official dual sidebar, shared workspace, settings, automation, restart and disabled recovery")
