"""Exercise the production UI and Wails JavaScript bridge with mock native dialogs.
Run after scripts/build.py from the root with Python Playwright and Chromium.
All fixture files and IPC messages stay on this machine.
"""

import base64
import functools
import http.server
import io
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / "ui/public"
WAILS = (
    Path(
        subprocess.check_output(
            ["go", "list", "-m", "-f", "{{.Dir}}", "github.com/wailsapp/wails/v2"],
            cwd=ROOT,
            text=True,
        ).strip()
    )
    / "internal/frontend/runtime"
)
ORIGIN = "http://127.0.0.1:47809"
BROWSER = os.environ.get("CHROMIUM") or shutil.which("chromium")
BINDINGS = re.findall(
    r"func \(a \*Desktop\) ([A-Z][A-Za-z]*)\(",
    "".join(
        (ROOT / name).read_text(encoding="utf-8")
        for name in ("desktop_windows.go", "window_windows.go")
    ),
)
INJECTION = '<script src="/wails/ipc.js"></script><script src="/wails/runtime.js"></script>'
RUNTIME = (
    "window.wailsbindings="
    + json.dumps(json.dumps({"main": {"Desktop": {name: {} for name in BINDINGS}}}))
    + ";\n"
    + (WAILS / "runtime_prod_desktop.js").read_text(encoding="utf-8")
)
MOCK = """
window.commands = [];
window.messages = [];
window.disk = {};
window.chrome ??= {};
window.chrome.webview={postMessage(data) {
  if (data[0]!=='C') { window.messages.push(data); return }
  const {name,args,callbackID}=JSON.parse(data.slice(1));
  const method=name.split('.').pop();
  window.commands.push(method);
  let result=null,error='';
  if (name===':wails:WindowIsMaximised') result=Boolean(window.maximised);
  else if (method==='Restore') result={snapshot:localStorage.getItem('testdraft')||'',
    filename:localStorage.getItem('testname')||'',warning:'',hasLaunch:false};
  else if (method==='ChosenLayers') result=localStorage.getItem('layers:'+window.selected.name)||'';
  else if (method==='Remember'||method==='Begin') {
    if (window.storageError)error='Local storage is full';
    else{
      localStorage.setItem('testdraft',args.at(-1));
      const snap=JSON.parse(args.at(-1));
      if(method==='Remember' && !snap.dirty && snap.layers && localStorage.testname)
        localStorage.setItem('layers:'+localStorage.testname, JSON.stringify(snap.layers));
      if(method==='Begin') {localStorage.setItem('testname',args[0]?window.selected.name:'');window.textFile=args[1]}
    }
  }
  else if(method==='Save'){
    if(window.cancelSave) result='';
    else if(window.saveError)error='The file has changed outside Written. Use Save As to keep both versions.';
    else{
      const first=args[2]||!localStorage.getItem('testname');
      const file=first?args[1]+'.docx':localStorage.getItem('testname');
      window.disk[file]=args[0];
      localStorage.setItem('testname',file);
      result=first?args[1]+'\\\\'+file:file;
    }
  }
  else if(method==='Choose')result=window.selected||{name:'',base64:''};
  else if(method==='Capture'){
    if (window.failImage) error='This document moved or changed.'
    else if(!localStorage.testname && !window.textFile) result='';
    else {
      result='Picture '+window.commands.filter(x=>x==='Capture').length+'.png'
      window.disk[result]=args[0]
    }
  }
  else if(method==='Export'){
    if(window.systemFonts && args[2]==='pdf') error='WRITTEN_SYSTEM_FONTS'
    else if(window.cancelExport) result=''
    else {result=args[1]+'.'+args[2];window.disk[result]=args[0]; if(args[2]==='md')window.textFile=true}
  }
  else if(method==='CheckUpdate'){
    if(window.offline) error='Couldn’t reach the download page.'
    else result={current:'1.0.0',latest:window.latest||''}
  }
  else if(method==='InstallUpdate'){ if(window.failUpdate) error='Nothing was changed.' }
  else if(!['Ready','Finish','Restart','RememberWindow'].includes(method))error='unexpected method '+method;
  setTimeout(()=>window.wails.Callback(JSON.stringify({callbackid:callbackID,result,error})),3)
}};
"""


def render(ctx, desktop=True):
    p = ctx.new_page()
    p.set_default_timeout(4000)
    errors = []
    p.on("console", lambda m: errors.append(m.text[:200]) if m.type == "error" else None)
    p.on("pageerror", lambda err: errors.append(str(err)))

    def handle(route):
        url = route.request.url
        if not url.startswith(ORIGIN + "/"):
            errors.append("Unexpected external resource " + url[:90])
            return route.abort()
        name = url[len(ORIGIN) + 1 :]
        if not name:
            source = (
                (PUBLIC / "index.html")
                .read_text(encoding="utf-8")
                .replace("<head>", "<head>" + INJECTION)
                if desktop
                else (ROOT / "dist/Written.html").read_text(encoding="utf-8")
            )
            return route.fulfill(body=source, content_type="text/html; charset=utf-8")
        if name == "wails/runtime.js":
            return route.fulfill(body=RUNTIME, content_type="text/javascript")
        if name == "wails/ipc.js":
            return route.fulfill(path=WAILS / "ipc.js", content_type="text/javascript")
        if name in ["written.js", "written.svg", "style.css"]:
            return route.fulfill(path=PUBLIC / name)
        errors.append("Missing " + name)
        route.abort()

    p.route("**/*", handle)
    if desktop:
        p.add_init_script(MOCK)
    p.goto(ORIGIN + "/")
    try:
        p.locator(".tiptap").wait_for()
        p.evaluate("document.fonts.ready")
        if desktop:
            expect(p.locator("#caption")).not_to_have_attribute("hidden", "")
            expect(p.locator("#menu-button")).to_be_visible()
    except Exception:
        print("Startup errors", errors, flush=True)
        raise
    return p, errors


def tool(p, button):
    p.locator("#menu-button").click()
    expect(p.locator("#menu")).to_be_visible()
    p.locator(button).click()
    # Only the file group closes the menu. The other choices leave it open.
    if not p.locator("#files").locator(button).count():
        expect(p.locator("#menu-button")).to_have_attribute("aria-expanded", "true")
        p.keyboard.press("Escape")
    expect(p.locator("#menu")).to_be_hidden()


def menu_test(b):
    """The menu stays open and in place for page choices, and closes gently."""
    ctx = b.new_context(viewport={"width": 1440, "height": 900})
    p, errors = render(ctx)
    l = p.locator
    menu, toggle, text = l("#menu"), l("#menu-button"), l(".tiptap")
    p.keyboard.insert_text("A quiet crossing")
    p.keyboard.press("Shift+Home")
    toggle.click()
    place, spot = menu.bounding_box(), toggle.bounding_box()
    # Essay is narrower than Mono with one column, which moves the margin.
    for button, state in [
        ("#two", "data-columns=2"),
        ("#one", "data-columns=1"),
        ("[data-template=essay]", "data-template=essay"),
        ("[data-theme=light]", "data-mode=light"),
        ("[data-act=bold]", ""),
        ("[data-act=title]", ""),
    ]:
        l("#menu " + button).click()
        expect(l("#menu " + button)).to_have_attribute("aria-pressed", "true")
        if state:
            expect(l("html")).to_have_attribute(*state.split("="))
        expect(toggle).to_have_attribute("aria-expanded", "true")
        assert menu.bounding_box() == place and toggle.bounding_box() == spot, button
        expect(text).to_be_focused()
    expect(l(".tiptap h1 strong")).to_have_text("A quiet crossing")
    # A click between the buttons keeps the menu and the selection.
    l("#filename").click()
    expect(menu).to_be_visible()
    expect(l("#count")).to_have_text("3 words selected")

    # A click on the text closes the menu and reaches the text at once.
    old = toggle.bounding_box()["x"]
    l(".tiptap h1").click()
    expect(toggle).to_have_attribute("aria-expanded", "false")
    assert menu.evaluate("e => !e.hidden && e.inert && e.getAnimations().length > 0")
    p.keyboard.press("End")
    p.keyboard.insert_text("!")
    expect(text).to_have_text("A quiet crossing!")
    expect(menu).to_be_hidden()
    # Menu then moves to the middle of the new margin.
    p.wait_for_timeout(400)
    button = toggle.bounding_box()
    assert abs(button["x"] * 2 + button["width"] - text.bounding_box()["x"]) < 0.05
    assert button["x"] > old

    # Opening again while it closes, however often, ends in the last state.
    p.evaluate("for (let i = 0; i < 5; i++) document.querySelector('#menu-button').click()")
    p.wait_for_timeout(600)
    expect(menu).to_be_visible()
    expect(menu).to_have_css("opacity", "1")
    p.evaluate("for (let i = 0; i < 5; i++) document.querySelector('#menu-button').click()")
    expect(menu).to_be_hidden()

    # From the keyboard, the chosen item keeps the focus until the menu closes.
    p.keyboard.press("F10")
    l("#two").focus()
    p.keyboard.press("Enter")
    expect(l("html")).to_have_attribute("data-columns", "2")
    expect(l("#two")).to_be_focused()
    p.keyboard.press("ArrowUp")
    expect(l("#one")).to_be_focused()
    p.keyboard.press("Enter")
    expect(l("html")).to_have_attribute("data-columns", "1")
    p.keyboard.press("Escape")
    expect(text).to_be_focused()
    expect(menu).to_be_hidden()

    # A click hands the keys back to the text, even in a menu opened with F10.
    p.keyboard.press("End")
    p.keyboard.press("F10")
    expect(l("[data-act=new]")).to_be_focused()
    l("#menu [data-act=bold]").click()
    expect(l("#menu [data-act=bold]")).to_have_attribute("aria-pressed", "false")
    l("#menu [data-act=bold]").click()
    expect(l("#menu [data-act=bold]")).to_have_attribute("aria-pressed", "true")
    p.keyboard.type(" at dawn")
    expect(menu).to_be_hidden()
    expect(l(".tiptap strong")).to_have_text("A quiet crossing! at dawn")
    toggle.click()
    l("#menu [data-act=title]").click()
    p.keyboard.press("Tab")
    p.keyboard.type("x")
    expect(menu).to_be_hidden()
    expect(l(".tiptap strong")).to_have_text("A quiet crossing! at dawn\tx")

    # Typing on a menu item, after choosing it by key, reaches the text whole.
    p.keyboard.press("F10")
    l("#menu [data-act=bold]").focus()
    p.keyboard.press("Enter")
    p.keyboard.type("yes no")
    expect(menu).to_be_hidden()
    expect(l(".tiptap h1")).to_contain_text("dawn\txyes no")
    expect(l(".tiptap strong")).to_have_text("A quiet crossing! at dawn\tx")

    # A shortcut, typing and printing each put the menu away.
    p.evaluate("window.print = () => {}")
    for leave in [
        lambda: p.keyboard.press("Control+Shift+2"),
        lambda: p.keyboard.insert_text("?"),
        lambda: l("[data-act=print]").click(),
    ]:
        toggle.click()
        expect(menu).to_have_css("opacity", "1")
        leave()
        expect(menu).to_be_hidden()
        expect(text).to_be_focused()
    # Print styles hide the menu halfway through closing.
    toggle.click()
    expect(menu).to_have_css("opacity", "1")
    toggle.click()
    p.emulate_media(media="print")
    p.wait_for_timeout(50)
    p.emulate_media(media="screen")
    expect(menu).to_have_attribute("hidden", "")
    assert not errors, errors
    print("Menu that stays open, closes on the page and survives interruption passed.", flush=True)
    ctx.close()


def check_margins(p):
    original = p.viewport_size
    two = p.locator("html").get_attribute("data-columns") == "2"
    cases = [
        (390, 18), (440, 18), (441, 24), (480, 24), (740, 24.42),
        (1000, 150), (1232, 266), (1239, 269.5), (1440, 370), (1920, 610),
    ]
    for width, expected in cases:
        height = 881 if width in (1232, 1239) else 570
        p.set_viewport_size({"width": width, "height": height})
        left, right, top = p.locator(".tiptap").evaluate("""el => {
          const scroll = el.closest('#scroll')
          const text = el.getBoundingClientRect()
          return [text.left, innerWidth - text.right, text.top + scroll.scrollTop]
        }""")
        side = min(45, expected) if two else expected
        assert max(abs(left - side), abs(right - side)) < 0.05, (width, left, right)
        # The top matches the sides of one column, up to a third of the window
        # height, and two columns keep it.
        wanted = max(110 if height == 881 else 78, min(expected, height / 3))
        assert abs(top - wanted) < 0.05, (width, top, wanted)
    p.set_viewport_size(original)


def check_left_aligned(p):
    # Check the rendered text against its own column. A spanning title is centered.
    offsets = p.locator(".tiptap > :is(h1, p)").evaluate_all("""blocks => blocks.map(el => {
        const range = document.createRange()
        range.selectNodeContents(el)
        const text = range.getBoundingClientRect()
        const column = el.getBoundingClientRect()
        return el.matches('.article-title.above')
          ? (text.left + text.right - column.left - column.right) / 2
          : text.left - column.left
    })""")
    assert offsets and all(abs(x) < 0.5 for x in offsets), offsets


def check_layout(p):
    original = p.viewport_size
    toggle = p.locator("#menu-button")
    menu = p.locator("#menu")
    two = p.locator("html").get_attribute("data-columns") == "2"
    for width in [320, 390, 480, 520, 620, 720, 805, 861, 970, 1024, 1120, 1161, 1239, 1440, 1920]:
        height = 420 if width <= 480 else 881 if width >= 1161 else 790
        p.set_viewport_size({"width": width, "height": height})
        p.mouse.move(width / 2, 4)
        # Only Menu, the page number and the three window buttons show.
        expect(p.locator("button:visible")).to_have_count(5)
        caption = p.locator("#caption").bounding_box()
        assert caption["y"] == 0 and caption["x"] + caption["width"] == width, caption
        assert caption["x"] > toggle.bounding_box()["x"] + toggle.bounding_box()["width"]
        assert caption["y"] + caption["height"] <= p.locator("#scroll").bounding_box()["y"]
        expect(toggle).to_have_attribute("aria-expanded", "false")
        text = p.locator(".tiptap").bounding_box()
        button = toggle.bounding_box()
        # Center the button between the left window edge and the first letter.
        expected = max(10, (text["x"] - button["width"]) / 2)
        assert abs(button["x"] - expected) < 0.05, (width, button, text)
        if two:
            # List and page numbers in the narrow margin scroll below Menu.
            assert button["y"] + button["height"] <= p.locator("#scroll").bounding_box()["y"], width
        toggle.click()
        expect(toggle).to_have_attribute("aria-expanded", "true")
        assert text == p.locator(".tiptap").bounding_box()
        assert button == toggle.bounding_box()
        if two:
            assert menu.bounding_box()["width"] == 222, width
        elif width >= 1120:
            box = menu.bounding_box()
            assert abs(box["x"] * 2 + box["width"] - text["x"]) < 0.05
        for group in ("files", "styles", "layout", "view"):
            expect(p.locator("#" + group)).to_be_visible()
        assert menu.evaluate("""(el, two) => {
          const box = el.getBoundingClientRect()
          const buttons = [...el.querySelectorAll('button')].filter(b => b.offsetWidth)
          return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight
            && box.top >= document.querySelector('#menu-button').getBoundingClientRect().bottom
            && el.scrollWidth <= el.clientWidth + 1
            && buttons.every(b => b.scrollWidth <= b.clientWidth + 1)
            && (two || innerWidth < 1120 || box.right < document.querySelector('.tiptap').getBoundingClientRect().left)
        }""", two), width
        p.keyboard.press("ArrowUp")
        expect(p.locator("[data-theme=auto]")).to_be_focused()
        expect(p.locator("[data-theme=auto]")).to_be_in_viewport()
        p.keyboard.press("Tab")
        expect(p.locator("[data-act=new]")).to_be_focused()
        p.keyboard.press("Escape")
        expect(menu).to_be_hidden()
        expect(p.locator(".tiptap")).to_be_focused()
    p.set_viewport_size({"width": 480, "height": 420})
    tool(p, "[data-act=help]")
    expect(p.locator("#help")).to_be_visible()
    assert p.locator("#help").evaluate("""el => {
      const box = el.getBoundingClientRect()
      return box.x >= 0 && box.y >= 0 && box.right <= innerWidth && box.bottom <= innerHeight
        && el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1
    }""")
    p.keyboard.press("Escape")
    toggle.click()
    toggle.click()
    expect(menu).to_be_hidden()
    toggle.click()
    p.mouse.click(400, 300)
    expect(menu).to_be_hidden()
    p.set_viewport_size(original)
    p.locator("[data-act=max]").click()
    p.locator("[data-act=min]").click()
    # Minimizing waits until the window's place is stored.
    p.wait_for_timeout(100)
    assert p.evaluate("window.messages.includes('Wt') && window.messages.includes('Wm')")
    assert "RememberWindow" in p.evaluate("window.commands")
    expect(p.locator(".tiptap")).to_be_focused()


