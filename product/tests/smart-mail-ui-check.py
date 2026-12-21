"""Mac desktop smoke test with disposable DSH state, simulated EventKit and local model."""

import argparse
import json
from pathlib import Path
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import expect, sync_playwright
from fresh_profile_fixture import fresh_test_home, initialize_fresh
import official_desktop_check as d


class Provider(BaseHTTPRequestHandler):
    calls = []
    referenced = False

    def log_message(self, *args):
        pass

    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        blob = json.dumps(data["messages"], ensure_ascii=False)
        assert not data.get("tools")
        assert "PRIVATE" not in blob
        if "引用邮件的数字索引" in blob:
            operation = "search"
            response = {"text": "复盘需要在今天确认。", "references": [0]}
        elif "一句简洁" in blob:
            operation = "summary"
            response = {"text": "林然请你在 18:00 前确认能否参加提前到 09:00 的复盘。"}
        elif "只返回改写" in blob:
            operation = "revise"
            response = {"text": "恐怕无法参加。"}
        elif "按用户的要求写邮件" in blob:
            operation = "draft"
            response = {
                "text": "林然你好，周二九点我不方便参加。改到 10:30 是否方便？",
                "subject": "商量周二复盘时间",
            }
        elif "核对收件人" in blob:
            operation = "review"
            response = {"text": "请确认会议时间。"}
        else:
            operation = "other"
            response = {"text": "合成回答"}
        if operation == "draft" and "尚未完成" in blob:
            assert all(term in blob for term in ("SAMPLEMAIL", "PDF 报告", "slots"))
            Provider.referenced = True
        Provider.calls.append(operation)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for choice in [
            {"delta": {"role": "assistant"}, "finish_reason": None},
            {"delta": {"content": json.dumps(response, ensure_ascii=False)}, "finish_reason": None},
            {"delta": {}, "finish_reason": "stop"},
        ]:
            data = {
                "id": "mail-test",
                "object": "chat.completion.chunk",
                "created": 1,
                "model": "synthetic",
                "choices": [{"index": 0, **choice}],
            }
            self.wfile.write(("data: " + json.dumps(data) + "\n\n").encode())
        self.wfile.write(b"data: [DONE]\n\n")
        self.wfile.flush()


def configure_model(home, profile, server):
    threading.Thread(target=server.serve_forever, daemon=True).start()
    (profile / "cordis.patch.yml").write_text(f"""- id: agent-default-model
  config:
    provider: synthetic
    model: synthetic
- id: llm-pi-ai
  config:
    providers:
      synthetic:
        api: openai-completions
        apiKeyEnv: ALCOR_SYNTHETIC_KEY
        baseURL: http://127.0.0.1:{server.server_port}/v1
        models:
          - id: synthetic
            name: Synthetic
            contextWindow: 32000
            maxTokens: 4096
            input: [text]
""")
    credential = home / "dsh/.credentials.yaml"
    credential.write_text("version: 1\nrefs:\n  ALCOR_SYNTHETIC_KEY: synthetic-test-key\n")
    credential.chmod(0o600)


