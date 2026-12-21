"""Shared calendar and independent scrolling checks for the saved briefing reader."""
from playwright.sync_api import expect


def choose_day(page, day):
    popup = page.locator('.br-calendar')
    current = popup.locator('.br-days button').first.get_attribute('aria-label')
    year, month = map(int, day.split('-')[:2])
    y0, m0 = map(int, current.split('-')[:2])
    delta = (year-y0)*12+month-m0
    for _ in range(abs(delta)):
        popup.get_by_role('button', name='下个月' if delta > 0 else '上个月').click()
    popup.get_by_role('button', name=day, exact=True).click()


def check_briefing_scroll(page, artifacts):
    layout = page.locator('.alcor-briefing-layout')
    expect(layout).to_be_visible()
    expect(page.get_by_text('更新历史', exact=True)).to_have_count(0)
    # Stress the active reading surface, including an empty profile.
    pane = page.locator('.br-scroll, .alcor-briefing-detail:not(:has(.br-scroll))')
    try:
        pane.evaluate("""e => {
          const fixture = document.createElement('div')
          fixture.dataset.scrollFixture = ''
          fixture.style.height = '3000px'
          fixture.style.display = 'flex'
          fixture.style.alignItems = 'end'
          fixture.append(document.createElement('button'))
          e.append(fixture)
        }""")
        for width in [1440, 980, 520]:
            page.set_viewport_size({'width': width, 'height': 1000})
            assert pane.evaluate('e => e.scrollHeight>e.clientHeight && e.clientHeight>100')
            pane.locator('[data-scroll-fixture] button').focus()
            assert pane.evaluate('e => e.scrollTop > 0 && e.scrollWidth <= e.clientWidth+1')
            assert layout.bounding_box()['height'] <= page.locator('.alcor-desk').bounding_box()['height']+1
            expect(page.get_by_role('button',name='简报设置',exact=True)).to_be_in_viewport()
            pane.evaluate('e => {e.scrollTop = 0; document.activeElement.blur()}')
            page.screenshot(path=str(artifacts / f'briefing-scroll-{width}.png'), animations='disabled')
    finally:
        page.locator('[data-scroll-fixture]').evaluate_all('rows => rows.forEach(e=>e.remove())')