def check_resizing(p):
    # Every edge and corner starts exactly one native resize.
    size = p.viewport_size
    w, h = size["width"], size["height"]
    p.evaluate("window.wails.flags.enableResize = true")
    points = {
        "n": (w / 2, 2), "s": (w / 2, h - 2), "w": (2, h / 2), "e": (w - 2, h / 2),
        "nw": (4, 4), "ne": (w - 4, 4), "sw": (12, h - 12), "se": (w - 12, h - 12),
    }

    def press(x, y):
        p.evaluate("window.messages = []")
        p.mouse.move(x, y)
        p.mouse.down()
        p.mouse.up()
        return p.evaluate("window.messages.filter(x => /^(resize|drag)/.test(x))")

    cursors = {"n": "ns", "s": "ns", "w": "ew", "e": "ew"}
    cursors |= {"nw": "nwse", "se": "nwse", "ne": "nesw", "sw": "nesw"}
    for edge, (x, y) in points.items():
        assert press(x, y) == ["resize:" + edge + "-resize"], edge
        cursor = p.evaluate(
            "([x, y]) => getComputedStyle(document.elementFromPoint(x, y)).cursor", [x, y]
        )
        assert cursor == cursors[edge] + "-resize", (edge, cursor)
    assert press(w / 2, h / 2) == []
    # A maximized window has no handles, so its corner belongs to Close.
    p.evaluate("window.maximised = true; window.dispatchEvent(new Event('resize'))")
    expect(p.locator("#max")).to_have_attribute("aria-label", "Restore")
    expect(p.locator("#edges")).to_be_hidden()
    assert p.evaluate(
        "document.elementFromPoint(innerWidth - 1, 0).closest('button')?.dataset.act === 'close'"
    )
    assert press(2, h / 2) == []
    p.evaluate("window.maximised = false; window.dispatchEvent(new Event('resize'))")
    expect(p.locator("#max")).to_have_attribute("aria-label", "Maximize")
    expect(p.locator("#edges")).not_to_have_attribute("hidden", "")
    p.locator(".tiptap").click()


def update_click_test(b):
    """check_app.ps1 clicks Check for updates by its position on a 1024 pixel desktop."""
    script = (ROOT / "scripts/check_app.ps1").read_text(encoding="utf-8")
    [(x, y)] = re.findall(r"Save-Screen 'update-menu'\s+Click-At (\d+) (\d+)", script)
    ctx = b.new_context(viewport={"width": 1024, "height": 720}, reduced_motion="reduce")
    p, errors = render(ctx)
    p.locator("#menu-button").click()
    p.wait_for_timeout(100)
    hit = p.evaluate("([x, y]) => document.elementFromPoint(x, y).id", [int(x), int(y)])
    assert hit == "update", (x, y, hit, p.locator("#update").bounding_box())
    # It restores the window while the question is open, then clicks Update.
    [(dx, dy)] = re.findall(r"# Update, from the middle\s+Click-At .*? \+ (\d+)\) .*? \+ (\d+)\)", script)
    p.evaluate("window.latest = '1.2.14'")
    p.locator("#update").click()
    expect(p.locator("#confirm")).to_be_visible()
    for width, height in ((681, 454), (1024, 720)):
        p.set_viewport_size({"width": width, "height": height})
        point = [width // 2 + int(dx), height // 2 + int(dy)]
        hit = p.evaluate("([x, y]) => document.elementFromPoint(x, y).id", point)
        assert hit == "accept", (width, height, point, p.locator("#accept").bounding_box())
    assert not errors, errors
    ctx.close()


def update_test(b):
    ctx = b.new_context(reduced_motion="reduce")
    p, errors = render(ctx)
    l = p.locator
    p.keyboard.type("keep this draft")
    expect(l("#status")).to_have_text("Draft saved")
    ran = "name => window.commands.filter(x => x === name).length"
    # Leaving the window keeps its size for the next start.
    before = p.evaluate(ran, "RememberWindow")
    p.evaluate("window.dispatchEvent(new Event('blur'))")
    assert p.evaluate(ran, "RememberWindow") == before + 1
    # A run of resize events is stored once, after the last one.
    p.evaluate("for (let i = 0; i < 9; i++) window.dispatchEvent(new Event('resize'))")
    p.wait_for_timeout(700)
    assert p.evaluate(ran, "RememberWindow") == before + 2
    # Nothing goes online until the button is used.
    assert not p.evaluate(ran, "CheckUpdate")

    def dismiss(text):
        expect(l("#description")).to_contain_text(text)
        l("#accept").click()
        expect(l("#scroll")).not_to_have_attribute("inert", "")

    tool(p, "#update")
    expect(l("#toast")).to_have_text("Written 1.0.0 is the latest version.")
    p.evaluate("window.offline = true")
    tool(p, "#update")
    dismiss("reach the download page")
    expect(l("#toast")).to_be_hidden()
    p.evaluate("window.offline = false; window.latest = '1.1.0'")
    tool(p, "#update")
    expect(l("#heading")).to_have_text("Update to Written 1.1.0?")
    l("#cancel").click()
    expect(l("#scroll")).not_to_have_attribute("inert", "")
    assert not p.evaluate(ran, "InstallUpdate")
    p.evaluate("window.failUpdate = true")
    tool(p, "#update")
    l("#accept").click()
    dismiss("Nothing was changed")
    assert not p.evaluate(ran, "Restart")
    p.evaluate("window.failUpdate = false")
    p.keyboard.type(" too")
    tool(p, "#update")
    l("#accept").click()
    # The page's security policy blocks wait_for_function.
    for _ in range(40):
        if p.evaluate(ran, "Restart"):
            break
        p.wait_for_timeout(50)
    assert p.evaluate(ran, "Restart") == 1
    # The latest words are in the recovery draft before Written restarts.
    assert p.evaluate("window.commands.lastIndexOf('Remember') < window.commands.indexOf('Restart')")
    assert "keep this draft too" in p.evaluate("localStorage.testdraft")
    assert not p.evaluate(ran, "Finish")
    assert not errors, errors
    ctx.close()
    print("Update check, offline, cancel, failed download and restart passed.", flush=True)


def settle(p):
    """Wait for the last file action. Shortcuts do nothing until it ends."""
    expect(p.locator("#scroll")).not_to_have_attribute("inert", "")


def choose(p, name, data):
    settle(p)
    p.evaluate("o=>window.selected=o", {"name": name, "base64": base64.b64encode(data).decode()})
    p.keyboard.press("Control+o")


def before_article_titles(word, parent):
    """Recreate the opening line as 1.3.3 wrote it, before adapting older formats."""
    old = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(word)) as src, zipfile.ZipFile(old, "w") as dst:
        for name in src.namelist():
            data = src.read(name)
            if name == "word/styles.xml":
                rule = rb'<w:style w:type="paragraph" w:styleId="ArticleTitle">.*?</w:style>'
                assert b'<w:basedOn w:val="' + parent + b'"/>' in re.search(rule, data)[0]
                data = re.sub(rule, b"", data)
            if name == "word/document.xml":
                assert data.count(b'w:val="ArticleTitle"') == 1
                data = data.replace(b'w:val="ArticleTitle"', b'w:val="' + parent + b'"')
                if parent != b"GothicTitle":
                    data = data.replace(b'<w:jc w:val="center"/>', b"")
            dst.writestr(name, data)
    return old.getvalue()


def section_shortcuts_test(b):
    ctx = b.new_context(reduced_motion="reduce")
    p, errors = render(ctx)
    l, key = p.locator, p.keyboard.press
    p.keyboard.insert_text("First paragraph.")
    key("Enter")
    p.keyboard.insert_text("Last paragraph.")
    key("Control+a")
    key("Control+Shift+d")
    expect(l("#draft-text")).to_be_focused()
    expect(l(".draft-passage")).to_have_text(["First paragraph.", "Last paragraph."])
    expect(l("dialog[open]")).to_have_count(0)
    key("F1")
    expect(l("#draft-text")).to_be_focused()
    p.keyboard.insert_text("New version.")
    l("#draft-mode").select_option("above")
    expect(l(".tiptap > #section-draft:first-child")).to_be_visible()
    expect(l("#draft-text")).to_have_value("New version.")
    key("Escape")
    expect(l(".tiptap")).to_be_focused()
    expect(l(".tiptap p")).to_have_text(["First paragraph.", "Last paragraph."])

    key("Control+Alt+d")
    expect(l("#section-rows button")).to_be_focused()
    key("Enter")
    expect(l("#draft-text")).to_have_value("New version.")
    p.keyboard.down("F1")
    p.keyboard.down("F1")
    p.keyboard.up("F1")
    expect(l("#section-draft")).to_have_count(0)
    expect(l("#help")).to_be_hidden()
    expect(l(".tiptap")).to_be_focused()
    expect(l(".tiptap p")).to_have_text(["New version."])
    key("Control+z")
    expect(l(".tiptap p")).to_have_text(["First paragraph.", "Last paragraph."])
    key("F1")
    expect(l("#help")).to_be_visible()
    assert not errors, errors
    ctx.close()
    print("Redraft after Select All, reopen by keyboard, apply and undo passed.", flush=True)


def highlighted_redraft_test(b):
    ctx = b.new_context(reduced_motion="reduce")
    p, errors = render(ctx)
    l, key = p.locator, p.keyboard.press
    p.keyboard.insert_text("Under the low clouds.")
    key("Control+d")
    expect(l("#section-draft")).to_have_count(0)
    # Drag backwards across one word and press the shortcut without opening Menu.
    left, right, y = l(".tiptap p").evaluate("""el => {
        const r = new Range()
        r.setStart(el.firstChild, 10)
        r.setEnd(el.firstChild, 13)
        const box = r.getBoundingClientRect()
        return [box.left + 1, box.right - 1, box.top + box.height / 2]
    }""")
    p.mouse.move(right, y)
    p.mouse.down()
    p.mouse.move(left, y, steps=5)
    p.mouse.up()
    assert p.evaluate("getSelection().toString()") == "low"
    key("Control+d")
    expect(l("#draft-text")).to_be_focused()
    expect(l(".draft-passage")).to_have_text("low")
    p.keyboard.insert_text("silver")
    key("Control+a")
    key("Control+d")
    expect(l("#draft-text")).to_have_value("silver")
    expect(l("#draft-version option")).to_have_count(2)
    key("F1")
    expect(l(".tiptap p")).to_have_text("Under the silver clouds.")

    # The physical D key can send a non-Latin character.
    def physical_d(**modifiers):
        return l(".tiptap").evaluate("""(el, mods) => el.dispatchEvent(
          new KeyboardEvent("keydown", {key:"В", code:"KeyD", ctrlKey:true,
            bubbles:true, cancelable:true, ...mods}))""", modifiers)

    assert physical_d(shiftKey=True, isComposing=True)
    assert physical_d(altKey=True, modifierAltGraph=True)
    assert physical_d(shiftKey=True, key="E")
    expect(l("#section-draft")).to_have_count(0)
    assert not physical_d(altKey=True)
    expect(l("#section-rows button")).to_be_focused()
    key("Enter")
    expect(l("#draft-text")).to_have_value("low")
    key("F1")
    expect(l(".tiptap p")).to_have_text("Under the low clouds.")
    assert not physical_d(shiftKey=True)
    expect(l(".draft-passage")).to_have_text("low")
    expect(l("#draft-text")).to_be_focused()
    assert not errors, errors
    ctx.close()
    print("Highlight, Ctrl+D, F1 and section shortcuts across keyboard layouts passed.", flush=True)


def section_selection_test(b):
    ctx = b.new_context(reduced_motion="reduce")
    p, errors = render(ctx)
    l, key = p.locator, p.keyboard.press
    p.keyboard.insert_text("Under the low clouds.")
    # Narrow Select All and start Redraft before the selectionchange event.
    key("Control+a")
    l(".tiptap").evaluate("""el => {
        const text = el.querySelector('p').firstChild
        getSelection().setBaseAndExtent(text, 10, text, 13)
        el.dispatchEvent(new KeyboardEvent('keydown',
          {key:'D', ctrlKey:true, shiftKey:true, bubbles:true, cancelable:true}))
    }""")
    expect(l(".draft-passage")).to_have_text("low")
    assert l(".draft-passage").evaluate(
        "el => getComputedStyle(el).color !== getComputedStyle(el.parentElement).color"
    )
    p.keyboard.insert_text("bright")
    key("Control+z")
    expect(l("#draft-text")).to_have_value("")
    key("Control+y")
    key("Control+Shift+d")
    expect(l("#draft-text")).to_have_value("bright")
    expect(l("#draft-version option")).to_have_count(2)
    expect(l(".tiptap p")).to_have_text("Under the low clouds.")
    p.emulate_media(media="print")
    expect(l("#section-draft")).to_be_hidden()
    expect(l(".tiptap p")).to_be_visible()
    p.emulate_media(media="screen")
    key("Control+s")
    settle(p)
    # Saving with the draft still open keeps the alternative separate.
    expect(l("#draft-text")).to_be_focused()
    expect(l("#draft-text")).to_have_value("bright")
    saved = p.evaluate("JSON.parse(localStorage.testdraft)")
    assert saved["doc"]["content"][0]["content"][0]["text"] == "Under the low clouds."
    assert saved["layers"]["sections"][0]["versions"][1]["text"] == "bright"
    key("Control+Alt+d")
    key("Enter")
    key("F1")
    expect(l(".tiptap p")).to_have_text("Under the bright clouds.")
    key("Control+Shift+d")
    p.keyboard.insert_text("silver")
    key("F1")
    key("Control+s")
    settle(p)
    p.reload()
    expect(l(".tiptap p")).to_have_text("Under the silver clouds.")
    key("Control+Alt+d")
    key("Enter")
    expect(l("#draft-version option")).to_have_count(3)
    expect(l("#draft-text")).to_have_value("bright")
    expect(l("#draft-text")).not_to_be_editable()
    l("#draft-version").select_option("0")
    expect(l("#draft-text")).to_have_value("low")
    l("#draft-version").select_option("1")
    key("F1")
    expect(l(".tiptap p")).to_have_text("Under the bright clouds.")
    assert not errors, errors
    ctx.close()
    print("Selected words, draft undo, save before approval and earlier versions passed.", flush=True)