def exercise(page, phase):
    page.set_default_timeout(12000)
    nav = page.get_by_role("navigation", name="Alcor 应用导航")
    expect(nav).to_be_visible(timeout=14000)

    def shot(name):
        page.screenshot(path=str(d.ARTIFACTS / (phase + "-" + name + ".png")), animations="disabled")

    def go(name):
        nav.get_by_role("button", name=name, exact=True).click()

    def size(w, h=820):
        page.set_viewport_size({"width": w, "height": h})
        page.wait_for_timeout(450)

    accounts = d.rpc(page, "alcorMail/state", {"request": {}})["accounts"]
    assert {row["user"] for row in accounts} == {"dev@example.invalid", "study@example.invalid"}
    assert all(not row.get("smtp_host") for row in accounts)
    size(1360, 890)

    def btn(name):
        return page.get_by_role("button", name=name, exact=True)

    def field(name):
        return page.get_by_label(name, exact=True)

    def row(name):
        return page.locator(".mail-row").filter(has_text=name).first

    accounts_nav = page.get_by_role("navigation", name="切换邮箱")

    def switch(name):
        accounts_nav.get_by_role("button", name=name).click()

    go("邮件")
    expect(btn("回复")).to_be_visible(timeout=12500)
    if phase=="inbox":
        btn("邮箱设置").click()
        expect(page.get_by_role("heading",name="邮箱设置",exact=True)).to_be_visible()
        expect(page.get_by_text("账号由正式版管理",exact=False)).to_be_visible()
        page.get_by_role("tab", name="邮件 AI", exact=True).click()
        expect(field("邮件 AI 模型")).to_be_visible()
        expect(page.get_by_role("checkbox", name=re.compile("本次自动总结"))).not_to_be_checked()
        page.get_by_role("tab", name="邮箱", exact=True).click()
        expect(field("邮件 AI 模型")).not_to_be_visible()
        btn("返回邮件").click()
        expect(btn("邮箱设置")).to_be_focused()
    switch("所有邮箱")
    expect(row("周二复盘时间调整")).to_be_visible()
    expect(row("DEV · 会议提醒")).to_be_visible()
    expect(row("周二复盘时间调整")).to_contain_text("study@example.invalid")
    shot("accounts")
    btn("写邮件").click()
    expect(page.get_by_role("group", name="选择发件邮箱").get_by_role("button")).to_have_count(2)
    page.keyboard.press("Escape")
    field("搜索邮件或询问 Alcor").fill("复盘时间")
    page.locator(".mail-result").first.click()
    expect(btn("所有邮箱")).to_have_attribute("aria-pressed","true")
    expect(page.locator(".mail-recipient")).to_contain_text("study@example.invalid")
    btn("收起账号栏").click()
    expect(btn("展开账号栏")).to_be_visible()
    btn("展开账号栏").click()
    for name in ["账号栏宽度","邮件列表宽度"]:
        divider = page.get_by_role("separator",name=name)
        width = int(divider.get_attribute("aria-valuenow"))
        divider.press("ArrowRight")
        expect(divider).to_have_attribute("aria-valuenow",str(width+12))
        box = divider.bounding_box()
        x, y = box["x"] + 4, box["y"] + 140
        page.mouse.move(x,y)
        page.mouse.down()
        page.mouse.move(x-12,y,steps=4)
        page.mouse.up()
        expect(divider).to_have_attribute("aria-valuenow",str(width))
    btn("搜索邮箱").click()
    account_search = page.get_by_role("searchbox", name="搜索邮箱", exact=True)
    account_search.fill("example.invalid")
    account_search.press("ArrowDown")
    expect(accounts_nav.locator('[data-highlight]')).to_have_attribute("aria-label", "study@example.invalid")
    account_search.press("ArrowUp")
    expect(accounts_nav.locator('[data-highlight]')).to_have_attribute("aria-label", "dev@example.invalid")
    account_search.press("ArrowDown")
    account_search.press("Enter")
    expect(btn("study@example.invalid")).to_have_attribute("aria-pressed","true")
    expect(page.get_by_role("heading", name="周二复盘时间调整")).to_be_visible()
    tabs = page.get_by_role("group", name="邮件视图")

    def check_centers():
        header = page.locator(".mail-workspace > .alcor-app-header")
        title = header.get_by_role("heading", name="邮件", exact=True).bounding_box()
        for name in ("刷新邮件", "邮箱设置", "写邮件"):
            action = header.get_by_role("button", name=name, exact=True).bounding_box()
            assert abs(action["y"] + action["height"]/2 - title["y"] - title["height"]/2) < 2
        bar = page.get_by_role("group", name="邮件筛选与搜索")
        top = header.bounding_box()
        assert abs(top["y"] + top["height"] - bar.bounding_box()["y"]) < 1
        filters = tabs.bounding_box()
        search = bar.get_by_role("searchbox").bounding_box()
        assert filters["x"] + filters["width"] <= search["x"]
        assert abs(search["y"] + search["height"]/2 - filters["y"] - filters["height"]/2) < 2
        assert bar.evaluate("el => el.scrollWidth <= el.clientWidth")
        boxes = tabs.get_by_role("button").evaluate_all("""buttons => buttons.map(button => {
            const box = button.getBoundingClientRect()
            const label = button.querySelector("span").getBoundingClientRect()
            return [box.width, box.top, (label.left + label.right - box.left - box.right) / 2,
                    (label.top + label.bottom - box.top - box.bottom) / 2, button.scrollWidth - button.clientWidth]
        })""")
        for width, top, x, y, overflow in boxes:
            assert abs(width - boxes[0][0]) < 1 and top == boxes[0][1], boxes
            assert abs(x) < 1 and abs(y) < 1 and overflow == 0, boxes

    expect(tabs.get_by_role("button")).to_have_text(["全部", "未读", "附件", "已回复", "草稿"])
    expect(tabs.get_by_role("button", name="全部")).to_have_attribute("aria-pressed","true")
    check_centers()
    tabs.get_by_role("button", name="未读").click()
    expect(row("周二复盘时间调整")).to_have_count(0)
    expect(row("回复：课程报告")).to_be_visible()
    tabs.get_by_role("button", name="附件").click()
    expect(page.get_by_text("没有带附件的邮件", exact=True)).to_be_visible()
    tabs.get_by_role("button", name="已回复").click()
    expect(page.get_by_text("没有已回复的邮件", exact=True)).to_be_visible()
    check_centers()
    tabs.get_by_role("button", name="草稿").click()
    check_centers()
    tabs.get_by_role("button", name="全部").click()
    page.wait_for_timeout(380)
    shot("inbox")
    if phase == "inbox":
        btn("回复").click()
        field("正文").fill("你好。\n不能参加。\n谢谢。")
        field("正文").press("ControlOrMeta+a")
        field("写作要求").fill("委婉一点")
        page.locator("input[type=file][aria-label=选择附件]").set_input_files(
            {"name": "摘要.txt", "mimeType": "text/plain", "buffer": b"hello"}
        )
        expect(btn("移除附件 摘要.txt")).to_be_visible()
        shot("reply")
        btn("收起 AI 写作").click()
        btn("收起邮件列表").click()
        expect(field("正文")).to_have_value("你好。\n不能参加。\n谢谢。")
        shot("focused")
        switch("dev@")
        expect(btn("回复")).to_be_visible()
        btn("写邮件").click()
        field("主题").fill("另一个账号")
        field("正文").fill("请阅附件。验证码 000000。")
        btn("发送前检查").click()
        review = page.get_by_role("dialog")
        expect(review).to_contain_text("dev@example.invalid")
        expect(review).to_contain_text("未配置 SMTP")
        expect(review).to_contain_text("还没有添加文件")
        expect(btn("确认发送")).to_be_disabled()
        shot("review")
        btn("返回编辑").click()
        switch("study@")
        expect(field("主题")).to_have_value("Re: 周二复盘时间调整")
        expect(field("收件人")).to_have_value("lin@example.invalid")
        expect(btn("移除附件 摘要.txt")).to_be_visible()
        btn("AI 写作").click()
        expect(field("写作要求")).to_have_value("委婉一点")
        size(620, 820)
        expect(btn("展开账号栏")).to_be_visible()
        expect(field("正文")).to_be_visible()
        btn("AI 写作").click()
        expect(field("写作要求")).to_be_visible()
        shot("narrow")
        btn("收起 AI 写作").click()
        btn("收起草稿").click()
        btn("展开邮件列表").click()
        shot("drawer")
        check_centers()
        row("电子发票").click()
        expect(btn("记一笔")).to_be_enabled()
        size(500)
        check_centers()
        search = field("搜索邮件或询问 Alcor")
        page.keyboard.press("Meta+k")
        expect(search).to_be_focused()
        assert search.bounding_box()["width"] > 200
        search.press("Escape")
        check_centers()
        size(1280, 900)
        btn("记一笔").click()
        expect(field("金额")).to_have_value("73")
        btn("查看全部币种和记录").click()
        btn("仅看匹配记录").click()
        shot("invoice")
        btn("保存账单").click()
        expect(btn("查看账单")).to_be_visible()
        btn("查看账单").click()
        expect(btn("返回来源邮件")).to_be_visible()
        btn("返回来源邮件").click()
        expect(page.get_by_role("heading", name="电子发票已开具")).to_be_visible()
        expect(btn("查看账单")).to_be_visible()
        return
    btn("回复").click()
    expect(btn("移除附件 摘要.txt")).to_be_visible()
    expect(field("写作要求")).to_have_value("委婉一点")
    expect(field("正文")).to_have_value("你好。\n不能参加。\n谢谢。")
    field("邮件 AI 模型").select_option(label="Synthetic · synthetic", timeout=2000)
    field("正文").fill("你好。\n不能参加。\n谢谢。")
    field("正文").evaluate(
        "(el)=>{el.focus();el.setSelectionRange(4,9);el.dispatchEvent(new Event('select',{bubbles:true}))}"
    )
    field("写作要求").fill("委婉一点")
    expect(page.locator(".mail-ask")).to_contain_text("仅修改选区")
    btn("生成建议").click()
    expect(btn("替换选区")).to_be_visible(timeout=6500)
    expect(field("正文")).to_have_value("你好。\n不能参加。\n谢谢。")
    btn("换一版").click()
    expect(btn("替换选区")).to_be_enabled()
    shot("selected")
    btn("替换选区").click()
    expect(field("正文")).to_have_value("你好。\n恐怕无法参加。\n谢谢。")
    btn("撤销改写").click()
    expect(field("正文")).to_have_value("你好。\n不能参加。\n谢谢。")
    btn("收起草稿").click()
    btn("写邮件").click()
    field("写作要求").fill("给林然写信，商量改时间")
    btn("生成建议").click()
    expect(btn("采用建议")).to_be_visible()
    expect(field("收件人")).to_have_value("")
    btn("采用建议").click()
    expect(field("收件人")).to_have_value("lin@example.invalid")
    expect(field("主题")).to_have_value("商量周二复盘时间")
    btn("发送前检查").click()
    btn("让 AI 复核").click()
    expect(page.get_by_role("dialog")).to_contain_text("请确认会议时间")
    btn("返回编辑").click()
    btn("收起草稿").click()
    field("搜索邮件或询问 Alcor").fill("今天要做什么？")
    field("搜索邮件或询问 Alcor").press("Enter")
    expect(page.locator(".mail-answer")).to_contain_text("复盘需要在今天确认。")
    shot("answer")
    page.locator(".mail-result").first.click()
    btn("邮箱设置").click()
    page.get_by_role("tab", name="邮件 AI", exact=True).click()
    page.get_by_role("checkbox", name=re.compile("本次自动总结")).check()
    btn("返回邮件").click()
    expect(page.locator(".mail-summary")).to_contain_text("AI 总结")
    assert {"revise", "draft", "review", "search", "summary"}.issubset(Provider.calls)
    btn("关联事务").click()
    expect(btn("新建并关联事务")).to_be_visible()
    shot("todo")
    btn("新建并关联事务").click()
    expect(page.get_by_role("button", name=re.compile("查看事务"))).to_be_visible(timeout=5000)
    btn("关联日程").click()
    field("开始").fill("2026-12-22T09:00")
    field("结束").fill("2026-12-22T09:30")
    btn("新建并关联日程").click()
    event = page.get_by_role("button", name=re.compile("^原日程"))
    expect(event).to_be_visible(timeout=6000)
    event.click()
    expect(btn("确认更新")).to_be_disabled()
    field("开始").fill("2026-12-22T10:30")
    field("结束").fill("2026-12-22T11:00")
    page.get_by_role("checkbox", name=re.compile("对方已确认")).check()
    shot("calendar")
    btn("确认更新").click()
    expect(event).to_contain_text("10:30", timeout=6500)
    page.get_by_role("button", name=re.compile("查看事务")).click()
    page.wait_for_timeout(1200)
    shot("task-link")
    expect(page.locator(".alcor-calendar-record-panel")).to_be_visible(timeout=5000)
    expect(page.locator(".alcor-calendar-record-panel")).to_contain_text("周二复盘时间调整")
    go("知识库")
    directory = page.get_by_role("navigation", name="知识库目录")
    directory.get_by_role("group", name="目录操作", exact=True).get_by_role(
        "button", name="新建文件", exact=True
    ).click()
    dialog = page.get_by_role("dialog")
    dialog.get_by_label("标题", exact=True).fill("合成讨论资料")
    dialog.get_by_label("笔记", exact=True).fill("讨论代号 SAMPLEMAIL。")
    dialog.get_by_role("button", name="保存", exact=True).click()
    expect(dialog).not_to_be_visible(timeout=5000)
    go("邮件")
    expect(btn("回复")).to_be_visible(timeout=6500)
    btn("回复").click()
    field("正文").fill("")
    field("邮件 AI 模型").select_option(label="Synthetic · synthetic")
    btn("参考资料").click()
    field("查找参考资料").fill("课程报告")
    page.locator(".mail-excerpts input").first.check()
    field("参考来源").select_option("task")
    expect(page.locator(".mail-excerpts")).to_contain_text("尚未完成")
    page.locator(".mail-excerpts input").first.check()
    field("参考来源").select_option("library")
    field("查找参考资料").fill("SAMPLEMAIL")
    expect(page.locator(".mail-excerpts")).to_contain_text("SAMPLEMAIL", timeout=6500)
    page.locator(".mail-excerpts input").first.check()
    shot("refs")
    btn("完成选择").click()
    field("写作要求").fill("周二改时间")
    page.get_by_role("checkbox", name="参考空闲时段").check()
    btn("生成建议").click()
    expect(btn("采用建议")).to_be_visible(timeout=5000)
    btn("采用建议").click()
    assert "林然" in field("正文").input_value()

    assert Provider.referenced
    btn("收起草稿").click()
    page.get_by_role("button", name=re.compile("查看事务")).click()
    panel = page.locator(".alcor-calendar-record-panel")
    panel.get_by_role("button", name="标为已完成", exact=True).click()
    expect(panel.get_by_role("button", name="标为已完成", exact=True)).not_to_be_visible()
    go("邮件")
    expect(page.get_by_role("button", name=re.compile("事务已完成"))).to_be_visible(timeout=7000)
    event.click()
    btn("打开原日程").click()
    expect(page.locator(".alcor-timed-event").filter(has_text="周二复盘时间调整")).to_be_visible(
        timeout=7000
    )
    shot("rescheduled")


