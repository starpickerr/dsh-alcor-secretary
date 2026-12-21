"""Mac Dev acceptance. Supply the local package and an isolated artifacts directory."""

import argparse
import json
import runpy
import subprocess
import sys
import uuid
from datetime import date, timedelta
from contextlib import ExitStack
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
import official_desktop_check as d
from fresh_profile_fixture import fresh_test_home, initialize_fresh

d.APP = Path("/Applications/DeepSeek Harness.app")
m = runpy.run_path(str(Path(__file__).with_name("smart-mail-ui-check.py")))
pn = d.APP / "Contents/Resources/runtime/primary-runtime/dependencies/pnpm/bin/pnpm.cjs"


def install(stack, package):
    tmp = stack.enter_context(fresh_test_home("alcor-cards-check-"))
    h = Path(tmp)
    d.environment(h)
    p = h / "dsh/profiles/desktop"
    p.mkdir(parents=True)
    initialize_fresh(tmp, h / "dsh", p)
    deps = {"@starpickerr/dsh-alcor-secretary": "file:" + str(package)}
    (p / "package.json").write_text(
        json.dumps(
            {
                "name": "alcor-access-check",
                "private": True,
                "dsh": {"profile": {"bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", *deps]}},
                "dependencies": deps,
            }
        )
    )
    (p / "cordis.yml").write_text("[]\n")
    (p / "cordis.patch.yml").write_text("[]\n")
    (p / "pnpm-workspace.yaml").write_text(
        'packages: ["."]\nnodeLinker: hoisted\nautoInstallPeers: false\nstoreDir: '
        + str(Path.home() / "Library/pnpm/store")
        + "\n"
    )
    subprocess.run(["node", str(pn), "install", "--ignore-scripts", "--offline"], cwd=p, check=True)
    server = stack.enter_context(m["ThreadingHTTPServer"](("127.0.0.1", 0), m["Provider"]))
    m["configure_model"](h, p, server)
    stack.callback(server.shutdown)
    seed(p)
    return h


today = date.today()
previous = today.replace(day=1) - timedelta(days=1)