def section_layout_test(b):
    ctx = b.new_context(viewport={"width": 450, "height": 480}, reduced_motion="reduce")
    p, errors = render(ctx, desktop=False)
    l, key = p.locator, p.keyboard.press
    key("Control+Shift+2")
    for i in range(15):
        p.keyboard.insert_text(f"Paragraph {i} of the article.")
        key("Enter")
    p.keyboard.insert_text("Closing words.")
    key("Control+Shift+d")
    expect(l(".draft-passage")).to_have_text("Closing words.")
    long_text = "A long alternative that grows as the writer types. " * 40
    p.keyboard.insert_text(long_text)

    def in_view():
        p.wait_for_function("""() => {
            const field = document.querySelector('#draft-text')
            const box = field.getBoundingClientRect()
            const area = document.querySelector('#scroll').getBoundingClientRect()
            return document.querySelector('#section-draft').getClientRects().length === 1
              && box.top >= area.top - 1 && box.bottom <= area.bottom + 1
              && field.scrollHeight > field.clientHeight
        }""")

    in_view()
    l("#draft-options").click()
    expect(l("#draft-name")).to_be_in_viewport()
    l("#draft-mode").select_option("above")
    p.set_viewport_size({"width": 1120, "height": 790})
    key("Control+=")
    expect(l("#draft-text")).to_be_focused()
    in_view()
    expect(l("#draft-text")).to_have_value(long_text)
    key("Escape")
    expect(l(".tiptap p").last).to_have_text("Closing words.")
    expect(l(".tiptap")).to_be_focused()
    assert not errors, errors
    ctx.close()
    print("Inline draft growth, narrow columns and window resizing passed.", flush=True)


def redraft_line_break_test(b):
    ctx = b.new_context(viewport={"width": 1280, "height": 850}, reduced_motion="reduce")
    p, errors = render(ctx)
    l, key = p.locator, p.keyboard.press
    p.keyboard.insert_text("The journey")
    key("Enter")
    p.keyboard.insert_text("Opening line.")
    key("Enter")
    p.keyboard.insert_text("Original passage.")
    key("Enter")
    p.keyboard.insert_text("Last paragraph.")
    key("ArrowUp")
    key("Home")
    key("Shift+End")
    key("Control+d")
    expect(l(".draft-passage")).to_have_text("Original passage.")
    expect(l("#draft-text")).to_be_focused()
    p.keyboard.insert_text("First rewritten paragraph.")
    key("Enter")
    p.keyboard.insert_text("Second rewritten paragraph.")
    expect(l("#draft-text")).to_have_value("First rewritten paragraph.\nSecond rewritten paragraph.")
    key("Control+Enter")
    expect(l(".tiptap > .article-title")).to_have_text("The journey")
    paragraphs = l(".tiptap > p:not(.article-title)")
    expect(paragraphs).to_have_text([
        "Opening line.", "First rewritten paragraph.",
        "Second rewritten paragraph.", "Last paragraph."
    ])
    # One intentional Enter produces one ordinary paragraph boundary, with the
    # same visual spacing as the adjacent paragraphs typed in the main editor.
    gap = paragraphs.evaluate_all("""nodes => {
        const boxes = nodes.map(n => n.getBoundingClientRect())
        return boxes.slice(1).map((box, i) => box.top - boxes[i].bottom)
    }""")
    assert max(gap) - min(gap) < 1, gap
    key("Control+z")
    expect(paragraphs).to_have_text(["Opening line.", "Original passage.", "Last paragraph."])
    key("Control+y")
    expect(paragraphs).to_have_text([
        "Opening line.", "First rewritten paragraph.",
        "Second rewritten paragraph.", "Last paragraph."
    ])
    assert not errors, errors
    ctx.close()
    print("Ctrl+D and Enter preserve the exact number of paragraph breaks.", flush=True)


def section_test(b):
    ctx = b.new_context(viewport={"width": 1280, "height": 850}, reduced_motion="reduce")
    p, errors = render(ctx)
    l, key = p.locator, p.keyboard.press
    p.keyboard.insert_text("Opening line.")
    key("Enter")
    p.keyboard.insert_text("Original passage.")
    key("Enter")
    p.keyboard.insert_text("Last paragraph.")
    key("ArrowUp")
    key("Home")
    key("Shift+End")
    key("Control+Shift+d")
    expect(l(".draft-passage")).to_have_text("Original passage.")
    expect(l(".tiptap > p + #section-draft + p")).to_have_text("Last paragraph.")
    l("#draft-mode").select_option("compare")
    expect(l("#draft-original")).to_have_text("Original passage.")
    l("#draft-mode").select_option("overlay")
    expect(l("#draft-trace")).to_be_visible()
    l("#draft-text").fill("Rewritten passage.")
    key("Control+Enter")
    expect(l(".tiptap p")).to_have_text(["Opening line.", "Rewritten passage.", "Last paragraph."])
    key("Control+z")
    expect(l(".tiptap p").nth(1)).to_have_text("Original passage.")
    key("Control+y")
    expect(l(".tiptap p").nth(1)).to_have_text("Rewritten passage.")
    key("Control+End")
    l("#menu-button").click()
    l("[data-act=redraft]").click()
    expect(l(".draft-passage")).to_have_text("Last paragraph.")
    l("#draft-options").click()
    l("#draft-name").fill("Alternative")
    l("#draft-text").fill("Private alternative")
    key("Escape")
    key("Control+s")
    settle(p)
    name = p.evaluate("localStorage.testname")
    data = base64.b64decode(p.evaluate("n=>window.disk[n]", name))
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        xml = z.read("word/document.xml")
        assert b"Rewritten passage." in xml
        assert b"Private alternative" not in xml and b"Original passage." not in xml
    key("Control+n")
    settle(p)
    choose(p, name, data)
    settle(p)
    key("Control+Alt+d")
    rows = l("#section-rows button")
    expect(rows).to_have_count(2)
    rows.nth(1).click()
    expect(l("#draft-text")).to_have_value("Private alternative")
    l("#draft-options").click()
    l("#draft-copy").click()
    l("#draft-text").fill("New closing.")
    l("#draft-apply").click()
    expect(l(".tiptap p")).to_have_text(["Opening line.", "Rewritten passage.", "New closing."])
    expect(l("#status")).to_have_text("Draft saved")
    assert "New closing." in p.evaluate("localStorage.testdraft")
    p.reload()
    expect(l(".tiptap p").last).to_have_text("New closing.")
    key("Control+Alt+d")
    rows.first.click()
    expect(l("#draft-text")).to_have_value("Original passage.")
    expect(l("#draft-version option:checked")).to_have_text("Original")
    expect(l("#draft-status")).to_contain_text("restore this version")
    l("#draft-apply").click()
    expect(l(".tiptap p")).to_have_text(["Opening line.", "Original passage.", "New closing."])
    assert not errors, errors
    ctx.close()
    print("Section drafts, undo, reopen, recovery and clean Word export passed.", flush=True)


def desktop_test(b):
    ctx = b.new_context(viewport={"width": 1120, "height": 790})
    p, errors = render(ctx)
    loc = p.locator
    check_layout(p)
    check_margins(p)
    check_resizing(p)
    expect(loc("html")).to_have_attribute("data-mode", "dark")
    expect(loc("html")).to_have_attribute("data-columns", "1")
    expect(
        loc(
            "[data-face], #focus, #exitFocus, [data-act=italic], [data-act=underline], [data-act=txt]"
        )
    ).to_have_count(0)
    expect(loc(".tiptap")).to_have_css("text-align", "left")
    expect(loc(".tiptap [data-placeholder]")).to_have_count(0)
    expect(loc("body")).to_have_css("background-color", "rgb(22, 22, 22)")
    expect(loc(".tiptap")).to_have_css("color", "rgb(220, 220, 220)")
    expect(loc(".tiptap")).to_have_css("font-size", "16px")
    expect(loc(".tiptap")).to_have_css("line-height", "25px")
    assert p.evaluate("""async () => {
        const faces=await document.fonts.load('16px "Fira Code"');
        return faces.length > 0 && faces.every(f => f.status === 'loaded')
            && getComputedStyle(document.querySelector('.tiptap')).fontFamily.startsWith('"Fira Code"')
    }""")
    print(
        "Verified embedded Fira Code at 16/25 px and website foreground and background.", flush=True
    )
    assert p.evaluate("window.commands.includes('Ready')")
    print("Production Wails bindings loaded, no overlap across 15 window sizes.", flush=True)
    loc("#menu-button").click()
    p.keyboard.press("Control+Alt+1")
    p.keyboard.insert_text("The first ferry")
    expect(loc("#menu")).to_be_hidden()
    p.keyboard.press("Enter")
    p.keyboard.insert_text("A quiet crossing")
    p.keyboard.press("Shift+Home")
    expect(loc("#menu")).to_be_hidden()
    tool(p, "[data-act=bold]")
    expect(loc(".tiptap strong")).to_have_text("A quiet crossing")
    expect(loc("#count")).to_have_text("3 words selected")
    p.keyboard.press("End")
    p.keyboard.press("Enter")
    p.keyboard.press("Control+b")
    p.keyboard.insert_text("Montréal & São Paulo")
    p.keyboard.press("Shift+Home")
    p.keyboard.press("Control+i")
    p.keyboard.press("Control+u")
    expect(loc(".tiptap u,.tiptap em")).to_have_count(0)
    p.keyboard.press("End")
    expect(loc("#status")).to_have_text("Draft saved")
    original = loc(".tiptap").inner_text()
    check_left_aligned(p)
    p.keyboard.press("Control+Shift+2")
    expect(loc("html")).to_have_attribute("data-columns", "2")
    expect(loc(".tiptap")).to_have_css("column-count", "2")
    expect(loc(".tiptap h1")).to_have_css("column-span", "all")
    check_margins(p)
    check_left_aligned(p)
    p.keyboard.press("Control+z")
    expect(loc("html")).to_have_attribute("data-columns", "1")
    assert loc(".tiptap").inner_text() == original
    p.keyboard.press("Control+y")
    expect(loc("html")).to_have_attribute("data-columns", "2")
    expect(loc("#status")).to_have_text("Draft saved")
    p.reload()
    expect(loc("html")).to_have_attribute("data-columns", "2")
    expect(loc(".tiptap")).to_contain_text("Montréal & São Paulo")
    assert loc(".tiptap").inner_text() == original
    print(
        "Default typeface, removed shortcuts, selection, undoable layout and draft restore passed.",
        flush=True,
    )
    p.keyboard.press("Control+s")
    expect(loc("#status")).to_have_text("Saved")
    expect(loc("#filename")).to_have_text("The first ferry")
    expect(loc("#toast")).to_have_text(r"Saved The first ferry\The first ferry.docx")
    encoded = p.evaluate("window.disk['The first ferry.docx']")
    word = base64.b64decode(encoded)
    with zipfile.ZipFile(io.BytesIO(word)) as package:
        assert len(package.namelist()) == 6
        for path in package.namelist():
            ET.fromstring(package.read(path))
        assert b'w:ascii="Fira Code"' in package.read("word/styles.xml")
        xml = package.read("word/document.xml").decode()
        assert b'<w:jc w:val="left"/>' in package.read("word/styles.xml")
        for value in [
            'w:val="ArticleTitle"',
            "<w:b/>",
            'w:top="2160" w:right="675" w:bottom="720" w:left="675"',
            "Montréal &amp; São Paulo",
            '<w:cols w:num="2"',
            '<w:type w:val="continuous"',
        ]:
            assert value in xml, value
        # One section for the title and one that fills its left column first.
        assert xml.count("<w:sectPr>") == 2, xml
        assert "<w:i/>" not in xml and "<w:u " not in xml
    p.keyboard.press("Control+n")
    expect(loc("#status")).to_have_text("New document")
    p.keyboard.press("Control+z")
    assert not loc(".tiptap").inner_text().strip()
    # The formats before 1.2.16 and 1.2.11 and both older half-inch formats should
    # open in place with the new view. The last three ended with an extra section.
    older = before_article_titles(word, b"Title")
    left = b'<w:jc w:val="left"/>'
    for name, alignment, margin in [
        ("Narrow", left, b'="2160"'),
        ("Balanced", left, b'="2160"'),
        ("Legacy", b"", b'="720"'),
        ("Centered", b'<w:jc w:val="center"/>', b'="720"'),
    ]:
        previous = io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(older)) as src, zipfile.ZipFile(previous, "w") as dst:
            for path in src.namelist():
                data = src.read(path)
                if path == "word/document.xml":
                    if name != "Narrow":
                        section = data[data.rindex(b"<w:sectPr>") : data.index(b"</w:body>")]
                        end = data.rindex(b"</w:pPr>")
                        data = data[:end] + section + data[end:]
                    data = data.replace(b'="2160"', margin).replace(b'="675"', margin)
                if path == "word/styles.xml":
                    data = data.replace(left, alignment)
                    if name == "Centered":
                        data = data.replace(
                            b'w:left="360" w:right="120"', b'w:left="240" w:right="240"'
                        )
                dst.writestr(path, data)
        choose(p, name + ".docx", previous.getvalue())
        expect(loc("#filename")).to_have_text(name)
        expect(loc("#status")).to_have_text("Saved")
        assert loc(".tiptap").inner_text() == original
        check_left_aligned(p)
    choose(p, "The first ferry.docx", word)
    expect(loc("#filename")).to_have_text("The first ferry")
    expect(loc("#status")).to_have_text("Saved")
    assert loc(".tiptap").inner_text() == original
    expect(loc("html")).to_have_attribute("data-columns", "2")
    tool(p, "[data-act=md]")
    expect(loc("#toast")).to_contain_text("Saved The first ferry.md")
    md = p.evaluate("window.disk['The first ferry.md']")
    assert "# The first ferry" in md and "**A quiet crossing**" in md and "<u>" not in md, md
    tool(p, "[data-act=pdf]")
    expect(loc("#toast")).to_contain_text(".pdf")
    doc = p.evaluate("JSON.parse(window.disk['The first ferry.pdf'])")
    assert (
        doc["attrs"]["columns"] == 2
        and doc["content"][-1]["content"][0]["text"] == "Montréal & São Paulo"
    ), doc
    expect(loc("#filename")).to_have_text("The first ferry")
    p.evaluate("window.systemFonts=true;window.print=()=>window.printed=true")
    p.keyboard.press("Control+Shift+p")
    expect(loc("#heading")).to_contain_text("system fonts")
    loc("#accept").click()
    expect(loc("#scroll")).not_to_have_attribute("inert", "")
    assert p.evaluate("window.printed")
    p.evaluate("window.systemFonts=false")
    print("Word readback, PDF request, font fallback and Markdown passed.", flush=True)
    p.keyboard.press("Control+End")
    p.keyboard.insert_text(" in the morning")
    expect(loc("#filename")).to_have_attribute("data-dirty", "")
    p.keyboard.press("Control+n")
    loc("#cancel").click()
    expect(loc(".tiptap")).to_contain_text("in the morning")
    p.evaluate("window.cancelSave=true")
    p.keyboard.press("Control+n")
    loc("#accept").click()
    expect(loc("#scroll")).not_to_have_attribute("inert", "")
    expect(loc(".tiptap")).to_contain_text("in the morning")
    p.evaluate("window.cancelSave=false;window.saveError=true")
    p.keyboard.press("Control+s")
    expect(loc("#description")).to_contain_text("outside Written")
    loc("#accept").click()
    p.evaluate("window.saveError=false")
    p.keyboard.press("Control+s")
    expect(loc("#status")).to_have_text("Saved")
    choose(p, "bad.docx", b"bad document")
    expect(loc("#description")).to_contain_text("readable Word")
    loc("#accept").click()
    expect(loc(".tiptap")).to_contain_text("in the morning")
    print("Cancelled save, save conflict, and malformed file preserved existing work.", flush=True)
    choose(p, "new.txt", "Café\nlight ⚓".encode())
    expect(loc(".tiptap")).to_contain_text("light ⚓")
    expect(loc("#filename")).to_have_text("Untitled")
    p.keyboard.press("Control+End")
    tool(p, "[data-act=heading]")
    expect(loc(".tiptap h2")).to_have_text("light ⚓")
    tool(p, "[data-act=paragraph]")
    tool(p, "[data-act=bulletList]")
    expect(loc(".tiptap ul")).to_have_count(1)
    tool(p, "[data-act=orderedList]")
    expect(loc(".tiptap ol")).to_have_count(1)
    tool(p, "[data-act=orderedList]")
    tool(p, "[data-act=blockquote]")
    expect(loc(".tiptap blockquote")).to_have_count(1)
    expect(loc(".tiptap blockquote")).to_have_css("font-style", "normal")
    p.keyboard.press("Control+z")
    expect(loc(".tiptap blockquote")).to_have_count(0)
    p.keyboard.press("Control+y")
    expect(loc(".tiptap blockquote")).to_have_count(1)
    print("Text import, headings, list conversion, quotation, undo and redo passed.", flush=True)
    tool(p, "[data-theme=light]")
    expect(loc("body")).to_have_css("background-color", "rgb(255, 255, 255)")
    expect(loc(".tiptap")).to_have_css("color", "rgb(0, 0, 0)")
    tool(p, "[data-theme=auto]")
    p.emulate_media(color_scheme="light")
    expect(loc("#status")).to_have_text("Draft saved")
    p.reload()
    expect(loc("html")).to_have_attribute("data-mode", "light")
    expect(loc("[data-theme=auto]")).to_have_attribute("aria-pressed", "true")
    p.emulate_media(color_scheme="dark")
    expect(loc("html")).to_have_attribute("data-mode", "dark")
    tool(p, "[data-theme=dark]")
    p.keyboard.press("Control+=")
    expect(loc(".tiptap")).to_have_css("font-size", "17.6px")
    p.keyboard.press("Control+0")
    expect(loc(".tiptap")).to_have_css("font-size", "16px")
    p.keyboard.press("Escape")
    expect(loc("#menu")).to_be_hidden()
    p.keyboard.press("F10")
    expect(loc("#menu")).to_be_visible()
    expect(loc("[data-act=new]")).to_be_focused()
    p.keyboard.press("F10")
    expect(loc("#menu")).to_be_hidden()
    expect(loc(".tiptap")).to_be_focused()
    p.keyboard.press("Alt+f")
    expect(loc("#files")).to_be_visible()
    p.keyboard.press("Escape")
    p.keyboard.press("F1")
    expect(loc("#help")).to_be_visible()
    p.keyboard.press("Escape")
    expect(loc("#help")).to_be_hidden()
    print("Theme, display zoom and keyboard access in the quiet editor passed.", flush=True)
    p.evaluate("window.storageError=true")
    p.keyboard.insert_text("X")
    expect(loc("#save")).to_have_attribute("data-state", "error")
    expect(loc("#toast")).to_contain_text("Draft not saved")
    p.evaluate("window.wails.EventsNotify(JSON.stringify({name:'written:close',data:[]}))")
    expect(loc("#confirm")).to_be_visible()
    loc("#cancel").click()
    assert not p.evaluate('window.commands.includes("Finish")')
    p.evaluate("window.storageError=false")
    loc("[data-act=close]").click()
    p.wait_for_timeout(170)
    assert p.evaluate('window.commands.includes("Finish")')
    assert "X" in p.evaluate("localStorage.getItem('testdraft')")
    print("Failed recovery warning, cancelled close, final flush and exit passed.", flush=True)
    assert not errors, errors
    ctx.close()


