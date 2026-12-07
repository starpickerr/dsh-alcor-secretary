"""Inspect the real Electron window, its native caption and the Alcor application rail."""
import ctypes
import json
import time

import win32api
import win32con
import win32gui
import win32process
from playwright.sync_api import expect


def press_sidebar_accelerator(hwnd):
    # Electron handles the native accelerator before the renderer receives KeyB.
    assert win32gui.GetForegroundWindow() == hwnd, 'The disposable desktop must own keyboard focus'
    control = win32con.VK_CONTROL
    key = ord('B')
    assert not (win32api.GetAsyncKeyState(control) & 0x8000), 'Control is already pressed'
    win32api.keybd_event(control, win32api.MapVirtualKey(control, 0), 0, 0)
    try:
        win32api.keybd_event(key, win32api.MapVirtualKey(key, 0), 0, 0)
        win32api.keybd_event(key, win32api.MapVirtualKey(key, 0), win32con.KEYEVENTF_KEYUP, 0)
    finally:
        win32api.keybd_event(control, win32api.MapVirtualKey(control, 0), win32con.KEYEVENTF_KEYUP, 0)


def check_caption(page, pid, home, mode):
    ctypes.windll.user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))
    handles = []
    def collect(hwnd, _):
        if (win32gui.IsWindowVisible(hwnd) and win32gui.GetClassName(hwnd) == 'Chrome_WidgetWin_1'
                and win32process.GetWindowThreadProcessId(hwnd)[1] == pid):
            handles.append(hwnd)
    win32gui.EnumWindows(collect, None)
    assert len(handles) == 1, 'Expected one native desktop window'
    hwnd = handles[0]
    saved = win32gui.GetWindowPlacement(hwnd)
    results = []
    rail = page.get_by_role('navigation', name='Alcor 应用导航', exact=True)
    button = rail.get_by_role('button', name='事务', exact=True)
    expect(button).to_be_visible(timeout=30000)
    filename = 'caption-' + mode + '.json'
    def hit(x, y):
        return win32gui.SendMessage(hwnd, win32con.WM_NCHITTEST, 0, win32api.MAKELONG(x & 65535, y & 65535))
    try:
        for width in (1180, 720):
            win32gui.ShowWindow(hwnd, win32con.SW_RESTORE)
            win32gui.SetWindowPos(hwnd, 0, 60, 60, width, 650, win32con.SWP_NOZORDER | win32con.SWP_NOACTIVATE)
            page.evaluate('() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
            scale = page.evaluate('devicePixelRatio')
            bounds = win32gui.GetWindowRect(hwnd)
            outer = page.evaluate('[screenX,screenY,outerWidth,outerHeight]')
            native = [bounds[0], bounds[1], bounds[2]-bounds[0], bounds[3]-bounds[1]]
            assert all(abs(css*scale-px) <= 2 for css, px in zip(outer, native)), (outer, native)
            assert abs(native[2] - width) <= 2, native
            box = button.bounding_box()
            rail_box = page.locator('aside.alcor-app-rail').bounding_box()
            assert box and rail_box and abs(rail_box['x']) < 2, (box, rail_box)
            assert rail_box['x'] <= box['x'] < rail_box['width'] and box['y'] >= rail_box['y'], (box, rail_box)
            rail_right = rail_box['x'] + rail_box['width']
            toggle_box = page.locator('[data-sidebar-toggle]:visible').first.bounding_box()
            assert toggle_box and abs(toggle_box['x'] - rail_right - 12) <= 2, (toggle_box, rail_box)
            if page.locator('[data-sidebar-collapsed="true"]:has(> [data-shell-overlay] .alcor-app-rail)').count():
                chat = page.locator('button[class$="_newSession"]:visible').first.bounding_box()
                assert chat and abs(chat['x'] - rail_right - 48) <= 2 and abs(chat['y'] - toggle_box['y']) <= 2, (chat, toggle_box)
            origin = win32gui.ClientToScreen(hwnd, (0, 0))
            center = (origin[0] + round((box['x'] + box['width']/2) * scale),
                      origin[1] + round((box['y'] + box['height']/2) * scale))
            left, top, right, bottom = win32gui.GetWindowRect(hwnd)
            hits = {}
            for y in range(top + 5, top + round(48*scale), 4):
                for x in range(left + 8, right - 4, 12):
                    code = hit(x, y)
                    hits.setdefault(code, (x, y))
            result = {'window': [left, top, right, bottom], 'viewport': page.evaluate('[innerWidth,innerHeight]'),
                      'taskButton': box, 'centerHit': hit(*center), 'frameHitExamples': hits}
            results.append(result)
            (home / filename).write_text(json.dumps(results, indent=2))
            assert hit(*center) == win32con.HTCLIENT, result
            for code in (win32con.HTCAPTION, win32con.HTMINBUTTON, win32con.HTMAXBUTTON, win32con.HTCLOSE):
                assert code in hits, ('Missing native window target', code, result)
            if width == 720:
                toggle = page.get_by_role('button', name='打开侧边栏', exact=True)
                tree = page.get_by_role('tree', name='会话', exact=True)
                if toggle.is_visible():
                    toggle.click()
                    expect(tree).to_be_in_viewport()
                    close = page.get_by_role('button', name='收起侧边栏', exact=True)
                    if close.is_visible():
                        close.click()
                    else:
                        page.keyboard.press('Escape')
                    expect(toggle).to_be_visible()
                    result['sidebarRecovery'] = 'native opener and close'
                    if win32gui.GetForegroundWindow() == hwnd:
                        press_sidebar_accelerator(hwnd)
                        expect(tree).to_be_in_viewport()
                        press_sidebar_accelerator(hwnd)
                        expect(toggle).to_be_visible()
                        result['sidebarKeyboard'] = True
                else:
                    # The Windows host can retain its native dock at this width.
                    expect(tree).to_be_in_viewport()
                    result['sidebarRecovery'] = 'native dock visible'
                (home / filename).write_text(json.dumps(results, indent=2))
            page.screenshot(path=home / f'{mode}-top-{width}.png')
            if width == 720:
                result['physicalDrag'] = 'not run: test window does not own foreground'
                # Inject input only while this disposable window owns the foreground and mouse target.
                for y in range(top+12, top+36, 4):
                    points = [(x, y) for x in range(left+100, right-180, 20) if hit(x, y) == win32con.HTCAPTION]
                    if points:
                        break
                if (points and win32gui.GetForegroundWindow() == hwnd and
                        win32gui.GetAncestor(win32gui.WindowFromPoint(points[0]), win32con.GA_ROOT) == hwnd):
                    cursor = win32api.GetCursorPos()
                    x, y = points[0]
                    try:
                        win32api.SetCursorPos((x, y))
                        win32api.mouse_event(win32con.MOUSEEVENTF_LEFTDOWN, 0, 0)
                        for offset in (8, 16, 24, 32, 40):
                            win32api.SetCursorPos((x+offset, y+offset))
                            time.sleep(.04)
                    finally:
                        win32api.mouse_event(win32con.MOUSEEVENTF_LEFTUP, 0, 0)
                        win32api.SetCursorPos(cursor)
                    after = win32gui.GetWindowRect(hwnd)
                    assert after[0] > left + 20 and after[1] > top + 20, ('Caption drag failed', after)
                    result['physicalDrag'] = [after[0]-left, after[1]-top]
                (home / filename).write_text(json.dumps(results, indent=2))
    finally:
        win32gui.SetWindowPlacement(hwnd, saved)