def seed(p):
    sys.path.insert(0, str(d.ROOT / "packages/dsh-alcor-secretary"))
    from business.worker import Business
    from business.briefing.domain.models import Briefing, BriefingItem, SourceItem

    service = Business(p / "alcor/business")
    service.source_group_settings(
        groups={"email": True, "alcor_tasks": True, "calendar_agenda": True}, expected_groups={}
    )
    db = service.briefing.store
    run_ids = {}

    def edition(day, hour, multi=False):
        key = "brf-" + day.isoformat()
        stamp = day.isoformat() + f"T{hour:02}:30:00+08:00"
        items = []
        mail = []
        windows = {}
        titles = [
            "完成本学期课程评教",
            "Security alert",
            "Security alert",
            "Security alert",
            "软件设计 · 领域模型 Lab",
            "提交要求更新",
            "GitHub Actions",
            "课程文件更新",
        ]
        summaries = [
            "还有 11 项评教未完成，请在查分前完成。",
            "新设备登录",
            "新增通行密钥",
            "启用身份验证器",
            "按附件要求提交领域模型，期末考试将在此基础上扩展。",
            "提交方式已更新",
            "自动构建已完成",
            "软件设计上传了参考文件",
        ]
        groups = [0, 1, 1, 1, 2, 2, 3, 4]
        link = "https://campus.example.org/courses/12/assignments/789"
        for i, (title, body) in enumerate(zip(titles, summaries)):
            source = ("elearning" if multi else "alcor_tasks") if i in (4, 7) else "email"
            account = (
                ("campus" if multi else "local")
                if source != "email"
                else ("box" + str(i % 4) if multi else "dev-local")
            )
            sid = f"{day}-{hour}-original-{i}"
            meta = {"recipients": "student" + str(i) + "@campus.example.edu"}
            if i == 4:
                meta = {
                    "course_name": "软件设计",
                    "submission_type": "上传文件",
                    "due_at": day.isoformat() + "T23:59:00+08:00",
                }
                body = (
                    "# 作业要求\n\n完成领域模型。\n\n## 期末考试说明\n\n阅读题目。\n\n## 附件\n\n[任务说明](https://example.invalid/lab)\n\n"
                    + "\n\n".join("说明 " + str(n) for n in range(35))
                )
            url = link if i == 4 else "https://example.invalid/" + str(i)
            entry = {
                "heading": "今日重点" if groups[i] < 3 else "其他动态",
                "position": groups[i] if groups[i] < 3 else groups[i] - 3,
                "text": [
                    "**考试前**　完成本学期课程评教",
                    "核对 Google 账号安全变更",
                    "软件设计 · 领域模型 Lab",
                    "自动构建已完成",
                    "课程文件更新",
                ][groups[i]],
            }
            name = (
                "email ("
                + ("a" * 65 if multi and i % 4 == 1 else "student" + str(i % 4))
                + "@campus.example.edu)"
                if source == "email"
                else "课程信息"
            )
            windows[account] = {
                "name": name,
                "source": source,
                "account_id": account,
                "start": day.isoformat() + "T00:00:00+08:00",
                "end": stamp,
            }
            items.append(
                BriefingItem(
                    id=f"{day}-card-{i}",
                    briefing_id=key,
                    source=source,
                    account_id=account,
                    source_item_id=sid,
                    source_id=f"message-{day}-{hour}-{i}",
                    thread_id="",
                    section="action" if i < 6 else "fyi",
                    status="undo",
                    score=90,
                    sender="Google" if title == "Security alert" else "课程通知",
                    title=title,
                    snippet=summaries[i],
                    occurred_at=stamp,
                    url=url,
                    sort_order=i,
                    created_at=stamp,
                    updated_at=stamp,
                    payload={**meta, "_briefing_entry": entry},
                )
            )
            db.upsert_source_item(
                SourceItem(
                    sid,
                    source,
                    account,
                    f"message-{day}-{hour}-{i}",
                    "",
                    items[-1].sender,
                    title,
                    summaries[i],
                    stamp,
                    url,
                    meta,
                    stamp,
                    stamp,
                )
            )
            mail.append(
                dict(
                    id=sid,
                    source=source,
                    account_id=account,
                    source_id=f"message-{day}-{hour}-{i}",
                    sender=items[-1].sender,
                    sender_email=f"notify{i}@example.org",
                    title=title,
                    snippet=summaries[i],
                    body=body,
                    metadata=meta,
                    category="selected",
                    occurred_at=stamp,
                    url=url,
                    decision={"summary": summaries[i]},
                )
            )
        body = "## 今日重点\n\n**考试前**　完成本学期课程评教\n\n核对 Google 账号安全变更\n\n软件设计 · 领域模型 Lab\n\n> **AI 建议**：先检查附件\n\n## 其他动态\n\n自动构建已完成\n\n课程文件更新"
        report = Briefing(
            key,
            "completed",
            ("晨间简报" if multi else "考前完成评教，核对 Google 账号安全变更")
            + (" · 上月" if day != today else ""),
            body,
            8,
            8,
            0,
            "",
            stamp,
            stamp,
            stamp,
            source_windows=windows,
            mail_snapshot_available=True,
        )
        run_ids[hour] = str(uuid.uuid4())
        db.save_snapshot(
            report,
            items,
            collection={"id": run_ids[hour], "window": {"previous": db.checkpoint(), "end": stamp}},
            trigger="scheduled" if multi else "manual",
            mail=mail,
        )
        service.briefing.actions.prepare({"items": items, "mail": mail})
        return key

    for day in [previous, today]:
        edition(day, 8, True)
        edition(day, 22)
    for i in (8, 11, 22, 23):
        stamp = today.isoformat() + f"T{i:02}:30:00+08:00"
        if i == 23:
            stamp = (today - timedelta(days=14)).isoformat() + "T10:00:00+08:00"
        phase = "failed" if i in (11, 23) else "completed"
        run = dict(
            requestId=run_ids.get(i, str(uuid.uuid4())),
            date=today.isoformat(),
            phase=phase,
            message="邮件连接超时" if phase == "failed" else "简报已保存",
            createdAt=stamp,
            updatedAt=stamp,
            completedSources=2,
            context={"trigger": "scheduled" if i == 8 else "manual"},
            submissions=[],
            collected=[],
            briefingId="brf-" + today.isoformat(),
        )
        service.briefing_runs.save(run, {})
    service.meta.close()