def column_flow_test(b):
    ctx = b.new_context(viewport={"width": 1280, "height": 800})
    p, errors = render(ctx)
    if not p.evaluate("CSS.supports('column-height: 60vh') && CSS.supports('column-wrap: wrap')"):
        ctx.close()
        return

    def flow():
        # The side of the page that each line of text is on, and its height.
        return p.evaluate("""() => {
          const root = document.querySelector('.tiptap').getBoundingClientRect()
          const lines = []
          for (const el of document.querySelectorAll('.tiptap p')) {
            const range = document.createRange()
            range.selectNodeContents(el)
            for (const box of range.getClientRects())
              lines.push([box.left - root.left < root.width / 2 ? 'left' : 'right', box.top - root.top])
          }
          return lines
        }""")

    p.keyboard.press("Control+Alt+1")
    p.keyboard.insert_text("Night notes")
    p.keyboard.press("Enter")
    p.keyboard.press("Control+Shift+2")
    sides = []
    for i in range(48):
        p.keyboard.insert_text("Line " + str(i + 1))
        lines = flow()
        # Text already written never moves to the other column.
        assert [side for side, _ in lines[:-1]] == sides, (i, lines)
        sides = [side for side, _ in lines]
        if i < 47:
            p.keyboard.press("Enter")
    order = [side for i, side in enumerate(sides) if not i or side != sides[i - 1]]
    assert order[:3] == ["left", "right", "left"], sides
    # The left column runs to the bottom of the window before the right begins,
    # and each column reads downward.
    first = sides.index("right")
    limit = p.locator(".tiptap").evaluate("e => parseFloat(getComputedStyle(e).columnHeight)")
    step = lines[1][1] - lines[0][1]
    assert limit - step < lines[first - 1][1] + step < limit + step, (limit, lines)
    assert abs(lines[first][1] - lines[0][1]) < 1, lines
    for before, after in zip(lines, lines[1:]):
        assert before[0] != after[0] or before[1] < after[1], (before, after)
    caret = p.evaluate("getSelection().getRangeAt(0).getBoundingClientRect().top")
    assert 0 < caret < 800, caret
    assert not errors, errors
    ctx.close()
    print("Two columns fill the left side before the right while typing.", flush=True)


def legacy_column_flow_test(b):
    """An older WebView2 must not rebalance a short article on every keystroke."""
    ctx = b.new_context(viewport={"width": 1280, "height": 800})
    p, errors = render(ctx)
    # Exercise the fallback even in a current Chromium.
    p.evaluate("""() => {
      for (const sheet of document.styleSheets)
        for (let i = sheet.cssRules.length - 1; i >= 0; i--)
          if (sheet.cssRules[i].conditionText?.includes('column-wrap')) sheet.deleteRule(i)
    }""")

    def flow():
        return p.evaluate("""() => {
          const editor = document.querySelector('.tiptap')
          const root = editor.getBoundingClientRect()
          const rows = []
          for (const paragraph of editor.querySelectorAll('p:not(.article-title)')) {
            const range = document.createRange()
            range.selectNodeContents(paragraph)
            for (const rect of range.getClientRects()) {
              rows.push([rect.left - root.left < root.width / 2 ? 'left' : 'right',
                         rect.top - root.top, rect.bottom - root.top])
            }
          }
          return {rows, height: root.height, width: editor.clientWidth, scroll: editor.scrollWidth}
        }""")

    p.keyboard.insert_text("Newspaper notes")
    p.keyboard.press("Enter")
    p.keyboard.press("Control+Shift+2")
    first_right = None
    for i in range(48):
        p.keyboard.insert_text("Line " + str(i + 1))
        geometry = flow()
        rows = geometry["rows"]
        sides = [side for side, _, _ in rows]
        assert len(rows) == i + 1, rows
        assert geometry["scroll"] <= geometry["width"] + 2, geometry
        if i < 5:
            assert sides == ["left"] * (i + 1), sides
        if "right" in sides and first_right is None:
            first_right = sides.index("right")
            assert first_right >= 5, rows
            assert abs(rows[first_right][1] - rows[0][1]) < 2, rows
            step = rows[1][1] - rows[0][1]
            assert geometry["height"] - 2 * step < rows[first_right - 1][2] <= geometry["height"] + 2, geometry
        assert sides == sorted(sides), sides
        if i < 47:
            p.keyboard.press("Enter")
    assert first_right is not None
    assert len([side for side, _, _ in flow()["rows"] if side == "right"]) > 10

    original = p.locator(".tiptap").inner_text()
    for width, height in [(1480, 1000), (940, 620)]:
        p.set_viewport_size({"width": width, "height": height})
        p.wait_for_timeout(150)
        geometry = flow()
        assert geometry["scroll"] <= geometry["width"] + 2, geometry
        assert len(geometry["rows"]) == 48, geometry
        assert p.locator(".tiptap").inner_text() == original

    # Changing to one column removes the fallback without changing the text.
    p.keyboard.press("Control+Shift+1")
    expect(p.locator(".tiptap")).to_have_css("column-count", "auto")
    assert not p.locator("#editor").evaluate("e => e.hasAttribute('data-column-flow')")
    assert p.locator(".tiptap").inner_text() == original
    assert not errors, errors
    ctx.close()
    print("Legacy two-column flow, long text, and resizing passed.", flush=True)


def pages_test(b):
    """The marks, the page number and the PDF agree with the browser's own printing."""
    ctx = b.new_context(viewport={"width": 1280, "height": 800}, reduced_motion="reduce")
    p, errors = render(ctx)
    l = p.locator
    words = (
        "The rain keeps everyone inside a little longer, and for a while nobody in the "
        "long-standing room says anything about 1984 or the weather. "
    )

    def text(value, **more):
        return {"type": "text", "text": value, **more}

    def block(kind, *content, **attrs):
        return {"type": kind, "attrs": attrs, "content": list(content)}

    def load(content, columns=1, template="mono"):
        doc = {"type": "doc", "attrs": {"columns": columns, "template": template, "dropCap": template != "essay"}, "content": content}
        p.evaluate(
            "d => localStorage.setItem('testdraft', JSON.stringify({doc: d, cursor: 1, dirty: true}))",
            doc,
        )
        p.reload()
        l(".tiptap").wait_for()
        p.evaluate("document.fonts.ready")
        p.wait_for_timeout(350)

    def printed():
        return len(re.findall(rb"/Type\s*/Page\b", p.pdf(prefer_css_page_size=True)))

    def total():
        return int(l("#number").inner_text().split(" of ")[1])

    def flow():
        p.evaluate("window.disk = {}")
        p.keyboard.press("Control+Shift+p")
        p.wait_for_function("Object.keys(window.disk).length")
        found = []

        def visit(node):
            if "flow" in node.get("attrs", {}):
                full = "".join(c.get("text", "\n") for c in node.get("content", []))
                found.append((full, node["attrs"]["flow"]))
            else:
                [visit(child) for child in node.get("content", [])]

        visit(p.evaluate("JSON.parse(Object.values(window.disk)[0])"))
        return found

    expect(l("#number")).to_have_text("1 of 1")
    expect(l(".mark-page")).to_have_count(0)
    body = []
    for i in range(34):
        if i % 6 == 4:
            body.append(block("heading", text("The second crossing"), level=2 + i % 2))
        if i % 9 == 5:
            item = block("listItem", block("paragraph", text(words)))
            body += [block("bulletList", item, item), block("blockquote", item["content"][0])]
        body.append(
            block(
                "paragraph",
                text(words * (1 + i % 3)),
                text("Quiet \U0001f6a2 river.", marks=[{"type": "bold"}]),
                {"type": "hardBreak"},
                text(words[: 20 + 3 * i]),
            )
        )
    body.insert(0, block("heading", text("Notes from the corner table"), level=1))
    for template in ("mono", "essay", "brief"):
        for columns in (1, 2):
            load(body, columns, template)
            pages = total()
            assert pages == printed() > 3, (template, columns, pages)
            expect(l(".mark-page")).to_have_count(pages - 1)
            # Every line goes to the PDF once, in order and in its own column.
            lines = flow()
            order = [column for _, rows in lines for _, column in rows]
            assert order == sorted(order) and order[-1] // columns == pages - 1, order
            for full, rows in lines:
                starts = [start for start, _ in rows]
                assert starts[0] == 0 and starts == sorted(set(starts)), (full, rows)
                assert starts[-1] <= len(full.encode("utf-16-le")) // 2, (full, rows)

    # A line break at the end leaves an empty line, in the PDF too.
    load([block("paragraph", text("five"), {"type": "hardBreak"}), block("paragraph", text("six"))])
    assert [rows for _, rows in flow()] == [[[0, 0], [5, 0]], [[0, 0]]], flow()

    # Stop just before a page begins, and it is gone. Add its first line, and it is back.
    load([block("paragraph", text(words * 60))], 1, "essay")
    [(full, rows)] = flow()
    start = next(start for start, column in rows if column == 1)
    load([block("paragraph", text(full[:start].rstrip()))], 1, "essay")
    assert total() == printed() == 1
    load([block("paragraph", text(full[: start + 160]))], 1, "essay")
    assert total() == printed() == 2

    # The mark sits at the first word of the page and follows typing above it.
    load(body, 1, "essay")
    mark = l(".mark-page").first
    before = mark.bounding_box()
    p.keyboard.press("Control+Home")
    p.keyboard.insert_text("A longer title that runs on to a second line of the page ")
    p.wait_for_timeout(60)
    assert mark.bounding_box()["y"] > before["y"]
    p.wait_for_timeout(500)
    assert total() == printed()
    expect(l("#number")).to_have_text(re.compile("^1 of "))
    pages = total()

    # The marks and the number stay out of the text and the way of a click.
    assert p.evaluate("getComputedStyle(document.querySelector('#marks')).pointerEvents") == "none"
    p.keyboard.press("Control+End")
    expect(l("#number")).to_have_text(f"{pages} of {pages}")
    # Let the browser finish scrolling to the end first.
    p.wait_for_timeout(300)
    p.evaluate("document.querySelector('#scroll').scrollTop = 0")
    expect(l("#number")).to_have_text(f"1 of {pages}")

    # The view opens on the current page. Keys, the wheel and a drag turn it.
    l("#number").click()
    label = l("#page-label")
    expect(l("#pages")).to_be_visible()
    expect(l(".leaf")).to_have_count(pages)
    expect(label).to_have_text(f"1 of {pages}")
    p.keyboard.press("ArrowRight")
    expect(label).to_have_text(f"2 of {pages}")
    p.keyboard.press("End")
    expect(label).to_have_text(f"{pages} of {pages}")
    p.keyboard.press("ArrowRight")
    p.keyboard.press("Home")
    expect(label).to_have_text(f"1 of {pages}")
    p.mouse.move(640, 400)
    p.mouse.wheel(0, 120)
    expect(label).to_have_text(f"2 of {pages}")
    p.wait_for_timeout(400)
    # A small notch, as on a scaled display, turns one page too.
    p.mouse.wheel(0, -40)
    expect(label).to_have_text(f"1 of {pages}")
    p.wait_for_timeout(400)
    p.mouse.wheel(0, 40)
    expect(label).to_have_text(f"2 of {pages}")
    p.wait_for_timeout(400)
    # The window can still be moved and minimized.
    p.evaluate("window.messages = []")
    l("[data-act=min]").click()
    p.mouse.move(640, 20)
    p.mouse.down()
    p.mouse.move(650, 24)
    p.mouse.up()
    assert p.evaluate("window.messages.includes('Wm') && window.messages.includes('drag')")
    p.keyboard.press("ArrowRight")
    expect(label).to_have_text(f"3 of {pages}")
    p.keyboard.press("ArrowLeft")
    expect(label).to_have_text(f"2 of {pages}")
    p.mouse.move(640, 400)
    p.mouse.down()
    p.mouse.move(420, 400, steps=6)
    p.wait_for_timeout(120)
    p.mouse.up()
    expect(label).to_have_text(f"3 of {pages}")
    # A page at the side moves to the middle, and the middle one opens.
    p.mouse.click(300, 400)
    expect(label).to_have_text(f"2 of {pages}")
    p.wait_for_timeout(100)
    p.mouse.click(640, 400)
    expect(l("#pages")).to_be_hidden()
    expect(l(".leaf")).to_have_count(0)
    expect(l(".tiptap")).to_be_focused()
    expect(l("#number")).to_have_text(f"2 of {pages}")
    assert abs(mark.bounding_box()["y"] - 200) < 60, mark.bounding_box()

    # Esc returns to the same place, and a swipe on the number opens the view.
    top = l("#scroll").evaluate("e => e.scrollTop")
    p.keyboard.press("Control+Shift+Digit5")
    p.keyboard.press("ArrowRight")
    p.keyboard.press("Escape")
    expect(l("#pages")).to_be_hidden()
    assert top == l("#scroll").evaluate("e => e.scrollTop")
    p.mouse.move(640, 780)
    p.mouse.down()
    p.mouse.move(400, 780, steps=8)
    expect(l("#pages")).to_be_visible()
    p.wait_for_timeout(120)
    p.mouse.up()
    expect(label).to_have_text(f"3 of {pages}")
    # Choosing the page in view brings a cursor left on another page along.
    p.keyboard.press("Escape")
    p.keyboard.press("Control+Home")
    p.wait_for_timeout(300)
    l("#scroll").evaluate("e => { e.scrollTop = e.scrollHeight * 0.6 }")
    expect(l("#number")).not_to_have_text(f"1 of {pages}")
    seen = l("#number").inner_text()
    p.keyboard.press("Control+Shift+Digit5")
    expect(label).to_have_text(seen)
    p.keyboard.press("Enter")
    p.wait_for_timeout(100)
    expect(l("#number")).to_have_text(seen)
    assert p.evaluate("""() => {
      // Chromium returns an empty rectangle at a paragraph offset after a hard break.
      const {view} = document.querySelector('.tiptap').editor
      const s = getSelection()
      if (!s.isCollapsed || !view.dom.contains(s.anchorNode)) return false
      const caret = view.coordsAtPos(view.posAtDOM(s.anchorNode, s.anchorOffset))
      return caret.top > 0 && caret.top < innerHeight
    }""")
    # Moving the cursor back over the mark, without typing, changes the number.
    p.keyboard.press("ArrowLeft")
    expect(l("#number")).to_have_text(f"{int(seen.split()[0]) - 1} of {pages}")

    # A file opened from Windows replaces the text, so the view goes away.
    p.keyboard.press("Control+Shift+Digit5")
    expect(l("#pages")).to_be_visible()
    p.evaluate("window.wails.EventsNotify(JSON.stringify({name: 'written:open', data: []}))")
    expect(l("#pages")).to_be_hidden()
    expect(l("#scroll")).not_to_have_attribute("inert", "")
    p.keyboard.press("Control+Shift+Digit5")
    expect(l("#pages")).to_be_visible()

    # Closing the window from here still works.
    p.evaluate("window.wails.EventsNotify(JSON.stringify({name: 'written:close', data: []}))")
    expect(l("#pages")).to_be_hidden()
    assert not errors, errors
    ctx.close()
    print("Page marks, numbers and the pages view match the printed pages.", flush=True)


