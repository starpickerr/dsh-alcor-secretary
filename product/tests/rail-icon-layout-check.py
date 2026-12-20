"""Measure the desktop update action without requiring a pending DSH upgrade."""
from pathlib import Path

from playwright.sync_api import sync_playwright


def check(page):
    # DSH wraps its 14px icon in a fixed grid and puts the status text beside it.
    page.set_content("""
      <style>
        .host_icon {display:grid;place-items:center;width:14px;height:14px}
        .host_indicator {border:1px solid;grid-template-columns:14px max-content;column-gap:4px}
      </style>
      <div>
        <div data-shell-overlay><aside class="alcor-app-rail">
          <button class="alcor-collapsed-update"><svg width="18" height="18"></svg></button>
        </aside></div>
        <div data-slot="sidebar.settings"><div class="host_triggerRow">
          <button class="host_indicator" aria-disabled="false">
            <span class="host_icon" aria-hidden="true"><svg width="14" height="14"></svg></span>
            <span>新版本</span>
          </button>
        </div></div>
      </div>
    """)
    page.add_style_tag(path=Path(__file__).resolve().parents[2] / 'packages/dsh-alcor-secretary/src/shared-sidebar.css')
    for width, button in [(1280, '.host_indicator'), (650, '.alcor-collapsed-update')]:
        page.set_viewport_size({'width': width, 'height': 720})
        if width == 650:
            page.locator('.host_triggerRow').evaluate("row => row.className = 'host_railRow'")
        target = page.locator(button)
        box, icon = target.bounding_box(), target.locator('svg').bounding_box()
        for axis, size in [('x', 'width'), ('y', 'height')]:
            assert box[size] == 40 and icon[size] == 18, (box, icon)
            assert abs(icon[axis] + icon[size] / 2 - box[axis] - box[size] / 2) < 0.5, (box, icon)


if __name__ == '__main__':
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        check(browser.new_page())
        browser.close()
