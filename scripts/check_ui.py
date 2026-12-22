"""Exercise the production UI and Wails JavaScript bridge with mock native dialogs.
Run after scripts/build.py from the root with Python Playwright and Chromium.
All fixture files and IPC messages stay on this machine.
"""

import base64
import io
import json
import os
import re
import shutil
import subprocess
import tempfile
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
    (ROOT / "desktop_windows.go").read_text(encoding="utf-8"),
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
window.chrome.webview={postMessage(data) {
  if (data[0]!=='C') { window.messages.push(data); return }
  const {name,args,callbackID}=JSON.parse(data.slice(1));
  const method=name.split('.').pop();
  window.commands.push(method);
  let result=null,error='';
  if (name===':wails:WindowIsMaximised') result=false;
  else if (method==='Restore') result={snapshot:localStorage.getItem('testdraft')||'',
    filename:localStorage.getItem('testname')||'',warning:'',hasLaunch:false};
  else if (method==='Remember'||method==='Begin') {
    if (window.storageError)error='Local storage is full';
    else{
      localStorage.setItem('testdraft',args.at(-1));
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
  else if(!['Ready','Finish'].includes(method))error='unexpected method '+method;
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
            expect(p.locator("#caption")).to_be_visible()
    except Exception:
        print("Startup errors", errors, flush=True)
        raise
    return p, errors


def reveal(p):
    p.mouse.move(60, 8)
    expect(p.locator("#bar")).to_be_visible()


def tool(p, button, menu=None):
    reveal(p)
    if menu:
        p.locator(menu).click()
    p.locator(button).click()


def check_margins(p):
    original = p.viewport_size
    limit = 1120 if p.locator("html").get_attribute("data-columns") == "2" else 700
    for width in [390, 480, 660, 807, 808, 809, 1120, 1227, 1228, 1236, 1365, 1440, 1920, 2560]:
        p.set_viewport_size({"width": width, "height": max(570, round(width * 9 / 16))})
        top, left, right, size = p.locator(".tiptap").evaluate("""el => {
          const text = el.getBoundingClientRect()
          const page = el.closest('#page').getBoundingClientRect()
          return [text.top - page.top, text.left, innerWidth - text.right, text.width]
        }""")
        assert size == min(limit, width - 2 * 54), (width, size)
        assert top == left == right, (width, top, left, right)
    p.set_viewport_size(original)


def check_left_aligned(p):
    # A line can have separate rectangles for bold runs and trailing spaces.
    # Measure the leftmost run at each height in each column.
    blocks = p.locator(".tiptap > :is(h1, h2, h3, p)")
    offsets = blocks.evaluate_all("""blocks => blocks.flatMap(el => {
        const range = document.createRange()
        range.selectNodeContents(el)
        const columns = Array.from(el.getClientRects(), c => c.left)
        const starts = new Map()
        for (const r of range.getClientRects()) {
            if (!r.width) continue
            const left = Math.max(...columns.filter(x => x <= r.left + 0.1))
            const line = left + ':' + r.top
            starts.set(line, Math.min(starts.get(line) ?? Infinity, r.left - left))
        }
        return Array.from(starts.values())
    })""")
    assert offsets and all(abs(x) < 0.5 for x in offsets), offsets


def check_layout(p):
    for width in [480, 520, 620, 660, 661, 720, 805, 806, 880, 970, 971, 1024, 1120, 1440, 1920]:
        p.set_viewport_size({"width": width, "height": 570})
        bounds = p.evaluate("""() => Array.from(document.querySelectorAll('#bar button')).map(el=>{
          const r=el.getBoundingClientRect();return [r.x,r.y,r.right,r.bottom,el.title]
        }).filter(([x,y,r])=>r>x)""")
        for i, (x, y, r, b, name) in enumerate(bounds):
            assert x >= 0 and r <= width + 0.2, (width, name, x, r)
            for x2, y2, r2, b2, name2 in bounds[:i]:
                assert x >= r2 - 0.1 or x2 >= r - 0.1 or y >= b2 - 0.1 or y2 >= b - 0.1, (
                    width,
                    name,
                    name2,
                )
    p.set_viewport_size({"width": 480, "height": 420})
    for anchor, panel in (
        ("#file", "#files"),
        ("#block", "#styles"),
        ("#appearance", "#view"),
        ("F1", "#help"),
    ):
        if anchor == "F1":
            p.keyboard.press(anchor)
        else:
            p.locator(anchor).click()
        popup = p.locator(panel)
        expect(popup).to_be_visible()
        assert popup.evaluate("""el=>{
          const box=el.getBoundingClientRect();
          return box.x>=0 && box.y>=0 && box.right<=innerWidth && box.bottom<=innerHeight
            && el.scrollWidth<=el.clientWidth+1 && el.scrollHeight<=el.clientHeight+1
        }"""), panel
        p.keyboard.press("Escape")
    p.set_viewport_size({"width": 1120, "height": 790})


def choose(p, name, data):
    p.evaluate("o=>window.selected=o", {"name": name, "base64": base64.b64encode(data).decode()})
    p.keyboard.press("Control+o")


def with_alignment(word, alignment):
    result = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(word)) as src, zipfile.ZipFile(result, "w") as dst:
        for path in src.namelist():
            data = src.read(path)
            if path == "word/styles.xml":
                data = data.replace(b'<w:jc w:val="left"/>', alignment)
                if not alignment:
                    data = data.replace(b'w:left="240" w:right="240"', b'w:left="360" w:right="120"')
            dst.writestr(path, data)
    return result.getvalue()


def desktop_test(b):
    ctx = b.new_context(viewport={"width": 1120, "height": 790})
    p, errors = render(ctx)
    loc = p.locator
    check_layout(p)
    check_margins(p)
    expect(loc("html")).to_have_attribute("data-mode", "dark")
    expect(loc("html")).to_have_attribute("data-columns", "1")
    expect(
        loc(
            "[data-face], #focus, #exitFocus, [data-act=italic], [data-act=underline], [data-act=txt]"
        )
    ).to_have_count(0)
    box = loc(".tiptap").bounding_box()
    assert box["x"] == box["y"] == 210 and box["width"] == 700, box
    expect(loc(".tiptap")).to_have_css("text-align", "left")
    assert loc(".tiptap .is-empty").bounding_box()["x"] == box["x"]
    expect(loc("body")).to_have_css("background-color", "rgb(22, 22, 22)")
    expect(loc(".tiptap")).to_have_css("color", "rgb(241, 241, 241)")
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
    p.keyboard.press("Control+Alt+1")
    p.keyboard.insert_text("The first ferry")
    p.keyboard.press("Enter")
    p.keyboard.insert_text("A quiet crossing")
    p.keyboard.press("Shift+Home")
    expect(loc("#bar")).to_be_hidden()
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
            'w:val="Title"',
            "<w:b/>",
            'w:top="720"',
            "Montréal &amp; São Paulo",
            '<w:cols w:num="2"',
            '<w:type w:val="continuous"',
        ]:
            assert value in xml, value
        assert "<w:i/>" not in xml and "<w:u " not in xml
    p.keyboard.press("Control+n")
    expect(loc("#status")).to_have_text("New document")
    p.keyboard.press("Control+z")
    assert not loc(".tiptap").inner_text().strip()
    # Both earlier Written stylesheets still open in place. Saving migrates
    # the style without changing any of the document's text or columns.
    for version, alignment in [("Before", b""), ("Centered", b'<w:jc w:val="center"/>')]:
        choose(p, version + ".docx", with_alignment(word, alignment))
        expect(loc("#filename")).to_have_text(version)
        expect(loc("#status")).to_have_text("Saved")
        assert loc(".tiptap").inner_text() == original
        check_left_aligned(p)
        p.keyboard.press("Control+s")
        expect(loc("#scroll")).not_to_have_attribute("inert", "")
        updated = p.evaluate("name=>window.disk[name]", version + ".docx")
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(updated))) as saved:
            assert b'<w:jc w:val="left"/>' in saved.read("word/styles.xml")
            assert saved.read("word/document.xml").decode() == xml
    # A foreign style must still open as a copy, never an overwrite target.
    choose(p, "External.docx", with_alignment(word, b'<w:jc w:val="right"/>'))
    expect(loc("#filename")).to_have_text("Untitled")
    expect(loc("#toast")).to_contain_text("Opened as a copy")
    check_left_aligned(p)
    choose(p, "The first ferry.docx", word)
    loc("#discard").click()
    expect(loc("#filename")).to_have_text("The first ferry")
    expect(loc("#status")).to_have_text("Saved")
    assert loc(".tiptap").inner_text() == original
    expect(loc("html")).to_have_attribute("data-columns", "2")
    tool(p, "[data-act=md]", "#file")
    expect(loc("#toast")).to_contain_text("Saved The first ferry.md")
    md = p.evaluate("window.disk['The first ferry.md']")
    assert "# The first ferry" in md and "**A quiet crossing**" in md and "<u>" not in md, md
    tool(p, "[data-act=pdf]", "#file")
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
    expect(loc("#edited")).not_to_have_attribute("hidden", "")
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
    tool(p, "[data-act=heading]", "#block")
    expect(loc(".tiptap h2")).to_have_text("light ⚓")
    tool(p, "[data-act=paragraph]", "#block")
    tool(p, "[data-act=bulletList]", "#block")
    expect(loc(".tiptap ul")).to_have_count(1)
    assert loc(".tiptap ul").bounding_box()["x"] == box["x"]
    tool(p, "[data-act=orderedList]", "#block")
    expect(loc(".tiptap ol")).to_have_count(1)
    assert loc(".tiptap ol").bounding_box()["x"] == box["x"]
    tool(p, "[data-act=orderedList]", "#block")
    tool(p, "[data-act=blockquote]", "#block")
    expect(loc(".tiptap blockquote")).to_have_count(1)
    assert loc(".tiptap blockquote").bounding_box()["x"] == box["x"]
    expect(loc(".tiptap blockquote")).to_have_css("font-style", "normal")
    p.keyboard.press("Control+z")
    expect(loc(".tiptap blockquote")).to_have_count(0)
    p.keyboard.press("Control+y")
    expect(loc(".tiptap blockquote")).to_have_count(1)
    print("Text import, headings, list conversion, quotation, undo and redo passed.", flush=True)
    tool(p, "[data-theme=light]", "#appearance")
    expect(loc("body")).to_have_css("background-color", "rgb(255, 255, 255)")
    expect(loc(".tiptap")).to_have_css("color", "rgb(0, 0, 0)")
    tool(p, "[data-theme=auto]", "#appearance")
    p.emulate_media(color_scheme="light")
    expect(loc("#status")).to_have_text("Draft saved")
    p.reload()
    expect(loc("html")).to_have_attribute("data-mode", "light")
    expect(loc("[data-theme=auto]")).to_have_attribute("aria-pressed", "true")
    p.emulate_media(color_scheme="dark")
    expect(loc("html")).to_have_attribute("data-mode", "dark")
    tool(p, "[data-theme=dark]", "#appearance")
    p.keyboard.press("Control+=")
    expect(loc(".tiptap")).to_have_css("font-size", "17.6px")
    p.keyboard.press("Control+0")
    expect(loc(".tiptap")).to_have_css("font-size", "16px")
    p.keyboard.press("Escape")
    expect(loc("#bar")).to_be_hidden()
    p.keyboard.press("F10")
    expect(loc("#bar")).to_be_visible()
    p.keyboard.press("Escape")
    expect(loc("#bar")).to_be_hidden()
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