def long_document_test(b):
    ctx = b.new_context(viewport={"width": 1120, "height": 790}, device_scale_factor=1.5)
    p, errors = render(ctx)
    p.keyboard.insert_text("Night notes")
    p.keyboard.press("Enter")
    p.keyboard.press("Control+Shift+2")
    for _ in range(28):
        p.keyboard.insert_text(
            "The light on the opposite bank was hardly visible through the rain. A flash of yellow and it was gone."
        )
        p.keyboard.press("Enter")
    p.keyboard.insert_text("At the end")

    def caret():
        p.wait_for_timeout(150)
        return p.evaluate("""() => {
          const box=getSelection().getRangeAt(0).getBoundingClientRect()
          const area=document.querySelector('#scroll').getBoundingClientRect()
          return [(box.top-area.top)/area.height,(box.bottom-area.top)/area.height]
        }""")

    start, end = caret()
    assert 0.4 < start < 0.65, (start, end)
    cols = p.evaluate("""()=> {
        const r=document.querySelector('.tiptap').getBoundingClientRect();
        return [r.x,r.width,innerWidth,document.querySelector('#scroll').scrollWidth,
          [...document.querySelectorAll('.tiptap p')].some(e=>e.getBoundingClientRect().left>innerWidth/2)]
    }""")
    assert cols[3] <= cols[2] and cols[-1], cols
    check_margins(p)
    p.set_viewport_size({"width": 490, "height": 500})
    assert p.evaluate("""() => {
        const scroll = document.querySelector('#scroll')
        const button = document.querySelector('#menu-button')
        return scroll.scrollTop > 0 && button.getBoundingClientRect().bottom <= scroll.getBoundingClientRect().top
    }""")
    for key in (
        "Control+=",
        "Control+=",
        "Control+-",
        "Control+0",
        "Control+Shift+1",
        "Control+Shift+2",
    ):
        p.keyboard.press(key)
        start, end = caret()
        assert 0 < start < end < 1, (start, end)
    # A new document can paint before its first page measurement. After a
    # redraft and save, none of the old article's marks belong to that frame.
    p.keyboard.press("Shift+Home")
    p.keyboard.press("Control+d")
    expect(p.locator("#draft-text")).to_be_focused()
    p.keyboard.insert_text("Closing words.")
    p.keyboard.press("F1")
    p.keyboard.press("Control+s")
    settle(p)
    expect(p.locator(".mark-page").first).to_be_attached()
    p.evaluate("""() => {
        const later = window.setTimeout
        window.setTimeout = (run, ms, ...args) => later(run, ms === 0 ? 200 : ms, ...args)
    }""")
    p.keyboard.press("Control+n")
    settle(p)
    expect(p.locator(".mark-page")).to_have_count(0)
    expect(p.locator("#number")).to_have_text("1 of 1")
    assert not errors, errors
    print(
        "Long document at 150% scale, redraft, save and fresh page marks passed.",
        flush=True,
    )
    ctx.close()


def intro_test(b):
    """Scattered pixels gather into the icon's W, which then leaves by itself."""
    ctx = b.new_context(viewport={"width": 1152, "height": 800})
    # Hold the opening so that each moment can be checked.
    ctx.add_init_script("""
        const animate = Element.prototype.animate
        Element.prototype.animate = function (...args) {
            const clock = animate.apply(this, args)
            if (this.id === 'intro') { clock.pause(); window.opening = clock }
            return clock
        }
        const later = window.setTimeout
        window.setTimeout = (run, ms, ...args) => ms === 3000 ? 0 : later(run, ms, ...args)
    """)
    p, errors = render(ctx)
    # Compare the canvas with the icon's own path, drawn at the same size.
    path = re.search(r'<path[^>]* d="([^"]+)"', (ROOT / "build/written.svg").read_text()).group(1)
    compare = """async ([time, path]) => {
        opening.currentTime = time
        for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame)
        const shown = document.querySelector('#intro canvas')
        const icon = new OffscreenCanvas(shown.width, shown.height).getContext('2d')
        icon.translate(shown.width / 2 - 112, shown.height / 2 - 112)
        icon.scale(3.5, 3.5)
        icon.fill(new Path2D(path), 'evenodd')
        const all = [0, 0, shown.width, shown.height]
        const a = shown.getContext('2d').getImageData(...all).data
        const b = icon.getImageData(...all).data
        let drawn = 0, different = 0
        for (let i = 3; i < a.length; i += 4) {
            if (a[i] > 40) drawn++
            if (Math.abs(a[i] - b[i]) > 40) different++
        }
        return [drawn, different]
    }"""
    drawn, different = p.evaluate(compare, [400, path])
    assert drawn > 1000 and different > 10000, (drawn, different)
    drawn, different = p.evaluate(compare, [1800, path])
    assert drawn > 10000 and different == 0, (drawn, different)
    p.evaluate("opening.play()")
    expect(p.locator("#intro")).to_have_count(0)
    assert not errors, errors
    ctx.close()
    # The editor starts without the opening when the window has no size yet or
    # the browser can't draw it.
    for broken in [
        "Object.defineProperty(window, 'innerWidth', { get: () => 0 })",
        "CanvasRenderingContext2D.prototype.getImageData = () => { throw Error('No canvas') }",
    ]:
        ctx = b.new_context()
        ctx.add_init_script(broken)
        p, errors = render(ctx)
        expect(p.locator("#intro")).to_have_count(0, timeout=1000)
        p.keyboard.type("words")
        expect(p.locator(".tiptap")).to_have_text("words")
        assert not errors, errors
        ctx.close()
    print("The opening pixels form the icon's W and clear by themselves.", flush=True)


def literal_test(b):
    ctx = b.new_context(viewport={"width": 1152, "height": 800})
    p, errors = render(ctx)
    l = p.locator
    editor = l(".tiptap")
    expect(editor.locator("h1")).to_have_count(0)
    for attr, val in [
        ("spellcheck", "false"),
        ("writingsuggestions", "false"),
        ("autocorrect", "off"),
        ("autocapitalize", "off"),
        ("autocomplete", "off"),
    ]:
        expect(editor).to_have_attribute(attr, val)
    expect(l("#intro")).to_be_visible()
    p.keyboard.type("i")
    expect(l("#intro")).to_have_count(0)
    expect(editor).to_have_text("i")
    lines = [
        "i dont  thnk.  still lowercase...",
        '"words" -- ???  ',
        "i won't 'fix' it",
        "# title",
        "---",
        "* star",
        "1. test",
        "> hi",
        "**bold** _italic_",
        "   a@b.com   ",
        "",
    ]
    for i, line in enumerate(lines):
        if i:
            p.keyboard.press("Enter")
        p.keyboard.type(line if i else line[1:])
    p.keyboard.press("Tab")
    paste = "teh WORD.  ...   ---\n\n# def\n>   quote!\n\n\t end.   \n"
    p.evaluate(
        """text=>{
        const d=new DataTransfer()
        d.setData('text/plain',text)
        d.setData('text/html','<em>Other content</em>')
        document.querySelector('.tiptap').dispatchEvent(new ClipboardEvent(
            'paste',{bubbles:true,cancelable:true,clipboardData:d}))
    }""",
        paste,
    )
    # The one change to typed text: two hyphens become an em dash.
    lines[1] = lines[1].replace("--", "—")
    original = "\n".join(lines) + "\t" + paste

    def read():
        return editor.evaluate(r"""el=>Array.from(el.children).map(e=>e.textContent).join('\n')""")

    expect(editor.locator("strong,u,em,ol,ul,blockquote,h1,h2,h3")).to_have_count(0)
    assert read() == original, repr(read())
    p.keyboard.press("Control+Shift+m")
    expect(l("#toast")).to_contain_text(".md")
    md = p.evaluate("Object.values(window.disk)[0]")
    assert md == original
    p.keyboard.press("Control+s")
    expect(l("#status")).to_have_text("Saved")
    name, data = p.evaluate("Object.entries(window.disk).find(x=>x[0].endsWith('.docx'))")
    word = base64.b64decode(data)
    p.keyboard.press("Control+n")
    expect(l("#status")).to_have_text("New document")
    choose(p, name, word)
    expect(l("#status")).to_have_text("Saved")
    assert read() == original
    choose(p, "raw.md", md.encode())
    expect(l("#filename")).to_have_text("Untitled")
    assert read() == original
    print(
        "First keystroke, literal typing, clipboard, Markdown and exact Word round trip passed.",
        flush=True,
    )
    assert not errors, errors
    ctx.close()


def em_dash_test(b):
    ctx = b.new_context(viewport={"width": 1152, "height": 800})
    p, errors = render(ctx)
    line = p.locator(".tiptap > *").last

    def shows(text):
        assert line.text_content() == text, repr(line.text_content())

    def new():
        settle(p)
        p.keyboard.press("Control+n")
        p.locator("#discard").click()
        expect(p.locator("#status")).to_have_text("New document")
        settle(p)

    p.keyboard.type("and even -")
    shows("and even -")
    p.keyboard.type("-")
    shows("and even —")
    p.keyboard.type(" to some extent--our own")
    shows("and even — to some extent—our own")
    # Undo takes back the words, then the change. Typing on leaves the hyphens.
    p.keyboard.press("Control+z")
    shows("and even — to some extent—")
    p.keyboard.press("Control+z")
    shows("and even — to some extent--")
    p.keyboard.type(" kept")
    shows("and even — to some extent-- kept")
    new()
    # Longer rows, and single hyphens, stay as typed.
    for text in ("---", "-----", "well-known - and", "- - -"):
        p.keyboard.type(text)
        shows(text)
        p.keyboard.press("Enter")
    # A hyphen after a dash that was made earlier is only a hyphen.
    p.keyboard.type("a--")
    p.keyboard.press("ArrowLeft")
    p.wait_for_timeout(300)
    p.keyboard.press("ArrowRight")
    p.wait_for_timeout(300)
    p.keyboard.type("-")
    shows("a—-")
    new()
    # Bold, titles and lists.
    p.keyboard.press("Control+b")
    p.keyboard.type("bold--text")
    expect(line.locator("strong")).to_have_text("bold—text")
    new()
    # Bold chosen right after a dash holds for a hyphen and the words after it.
    p.keyboard.type("a--")
    p.keyboard.press("Control+b")
    p.keyboard.type("-text")
    shows("a—-text")
    expect(line.locator("strong")).to_have_text("-text")
    new()
    p.keyboard.type("## THE FERRY -- A TITLE")
    expect(p.locator(".tiptap h1.gothic")).to_have_text("THE FERRY — A TITLE")
    new()
    tool(p, "[data-act=bulletList]")
    p.keyboard.type("one--two")
    expect(p.locator(".tiptap li")).to_have_text("one—two")
    assert not errors, errors
    print("Em dash while typing, its undo and rows of hyphens passed.", flush=True)
    ctx.close()


def verbatim_export_test(b):
    ctx = b.new_context(reduced_motion="reduce")
    p, errors = render(ctx)
    l = p.locator
    first, second = "teh  --- ' \" ...   ", "i.  😄 e\u0301 ä 🙂 <= != -> 和"
    p.keyboard.type(first)
    # A correction event from a proofreader must not rewrite the selected text.
    assert l(".tiptap").evaluate("""el=>!el.dispatchEvent(new InputEvent('beforeinput', {
        bubbles:true, cancelable:true, inputType:'insertReplacementText',data:'the'
    }))""")
    p.keyboard.press("Shift+Enter")
    p.keyboard.insert_text(second)
    p.keyboard.press("Control+Shift+m")
    expect(l("#toast")).to_contain_text(".md")
    assert p.evaluate("Object.values(window.disk)[0]") == first + "\n" + second
    p.keyboard.press("Control+s")
    expect(l("#status")).to_have_text("Saved")
    name, data = p.evaluate("Object.entries(window.disk).find(x=>x[0].endsWith('.docx'))")
    p.keyboard.press("Control+n")
    expect(l("#status")).to_have_text("New document")
    choose(p, name, base64.b64decode(data))
    expect(l("#status")).to_have_text("Saved")
    assert l(".tiptap p").evaluate("el=>el.innerText") == first + "\n" + second
    # A pasted form feed is legal in plain text and invalid in XML 1.0.
    p.keyboard.press("Control+End")
    # Let Chromium deliver selectionchange before dispatching a synthetic paste.
    p.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
    extra = "a\x0cb"
    l(".tiptap").evaluate(
        """(el,raw)=>{
        const d=new DataTransfer()
        d.setData('text/plain',raw)
        el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:d}))
    }""",
        extra,
    )
    p.keyboard.press("Control+s")
    expect(l("#description")).to_contain_text("U+000C")
    l("#accept").click()
    assert p.evaluate("name=>window.disk[name]", name) == data
    assert l(".tiptap p").evaluate("el=>el.textContent") == first + second + extra
    p.keyboard.press("Control+Shift+m")
    expect(l("#scroll")).not_to_have_attribute("inert", "")
    assert first + "\n" + second + extra in p.evaluate("Object.values(window.disk)")
    assert not errors, errors
    ctx.close()
    print(
        "Replacement blocking, Unicode, explicit line breaks and safe Word refusal passed.",
        flush=True,
    )


def immediate_paste_test(b):
    ctx = b.new_context(reduced_motion="reduce")
    p, errors = render(ctx)
    p.keyboard.type("keep replace keep")
    # Select and paste in one task, before the editor hears about the selection.
    p.locator(".tiptap").evaluate(
        """el=>{
        const text=el.querySelector('p').firstChild
        getSelection().setBaseAndExtent(text,5,text,12)
        const d=new DataTransfer()
        d.setData('text/plain','pasted')
        el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:d}))
    }"""
    )
    expect(p.locator(".tiptap")).to_have_text("keep pasted keep")
    assert not errors, errors
    print("Paste replaces the visible selection immediately.", flush=True)
    ctx.close()


