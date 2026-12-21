"""Install the actual archive. Seed only a disposable profile, never bypass a live chooser."""

import sys
from pathlib import Path

import official_desktop_check as d
from fresh_profile_fixture import fresh_test_home, initialize_fresh
from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(d.ROOT / "packages/dsh-alcor-secretary"))
from business.knowledge import Knowledge


def check(source):
    d.ARTIFACTS.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw, fresh_test_home("alcor-finder-") as tmp:
        home = Path(tmp)
        profile = home / "dsh/profiles/desktop"
        profile.mkdir(parents=True)
        initialize_fresh(tmp, home / "dsh", profile)
        scopes = []

        def record(req):
            if req.url.endswith("/alcorOrganizer/business"):
                data = req.post_data_json["payload"]["args"]["request"]
                if data.get("workspaceId"):
                    scopes.append(data["workspaceId"])

        for phase in ("install", "empty", "finder"):
            with d.desktop(pw, home, phase, dev_source=source, simulated=True) as (page, errors):
                page.set_default_timeout(16000)
                if phase == "install":
                    d.install(page)
                    continue
                page.on("request", record)
                page.set_viewport_size(dict(width=1200, height=820))
                nav = page.get_by_role("navigation", name="Alcor 应用导航")
                nav.get_by_role("button", name="知识库", exact=True).click()

                def button(label):
                    return page.get_by_role("button", name=label, exact=True)

                button("知识库设置").click()
                button("本机索引").click()
                dialog = page.get_by_role("dialog", name="本机索引")
                if phase == "empty":
                    expect(dialog.get_by_text("尚未添加来源")).to_be_visible()
                    assert scopes
                    page.keyboard.press("Escape")
                    button("返回知识库").click()
                    import zipfile

                    office = home / "课程.docx"
                    with zipfile.ZipFile(office, "w") as archive:
                        archive.writestr(
                            "word/document.xml", "<doc><p><t>第一讲</t></p><p><t>CS321X 中文示例</t></p></doc>"
                        )
                    page.locator('input[type=file][accept*=".docx"]').set_input_files(office)
                    page.get_by_role("dialog").get_by_role("button", name="保存", exact=True).click()
                    expect(page.get_by_role("dialog")).not_to_be_visible()
                    page.get_by_role("searchbox", name="搜索知识库").fill("CS321X")
                    button("文档 课程.docx").click()
                    expect(page.locator(".alcor-knowledge-reader")).to_contain_text("第 2 段")
                else:
                    expect(dialog.get_by_text("已扫描", exact=False)).to_be_visible()
                    dialog.locator("summary").click()
                    expect(button("课程讲义.md")).to_be_visible()
                    page.screenshot(animations="disabled", path=str(d.ARTIFACTS / "panel.png"))
                    page.keyboard.press("Escape")
                    button("返回知识库").click()
                    search = page.get_by_role("searchbox", name="搜索知识库")
                    search.fill("CS204X")
                    button("本机文件 课程讲义.md").click()
                    expect(page.locator(".alcor-finder mark")).to_contain_text("CS204X")
                    page.get_by_label("本机批注", exact=True).fill("下次复习")
                    button("保存批注").click()
                    expect(button("保存批注")).to_be_disabled()
                    page.screenshot(animations="disabled", path=str(d.ARTIFACTS / "source.png"))
                    page.set_viewport_size(dict(width=520, height=780))
                    if button("返回目录").is_visible():
                        button("返回目录").click()
                    button("知识库设置").click()
                    button("本机索引").click()
                    expect(dialog).to_be_visible()
                    assert dialog.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                    page.screenshot(animations="disabled", path=str(d.ARTIFACTS / "narrow.png"))
                    button("暂停").click()
                    expect(button("继续索引")).to_be_visible()
                    button("继续索引").click()
                    expect(button("暂停")).to_be_visible()
                    button("解除授权").click()
                    button("确认解除").click()
                    expect(button("重新授权")).to_be_visible()
                    page.keyboard.press("Escape")
                    button("返回知识库").click()
                    expect(page.get_by_text("没有找到匹配资料")).to_be_visible()
                assert not errors, errors
            if phase == "empty":
                files = home / "课件"
                files.mkdir()
                (files / "课程讲义.md").write_text("# 第一课\nCS204X 梯度下降法是优化算法。")
                (db,) = list(profile.rglob("knowledge.sqlite3"))
                k = Knowledge(db)
                try:
                    k.invoke(
                        "finder_add", dict(path=str(files.resolve()), folder=True), None, workspaceId=scopes[-1]
                    )
                finally:
                    k.close()
        print("PASS Finder desktop")


if __name__ == "__main__":
    check(Path(sys.argv[1]))