def panels(b, t):
    b.set_default_timeout(4500)
    b.set_viewport_size({"width": 1380, "height": 860})
    nav = b.get_by_role("navigation", name="Alcor 应用导航")
    nav.get_by_role("button", name="简报", exact=True).click()
    b.wait_for_timeout(1000)
    b.screenshot(path=str(t / "home.png"))
    a = b.locator(".alcor-edition")
    b.evaluate("""() => {
      const original = window.fetch
      window.briefingWrites = []
      window.fetch = function(url, options) {
        if (/alcorOrganizer/.test(String(url)) && /"(generate|configure_sources|authorize|startBriefing|fetch_messages)"/.test(options?.body || ''))
          window.briefingWrites.push(String(url))
        return original.call(this, url, options)
      }
    }""")

    cards = a.locator(".alcor-event-card")
    expect(cards).to_have_count(3)
    expect(a.get_by_text("简报生成失败",exact=True)).to_have_count(0)
    cards.nth(1).click()
    b.wait_for_timeout(250)
    b.screenshot(path=str(t / "side.png"))

    def button(label, owner=None):
        return (owner if owner is not None else b).get_by_role("button", name=label, exact=True)

    def nooverflow():
        b.wait_for_timeout(200)
        issues = a.evaluate(
            """e=>[...e.querySelectorAll('.br-scroll,.br-page,.br-panel,.br-doc-scroll,.br-batch,.br-accounts,.br-grid,.br-toolbar,.br-accounts span,.br-popup')].filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>[n.className,n.scrollWidth,n.clientWidth])"""
        )
        assert not issues, issues

    panel = a.locator(".br-panel")
    expect(panel.locator(".br-original")).to_have_count(3)
    for n in range(3):
        if n:
            panel.locator(".br-original button").nth(n).click()
        expect(panel.locator(".br-address")).to_contain_text("student" + str(n + 1) + "@campus.example.edu")
        expect(panel.locator("header a")).to_have_attribute("href", "https://example.invalid/" + str(n + 1))
    button("下一件").click()
    expect(panel.locator("[role=tab]")).to_have_count(2)
    expect(panel.locator("footer")).to_contain_text("3 / 5")
    panel.locator("[role=tab]").last.click()
    expect(panel.locator(".br-document")).to_contain_text("提交方式已更新")
    panel.locator("[role=tab]").last.press("ArrowLeft")
    expect(panel.locator(".br-document")).to_contain_text("期末考试说明")
    expect(panel.locator("header a")).to_have_attribute(
        "href", "https://campus.example.org/courses/12/assignments/789"
    )
    panel.locator(".br-doc-scroll").evaluate("e=>e.scrollTop=400")
    assert panel.locator(".br-doc-scroll").evaluate("e=>e.scrollTop>0")
    expect(panel.locator("footer")).to_be_in_viewport()
    nooverflow()
    button("全屏").click()
    expect(panel).to_have_attribute("role", "dialog")
    b.keyboard.press("Escape")
    expect(panel).to_have_attribute("role", "region")
    b.keyboard.press("Escape")
    expect(panel).to_have_count(0)
    expect(cards.nth(2)).to_be_focused()
    cards.first.click()
    button("批量处理").click()
    expect(panel).to_have_count(0)
    expect(cards).to_have_count(5)
    expect(button("建立事务")).to_be_disabled()
    cards.nth(1).click()
    cards.last.press("Space")
    expect(a.locator(".br-batch")).to_contain_text("已选 2 件")
    expect(a.locator(".alcor-event-number")).to_have_count(0)
    a.get_by_role("checkbox", name="全选").check()
    expect(a.locator(".br-batch")).to_contain_text("已选 5 件")
    b.screenshot(path=str(t / "batch.png"))
    b.keyboard.press("Escape")
    expect(cards).to_have_count(3)
    a.locator(".br-other").click()
    assert a.locator(".alcor-event-number").all_inner_texts() == ["01", "02", "03", "04", "05"]
    button("批量处理").click()
    button("取消选择").click()
    expect(cards).to_have_count(5)
    print("reading, email, tabs, panel and selection passed")
    button("选择简报日期").click()
    b.screenshot(path=str(t / "calendar.png"))
    button("上个月").click()
    expect(button((previous - timedelta(days=1)).isoformat())).to_be_disabled()
    button(previous.isoformat()).click()
    expect(a.locator("h2")).to_contain_text("上月")
    button("选择简报日期").click()
    button("回到今天").click()
    expect(a.locator("h2")).not_to_contain_text("上月")
    button("批量处理").click()
    cards.first.click()
    button("选择生成时间").click()
    times = a.locator(".br-times button")
    expect(times).to_have_count(2)
    expect(times.last).to_contain_text("5 件事项")
    b.screenshot(path=str(t / "times.png"))
    times.last.click()
    expect(a.locator("h2")).to_contain_text("晨间简报")
    expect(a.locator(".br-batch")).to_have_count(0)
    a.locator(".br-summary").click()
    expect(a.locator(".br-accounts-toggle")).to_contain_text("4 个账号")
    a.locator(".br-accounts-toggle").click()
    expect(a.locator(".br-accounts span")).to_have_count(4)
    nooverflow()
    b.screenshot(path=str(t / "stats.png"))
    cards.nth(2).click()
    expect(panel.locator("[role=tab]").first).to_contain_text("eLearning")
    expect(panel.locator("header a")).to_contain_text("打开课程页面")
    nooverflow()
    b.screenshot(path=str(t / "course.png"))
    button("关闭原文详情").click()
    b.set_viewport_size({"width": 486, "height": 730})
    nooverflow()
    b.screenshot(path=str(t / "slim.png"))
    cards.nth(2).scroll_into_view_if_needed()
    before = a.locator(".br-scroll").evaluate("e=>e.scrollTop")
    cards.nth(2).click()
    expect(panel).to_have_attribute("role", "dialog")
    nooverflow()
    b.screenshot(path=str(t / "slim-panel.png"))
    b.keyboard.press("Escape")
    expect(cards.nth(2)).to_be_focused()
    assert abs(a.locator(".br-scroll").evaluate("e=>e.scrollTop") - before) < 2
    button("选择生成时间").click()
    times.first.click()
    expect(a.locator("h2")).not_to_contain_text("晨间简报")
    button("批量处理").click()
    cards.last.click()
    expect(a.locator(".br-batch")).to_be_in_viewport()
    nooverflow()
    b.screenshot(path=str(t / "slim-batch.png"))
    b.keyboard.press("Escape")
    assert b.evaluate("window.briefingWrites.length") == 0
    print("history, stats and narrow passed")
    b.set_viewport_size({"width": 1380, "height": 860})
    button("简报设置").click()
    b.get_by_role("tab", name="运行记录").click()
    logs = b.locator(".br-log li")
    expect(logs).to_have_count(3)
    button("失败").click()
    expect(logs).to_have_count(1)
    logs.first.locator(".br-log-row").click()
    expect(logs.locator(".alcor-run-detail")).to_contain_text("邮件连接超时")
    b.get_by_label("时间范围", exact=True).select_option("30")
    expect(logs).to_have_count(2)
    button("成功").click()
    expect(logs).to_have_count(2)
    b.get_by_label("时间范围", exact=True).select_option("30")
    logs.last.locator(".br-log-row").click()
    b.screenshot(path=str(t / "logs.png"))
    button("查看简报").click()
    expect(a.locator("h2")).to_contain_text("晨间简报")
    print("logs passed")
    button("选择生成时间").click()
    times.first.click()
    button("批量处理").click()
    cards.nth(1).click()
    expect(a.locator(".br-batch")).to_contain_text("已选 1 件")
    button("建立事务").click()

    expect(a).to_contain_text("已建立 1 件事务")
    rows = d.rpc(
        b,
        "alcorOrganizer/business",
        {"request": {"domain": "tasks", "method": "list_todos", "arguments": {}}},
    )
    assert sum(row["title"] == "核对 Google 账号安全变更" for row in rows) == 1
    b.screenshot(path=str(t / "created.png"))
    button("批量处理").click()
    expect(cards.nth(1)).to_be_disabled()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("package", type=Path)
    parser.add_argument("artifacts", type=Path)
    parser.add_argument(
        "--dev-source", type=Path, default=Path.home() / ".local/share/DSH-Dev/src-verified/apps/desktop"
    )
    args = parser.parse_args()
    d.ARTIFACTS = args.artifacts
    d.ARTIFACTS.mkdir(exist_ok=True, parents=True)
    with sync_playwright() as pw, ExitStack() as stack:
        home = install(stack, args.package.resolve(strict=True))
        with d.desktop(pw, home, "briefing-cards", dev_source=args.dev_source, simulated=True) as (
            page,
            errors,
        ):
            page.locator(".alcor-app-rail").first.wait_for(timeout=38000)
            try:
                panels(page, args.artifacts)
            except Exception:
                page.screenshot(path=str(args.artifacts / "failure.png"))
                raise
            assert not errors, errors
            print("PASS: saved editions, grouped evidence, keyboard, details, history and single task")