def screenshot_test(b):
    ctx = b.new_context(viewport={"width": 960, "height": 750}, reduced_motion="reduce")
    p, errors = render(ctx)
    l = p.locator
    k = p.keyboard.press
    k("Control+Alt+1")
    p.keyboard.type("10:00  ->  10:15")
    k("Enter")
    p.keyboard.insert_text("i dont...  --- this stays 'as is'.")
    text = l(".tiptap").inner_text()
    expect(l("#view button[data-template]")).to_have_count(3)

    def capture(whole=False):
        p.evaluate("document.querySelector('#toast').hidden=true")
        k("Control+Shift+4")
        expect(l("#grab")).to_be_visible()
        if whole:
            k("Enter")
        else:
            p.mouse.move(540, 675)
            p.mouse.down()
            p.mouse.move(0, 0, steps=3)
            expect(l("#grab span")).to_have_text("1080 × 1350")
            p.mouse.up()
        expect(l("#grab")).to_have_count(0)

    def check_picture(width, height):
        expect(l("#toast")).to_be_visible(timeout=8000)
        expect(l("#toast")).to_contain_text(".png")
        # Two columns begin further left than the button area reaches with one.
        blank = min(200, int(l(".tiptap").bounding_box()["x"] * 2) - 4)
        size, colors = p.evaluate("""async blank=>{
            const d=Object.entries(window.disk).filter(x=>x[0].endsWith('.png')).at(-1)[1]
            const img=new Image()
            img.src='data:image/png;base64,'+d
            await img.decode()
            const canvas=document.createElement('canvas')
            canvas.width=img.width
            canvas.height=img.height
            const g=canvas.getContext('2d')
            g.drawImage(img,0,0)
            const pixels=g.getImageData(0,0,img.width,Math.min(img.height,450)).data
            // Both the top margin and the entire button area must be blank.
            for(let y=0;y<450;y++) for(let x=0;x<(y<80?img.width:blank);x++) {
                if(pixels[0]!==pixels[(y*img.width+x)*4]) throw Error("Unexpected controls in PNG")
            }
            let different=0
            for(let i=0;i<pixels.length;i+=4) if(pixels[0]!==pixels[i])different++
            return [[img.width,img.height], different]
        }""", blank)
        assert size == [width, height] and colors > 100, (size, colors)
        assert l(".tiptap").inner_text() == text

    tool(p, "[data-act=capture]")
    expect(l("#grab")).to_be_visible()
    expect(l("#menu-button")).to_be_hidden()
    expect(l("#caption")).to_be_hidden()
    p.mouse.click(200, 200)
    expect(l("#grab")).to_be_visible()
    p.mouse.move(0, 0)
    p.mouse.down()
    p.mouse.move(500, 749, steps=3)
    expect(l("#grab span")).to_be_visible()
    expect(l("#grab span")).to_have_text("1000 × 1498")
    k("Escape")
    p.mouse.up()
    expect(l("#grab")).to_have_count(0)
    assert not p.evaluate("window.commands.includes('Capture')")
    capture()
    expect(l("#heading")).to_contain_text("Save the document first")
    l("#cancel").click()
    assert not p.evaluate("Object.keys(window.disk)")
    capture()
    l("#accept").click()
    check_picture(1080, 1350)
    expect(l("#status")).to_have_text("Saved")
    for preset, heading, body, earlier in (
        ("essay", "Libre Franklin", "IBM Plex Serif", "IBM Plex Sans"),
        ("brief", "Newsreader", "IBM Plex Sans", "IBM Plex Serif"),
        ("mono", "Fira Sans", "Fira Code", ""),
    ):
        tool(p, "button[data-template=" + preset + "]")
        expect(l("html")).to_have_attribute("data-template", preset)
        p.evaluate("document.fonts.ready")
        assert heading in l(".tiptap h1").evaluate("e=>getComputedStyle(e).fontFamily")
        assert body in l(".tiptap p").evaluate("e=>getComputedStyle(e).fontFamily")
        check_left_aligned(p)
        if preset == "essay":
            k("Control+z")
            expect(l("html")).to_have_attribute("data-template", "mono")
            k("Control+y")
        k("Control+Shift+2")
        k("Control+s")
        expect(l("#status")).to_have_text("Saved")
        name, data = p.evaluate("Object.entries(window.disk).find(x=>x[0].endsWith('.docx'))")
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(data))) as z:
            styles = z.read("word/styles.xml").decode()
            assert heading in styles and body in styles
        k("Control+n")
        expect(l("#status")).to_have_text("New document")
        choose(p, name, base64.b64decode(data))
        expect(l("#status")).to_have_text("Saved")
        expect(l("html")).to_have_attribute("data-template", preset)
        expect(l("html")).to_have_attribute("data-columns", "2")
        # A file from 1.2.18 or earlier, which had another heading font, opens in place.
        file = io.BytesIO()
        previous = before_article_titles(base64.b64decode(data), b"Title")
        with zipfile.ZipFile(io.BytesIO(previous)) as z, zipfile.ZipFile(file, "w") as old:
            for part in z.namelist():
                content = z.read(part)
                if part == "word/styles.xml":
                    content, found = re.subn(
                        rf'<w:rFonts w:ascii="{heading}"[^>]*/>'.encode(),
                        f'<w:rFonts w:ascii="{earlier}" w:hAnsi="{earlier}" w:cs="{earlier}"/>'.encode()
                        if earlier
                        else b"",
                        content,
                    )
                    assert found == 3, found
                old.writestr(part, content)
        choose(p, "Earlier.docx", file.getvalue())
        expect(l("#filename")).to_have_text("Earlier")
        expect(l("#status")).to_have_text("Saved")
        expect(l("html")).to_have_attribute("data-template", preset)
        choose(p, name, base64.b64decode(data))
        expect(l("#filename")).to_have_text(name.removesuffix(".docx"))
        capture(True)
        check_picture(1920, 1500)
    p.evaluate("window.failImage=true")
    capture()
    expect(l("#description")).to_contain_text("moved or changed")
    l("#accept").click()
    assert l(".tiptap").inner_text() == text
    p.evaluate("window.failImage=false")
    choose(p, "Unchanged.md", b"i dont...  -- 'rewrite' anything.")
    expect(l(".tiptap")).to_have_text("i dont...  -- 'rewrite' anything.")
    text = l(".tiptap").inner_text()
    saves = p.evaluate("window.commands.filter(x=>x==='Save').length")
    capture(True)
    check_picture(1920, 1500)
    assert p.evaluate("window.commands.filter(x=>x==='Save').length") == saves
    assert not l("#confirm").is_visible()
    assert not errors, errors
    ctx.close()
    print(
        "Three templates, cancel, first save, crop, full PNG, Word reopen and errors passed.",
        flush=True,
    )


def reading_test(b):
    ctx = b.new_context(viewport={"width": 1440, "height": 900}, reduced_motion="reduce")
    p, errors = render(ctx)
    p.keyboard.insert_text("The ferry")
    p.keyboard.press("Enter")
    p.keyboard.press("Control+Alt+1")
    p.keyboard.insert_text("The first office")
    p.keyboard.press("Enter")
    p.keyboard.insert_text(
        "The first ferry left the office pier before the fog had lifted from the flat water. "
        "Nobody on the platform seemed surprised that it was later than the schedule said, "
        "and the clerk turned the radio down so that he could hear what an old man at the "
        "window wanted to know about the evening boat to the island. "
        * 3
    )

    def style():
        return p.evaluate("""() => {
          const css = getComputedStyle(document.querySelector('.tiptap'))
          const title = getComputedStyle(document.querySelector('.tiptap h1'))
          const em = (s) => s.letterSpacing === 'normal' ? 0
            : Math.round(1000 * parseFloat(s.letterSpacing) / parseFloat(s.fontSize)) / 1000
          return {color: css.color, weight: css.fontWeight, spacing: em(css), title: em(title), kerned: title.fontKerning,
            joined: css.fontVariantLigatures === 'common-ligatures' && css.fontFeatureSettings === 'normal'}
        }""")

    def line_length():
        # Characters on each full line of the paragraph, leaving out the last.
        return p.locator(".tiptap p:not(.article-title)").evaluate("""el => {
          const text = el.firstChild, range = document.createRange(), lines = []
          let top = null
          for (let i = 0; i < text.length; i++) {
            range.setStart(text, i)
            range.setEnd(text, i + 1)
            const box = range.getClientRects()[0]
            if (!box) continue
            if (top === null || box.top - top > 5) { lines.push(0); top = box.top }
            lines[lines.length - 1]++
          }
          lines.pop()
          return lines.reduce((a, b) => a + b) / lines.length
        }""")

    gray, black = "rgb(220, 220, 220)", "rgb(0, 0, 0)"
    for template in ("mono", "essay", "brief"):
        mono = template == "mono"
        tool(p, "button[data-template=" + template + "]")
        p.evaluate("document.fonts.ready")
        for mode in ("light", "dark"):
            tool(p, "[data-theme=" + mode + "]")
            p.emulate_media(media="screen")
            assert style() == {
                "color": gray if mode == "dark" else black,
                "weight": "450" if mono and mode == "light" else "400",
                "spacing": 0,
                "title": -0.025 if template == "essay" else -0.015,
                "kerned": "normal",
                "joined": not mono,
            }, (template, mode, style())
            # Paper keeps its own type, whatever the screen shows.
            p.emulate_media(media="print")
            assert style() == {
                "color": black,
                "weight": "400",
                "spacing": 0.008 if mono else 0,
                "title": -0.025 if template == "essay" else -0.015,
                "kerned": "none",
                "joined": False,
            }, (template, mode, style())
            p.emulate_media(media="screen")
        length = line_length()
        print(template, "sets", round(length, 1), "characters a line.", flush=True)
        assert 64 < length < 74, (template, length)
        width = p.locator(".tiptap").bounding_box()["width"]
        assert width == (700 if mono else 600), (template, width)
        p.keyboard.press("Control+Shift+2")
        expect(p.locator("html")).to_have_attribute("data-columns", "2")
        assert p.locator(".tiptap").bounding_box()["width"] == p.viewport_size["width"] - 90, template
        p.keyboard.press("Control+Shift+1")
        expect(p.locator("html")).to_have_attribute("data-columns", "1")
    # The menu still fits beside the narrower column.
    tool(p, "button[data-template=essay]")
    check_layout(p)
    p.keyboard.press("Control+Shift+2")
    check_layout(p)
    p.keyboard.press("Control+Shift+1")
    assert not errors, errors
    print("Text color, weight, spacing, line length and unchanged print type passed.", flush=True)
    ctx.close()


def article_title_test(b):
    ctx = b.new_context(viewport={"width": 1120, "height": 790}, reduced_motion="reduce")
    p, errors = render(ctx)
    l, key = p.locator, p.keyboard.press
    first = l(".tiptap > :first-child")
    cap = l(".tiptap .drop-cap")
    headline = "The winter ferry"
    body = "Silver light crept over the water."
    last = "The bell rang."

    def face(block):
        return block.evaluate("e => getComputedStyle(e).fontFamily.split(',')[0]")

    # A plain line gets the same face as the cap, even with the cap off.
    p.keyboard.type(headline)
    assert face(first) == '"Manufacturing Consent"', face(first)
    expect(first).to_have_attribute("role", "heading")
    expect(cap).to_have_count(0)
    key("Enter")
    p.keyboard.type(body)
    assert face(l(".tiptap > :nth-child(2)")) != face(first)
    key("Enter")
    p.keyboard.type(last)
    tool(p, "#dropCap")
    expect(cap).to_have_text("S")
    assert face(first) == face(cap)
    expect(first.locator(".drop-cap")).to_have_count(0)
    key("Control+Shift+2")
    expect(first).to_have_css("column-span", "all")
    expect(first).to_have_css("text-align", "center")
    settle(p)
    key("Control+s")
    expect(l("#status")).to_have_text("Saved")
    word = base64.b64decode(p.evaluate("window.disk[localStorage.testname]"))
    p.reload()
    expect(first).to_have_text(headline)
    expect(cap).to_have_text("S")
    assert face(first) == face(cap)
    choose(p, "Article.docx", word)
    expect(l("#filename")).to_have_text("Article")
    expect(l("#status")).to_have_text("Saved")
    expect(first).to_have_text(headline)
    expect(cap).to_have_text("S")
    assert face(first) == face(cap)
    # Markdown stays literal even with the automatic title and drop cap.
    settle(p)
    key("Control+Shift+m")
    expect(l("#toast")).to_contain_text(".md")
    md = p.evaluate("Object.entries(window.disk).find(x => x[0].endsWith('.md'))[1]")
    assert md == "\n".join([headline, body, last]), md

    # Without the opening title and its section, this is a 1.3.3 file whose
    # first line is plain text with its S saved separately in a drop cap frame.
    earlier = io.BytesIO()
    old = before_article_titles(word, b"Normal")
    with zipfile.ZipFile(io.BytesIO(old)) as src, zipfile.ZipFile(earlier, "w") as dst:
        for name in src.namelist():
            data = src.read(name)
            if name == "word/document.xml":
                data = re.sub(rb'<w:p>.*?</w:p>', b"", data, count=1)
                data = data.replace(b'<w:type w:val="continuous"/>', b"")
                assert headline.encode() not in data and b'w:dropCap="drop"' in data
            dst.writestr(name, data)
    choose(p, "Older.docx", earlier.getvalue())
    expect(l("#filename")).to_have_text("Older")
    expect(l("#status")).to_have_text("Saved")
    expect(first).to_have_text(body)
    expect(cap).to_have_text("T")
    assert face(first) == face(cap)
    # Edit the article in place and check that the frame moved just once.
    settle(p)
    key("Control+End")
    p.keyboard.insert_text(" Twice.")
    key("Control+s")
    expect(l("#status")).to_have_text("Saved")
    saved = base64.b64decode(p.evaluate("window.disk['Older.docx']"))
    choose(p, "Updated.docx", saved)
    expect(l("#filename")).to_have_text("Updated")
    expect(l("#status")).to_have_text("Saved")
    expect(l(".tiptap > p")).to_have_text([body, last + " Twice."])
    expect(cap).to_have_text("T")
    assert face(first) == face(cap)
    assert not errors, errors
    ctx.close()
    print("Automatic article title, drop cap, recovery, Word and Markdown passed.", flush=True)