def first_line_test(b):
    ctx = b.new_context(viewport={"width": 2560, "height": 1440}, reduced_motion="reduce")
    p, errors = render(ctx)

    def first_line():
        # Wait for the editor's scroll and resize handlers before measuring.
        p.evaluate("() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))")
        return p.locator(".tiptap p").first.bounding_box()

    assert first_line()["y"] == 930
    p.keyboard.insert_text("First line")
    assert first_line()["y"] == 930
    p.set_viewport_size({"width": 1920, "height": 570})
    line = first_line()
    assert 42 < line["y"] < 570 - line["height"], line
    p.keyboard.press("Control+Shift+2")
    assert first_line()["y"] == 400
    p.set_viewport_size({"width": 1236, "height": 911})
    p.keyboard.press("Control+Shift+1")
    line = first_line()
    assert line["x"] == line["y"] == 268 and line["width"] == 700, line
    assert not errors, errors
    ctx.close()
    print("The first line stayed visible through typing, resizing and column changes.", flush=True)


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
    check_left_aligned(p)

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
    p.set_viewport_size({"width": 490, "height": 500})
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
    assert not errors, errors
    print(
        "Long document at 150% scale retained the caret through column flow, snapping and zoom.",
        flush=True,
    )
    ctx.close()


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
    # Let the browser deliver selectionchange before dispatching a synthetic paste.
    p.evaluate("() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))")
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
        size, colors, first_ink = p.evaluate("""async ()=>{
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
            // The first 40 CSS pixels are normally occupied by the controls.
            // No toolbar, screenshot size label or selection edge may remain.
            for(let i=0;i<img.width*80*4;i+=4) {
                if(pixels[0]!==pixels[i]) throw Error("Unexpected controls in PNG")
            }
            let different=0, left=img.width
            for(let i=0;i<pixels.length;i+=4) if(pixels[0]!==pixels[i]){
                different++
                left=Math.min(left,(i/4)%img.width)
            }
            return [[img.width,img.height], different, left/2]
        }""")
        assert size == [width, height] and colors > 100, (size, colors)
        # These samples start with a letter or numeral. Allow its side bearing.
        assert abs(first_ink - l(".tiptap").bounding_box()["x"]) < 6, first_ink
        assert l(".tiptap").inner_text() == text

    tool(p, "[data-act=capture]", "#file")
    expect(l("#grab")).to_be_visible()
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
    for preset, heading, body in (
        ("essay", "IBM Plex Sans", "IBM Plex Serif"),
        ("brief", "IBM Plex Serif", "IBM Plex Sans"),
        ("mono", "Fira Code", "Fira Code"),
    ):
        k("Control+Shift+1")
        tool(p, "button[data-template=" + preset + "]", "#appearance")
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
        check_left_aligned(p)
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
    check_margins(p)
    p.keyboard.insert_text("A portable page")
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


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=BROWSER, headless=True)
        desktop_test(browser)
        first_line_test(browser)
        long_document_test(browser)
        literal_test(browser)
        verbatim_export_test(browser)
        screenshot_test(browser)
        previous_test(browser)
        portable_test(browser)
        browser.close()
