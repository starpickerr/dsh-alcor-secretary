"""Disposable Dev installation and restart. Never pass daily data."""
from pathlib import Path
import re
import sys
from playwright.sync_api import expect, sync_playwright
from fresh_profile_fixture import fresh_test_home, initialize_fresh
import official_desktop_check as d


def check(page, phase):
    page.set_default_timeout(12000)
    page.set_viewport_size(dict(width=1200,height=820))
    nav = page.get_by_role('navigation',name='Alcor 应用导航')
    expect(nav).to_be_visible(timeout=16000)
    if phase=='backup':
        nav.get_by_role('button',name='知识库',exact=True).click()
        expect(page.get_by_role('button',name='添加资料',exact=True)).to_be_visible()
    dialog = d.settings(page)
    dialog.get_by_role('button',name='数据与存储',exact=True).click()
    panel = dialog.locator('section[aria-label="数据与存储"]')
    def button(name):
        return panel.get_by_role('button',name=name,exact=True)
    limit = panel.locator('select')
    expect(limit).to_be_visible()
    if phase=='backup':
        limit.select_option('16')
        expect(limit).to_have_value('16')
        button('创建备份').click()
        expect(button('恢复')).to_be_visible()
        limit.select_option('0')
        expect(limit).to_have_value('0')
        button('清理缓存').click()
        button('确认清理').click()
        expect(panel.get_by_text('已清理收件缓存',exact=False)).to_be_visible()
        button('恢复').click()
        button('确认重启时恢复').click()
        button('取消恢复').click()
        expect(panel.get_by_text('已取消恢复。')).to_be_visible()
        button('恢复').click()
        button('确认重启时恢复').click()
        expect(button('取消恢复')).to_be_visible()
    else:
        expect(panel.get_by_text('上次恢复已完成',exact=False)).to_be_visible()
        expect(limit).to_have_value('16')
        expect(button('恢复')).to_have_count(2)
    assert panel.evaluate('e=>e.scrollWidth<=e.clientWidth+1')
    page.screenshot(path=str(d.ARTIFACTS/(phase+'.png')),animations='disabled')
    dialog.get_by_role('button',name=re.compile(r'^(Close|关闭)$')).click()
    nav.get_by_role('button',name='知识库',exact=True).click()
    page.get_by_role('button',name='添加资料',exact=True).click()
    expect(page.get_by_role('menuitem',name='关联文件',exact=True)).to_be_visible()
    expect(page.get_by_role('menuitem',name='导入文件',exact=True)).to_be_visible()
    page.keyboard.press('Escape')
    expect(nav.get_by_role('button',name='邮件',exact=True)).to_be_visible()


def run(source):
    d.ARTIFACTS.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as pw, fresh_test_home('alcor-storage-') as tmp:
        home = Path(tmp)
        profile = home/'dsh/profiles/desktop'
        profile.mkdir(parents=True)
        initialize_fresh(tmp,home/'dsh',profile)
        for phase in ('install','backup','restore'):
            with d.desktop(pw,home,phase,dev_source=source,simulated=True) as (page,errors):
                if phase=='install':
                    d.install(page)
                else:
                    check(page,phase)
                assert not errors,errors


if __name__=='__main__':
    run(Path(sys.argv[1]))