def drop_cap_test(b):
    ctx = b.new_context(viewport={"width": 1120, "height": 790}, reduced_motion="reduce")
    p, errors = render(ctx)
    l = p.locator
    cap = l(".tiptap .drop-cap")
    button = l("#dropCap")
    expect(button).to_have_attribute("aria-pressed", "false")
    # An empty page takes the setting. The first letter below the title uses it.
    tool(p, "#dropCap")
    expect(button).to_have_attribute("aria-pressed", "true")
    expect(l("#toast")).to_be_hidden()
    expect(l(".tiptap")).to_be_focused()
    p.keyboard.type("Ferry")
    expect(cap).to_have_count(0)
    p.keyboard.press("Enter")
    text = "I’m told the ferry is late every winter, and nobody minds. " * 8
    p.keyboard.type(text)
    expect(cap).to_have_text("I")
    assert l(".tiptap").inner_text().replace("\n", "") == "Ferry" + text
    p.keyboard.press("Enter")
    p.keyboard.type("Next")

    def body_start():
        p.keyboard.press("Control+Home")
        p.keyboard.press("Control+ArrowDown")

    def lines():
        """Return the sides of the letter, then where each line of its paragraph starts."""
        return p.evaluate("""() => {
          const cap = document.querySelector('.drop-cap')
          const range = document.createRange()
          range.selectNodeContents(cap.closest('p'))
          range.setStartAfter(cap)
          const box = cap.getBoundingClientRect()
          // The space where a line wraps has a rectangle of its own.
          const rows = new Map()
          for (const r of range.getClientRects())
            rows.set(r.top, Math.min(r.left, rows.get(r.top) ?? Infinity))
          return [[box.left, box.right], [...rows.values()]]
        }""")

    for template in ("mono", "essay", "brief"):
        tool(p, "button[data-template=" + template + "]")
        p.evaluate("document.fonts.ready")
        assert p.evaluate("document.fonts.check('20px \"Manufacturing Consent\"')")
        for letter in ("I", "S"):
            body_start()
            p.keyboard.press("Delete")
            p.keyboard.type(letter)
            expect(cap).to_have_text(letter)
            box, rows = lines()
            left = l(".tiptap").bounding_box()["x"]
            assert all(row >= box[1] - 0.5 for row in rows[:3]), (template, letter, box, rows)
            assert all(abs(row - left) < 0.5 for row in rows[3:]) and len(rows) > 4, rows
    body_start()
    p.keyboard.press("Delete")
    p.keyboard.type("I")
    # An input method or a dead key replaces the letter.
    body_start()
    p.keyboard.press("Delete")
    ime = ctx.new_cdp_session(p)
    ime.send("Input.imeSetComposition", {"text": "´", "selectionStart": 1, "selectionEnd": 1})
    ime.send("Input.insertText", {"text": "Š"})
    expect(cap).to_have_text("Š")
    expect(cap).to_have_class("drop-cap tail tall")
    assert l(".tiptap p:not(.article-title)").first.text_content().startswith("Š’m told")
    p.keyboard.press("Backspace")
    p.keyboard.type("I")
    # The setting is one undo step and is separate from the text.
    tool(p, "#dropCap")
    expect(cap).to_have_count(0)
    p.keyboard.press("Control+z")
    expect(cap).to_have_text("I")
    tool(p, "#dropCap")
    tool(p, "#dropCap")
    expect(cap).to_have_text("I")
    # Nothing to enlarge.
    body_start()
    p.keyboard.type("1")
    expect(cap).to_have_count(0)
    tool(p, "#dropCap")
    tool(p, "#dropCap")
    expect(l("#toast")).to_contain_text("starts with a letter")
    body_start()
    p.keyboard.press("Delete")
    # Bold covers the letter too, and both survive Word.
    p.keyboard.press("Control+a")
    p.keyboard.press("Control+b")
    expect(cap).to_have_text("I")
    settle(p)
    p.keyboard.press("Control+s")
    expect(l("#status")).to_have_text("Saved")
    name = p.evaluate("localStorage.testname")
    word = base64.b64decode(p.evaluate("name => window.disk[name]", name))
    draft = "JSON.parse(localStorage.testdraft).doc"
    before = p.evaluate(draft)
    # Reopening the draft keeps it. Turning it off here is only for this file.
    p.reload()
    expect(cap).to_have_text("I")
    choose(p, "Again.docx", word)
    expect(l("#filename")).to_have_text("Again")
    expect(l("#status")).to_have_text("Saved")
    expect(cap).to_have_text("I")
    assert p.evaluate(draft) == before
    settle(p)
    p.keyboard.press("Control+n")
    expect(l("#status")).to_have_text("New document")
    expect(button).to_have_attribute("aria-pressed", "true")
    choose(p, "Notes.md", b"Notes\nPlain notes")
    expect(cap).to_have_text("P")
    tool(p, "#dropCap")
    settle(p)
    p.keyboard.press("Control+n")
    l("#discard").click()
    expect(l("#status")).to_have_text("New document")
    expect(button).to_have_attribute("aria-pressed", "false")
    # Removed in Word, which keeps the style. The last choice is off.
    removed = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(word)) as src, zipfile.ZipFile(removed, "w") as dst:
        for path in src.namelist():
            dst.writestr(path, re.sub(rb"<w:framePr [^>]*>", b"", src.read(path)))
    choose(p, "Removed.docx", removed.getvalue())
    expect(l(".tiptap p:not(.article-title)")).to_have_count(3)
    expect(button).to_have_attribute("aria-pressed", "false")
    settle(p)
    p.keyboard.press("Control+n")
    l("#discard").click()
    expect(l("#status")).to_have_text("New document")
    settle(p)
    # A short opening paragraph never leaves its letter in the other column.
    tool(p, "#dropCap")
    tool(p, "#two")
    p.keyboard.type("Ferry")
    p.keyboard.press("Enter")
    p.keyboard.type("Yes.")
    p.keyboard.press("Enter")
    p.keyboard.type("Another paragraph.")
    for _ in range(18):
        # Add blank lines below the title, before the whole floated letter.
        p.keyboard.press("Control+Home")
        p.keyboard.press("End")
        p.keyboard.press("Enter")
        gap = cap.evaluate('''e => {
          const rest = document.createRange()
          rest.setStartAfter(e)
          rest.setEndAfter(e.parentNode.lastChild)
          return rest.getBoundingClientRect().left - e.getBoundingClientRect().right
        }''')
        assert abs(gap) < 6, gap
    p.keyboard.press("Control+n")
    l("#discard").click()
    expect(l("#status")).to_have_text("New document")
    settle(p)
    tool(p, "#dropCap")
    tool(p, "#one")
    # A file with no letter to enlarge keeps its setting too, whatever the last choice.
    tool(p, "#dropCap")
    p.keyboard.type("1984")
    settle(p)
    p.keyboard.press("Control+s")
    expect(l("#filename")).to_have_text("1984")
    number = base64.b64decode(p.evaluate("window.disk['1984.docx']"))
    tool(p, "#dropCap")
    settle(p)
    p.keyboard.press("Control+s")
    expect(l("#status")).to_have_text("Saved")
    choose(p, "Number.docx", number)
    expect(l("#filename")).to_have_text("Number")
    expect(l("#status")).to_have_text("Saved")
    expect(button).to_have_attribute("aria-pressed", "true")
    tool(p, "#dropCap")
    settle(p)
    p.keyboard.press("Control+n")
    l("#discard").click()
    expect(l("#status")).to_have_text("New document")
    # A file keeps its own setting.
    choose(p, name, word)
    expect(cap).to_have_text("I")
    # A drop cap made in Word joins its paragraph again.
    foreign = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(word)) as src, zipfile.ZipFile(foreign, "w") as dst:
        for path in src.namelist():
            dst.writestr(path, src.read(path).replace(b'w:hSpace="60" ', b""))
    choose(p, "Foreign.docx", foreign.getvalue())
    expect(l("#toast")).to_contain_text("Opened as a copy")
    expect(cap).to_have_text("I")
    assert p.evaluate(draft) == before
    # Another app's file without one follows the last choice, now off, then on.
    other = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(word)) as src, zipfile.ZipFile(other, "w") as dst:
        for path in src.namelist():
            dst.writestr(path, re.sub(rb"<w:framePr [^>]*>|DropCap", b"", src.read(path)))
    for pressed in ("false", "true"):
        choose(p, "Other.docx", other.getvalue())
        l("#discard").click()
        expect(l(".tiptap p:not(.article-title)")).to_have_count(3)
        expect(button).to_have_attribute("aria-pressed", pressed)
        if pressed == "false":
            tool(p, "#dropCap")
    assert not errors, errors
    ctx.close()
    print("Drop cap typing, layout, undo, Word and new documents passed.", flush=True)


def gothic_title_test(b):
    ctx = b.new_context(viewport={"width": 1120, "height": 790}, reduced_motion="reduce")
    p, errors = render(ctx)
    l = p.locator
    title = l(".tiptap h1.gothic")
    draft = "JSON.parse(localStorage.testdraft).doc"

    def new():
        settle(p)
        # Look first, because a saved file gives way to the new one at once.
        name = l("#filename")
        asks = name.get_attribute("data-dirty") is not None or name.inner_text() == "Untitled"
        p.keyboard.press("Control+n")
        if asks:
            l("#discard").click()
        expect(l("#status")).to_have_text("New document")
        settle(p)

    p.keyboard.type("## THIS IS THE TITLE OF THE ESSAY")
    expect(title).to_have_text("THIS IS THE TITLE OF THE ESSAY")
    p.keyboard.press("Enter")
    p.keyboard.type("The text begins. ## stays here, and so does")
    for line in ("# one", "### three", "##none", " ## space"):
        p.keyboard.press("Enter")
        p.keyboard.type(line)
    expect(l(".tiptap h1, .tiptap h2, .tiptap h3")).to_have_count(1)
    assert l(".tiptap p").all_text_contents() == [
        "The text begins. ## stays here, and so does", "# one", "### three", "##none", " ## space"
    ]
    # Pasted signs stay too.
    p.keyboard.press("Enter")
    p.evaluate("""() => {
      const d = new DataTransfer()
      d.setData('text/plain', '## pasted')
      document.querySelector('.tiptap').dispatchEvent(
        new ClipboardEvent('paste', {bubbles: true, cancelable: true, clipboardData: d}))
    }""")
    expect(l(".tiptap p").last).to_have_text("## pasted")
    # The same face and size in every template, on screen and on paper.
    for template in ("mono", "essay", "brief"):
        tool(p, "button[data-template=" + template + "]")
        for media in ("print", "screen"):
            p.emulate_media(media=media)
            face, size, body, spacing = title.evaluate("""e => {
              const css = getComputedStyle(e), text = getComputedStyle(e.parentNode)
              return [css.fontFamily, parseFloat(css.fontSize), parseFloat(text.fontSize), css.letterSpacing]
            }""")
            assert face.startswith('"Manufacturing Consent"') and spacing in ("0px", "normal"), (face, spacing)
            assert p.evaluate("async () => (await document.fonts.load('20px \"Manufacturing Consent\"')).length > 0")
            assert abs(size / body - 2.8) < 0.01, (template, media, size, body)
    # It survives Word, the draft and a restart, and Markdown has the signs back.
    settle(p)
    p.keyboard.press("Control+s")
    expect(l("#status")).to_have_text("Saved")
    name = p.evaluate("localStorage.testname")
    word = base64.b64decode(p.evaluate("name => window.disk[name]", name))
    before = p.evaluate(draft)
    settle(p)
    p.keyboard.press("Control+Shift+m")
    expect(l("#toast")).to_contain_text(".md")
    md = p.evaluate("Object.entries(window.disk).find(x => x[0].endsWith('.md'))[1]")
    assert md.startswith("## THIS IS THE TITLE OF THE ESSAY\nThe text begins."), md
    p.reload()
    expect(title).to_have_count(1)
    choose(p, "Again.docx", word)
    expect(l("#filename")).to_have_text("Again")
    expect(l("#status")).to_have_text("Saved")
    expect(title).to_have_count(1)
    assert p.evaluate(draft) == before
    word = before_article_titles(word, b"GothicTitle")
    choose(p, "OneThirtyThree.docx", word)
    expect(l("#filename")).to_have_text("OneThirtyThree")
    expect(l("#status")).to_have_text("Saved")
    assert title.evaluate("e => getComputedStyle(e).fontFamily").startswith('"Manufacturing Consent"')
    assert p.evaluate(draft) == before
    # 1.2.18–1.3.2 Word files with Manufacturing Consent for their title still open in place.
    recent = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(word)) as src, zipfile.ZipFile(recent, "w") as dst:
        for part in src.namelist():
            data = src.read(part)
            if part == "word/styles.xml":
                assert data.count(b"Written Fraktur") == 3 and data.count(b'<w:sz w:val="55"/>') == 1
                data = data.replace(b"Written Fraktur", b"Manufacturing Consent")
                data = data.replace(b'<w:sz w:val="55"/>', b'<w:sz w:val="62"/>')
            dst.writestr(part, data)
    choose(p, "Recent.docx", recent.getvalue())
    expect(l("#filename")).to_have_text("Recent")
    expect(l("#status")).to_have_text("Saved")
    assert p.evaluate(draft) == before
    # A file from 1.2.17, which had earlier heading fonts, opens in place too.
    earlier = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(word)) as new_file, zipfile.ZipFile(earlier, "w") as old_file:
        for part in new_file.namelist():
            data = new_file.read(part)
            if part == "word/styles.xml":
                assert data.count(b"Written Fraktur") == 3 and data.count(b'<w:sz w:val="55"/>') == 1
                data, found = re.subn(rb'(<w:rFonts w:[^/]*)', lambda m: m[1].replace(b"Newsreader", b"IBM Plex Serif"), data)
                assert found == 5 and b"Newsreader" not in data
            old_file.writestr(part, data)
    choose(p, "Earlier.docx", earlier.getvalue())
    expect(l("#filename")).to_have_text("Earlier")
    expect(l("#status")).to_have_text("Saved")
    assert p.evaluate(draft) == before
    # Choosing a regular Title still leaves the automatic first-line face.
    p.keyboard.press("Control+Home")
    tool(p, "[data-act=title]")
    expect(title).to_have_count(0)
    expect(l(".tiptap h1.article-title")).to_have_text("THIS IS THE TITLE OF THE ESSAY")
    new()
    # Undo takes back the title first, then the change, and typing on leaves the signs.
    p.keyboard.type("## A title")
    p.keyboard.press("Control+z")
    expect(title).to_have_text("")
    p.keyboard.press("Control+z")
    expect(title).to_have_count(0)
    assert l(".tiptap p").text_content() == "## "
    p.keyboard.type("as typed")
    assert l(".tiptap p").text_content() == "## as typed"
    expect(title).to_have_count(0)
    new()
    # Backspace in an empty title gives an ordinary paragraph.
    p.keyboard.type("## ")
    expect(title).to_have_count(1)
    p.keyboard.press("Backspace")
    expect(title).to_have_count(0)
    # In front of text that is already there, bold included.
    p.keyboard.press("Control+b")
    p.keyboard.type("Late words")
    p.wait_for_timeout(300)
    p.keyboard.press("Home")
    p.wait_for_timeout(300)
    p.keyboard.type("## ")
    expect(title).to_have_text("Late words")
    p.keyboard.type("Two ")
    expect(title).to_have_text("Two Late words")
    # A bold title, and one in a quote, reopen from Word in place.
    for quote in (False, True):
        if quote:
            tool(p, "[data-act=blockquote]")
            expect(l(".tiptap blockquote h1.gothic")).to_have_count(1)
        settle(p)
        p.keyboard.press("Control+Shift+s")
        expect(l("#status")).to_have_text("Saved")
        settle(p)
        last = p.evaluate("window.disk[localStorage.testname]")
        choose(p, "Bold.docx", base64.b64decode(last))
        expect(l("#filename")).to_have_text("Bold")
        expect(l("#status")).to_have_text("Saved")
        expect(title.locator("strong")).to_have_text("Two Late words")
        p.keyboard.press("Control+Home")
    # The heading shortcuts give ordinary headings.
    for level in (1, 2, 3):
        new()
        p.keyboard.type("## Plain")
        expect(title).to_have_count(1)
        p.keyboard.press(f"Control+Alt+{level}")
        expect(l(f".tiptap h{level}:not(.gothic)")).to_have_text("Plain")
        assert p.evaluate("document.querySelectorAll('.gothic').length") == 0
    # At the top of two columns, the title spans both.
    new()
    p.keyboard.type("## THIS IS THE TITLE OF THE ESSAY")
    p.keyboard.press("Enter")
    p.keyboard.insert_text("The first ferry left the pier before the fog had lifted. " * 40)
    p.keyboard.press("Control+Shift+2")
    expect(title).to_have_css("column-span", "all")
    whole, own = l(".tiptap").bounding_box(), title.bounding_box()
    assert abs(whole["width"] - own["width"]) < 1 and abs(whole["x"] - own["x"]) < 1, (whole, own)
    expect(title).to_have_css("text-align", "center")
    settle(p)
    p.keyboard.press("Control+s")
    expect(l("#status")).to_have_text("Saved")
    settle(p)
    choose(p, "Centered.docx", base64.b64decode(p.evaluate("window.disk[localStorage.testname]")))
    expect(l("#filename")).to_have_text("Centered")
    expect(l("#status")).to_have_text("Saved")
    expect(title).to_have_css("text-align", "center")
    p.keyboard.press("Control+Shift+1")
    expect(title).to_have_css("text-align", "left")
    # Empty lines may come before it. Text there puts it back in its column.
    p.keyboard.press("Control+Shift+2")
    p.keyboard.press("Control+Home")
    p.wait_for_timeout(300)
    p.keyboard.press("Enter")
    p.keyboard.press("Enter")
    expect(l(".tiptap > .above")).to_have_count(3)
    own = title.bounding_box()
    assert abs(whole["width"] - own["width"]) < 1 and abs(whole["x"] - own["x"]) < 1, (whole, own)
    expect(title).to_have_css("text-align", "center")
    p.keyboard.press("Control+Home")
    p.wait_for_timeout(300)
    p.keyboard.type("x")
    expect(l(".tiptap > .above")).to_have_count(1)
    expect(l(".tiptap > .article-title")).to_have_text("x")
    assert title.evaluate("e => getComputedStyle(e).fontFamily").startswith('"Written Fraktur"')
    assert title.bounding_box()["width"] < whole["width"] / 2
    p.keyboard.press("Backspace")
    expect(l(".tiptap > .above")).to_have_count(3)
    settle(p)
    p.keyboard.press("Control+Shift+s")
    expect(l("#status")).to_have_text("Saved")
    settle(p)
    word = base64.b64decode(p.evaluate("window.disk[localStorage.testname]"))
    # Until 1.2.19 such a title stayed in the left column. Those files open in place too.
    earlier = io.BytesIO()
    previous = before_article_titles(word, b"GothicTitle")
    with zipfile.ZipFile(io.BytesIO(previous)) as new_file, zipfile.ZipFile(earlier, "w") as old_file:
        for part in new_file.namelist():
            data = new_file.read(part)
            if part == "word/document.xml":
                data, found = re.subn(rb'<w:jc w:val="center"/><w:sectPr>.*?</w:sectPr>', b"", data)
                assert found == 1 and data.count(b'<w:type w:val="continuous"/>') == 1
                data = data.replace(b'<w:type w:val="continuous"/>', b"")
            elif part == "word/styles.xml":
                # 1.2.19 and earlier used the previous title font with
                # this layout; do not synthesize a format no release wrote.
                assert data.count(b"Written Fraktur") == 3 and data.count(b'<w:sz w:val="55"/>') == 1
                data = data.replace(b"Written Fraktur", b"Manufacturing Consent")
                data = data.replace(b'<w:sz w:val="55"/>', b'<w:sz w:val="62"/>')
            old_file.writestr(part, data)
    for name, data in (("Below.docx", word), ("Left.docx", earlier.getvalue())):
        choose(p, name, data)
        expect(l("#filename")).to_have_text(name.removesuffix(".docx"))
        expect(l("#status")).to_have_text("Saved")
        expect(l(".tiptap > .above")).to_have_count(3)
    p.keyboard.press("Control+Shift+1")
    expect(l(".tiptap > .above")).to_have_count(0)
    # Low on a printed page, the title goes to the next one with its text.
    new()
    p.keyboard.press("Control+Shift+2")
    for _ in range(21):
        p.keyboard.press("Enter")
    p.keyboard.type("## Title")
    p.keyboard.press("Enter")
    p.keyboard.insert_text("The first ferry left the pier. " * 20)
    settle(p)
    p.keyboard.press("Control+Shift+p")
    expect(l("#toast")).to_contain_text(".pdf")
    lines = json.loads(p.evaluate("Object.entries(window.disk).find(x => x[0].endsWith('.pdf'))[1]"))["content"]
    assert [n["attrs"]["flow"][0][1] for n in lines[20:]] == [0, 2, 2], lines[20:]
    # A list or quote keeps the signs.
    new()
    tool(p, "[data-act=bulletList]")
    p.keyboard.type("## item")
    expect(l(".tiptap li")).to_have_text("## item")
    assert not errors, errors
    ctx.close()
    print("Gothic title typing, undo, templates, paper, Word and Markdown passed.", flush=True)