def reactivate(page):
    # Keep the same renderer. A successful Host response can precede a stalled
    # client teardown, leaving all Alcor navigation missing on the next enable.
    nav = page.get_by_role("navigation", name="Alcor 应用导航")
    mail = nav.get_by_role("button", name="邮件", exact=True)
    expect(mail).to_be_visible(timeout=14000)
    for _ in range(2):
        for enabled in (False, True):
            result = d.rpc(page, "pluginManager/setBundleEnabled", {
                "name": "@starpickerr/dsh-alcor-secretary", "enabled": enabled,
            })
            assert result["application"] == "applied", result["application"]
            expect(nav).to_have_count(int(enabled), timeout=12000)
            if enabled:
                # The rail may have mounted before the mail Remote was ready.
                # Confirm Host state without refocusing or refreshing the page.
                assert d.rpc(page, "alcorMail/visible", {"request": {}}) is True
                expect(mail).to_be_visible(timeout=12000)


def run(source):
    if source is None:
        d.verify_release()
    d.ARTIFACTS.mkdir(parents=True, exist_ok=True)
    assert d.PACK.is_file()
    with (
        sync_playwright() as pw,
        fresh_test_home("alcor-mail-") as tmp,
        ThreadingHTTPServer(("127.0.0.1", 0), Provider) as server,
    ):
        home = Path(tmp)
        profile = home / "dsh/profiles/desktop"
        profile.mkdir(parents=True)
        initialize_fresh(tmp, home / "dsh", profile)
        configure_model(home, profile, server)
        try:
            with d.desktop(pw, home, "install", dev_source=source, simulated=True) as (page, errors):
                result = d.rpc(
                    page,
                    "pluginManager/installBundle",
                    {"spec": str(d.PACK), "options": {"saveExact": True}},
                )
                assert result["application"] in ["applied", "restart-required"]
                assert not errors, errors
            for phase in ("inbox", "restore"):
                with d.desktop(pw, home, phase, dev_source=source, simulated=True) as (page, errors):
                    if phase == "restore":
                        reactivate(page)
                    exercise(page, phase)
                    assert not errors, errors
            print("Passed simulated mailbox, restart, reactivation, writing, review, links and navigation")
        finally:
            server.shutdown()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("desktop_source", nargs="?", type=Path, help="Verified Mac Dev apps/desktop. Omit for the pinned official app.")
    run(parser.parse_args().desktop_source)