def foreign_word_test(b):
    """Words in a file from Word itself arrive once each, with nothing left out."""
    ctx = b.new_context(reduced_motion="reduce")
    p, errors = render(ctx)
    run = "<w:r><w:t xml:space='preserve'>{}</w:t></w:r>".format
    boxed = "<w:txbxContent><w:p>" + run("In the box") + "</w:p></w:txbxContent>"
    # Word stores a text box twice, the second time for older programs.
    box = (
        "<w:r><mc:AlternateContent><mc:Choice Requires='wps'><w:drawing>" + boxed + "</w:drawing></mc:Choice>"
        "<mc:Fallback><w:pict>" + boxed + "</w:pict></mc:Fallback></mc:AlternateContent></w:r>"
    )
    body = (
        "<w:p>" + run("Before ") + box + run("and after.") + "</w:p>"
        # A tracked move keeps the words at both places until it is accepted.
        "<w:p><w:moveFrom>" + run("Moved.") + box + "</w:moveFrom>" + run("Stayed.") + "</w:p>"
        "<w:p><w:pPr><w:rPr><w:moveFrom/></w:rPr></w:pPr><w:moveFrom>" + run("All moved.") + "</w:moveFrom></w:p>"
        "<w:p>" + run("Ends here. ") + "<w:moveTo>" + run("Moved.") + "</w:moveTo></w:p>"
        "<w:p><w:r><w:t>Jean</w:t><w:noBreakHyphen/><w:t>Luc</w:t></w:r></w:p>"
    )
    word = io.BytesIO()
    with zipfile.ZipFile(word, "w") as package:
        package.writestr(
            "word/document.xml",
            "<w:document xmlns:w='http://schemas.openxmlformats.org/wordprocessingml/2006/main' "
            "xmlns:mc='http://schemas.openxmlformats.org/markup-compatibility/2006'><w:body>"
            + body
            + "</w:body></w:document>",
        )
    choose(p, "From Word.docx", word.getvalue())
    expect(p.locator("#toast")).to_contain_text("Opened as a copy")
    lines = p.locator(".tiptap p").all_text_contents()
    assert lines == [
        "Before and after.",
        "In the box",
        "Stayed.",
        "Ends here. Moved.",
        "Jean-Luc",
    ], lines
    assert not errors, errors
    ctx.close()
    print("Text boxes, tracked moves and fixed hyphens from Word passed.", flush=True)


def previous_test(b):
    ctx = b.new_context(reduced_motion="reduce")
    p, errors = render(ctx)
    expect(p.locator("#intro")).to_have_count(0)
    old = {
        "doc": {
            "type": "doc",
            "content": [
                {
                    "type": "paragraph",
                    "content": [
                        {
                            "type": "text",
                            "text": "Old draft",
                            "marks": [{"type": "italic"}, {"type": "bold"}, {"type": "underline"}],
                        }
                    ],
                }
            ],
        },
        "cursor": 4,
        "dirty": False,
    }
    p.evaluate(
        """draft=>{
        localStorage.testdraft=JSON.stringify(draft)
        localStorage.testname='Original.docx'
        localStorage['written.appearance.v1']=JSON.stringify({face:'sans',mode:'light'})
    }""",
        old,
    )
    p.reload()
    expect(p.locator(".tiptap strong")).to_have_text("Old draft")
    expect(p.locator(".tiptap u,.tiptap em")).to_have_count(0)
    expect(p.locator("#filename")).to_have_text("Untitled")
    expect(p.locator("#toast")).to_contain_text("copy")
    p.keyboard.press("Control+End")
    p.keyboard.type(" remains")
    expect(p.locator("#status")).to_have_text("Draft saved")
    assert p.evaluate("localStorage.testname") == ""
    p.reload()
    expect(p.locator(".tiptap")).to_have_text("Old draft remains")
    expect(p.locator("html")).to_have_attribute("data-mode", "light")
    assert not errors, errors
    print(
        "Reduced motion skips startup. Previous styled drafts keep text without replacing originals.",
        flush=True,
    )
    ctx.close()


def portable_test(b):
    ctx = b.new_context(accept_downloads=True)
    p, errors = render(ctx, False)
    p.locator("#menu-button").click()
    expect(p.locator("#caption")).to_be_hidden()
    expect(p.locator("#update")).to_be_hidden()
    p.keyboard.insert_text("A portable page")
    expect(p.locator("#menu")).to_be_hidden()
    p.keyboard.press("Enter")
    p.keyboard.insert_text("Outside the window")
    with p.expect_download() as download:
        p.keyboard.press("Control+s")
    assert download.value.suggested_filename == "A portable page.docx"
    with tempfile.TemporaryDirectory() as d:
        f = Path(d) / "page.docx"
        download.value.save_as(f)
        p.keyboard.press("Control+n")
        expect(p.locator("#status")).to_have_text("New document")
        with p.expect_file_chooser() as pick:
            p.keyboard.press("Control+o")
        pick.value.set_files(f)
        expect(p.locator(".tiptap")).to_contain_text("Outside the window")
    assert not errors, errors
    print("Standalone page, downloaded file, file picker and reimport passed.", flush=True)
    ctx.close()


def phone_test(b, screenshots=None):
    """Install the phone version, write with touch, then reopen it with the server gone."""

    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *args):
            pass

    with tempfile.TemporaryDirectory() as d:
        # The published copy lives in a folder, as it does on GitHub Pages.
        shutil.copytree(ROOT / "dist/web", Path(d) / "written")
        server = http.server.ThreadingHTTPServer(
            ("127.0.0.1", 0), functools.partial(Quiet, directory=d)
        )
        threading.Thread(target=server.serve_forever, daemon=True).start()
        address = f"http://127.0.0.1:{server.server_port}/written/"
        ctx = b.new_context(
            viewport={"width": 393, "height": 852},
            device_scale_factor=2,
            has_touch=True,
            is_mobile=True,
            reduced_motion="reduce",
        )
        ctx.add_init_script(
            """
            window.shared = [];
            navigator.canShare = () => true;
            navigator.share = async ({ files }) => {
              if (window.closeSheet) throw new DOMException('closed', 'AbortError');
              window.shared.push([files[0].name, files[0].size]);
            };
            """
        )
        p = ctx.new_page()
        p.set_default_timeout(4000)
        errors = []
        p.on("console", lambda m: errors.append(m.text[:200]) if m.type == "error" else None)
        p.on("pageerror", lambda err: errors.append(str(err)))
        l = p.locator

        def shot(name):
            if screenshots:
                p.screenshot(path=Path(screenshots) / (name + ".png"))

        def menu(target):
            l("#menu-button").tap()
            l("#menu " + target).tap()
            if l("#menu").is_visible():
                p.touchscreen.tap(380, 800)
            expect(l("#menu")).to_be_hidden()

        p.goto(address)
        p.evaluate("navigator.serviceWorker.ready.then(() => true)")
        editor = l(".tiptap")
        expect(editor).to_have_attribute("autocapitalize", "sentences")
        expect(editor).to_have_attribute("autocorrect", "on")
        editor.tap()
        menu("[data-act=title]")
        p.keyboard.insert_text("Notes from the corner table")
        p.keyboard.press("Enter")
        p.keyboard.insert_text("The rain keeps everyone inside a little longer.")
        expect(l(".tiptap h1")).to_have_text("Notes from the corner table")
        expect(l("#status")).to_have_text("Draft saved")
        shot("writing-dark")

        l("#menu-button").tap()
        shot("menu")
        for button in l("#menu button:visible").all():
            assert button.bounding_box()["height"] >= 44, button.inner_text()
        for hidden in ("pdf", "print", "capture", "help", "update"):
            expect(l(f"#menu [data-act={hidden}]")).to_be_hidden()
        l("#menu [data-act=undo]").tap()
        expect(editor).not_to_contain_text("longer.")
        # With the keyboard down, a theme leaves it down. Bold raises it.
        p.evaluate("document.activeElement.blur()")
        l("#menu [data-theme=dark]").tap()
        expect(editor).not_to_be_focused()
        l("#menu [data-act=bold]").tap()
        expect(editor).to_be_focused()
        l("#menu [data-act=bold]").tap()
        # Undo leaves the menu open, so Redo is one tap away.
        l("#menu [data-act=redo]").tap()
        expect(editor).to_contain_text("longer.")
        p.touchscreen.tap(380, 800)
        expect(l("#menu")).to_be_hidden()
        assert p.evaluate("document.documentElement.scrollWidth") == 393

        # Closing the share sheet keeps the draft. Sharing saves it.
        p.evaluate("window.closeSheet = true")
        menu("[data-act=save]")
        expect(l("#scroll")).not_to_have_attribute("inert", "")
        assert p.evaluate("window.shared.length") == 0
        menu("[data-act=new]")
        l("#accept").tap()
        expect(editor).to_contain_text("longer.")
        p.evaluate("window.closeSheet = false")
        menu("[data-act=save]")
        expect(l("#status")).to_have_text("Saved")
        name, size = p.evaluate("window.shared[0]")
        assert name == "Notes from the corner table.docx" and size > 1000
        menu("[data-act=md]")
        expect(l("#toast")).to_contain_text(".md")
        assert p.evaluate("window.shared.length") == 2

        # The on-screen keyboard covers the page. The last line stays above it.
        editor.tap()
        p.keyboard.press("Control+End")
        for i in range(40):
            p.keyboard.press("Enter")
            p.keyboard.insert_text(f"Line {i}")
        p.evaluate(
            """() => {
              Object.defineProperty(visualViewport, 'height', { get: () => 480, configurable: true })
              visualViewport.dispatchEvent(new Event('resize'))
            }"""
        )
        expect(l("html")).to_have_attribute("style", re.compile("--visible: 480px"))
        p.wait_for_timeout(100)
        assert l(".tiptap > :last-child").evaluate("e => e.getBoundingClientRect().bottom") < 480
        assert l("#scroll").evaluate("e => Math.round(e.getBoundingClientRect().bottom)") == 444
        assert l("#number").evaluate("e => Math.round(e.getBoundingClientRect().bottom)") <= 484
        l("#menu-button").tap()
        assert l("#menu").evaluate("e => e.getBoundingClientRect().bottom") <= 480
        menu_theme = l("#menu [data-theme=light]")
        menu_theme.scroll_into_view_if_needed()
        menu_theme.tap()
        expect(l("meta[name=theme-color]")).to_have_attribute("content", "#ffffff")
        expect(l("#status")).to_have_text("Draft saved")

        # The column buttons are hidden here, but the drop cap is not.
        expect(l("#menu #two")).to_be_hidden()
        l("#menu #dropCap").tap()
        expect(l("#menu #dropCap")).to_have_attribute("aria-pressed", "true")
        expect(l(".tiptap .drop-cap")).to_have_text("T")
        l("#menu #dropCap").tap()
        expect(l(".tiptap .drop-cap")).to_have_count(0)
        p.touchscreen.tap(380, 800)
        expect(l("#menu")).to_be_hidden()

        # Two columns from the computer read as one on a phone.
        p.evaluate("document.documentElement.dataset.columns = '2'")
        assert editor.evaluate("e => getComputedStyle(e).columnCount") == "1"

        server.shutdown()
        server.server_close()
        p.close()
        p = ctx.new_page()
        p.on("pageerror", lambda err: errors.append(str(err)))
        l = p.locator
        p.goto(address)
        expect(l(".tiptap")).to_contain_text("Line 39")
        expect(l("html")).to_have_attribute("data-mode", "light")
        shot("offline-light")
        assert not errors, errors
        ctx.close()
    print("Phone install, touch, share sheet, keyboard and offline reopening passed.", flush=True)


if __name__ == "__main__":
    with sync_playwright() as pw:
        # Keep native scrollbars enabled to exercise the margins on long pages.
        browser = pw.chromium.launch(
            executable_path=BROWSER, headless=True, ignore_default_args=["--hide-scrollbars"]
        )
        section_shortcuts_test(browser)
        highlighted_redraft_test(browser)
        section_selection_test(browser)
        section_layout_test(browser)
        redraft_line_break_test(browser)
        section_test(browser)
        desktop_test(browser)
        menu_test(browser)
        column_flow_test(browser)
        legacy_column_flow_test(browser)
        long_document_test(browser)
        pages_test(browser)
        intro_test(browser)
        literal_test(browser)
        em_dash_test(browser)
        verbatim_export_test(browser)
        immediate_paste_test(browser)
        screenshot_test(browser)
        reading_test(browser)
        article_title_test(browser)
        drop_cap_test(browser)
        gothic_title_test(browser)
        foreign_word_test(browser)
        previous_test(browser)
        update_click_test(browser)
        update_test(browser)
        portable_test(browser)
        phone_test(browser, os.environ.get("PHONE_SCREENSHOTS"))
        browser.close()
