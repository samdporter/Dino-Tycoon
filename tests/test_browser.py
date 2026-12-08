"""End-to-end browser coverage for Dino Tycoon persistence and core UI."""
from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import time
from pathlib import Path

import pytest
from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]


def get_free_port() -> int:
    env_port = os.environ.get("TEST_PORT")
    if env_port:
        return int(env_port)
    xdist_worker = int(os.environ.get("PYTEST_XDIST_WORKER", "gw0")[2:])
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        try:
            s.bind(("127.0.0.1", 8768 + xdist_worker))
            return 8768 + xdist_worker
        except OSError:
            pass
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


PORT = get_free_port()
BASE = f"http://127.0.0.1:{PORT}/"


@pytest.fixture(scope="session")
def server():
    proc = subprocess.Popen(
        [sys.executable, str(ROOT / "server.py"), "--port", str(PORT)],
        cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT,
    )
    import urllib.request
    for _ in range(100):
        if proc.poll() is not None:
            raise RuntimeError("server.py exited before becoming ready")
        try:
            urllib.request.urlopen(BASE, timeout=0.2).close()
            break
        except Exception:
            time.sleep(0.1)
    else:
        proc.terminate()
        raise RuntimeError(f"server.py did not become ready on port {PORT}")
    yield BASE
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=5)


@pytest.fixture(scope="session")
def browser(server, request):
    if "PLAYWRIGHT_BROWSERS_PATH" not in os.environ and Path("/tmp/dino-playwright-browsers").is_dir():
        os.environ["PLAYWRIGHT_BROWSERS_PATH"] = "/tmp/dino-playwright-browsers"
    with sync_playwright() as p:
        ini_engine = request.config.getini("junit_suite_name").lower()
        engine = (os.environ.get("TEST_BROWSER") or (ini_engine if ini_engine in ("chromium", "webkit", "firefox") else "chromium")).lower()
        browser_type = getattr(p, engine)
        # Only use a system Chromium when asked: GitHub's Ubuntu runners ship /usr/bin/chromium,
        # which renders far slower than Playwright's bundled build and made CI time out.
        executable = os.environ.get("CHROMIUM_EXECUTABLE_PATH") if engine == "chromium" else None
        kwargs = {"headless": True}
        if executable:
            kwargs["executable_path"] = executable
        if engine == "chromium" and (executable or os.environ.get("CI")):
            kwargs["args"] = ["--no-sandbox", "--enable-unsafe-swiftshader"]
        elif engine == "chromium":
            # The headless shell blocks the main thread on WebGL on macOS; full Chromium in new headless mode does not.
            kwargs["channel"] = "chromium"
        b = browser_type.launch(**kwargs)
        yield b
        b.close()


def open_game(browser, *, path="", mobile=False, init_script=None):
    context = browser.new_context(
        viewport={"width": 390 if mobile else 1280, "height": 844 if mobile else 900},
        device_scale_factor=1, is_mobile=mobile, has_touch=mobile,
        accept_downloads=True,
    )
    context.route("**/favicon.ico", lambda route: route.fulfill(status=204))
    if init_script:
        context.add_init_script(init_script)
    page = context.new_page()
    problems = []
    page.on("pageerror", lambda error: problems.append(f"pageerror: {error}"))
    page.on("console", lambda msg: problems.append(f"console error: {msg.text}") if msg.type == "error" else None)
    page.on("response", lambda r: problems.append(f"http {r.status}: {r.url}") if r.status >= 400 else None)
    target = f"{BASE}{path}"
    page.goto(target, wait_until="load", timeout=60000)
    page.wait_for_function("window.Z && Z.Main && Z.Storage && !document.querySelector('#boot:not(.gone)')", timeout=60000)
    return context, page, problems


def open_zoo(browser, *, mobile=False, init_script=None):
    return open_game(browser, path="zoo.html", mobile=mobile, init_script=init_script)


def new_park(page, difficulty="normal", expect_save=True):
    page.get_by_role("button", name="New game").click()
    page.get_by_text("Customize map, size and starting funds", exact=True).click()
    page.get_by_role("button", name="Start park").wait_for()
    page.locator(".sdiff[data-id='" + difficulty + "']").click()
    page.get_by_role("button", name="Start park").click()
    page.wait_for_function("Z.Main.playing && Z.state")
    page.evaluate("Z.state.speed = 0")
    if expect_save:
        page.wait_for_function("!!localStorage.getItem('amberacres.save.v2')", timeout=10000)


def js(page, expr):
    return page.evaluate(expr)


def assert_no_browser_errors(problems):
    assert not problems, "Unexpected browser errors:\n" + "\n".join(problems)


def test_title_setup_and_canvas_render(browser, tmp_path):
    context, page, problems = open_game(browser)
    try:
        assert page.title() == "Amber Acres"
        assert page.get_by_role("button", name="New game").is_visible()
        page.get_by_role("button", name="New game").click()
        assert page.get_by_role("button", name="Recommended quick start").is_visible()
        assert not page.get_by_text("Choose your land").is_visible()
        page.get_by_text("Customize map, size and starting funds", exact=True).click()
        assert page.get_by_text("Choose your land").is_visible()
        assert page.locator(".smap").count() >= 1
        assert page.locator(".sdiff").count() == 3
        page.locator(".sdiff[data-id='easy']").click()
        page.get_by_role("button", name="Start park").click()
        page.wait_for_function("Z.Main.playing")
        page.evaluate("Z.state.speed = 0")
        shot = tmp_path / "render.png"
        page.screenshot(path=str(shot))
        assert shot.stat().st_size > 15000
        # Canvas dimensions and the screenshot are smoke checks; inspect the image for visual correctness.
        assert js(page, "!!document.querySelector('#world canvas')")
        assert js(page, "document.querySelector('#world canvas').width > 0")
        assert js(page, "Z.state.money === 35000")
        cash = page.locator("#cash")
        cash.focus()
        page.keyboard.press("Enter")
        dialog = page.get_by_role("dialog", name="Park management")
        finances = dialog.get_by_role("tab", name="Finances")
        expect(finances).to_be_focused()
        expect(finances).to_have_attribute("aria-selected", "true")
        page.keyboard.press("ArrowRight")
        expect(dialog.get_by_role("tab", name="Dinosaurs")).to_be_focused()
        page.keyboard.press("Escape")
        expect(dialog).to_be_hidden()
        expect(cash).to_be_focused()
        page.set_viewport_size({"width": 1024, "height": 480})
        page.evaluate("Z.UI.Panel.open('object', Z.state.objects.find(o => o.type === 'research_lab').id)")
        panel = page.locator("#panel")
        panel.get_by_role("button", name="Expand", exact=True).click()
        expect(panel.get_by_role("button", name="Reduce", exact=True)).to_have_attribute("aria-expanded", "true")
        panel.get_by_role("button", name="Reduce", exact=True).click()
        expect(panel.get_by_role("button", name="Expand", exact=True)).to_have_attribute("aria-expanded", "false")
        assert_no_browser_errors(problems)
    finally:
        context.close()


def test_storm_challenge_resumes_without_replacing_the_ordinary_park(browser):
    context, page, problems = open_game(browser)
    try:
        page.get_by_role("button", name="New game").click()
        page.get_by_role("button", name="Recommended quick start").click()
        page.wait_for_function("!!localStorage.getItem('amberacres.save.v2')")
        page.evaluate("Z.Main.toTitle()")
        ordinary = page.evaluate("localStorage.getItem('amberacres.save.v2')")

        page.get_by_role("button", name="Storm outage challenge", exact=True).click()
        card = page.locator(".scenario-card")
        expect(card).to_be_visible()
        card.get_by_role("button", name="Power controls", exact=True).click()
        expect(page.get_by_role("tab", name="Power", exact=True)).to_be_focused()
        page.keyboard.press("Escape")
        card.get_by_role("button", name="Save and exit", exact=True).click()
        expect(card).to_have_count(0)
        assert page.evaluate("localStorage.getItem('amberacres.save.v2')") == ordinary
        assert page.evaluate("!!localStorage.getItem('amberacres.scenario.storm.v1')")
        page.get_by_role("button", name="Continue storm challenge", exact=True).click()
        expect(card).to_be_visible()
        assert page.evaluate("Z.Scenario.isActive()")
        assert_no_browser_errors(problems)
    finally:
        context.close()


def test_reload_continue_retains_money_path_and_staff(browser):
    context, page, problems = open_game(browser)
    try:
        new_park(page)
        saved = js(page, """(() => {
          Z.state.money = 123456;
          let spot = null;
          for (let j = 4; j < Z.N && !spot; j++) for (let i = 4; i < Z.N && !spot; i++)
            if (Z.Sim.placePath(i,j,'paved',{dry:true}).ok) spot = [i,j];
          if (!spot) throw new Error('No available tile for path persistence test');
          const result = Z.Sim.placePath(spot[0],spot[1],'paved');
          if (!result.ok) throw new Error('Path placement failed: ' + result.msg);
          const pathIndex = spot[0] + spot[1] * Z.N;
          if (!Z.Sim.hireStaff('keeper').ok) throw new Error('Staff hiring failed');
          Z.state.speed = 0;
          return { spot, pathIndex, money: Z.state.money };
        })()""")
        assert js(page, "Z.Main.save()") is True
        page.reload(wait_until="load")
        page.wait_for_function("Z.Main && !document.querySelector('#boot:not(.gone)')")
        assert page.get_by_role("button", name="Continue").is_visible()
        page.get_by_role("button", name="Continue").click()
        page.wait_for_function("Z.Main.playing")
        page.evaluate("Z.state.speed = 0")
        assert js(page, "Z.state.money") == saved["money"]
        assert js(page, "Z.state.staff.length") >= 1
        assert js(page, f"Z.state.path[{saved['pathIndex']}]") > 0
        assert_no_browser_errors(problems)
    finally:
        context.close()


def test_export_import_and_malformed_import_rollback(browser, tmp_path):
    context, page, problems = open_game(browser)
    try:
        new_park(page)
        js(page, "Z.state.speed = 0; Z.state.money = 76543; Z.Main.save()")
        with page.expect_download() as info:
            js(page, "Z.Main.exportSave()")
        download = info.value
        target = tmp_path / download.suggested_filename
        download.save_as(target)
        exported = json.loads(target.read_text())
        assert exported["v"] == 2 and exported["s"]["money"] == 76543
        raw = json.dumps(exported).replace('"money": 76543', '"money": 22222')
        assert js(page, f"Z.Main.importSave({json.dumps(raw)})") is True
        assert js(page, "Z.state.money") == 22222
        before = js(page, "({money:Z.state.money,staff:Z.state.staff.length,path:Array.from(Z.state.path).filter(Boolean).length,animals:Z.state.animals.length})")
        assert js(page, "Z.Main.importSave('{bad json')") is False
        assert js(page, "({money:Z.state.money,staff:Z.state.staff.length,path:Array.from(Z.state.path).filter(Boolean).length,animals:Z.state.animals.length})") == before
        assert_no_browser_errors(problems)
    finally:
        context.close()


def test_immediate_pagehide_and_ten_second_autosave(browser):
    context, page, problems = open_game(browser)
    try:
        new_park(page)
        # New game writes immediately without waiting for the autosave timer.
        assert js(page, "!!localStorage.getItem('amberacres.save.v2')")
        js(page, "Z.state.money = 188888")
        page.evaluate("window.dispatchEvent(new Event('pagehide'))")
        assert json.loads(js(page, "localStorage.getItem('amberacres.save.v2')"))["s"]["money"] == 188888
        js(page, "Z.state.money = 199999")
        # Real wall clock is intentional: requestAnimationFrame elapsed-time accounting.
        page.wait_for_function("JSON.parse(localStorage.getItem('amberacres.save.v2') || '{}').s?.money === 199999", timeout=18000)
        assert_no_browser_errors(problems)
    finally:
        context.close()


def test_same_origin_legacy_localstorage_migration(browser):
    context, page, problems = open_game(browser)
    try:
        new_park(page)
        valid = js(page, "JSON.parse(Z.Sim.save())")
        valid["s"]["money"] = 54321
        raw = json.dumps(valid)
        # The following fresh browser context has isolated IndexedDB, so the
        # preseeded localStorage value is the only migration source.
    finally:
        context.close()
    context, page, problems = open_game(browser, init_script="localStorage.setItem('amberacres.save.v2', " + json.dumps(raw) + "); localStorage.removeItem('amberacres.save.v2.time');")
    try:
        assert page.get_by_role("button", name="Continue").is_visible()
        page.get_by_role("button", name="Continue").click()
        page.wait_for_function("Z.Main.playing")
        page.evaluate("Z.state.speed = 0")
        assert js(page, "Z.state.money") == 54321
        assert_no_browser_errors(problems)
    finally:
        context.close()


def test_indexeddb_fallback_and_total_storage_denial(browser):
    # Make localStorage writes fail but leave IndexedDB functional.
    context, page, problems = open_game(browser, init_script="Storage.prototype.setItem = function(){ throw new DOMException('blocked','QuotaExceededError') }")
    try:
        new_park(page, expect_save=False)
        js(page, "Z.state.speed = 0; Z.state.money = 77777")
        ok = js(page, "Z.Main.save()")
        assert ok is True
        assert js(page, "!!localStorage.getItem('amberacres.save.v2')") is False
        assert js(page, "Z.Storage.status().startsWith('Saved on this device')")
        page.reload(wait_until="load")
        page.wait_for_function("Z.Main && !document.querySelector('#boot:not(.gone)')")
        assert page.get_by_role("button", name="Continue").is_visible()
        page.get_by_role("button", name="Continue").click()
        page.wait_for_function("Z.Main.playing")
        page.evaluate("Z.state.speed = 0")
        assert js(page, "Z.state.money") == 77777
    finally:
        context.close()
    # Deny both browser persistence mechanisms; Main.save must resolve false.
    denied = "Storage.prototype.setItem=function(){throw new DOMException('blocked','QuotaExceededError')}; Object.defineProperty(window,'indexedDB',{value:{open:function(){throw new DOMException('blocked','SecurityError')}}});"
    context, page, problems = open_game(browser, init_script=denied)
    try:
        new_park(page, expect_save=False)
        assert js(page, "Z.Main.save()") is False
        assert js(page, "Z.Storage.status().startsWith('Save failed')")
    finally:
        assert_no_browser_errors(problems)
        context.close()


def test_phone_touch_emulation_and_settings(browser):
    context, page, problems = open_game(browser, mobile=True)
    try:
        new_park(page)
        assert js(page, "Z.UI.touch()")
        # Settings route is available through the actual tabbed screen API.
        js(page, "Z.UI.openModal('set')")
        assert page.get_by_text("Sound & picture").is_visible()
        page.get_by_role("button", name="Low", exact=True).click()
        assert js(page, "Z.Main.getQuality()") == "low"
        assert page.locator("#world canvas").is_visible()
        assert_no_browser_errors(problems)
    finally:
        context.close()


@pytest.mark.parametrize("newest_backend", ["local", "idb"])
@pytest.mark.parametrize("corruption", ["invalid_json", "broken_state"])
def test_phone_continue_recovers_older_backend_copy(browser, newest_backend, corruption):
    context, page, problems = open_game(browser, mobile=True)
    try:
        new_park(page)
        js(page, "Z.state.money = 43210; Z.state.speed = 0")
        valid = js(page, "Z.Sim.save()")
        if corruption == "invalid_json":
            corrupt = "{invalid JSON"
        else:
            broken = json.loads(valid)
            # This passes format checks, then throws after Sim.load assigns state.
            broken["s"]["guests"] = None
            broken["s"]["money"] = 999
            corrupt = json.dumps(broken)
        # Stop lifecycle checkpoints before seeding divergent backend copies.
        js(page, "Z.Main.showTitle()")
        seed_backend_copies(page, valid, corrupt, newest_backend)
        page.reload(wait_until="load")
        page.wait_for_function("Z.Main && !document.querySelector('#boot:not(.gone)')")
        page.get_by_role("button", name="Continue").click()
        page.wait_for_function("Z.Main.playing")
        js(page, "Z.state.speed = 0")
        assert js(page, "Z.state.money") == 43210
        assert js(page, "Z.UI.touch()")
        assert_no_browser_errors(problems)
    finally:
        context.close()


def seed_backend_copies(page, older, newer, newest_backend):
    page.evaluate("""async ({older, newer, newestBackend}) => {
      const key = 'amberacres.save.v2', time = Date.now() + 1000;
      localStorage.setItem(key, newestBackend === 'local' ? newer : older);
      localStorage.setItem(key + '.time', String(newestBackend === 'local' ? time + 1 : time));
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('amberacres', 1);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      try {
        await new Promise((resolve, reject) => {
          const tx = db.transaction('saves', 'readwrite');
          tx.objectStore('saves').put({
            value: newestBackend === 'idb' ? newer : older,
            updatedAt: newestBackend === 'idb' ? time + 1 : time
          }, key);
          tx.oncomplete = resolve;
          tx.onerror = tx.onabort = () => reject(tx.error);
        });
      } finally { db.close(); }
    }""", {"older": older, "newer": newer, "newestBackend": newest_backend})


def test_phone_continue_preserves_both_corrupt_copies(browser):
    context, page, problems = open_game(browser, mobile=True)
    try:
        new_park(page)
        js(page, "Z.Main.showTitle()")
        seed_backend_copies(page, "older corrupt copy", "newer corrupt copy", "idb")
        page.reload(wait_until="load")
        page.wait_for_function("Z.Main && !document.querySelector('#boot:not(.gone)')")
        snapshot = "({money:Z.state.money,day:Z.state.day,animals:Z.state.animals.length,staff:Z.state.staff.length,path:Array.from(Z.state.path)})"
        js(page, "Z.state.speed = 0")
        before = js(page, snapshot)
        page.get_by_role("button", name="Continue").click()
        assert js(page, "Z.Main.playing") is False
        assert js(page, snapshot) == before
        assert js(page, "localStorage.getItem('amberacres.save.v2')") == "older corrupt copy"
        assert js(page, "Z.Storage.get('amberacres.save.v2')") == "newer corrupt copy"
        assert page.get_by_role("button", name="Export save").is_visible()
        assert_no_browser_errors(problems)
    finally:
        context.close()


@pytest.mark.parametrize('mobile', [False, True])
def test_choose_tycoon_and_preserve_separate_saves(browser, mobile):
    context, page, problems = open_game(browser, mobile=mobile)
    try:
        assert page.get_by_role('link', name='Dino Tycoon', exact=True).get_attribute('aria-current') == 'page'
        new_park(page)
        page.evaluate('Z.Main.toTitle()')
        dino_save = page.evaluate("localStorage.getItem('amberacres.save.v2')")
        page.get_by_role('link', name='Zoo Tycoon', exact=True).click()
        page.wait_for_function("window.Z && Z.Main && document.querySelector('#title.on') && !document.querySelector('#boot:not(.gone)')")
        assert page.title() == 'Wild Acres Zoo'
        assert page.get_by_role('link', name='Zoo Tycoon', exact=True).get_attribute('aria-current') == 'page'
        assert not page.get_by_role('button', name='Continue', exact=True).count()
        page.get_by_role('button', name='New game', exact=True).click()
        page.wait_for_function("Z.Main.playing")
        assert page.evaluate("Z.Main.save()")
        assert page.evaluate("!!localStorage.getItem('wildacres.save.v1')")
        # Returning to a title checkpoints the running park; compare afterwards.
        page.evaluate('Z.Main.toTitle()')
        assert page.evaluate("localStorage.getItem('amberacres.save.v2')") == dino_save
        dino_before_switch = page.evaluate("localStorage.getItem('amberacres.save.v2')")
        zoo_before_switch = page.evaluate("localStorage.getItem('wildacres.save.v1')")
        page.get_by_role('link', name='Dino Tycoon', exact=True).click()
        page.wait_for_function("window.Z && Z.Main && document.querySelector('#title.on') && !document.querySelector('#boot:not(.gone)')")
        assert page.get_by_role('button', name='Continue', exact=True).is_visible()
        assert page.evaluate("localStorage.getItem('amberacres.save.v2')") == dino_before_switch
        assert page.evaluate("localStorage.getItem('wildacres.save.v1')") == zoo_before_switch
        page.get_by_role('link', name='Zoo Tycoon', exact=True).click()
        page.get_by_role('button', name='Continue', exact=True).click()
        page.wait_for_function('Z.Main.playing')
        assert not problems
    finally:
        context.close()


def new_zoo_park(page, map_id="lakeland", difficulty="hard", expect_save=True):
    page.locator("#title button", has_text="Park setup").click()
    page.locator(f".smap[data-id='{map_id}']").wait_for()
    page.locator(f".smap[data-id='{map_id}']").click()
    page.locator(f".sdiff[data-id='{difficulty}']").click()
    page.get_by_role("button", name="Start park").click()
    page.wait_for_function("Z.Main.playing && Z.state")
    page.evaluate("Z.state.speed = 0")
    if expect_save:
        page.wait_for_function("!!localStorage.getItem('wildacres.save.v1')", timeout=10000)


@pytest.mark.parametrize("zoo", [False, True], ids=["dino", "zoo"])
def test_coaster_category_and_track_overlay(browser, zoo):
    context, page, problems = open_game(browser, path="zoo.html" if zoo else "")
    try:
        if zoo:
            new_zoo_park(page, map_id="meadow", difficulty="normal")
        else:
            new_park(page)
            page.locator('button[data-grp="g_guest"]').click()
        page.locator('button[data-cat="coasters"]').click()
        assert page.locator('.card[data-id="coaster_wooden"]').is_visible()

        overlay = page.locator('.card[data-id="cview"]')
        overlay.click()
        assert js(page, "Z.CoasterWorld.isOverlay()")
        overlay.click()
        assert not js(page, "Z.CoasterWorld.isOverlay()")
        assert_no_browser_errors(problems)
    finally:
        context.close()


def seed_zoo_backend_copies(page, older, newer, newest_backend):
    page.evaluate("""async ({older, newer, newestBackend}) => {
      const key = 'wildacres.save.v1', time = Date.now() + 1000;
      localStorage.setItem(key, newestBackend === 'local' ? newer : older);
      localStorage.setItem(key + '.time', String(newestBackend === 'local' ? time + 1 : time));
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('wildacres', 1);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      try {
        await new Promise((resolve, reject) => {
          const tx = db.transaction('saves', 'readwrite');
          tx.objectStore('saves').put({
            value: newestBackend === 'idb' ? newer : older,
            updatedAt: newestBackend === 'idb' ? time + 1 : time
          }, key);
          tx.oncomplete = resolve;
          tx.onerror = tx.onabort = () => reject(tx.error);
        });
      } finally { db.close(); }
    }""", {"older": older, "newer": newer, "newestBackend": newest_backend})


@pytest.mark.parametrize("mobile", [False, True])
def test_zoo_park_setup_modal_custom_map_and_difficulty(browser, mobile):
    context, page, problems = open_zoo(browser, mobile=mobile)
    try:
        assert page.title() == "Wild Acres Zoo"
        map_choice = "highland" if mobile else "lakeland"
        diff_choice = "easy" if mobile else "hard"
        new_zoo_park(page, map_id=map_choice, difficulty=diff_choice)
        assert js(page, "Z.Main.playing") is True
        assert page.locator("#world canvas").is_visible()
        assert js(page, "document.querySelector('#world canvas').width > 0")
        assert js(page, "Z.state.map.id") == map_choice
        assert js(page, "Z.state.difficulty") == diff_choice
        assert js(page, "Z.UI.touch()") == mobile
        assert_no_browser_errors(problems)
    finally:
        context.close()


@pytest.mark.parametrize("mobile", [False, True])
def test_zoo_construction_and_undo(browser, mobile):
    context, page, problems = open_zoo(browser, mobile=mobile)
    try:
        new_zoo_park(page, map_id="meadow", difficulty="normal")
        assert js(page, "Z.UI.touch()") == mobile

        # 1. Place a path and undo
        start_money = js(page, "Z.state.money")
        spot = js(page, """(() => {
          for (let j = 12; j < 35; j++) {
            for (let i = 12; i < 35; i++) {
              if (Z.Sim.placePath(i, j, 'paved', {dry: true}).ok) return [i, j];
            }
          }
          return null;
        })()""")
        assert spot is not None
        i, j = spot
        tile_idx = i + j * js(page, "Z.N")
        res = js(page, f"Z.Sim.placePath({i}, {j}, 'paved')")
        assert res.get("ok") is True
        assert js(page, f"Z.state.path[{tile_idx}]") > 0
        assert js(page, "Z.state.money") < start_money
        assert js(page, "Z.Sim.canUndo().count > 0")

        js(page, "Z.UI.updateUndo(true)")
        assert page.locator("#undoBtn").is_visible()
        if mobile:
            js(page, "Z.UI.doUndo()")
        else:
            page.locator("#undoBtn").click()

        assert js(page, f"Z.state.path[{tile_idx}]") == 0
        assert js(page, "Z.state.money") == start_money
        assert js(page, "Z.Sim.canUndo().count == 0")

        # 2. Paint terrain and undo
        target_terr = js(page, """(() => {
          const cur = Z.DATA.terrain[Z.state.terrain[15 + 15 * Z.N]].id;
          return cur === 'grass' ? 'dirt' : 'grass';
        })()""")
        terr_res = js(page, f"Z.Sim.paintTerrain(15, 15, '{target_terr}', 0)")
        assert terr_res.get("ok") is True
        assert js(page, "Z.Sim.canUndo().count > 0")
        js(page, "Z.UI.updateUndo(true)")
        assert page.locator("#undoBtn").is_visible()
        js(page, "Z.UI.doUndo()")
        assert js(page, "Z.Sim.canUndo().count == 0")
        assert js(page, "Z.state.money") == start_money

        assert_no_browser_errors(problems)
    finally:
        context.close()


@pytest.mark.parametrize("mobile", [False, True])
def test_zoo_terraforming_sculpting(browser, mobile):
    context, page, problems = open_zoo(browser, mobile=mobile)
    try:
        new_zoo_park(page, map_id="lakeland", difficulty="normal")
        h0 = js(page, "Z.Sim.heightAt(20 * Z.TILE, 20 * Z.TILE)")
        tf_raise = js(page, "Z.Sim.terraform(20, 20, 'raise', 1)")
        assert tf_raise.get("ok") is True
        h1 = js(page, "Z.Sim.heightAt(20 * Z.TILE, 20 * Z.TILE)")
        assert h1 > h0
        tf_lower = js(page, "Z.Sim.terraform(20, 20, 'lower', 1)")
        assert tf_lower.get("ok") is True
        h2 = js(page, "Z.Sim.heightAt(20 * Z.TILE, 20 * Z.TILE)")
        assert h2 < h1
        js(page, "Z.World.snapCamera()")
        assert js(page, "document.querySelector('#world canvas').width > 0")
        assert_no_browser_errors(problems)
    finally:
        context.close()


@pytest.mark.parametrize("mobile", [False, True])
def test_zoo_weather_hud(browser, mobile):
    context, page, problems = open_zoo(browser, mobile=mobile)
    try:
        new_zoo_park(page, map_id="meadow", difficulty="normal")
        chip = page.locator("#wxchip")
        assert chip.is_visible()
        chip.click()
        page.wait_for_function("document.querySelector('#wxpop.on')")
        assert page.locator("#wxpop.on").is_visible()
        assert page.locator("#wxpop .wxh").is_visible()
        assert page.locator("#wxpop .wxfx").is_visible()
        chip.click()
        page.wait_for_function("!document.querySelector('#wxpop.on')")
        assert_no_browser_errors(problems)
    finally:
        context.close()


@pytest.mark.parametrize("mobile", [False, True])
def test_zoo_street_view_mode(browser, mobile):
    context, page, problems = open_zoo(browser, mobile=mobile)
    try:
        new_zoo_park(page, map_id="meadow", difficulty="normal")
        js(page, "Z.UI.StreetView.toggle()")
        page.wait_for_function("document.body.classList.contains('sv-on') && document.querySelector('#svbar')")
        assert page.locator("#svbar").is_visible()
        assert page.locator("#svbar .svdial, .svdial, #svdial").is_visible()

        page.locator("#svbar select.svsel").select_option("gate")
        page.wait_for_function("Math.abs(Z.World.svInfo().x - 56) < 2 && Math.abs(Z.World.svInfo().z - 106) < 2", timeout=5000)

        if mobile:
            page.locator(".svexit").click()
        else:
            js(page, "Z.UI.StreetView.toggle()")
        page.wait_for_function("!document.body.classList.contains('sv-on') && !Z.World.svInfo().on")
        assert_no_browser_errors(problems)
    finally:
        context.close()


@pytest.mark.parametrize("mobile", [False, True])
def test_zoo_habitat_and_species_guide(browser, mobile):
    context, page, problems = open_zoo(browser, mobile=mobile)
    try:
        new_zoo_park(page, map_id="meadow", difficulty="normal")
        js(page, "Z.UI.openModal('guide')")
        page.wait_for_function("document.querySelector('.gd-seg')")

        # Plants section
        assert page.locator(".gd-seg button", has_text="Plants").is_visible()
        assert page.locator(".gd-grid .gd-card").count() > 0

        # Additions section
        page.locator(".gd-seg button", has_text="Additions").click()
        page.wait_for_function("document.querySelector('.gd-intro')?.textContent?.includes('additions')")
        assert page.locator(".gd-grid .gd-card").count() > 0

        # Species & Needs section
        page.locator(".gd-seg button", has_text="Species & Needs").click()
        page.wait_for_function("document.querySelector('.gd-intro')?.textContent?.includes('habitat guide')")
        assert page.locator(".gd-grid .gd-card").count() > 0

        js(page, "Z.UI.closeModal()")
        assert_no_browser_errors(problems)
    finally:
        context.close()


@pytest.mark.parametrize("mobile", [False, True])
def test_zoo_save_export_import_and_storage_recovery(browser, mobile, tmp_path):
    context, page, problems = open_zoo(browser, mobile=mobile)
    try:
        new_zoo_park(page, map_id="meadow", difficulty="normal")

        # Settings modal showing Export save and Import save
        js(page, "Z.UI.openModal('set')")
        page.wait_for_function("document.querySelector('#modal.on')")
        assert page.get_by_role("button", name="Export save").is_visible()
        assert page.get_by_role("button", name="Import save").is_visible()

        with page.expect_download() as info:
            page.get_by_role("button", name="Export save").click()
        download = info.value
        export_file = tmp_path / download.suggested_filename
        download.save_as(export_file)
        assert "wild-acres" in download.suggested_filename
        exported_data = json.loads(export_file.read_text())
        assert exported_data.get("v") in (1, 2)
        js(page, "Z.UI.closeModal()")

        # Z.Storage.get('wildacres.save.v1')
        js(page, "Z.state.money = 78910; Z.Main.save()")
        saved_raw = js(page, "Z.Storage.get('wildacres.save.v1')")
        assert saved_raw is not None
        assert json.loads(saved_raw)["s"]["money"] == 78910

        # Z.Main.importSave with modified valid save
        modified_raw = json.dumps(json.loads(saved_raw)).replace('"money": 78910', '"money": 45454')
        import_ok = js(page, f"Z.Main.importSave({json.dumps(modified_raw)})")
        assert import_ok is True
        assert js(page, "Z.state.money") == 45454

        # Rollback on malformed import
        bad_import = js(page, "Z.Main.importSave('{malformed json')")
        assert bad_import is False
        assert js(page, "Z.state.money") == 45454

        # Storage recovery: recover older backend copy when newest backend is corrupt
        valid_state = js(page, "Z.Sim.save()")
        js(page, "Z.Main.showTitle()")
        seed_zoo_backend_copies(page, valid_state, "{corrupt IDB copy", "idb")
        page.reload(wait_until="load")
        page.wait_for_function("Z.Main && !document.querySelector('#boot:not(.gone)')")
        assert page.get_by_role("button", name="Continue").is_visible()
        page.get_by_role("button", name="Continue").click()
        page.wait_for_function("Z.Main.playing")
        js(page, "Z.state.speed = 0")
        assert js(page, "Z.state.money") == 45454
        assert_no_browser_errors(problems)
    finally:
        context.close()


@pytest.mark.parametrize("mobile", [False, True])
def test_zoo_park_lockdown(browser, mobile):
    context, page, problems = open_zoo(browser, mobile=mobile)
    try:
        new_zoo_park(page, map_id="meadow", difficulty="normal")
        assert js(page, "Z.Sim.isLockdown()") is False
        assert not page.locator("#lockbar.on").count()

        # Spawn an escaped dangerous animal (lion) on a tile without fences
        js(page, """(() => {
          const lion = Z.Sim.spawnAnimal('lion', 20, 20);
          lion.state = 'escaped';
          return lion.id;
        })()""")

        # Advance simulation to trigger lockdown check
        js(page, "Z.Sim._step(1.5)")
        page.wait_for_function("Z.Sim.isLockdown() && document.querySelector('#lockbar.on')", timeout=5000)
        assert page.locator("#lockbar.on").is_visible()
        assert js(page, "Z.Sim.isLockdown()") is True

        # Clear escaped dangerous animal and verify lockdown lifts
        js(page, """(() => {
          const l = Z.state.animals.find(a => a.species === 'lion');
          if (l) Z.Sim.sellAnimal(l.id);
          Z.Sim._step(1.5);
        })()""")
        page.wait_for_function("!Z.Sim.isLockdown() && !document.querySelector('#lockbar.on')", timeout=5000)
        assert not page.locator("#lockbar.on").count()
        assert js(page, "Z.Sim.isLockdown()") is False

        assert_no_browser_errors(problems)
    finally:
        context.close()


@pytest.mark.parametrize('mobile', [False, True])
def test_v3_features_and_phone_ui(browser, mobile):
    context, page, problems = open_game(browser, mobile=mobile)
    try:
        vp_w = 390 if mobile else 1280
        assert page.get_by_role('button', name='Masterclass: watch example games').is_visible()
        nav_box = page.locator('.tycoon-choice').bounding_box()
        assert nav_box and nav_box['x'] >= 0 and nav_box['x'] + nav_box['width'] <= vp_w
        new_park(page)
        assert js(page, 'Boolean(Z.Sim.isIsland()) && Z.Sim.seaMask().some(v => v > 0)')
        assert js(page, "document.querySelector('#tut')?.textContent.includes('1/6')")
        assert js(page, "Z.UI.Portrait.supported('triceratops') === true && Z.UI.Minigames.list.length === 6")
        for sel in ['#hud', '#build']:
            box = page.locator(sel).bounding_box()
            assert box and box['x'] >= -1 and box['x'] + box['width'] <= vp_w + 1, (sel, box)
        if mobile:
            js(page, "Z.UI.openCat('paths', true)")
            page.locator("#cards [data-id='paved']").tap()
            expect(page.locator("#dock")).to_be_hidden()
            page.get_by_role("button", name="Change item", exact=True).tap()
            expect(page.locator("#dock")).to_be_visible()
            assert js(page, "Z.UI.tool?.id") == "paved"
            page.locator("#toolstrip").get_by_role("button", name="Done", exact=True).tap()
        js(page, 'Z.state.money = 98765; Z.Main.save()')
        # Verify v3 extra tabs (Power, News, Research DNA, Dinosaurs 3D Portrait)
        for tab in ['power', 'news', 'res', 'ani', 'guide', 'set']:
            js(page, f"Z.UI.openModal('{tab}')")
            assert js(page, 'Z.UI.modalOpen()') is True
        js(page, 'Z.UI.closeModal()')
        # Verify Masterclass does not overwrite the player's saved park
        js(page, "Z.UI.Masterclass.start('careful')")
        assert js(page, 'Z.Main.watching === true && Z.UI.Masterclass.on === true')
        assert js(page, 'Z.Main.save()') is False
        js(page, 'Z.UI.Masterclass.exit()')
        assert js(page, 'Z.Main.watching === false && Z.Main.playing === true')
        assert js(page, 'Z.state.money') == 98765
        assert json.loads(js(page, "localStorage.getItem('amberacres.save.v2')"))['s']['money'] == 98765
        assert_no_browser_errors(problems)
    finally:
        context.close()


def test_monorail_single_station_loop_and_moat_bridge_staff(browser):
    context, page, problems = open_game(browser)
    try:
        new_park(page, difficulty="easy")
        setup = js(page, """(() => {
          Z.state.money = 250000;
          Z.state.unlocked.star = 5;
          for (let j = 13; j <= 34; j++) for (let i = 15; i <= 34; i++) {
            Z.Sim.bulldoze(i, j);
            Z.Sim.terraform(i, j, 'level', 0, { sharp: true, target: 0 });
            Z.state.terrain[i + j * Z.N] = 0;
          }
          for (let i = 20; i <= 27; i++) Z.Sim.placePath(i, 22, 'paved');
          for (let j = 22; j <= 39; j++) Z.Sim.placePath(27, j, 'paved');
          const st = Z.Sim.placeObject('monorail_station', 20, 20, 0);
          const gen = Z.Sim.placeObject('diesel_gen', 23, 23, 2);
          const sub = Z.Sim.placeObject('substation', 20, 23, 2);
          const route = [];
          for (let i = 23; i <= 26; i++) route.push(i + 20 * Z.N);
          for (let j = 19; j >= 15; j--) route.push(26 + j * Z.N);
          for (let i = 25; i >= 17; i--) route.push(i + 15 * Z.N);
          for (let j = 16; j <= 20; j++) route.push(17 + j * Z.N);
          route.push(18 + 20 * Z.N, 19 + 20 * Z.N, 20 + 20 * Z.N);
          const tr = Z.Sim.monorail.buildTrack(route);
          const bt = Z.Sim.monorail.buyTrain(st.id, 2);
          // Moat + bridge enclosure
          const ditch = [];
          for (let j = 14; j <= 20; j++) for (let i = 28; i <= 34; i++) {
            if (i >= 30 && i <= 32 && j >= 16 && j <= 18) continue;
            ditch.push({ i, j });
          }
          const dg = Z.Sim.moats.dig(ditch, 2);
          for (let j = 21; j <= 22; j++) Z.Sim.placePath(31, j, 'paved');
          for (let i = 27; i <= 31; i++) Z.Sim.placePath(i, 22, 'paved');
          const b1 = Z.Sim.placePath(31, 20, 'paved');
          const b2 = Z.Sim.placePath(31, 19, 'paved');
          Z.Sim.spawnAnimal('triceratops', 31, 17);
          const enc = Z.state.enclosures[0];
          enc.foodLevel = 0.2;
          enc.poop = 4;
          const kp = Z.Sim.hireStaff('keeper', 27, 22);
          return {
            stOk: st.ok, genOk: gen.ok, subOk: sub.ok, trOk: tr.ok, btOk: bt.ok,
            dgOk: dg.ok, b1Bridge: !!b1.bridge, b2Bridge: !!b2.bridge, kpOk: kp.ok,
            stationId: st.id, loop: Z.Sim.monorail.state().lines[0].loop
          };
        })()""")
        assert all([setup["stOk"], setup["genOk"], setup["subOk"], setup["trOk"], setup["btOk"],
                    setup["dgOk"], setup["b1Bridge"], setup["b2Bridge"], setup["kpOk"], setup["loop"]])

        # Open station panel and verify train leaves station on 1-station loop
        result = js(page, f"""(() => {{
          Z.UI.Panel.open('object', {setup["stationId"]});
          Z.state.time = 0.35;
          const L = Z.Sim.monorail.state().lines[0];
          const s0 = Z.Sim.monorail.trains()[0].s;
          let maxDist = 0, leftStation = false, returned = false;
          for (let k = 0; k < 1000; k++) {{
            Z.Sim._step(0.05);
            const T = Z.Sim.monorail.trains()[0];
            const d = Math.min(Math.abs(T.s - s0), L.len - Math.abs(T.s - s0));
            if (d > maxDist) maxDist = d;
            if (T.st === 'run' && d > 5) leftStation = true;
            if (leftStation && T.st === 'dwell') {{ returned = true; break; }}
          }}
          for (let k = 0; k < 400; k++) Z.Sim._step(0.1);
          const enc = Z.state.enclosures[0];
          return {{ maxDist, leftStation, returned, food: enc.foodLevel, poop: enc.poop }};
        }})()""")
        assert result["leftStation"] is True
        assert result["maxDist"] > 20
        assert result["returned"] is True
        assert result["food"] == 1
        assert result["poop"] < 2  # a fresh dropping may land after the keeper cleans
        # Let a render frame run after building monorail, bridges, and keeper
        page.wait_for_timeout(200)
        assert_no_browser_errors(problems)
    finally:
        context.close()


def test_building_info_and_utility_path_ui(browser):
    context, page, problems = open_game(browser)
    try:
        new_park(page, difficulty="easy")
        js(page, """(() => {
          Z.state.money = 250000;
          Z.state.unlocked.star = 5;
          for (let j = 10; j <= 20; j++) for (let i = 10; i <= 24; i++) {
            Z.Sim.bulldoze(i, j);
            Z.Sim.terraform(i, j, 'level', 0, { sharp: true, target: 0 });
            Z.state.terrain[i + j * Z.N] = 0;
          }
        })()""")

        # 1. Power build cards show kW/kWh/range specs & tooltips and no entrance bar
        js(page, "Z.UI.openCat('power', true)")
        cards = js(page, """(() => {
          return Array.from(document.querySelectorAll('#cards .card[data-kind="building"]')).map(c => ({
            id: c.getAttribute('data-id'),
            spb: c.querySelector('.spb')?.textContent || '',
            fpb: c.querySelector('.fpb')?.textContent || '',
            title: c.getAttribute('title') || '',
            hasDoorRect: !!c.querySelector('.fpb rect[fill="#f2a81d"]')
          }));
        })()""")
        by_id = {c["id"]: c for c in cards}
        assert by_id["diesel_gen"]["spb"] == "45kW"
        assert "45 kW" in by_id["diesel_gen"]["title"]
        assert by_id["diesel_gen"]["hasDoorRect"] is False
        assert by_id["solar_field"]["spb"] == "38kW"
        assert "38 kW" in by_id["solar_field"]["title"]
        assert by_id["wind_turbine"]["spb"] == "26kW"
        assert by_id["battery_bank"]["spb"] == "120kWh"
        assert by_id["geothermal_plant"]["spb"] == "120kW"
        assert by_id["substation"]["spb"] == "11t"

        # 2. Selecting diesel_gen shows kW in toolstrip and NO path requirement in placement plan
        page.locator('#cards .card[data-id="diesel_gen"]').click()
        strip_text = page.locator("#toolstrip .tname small").inner_text()
        assert "45 kW" in strip_text
        gen_plan = js(page, """(() => {
          const gp = { i: 12, j: 12, x: 12 * Z.TILE, z: 12 * Z.TILE };
          const p = Z.UI.Tools.PLAN.building({ a: gp, b: gp });
          return { ok: p.ok, door: p.spec.door, warn: p.warn };
        })()""")
        assert gen_plan["ok"] is True
        assert gen_plan["door"] is False
        assert "45 kW" in gen_plan["warn"]
        assert "path" not in gen_plan["warn"].lower()
        assert "entrance" not in gen_plan["warn"].lower()

        # 3. Selecting burger_stand DOES show entrance/path requirement
        js(page, "Z.UI.Tools.cancel()")
        js(page, "Z.UI.openCat('fac', true)")
        page.locator('#cards .card[data-id="burger_stand"]').click()
        stall_plan = js(page, """(() => {
          const gp = { i: 12, j: 16, x: 12 * Z.TILE, z: 16 * Z.TILE };
          const p = Z.UI.Tools.PLAN.building({ a: gp, b: gp });
          return { ok: p.ok, door: p.spec.door, warn: p.warn };
        })()""")
        assert stall_plan["door"] is True
        assert "entrance needs a path" in stall_plan["warn"].lower()
        js(page, "Z.UI.Tools.cancel()")

        # 4. Inspecting placed generator, battery, substation shows specific power info & NO path status
        ids = js(page, """(() => {
          const g = Z.Sim.placeObject('diesel_gen', 10, 10, 0);
          const b = Z.Sim.placeObject('battery_bank', 13, 10, 0);
          const s = Z.Sim.placeObject('substation', 16, 10, 0);
          const st = Z.Sim.placeObject('burger_stand', 10, 15, 0);
          return { g: g.id, b: b.id, s: s.id, st: st.id };
        })()""")

        js(page, f"Z.UI.Panel.open('object', {ids['g']})")
        gen_panel = page.locator("#panel").inner_text()
        assert "Power generator" in gen_panel
        assert "45 kW" in gen_panel
        assert "Generating now" in gen_panel
        assert "Connected to a path" not in gen_panel
        assert "Visitors served" not in gen_panel

        js(page, f"Z.UI.Panel.open('object', {ids['b']})")
        batt_panel = page.locator("#panel").inner_text()
        assert "Power storage" in batt_panel
        assert "120 kWh" in batt_panel
        assert "Connected to a path" not in batt_panel

        js(page, f"Z.UI.Panel.open('object', {ids['s']})")
        sub_panel = page.locator("#panel").inner_text()
        assert "Power relay" in sub_panel
        assert "11 tiles" in sub_panel
        assert "Connected to a path" not in sub_panel

        # Regular building panel keeps visitors, path issue, and building fact
        js(page, f"Z.UI.Panel.open('object', {ids['st']})")
        stall_panel = page.locator("#panel").inner_text()
        assert "Visitors served" in stall_panel
        assert "Its entrance (front) must touch a path" in stall_panel
        assert "hunger" in stall_panel.lower()

        assert_no_browser_errors(problems)
    finally:
        context.close()


def _sample_center_png_colors(page):
    """Return unique color count and clear-color sky-blue (#8fb6d8) hit count in center viewport."""
    import struct
    import zlib
    raw = page.screenshot(type="png")
    assert raw[:8] == b"\x89PNG\r\n\x1a\n"
    pos = 8
    idat = bytearray()
    w = h = ct = 0
    while pos < len(raw):
        length = struct.unpack(">I", raw[pos:pos + 4])[0]
        ctype = raw[pos + 4:pos + 8]
        data = raw[pos + 8:pos + 8 + length]
        if ctype == b"IHDR":
            w, h, _bd, ct = struct.unpack(">IIBB", data[:10])
        elif ctype == b"IDAT":
            idat.extend(data)
        elif ctype == b"IEND":
            break
        pos += 12 + length
    decomp = zlib.decompress(bytes(idat))
    bpp = 4 if ct == 6 else 3
    stride = 1 + w * bpp
    rows = []
    prev = bytearray(w * bpp)
    for y in range(h):
        ft = decomp[y * stride]
        row = bytearray(decomp[y * stride + 1:(y + 1) * stride])
        if ft == 1:
            for i in range(bpp, len(row)):
                row[i] = (row[i] + row[i - bpp]) & 0xFF
        elif ft == 2:
            for i in range(len(row)):
                row[i] = (row[i] + prev[i]) & 0xFF
        elif ft == 3:
            for i in range(len(row)):
                a = row[i - bpp] if i >= bpp else 0
                row[i] = (row[i] + ((a + prev[i]) >> 1)) & 0xFF
        elif ft == 4:
            for i in range(len(row)):
                a = row[i - bpp] if i >= bpp else 0
                b = prev[i]
                c = prev[i - bpp] if i >= bpp else 0
                pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                row[i] = (row[i] + pr) & 0xFF
        rows.append(row)
        prev = row
    samples = []
    for sy in range(h // 4, 3 * h // 4, 24):
        row = rows[sy]
        for sx in range(w // 4, 3 * w // 4, 24):
            idx = sx * bpp
            samples.append((row[idx], row[idx + 1], row[idx + 2]))
    sky_blue = sum(1 for (r, g, b) in samples if abs(r - 143) <= 5 and abs(g - 182) <= 5 and abs(b - 216) <= 5)
    return {"total": len(samples), "uniq": len(set(samples)), "sky_blue": sky_blue}


def _assert_world_rendered(page):
    state = js(page, """(() => {
      const vi = Z.World.info();
      const c = Z.World.cam;
      const p = Z.World.camera().position;
      return {
        view: vi.view,
        calls: vi.calls,
        tris: vi.tris,
        camPos: [p.x, p.y, p.z],
        cam: [c.target.x, c.target.z, c.dist, c.yaw, c.pitch],
      };
    })()""")
    for v in state["cam"] + state["camPos"] + list(state["view"].values()):
        assert isinstance(v, (int, float)) and -1e6 < v < 1e6 and v == v, f"Non-finite camera state: {state}"
    assert state["calls"] > 0 and state["tris"] > 0, f"Empty WebGL render: {state}"
    shot = _sample_center_png_colors(page)
    assert shot["uniq"] > 20 and shot["sky_blue"] < shot["total"] * 0.5, f"Solid clear-color screen detected: {shot}"


def _exercise_camera_nan_guards(page):
    js(page, """(() => {
      Z.World.focus(undefined, undefined, NaN);
      Z.World.pan(NaN, undefined);
      Z.World.rotate(NaN, NaN);
      Z.World.zoom(NaN);
      Z.World.zoom(0);
      Z.World.svJump(undefined, NaN, NaN, NaN);
      const canvas = document.querySelector('#world');
      if (canvas) {
        const ev = new Event('wheel', { bubbles: true, cancelable: true });
        Object.defineProperty(ev, 'deltaY', { value: NaN });
        canvas.dispatchEvent(ev);
      }
      if (Z.state && Z.state.animals && Z.state.animals.length) {
        const a = Z.state.animals[0];
        const savedX = a.x, savedZ = a.z;
        a.x = NaN; a.z = undefined;
        Z.World.follow('animal', a.id);
        Z.World.frame(0.016);
        a.x = savedX; a.z = savedZ;
        Z.World.follow(null);
      }
      Z.World.frame(NaN);
    })()""")
    page.wait_for_timeout(150)
    _assert_world_rendered(page)


def test_zoo_adopt_centre_and_camera_resilience(browser):
    context, page, problems = open_zoo(browser)
    try:
        new_zoo_park(page, map_id="lakeland", difficulty="normal")
        enc = js(page, """(() => {
          Z.state.money = 250000;
          Z.state.unlocked.star = 5;
          for (let j = 15; j <= 25; j++) for (let i = 15; i <= 25; i++) {
            Z.Sim.bulldoze(i, j);
            Z.Sim.terraform(i, j, 'level', 0, { sharp: true, target: 0 });
            Z.state.terrain[i + j * Z.N] = 0;
          }
          for (let i = 16; i <= 23; i++) {
            Z.Sim.placeFence({ axis: 'x', i, j: 16 }, 'reinforced');
            Z.Sim.placeFence({ axis: 'x', i, j: 24 }, 'reinforced');
          }
          for (let j = 16; j <= 23; j++) {
            Z.Sim.placeFence({ axis: 'z', i: 16, j }, 'reinforced');
            Z.Sim.placeFence({ axis: 'z', i: 24, j }, 'reinforced');
          }
          const e = Z.state.enclosures[0];
          return e ? { id: e.id, cx: e.cx, cz: e.cz, area: e.area } : null;
        })()""")
        assert enc and enc["area"] == 64
        assert abs(enc["cx"] - 40) < 1 and abs(enc["cz"] - 40) < 1

        # Adopt new animal via species sheet (previously focused on undefined en.cx/cz -> blue screen)
        js(page, "Z.UI.Panel.species('meerkat')")
        page.get_by_text("Minimum space", exact=True).wait_for()
        page.get_by_text("64 tiles free").wait_for()
        page.locator("#sheet button.btn:not(.dis)", has_text="Adopt").first.click()
        page.wait_for_function("Z.state.animals.length === 1")
        page.wait_for_timeout(250)
        _assert_world_rendered(page)

        # Follow new animal and inspect
        aid = js(page, "Z.state.animals[0].id")
        js(page, f"Z.UI.Panel.open('animal', {aid}); Z.UI.startFollow('animal', {aid});")
        page.wait_for_timeout(150)
        _assert_world_rendered(page)
        js(page, "Z.UI.exitFollow()")

        # Enclosure Centre button
        js(page, f"Z.UI.Panel.open('enclosure', {enc['id']})")
        page.get_by_text("1 / 64 tiles used", exact=True).wait_for()
        page.get_by_role("button", name="Centre").click()
        page.wait_for_timeout(150)
        _assert_world_rendered(page)

        _exercise_camera_nan_guards(page)
        assert_no_browser_errors(problems)
    finally:
        context.close()


def test_dino_new_animal_hatch_follow_and_camera_resilience(browser):
    context, page, problems = open_game(browser)
    try:
        new_park(page, difficulty="easy")
        encs = js(page, """(() => {
          Z.state.money = 1000000;
          Z.state.unlocked.star = 5;
          for (const s of Z.DATA.animals) Z.state.research.genomes[s.id] = 100;
          for (let j = 10; j <= 35; j++) for (let i = 10; i <= 20; i++) {
            Z.Sim.bulldoze(i, j);
            Z.Sim.terraform(i, j, 'level', 0, { sharp: true, target: 0 });
            Z.state.terrain[i + j * Z.N] = 0;
          }
          Z.Sim.placeObject('diesel_gen', 24, 45, 0);
          for (let i = 10; i <= 16; i++) Z.Sim.placePath(i, 9, 'paved');
          for (let i = 10; i <= 16; i++) {
            Z.Sim.placeFence({ axis: 'x', i, j: 10 }, 'reinforced');
            Z.Sim.placeFence({ axis: 'x', i, j: 17 }, 'reinforced');
          }
          for (let j = 10; j <= 16; j++) {
            Z.Sim.placeFence({ axis: 'z', i: 10, j }, 'reinforced');
            Z.Sim.placeFence({ axis: 'z', i: 17, j }, 'reinforced');
          }
          const tank = [], dome = [];
          for (let j = 20; j <= 25; j++) for (let i = 10; i <= 15; i++) tank.push(i + j * Z.N);
          for (let j = 28; j <= 33; j++) for (let i = 10; i <= 15; i++) dome.push(i + j * Z.N);
          Z.Sim.realms.place('tank', 'sea', tank, { lvl: 2, wall: 2 });
          Z.Sim.realms.place('dome', 'air', dome, { lvl: 2, mesh: 2 });
          return Z.state.enclosures.map(e => ({ id: e.id, cx: e.cx, cz: e.cz, kind: e.kind || 'land' }));
        })()""")
        assert len(encs) >= 3

        # Hatch flow -> Lay egg -> Hatch -> Follow across land, sea, and air species
        js(page, "Z.UI.Panel.species('dryosaurus')")
        page.get_by_text("Minimum space", exact=True).wait_for()
        page.get_by_text("49 tiles free", exact=True).wait_for()
        page.locator("#sheet button.btn:not(.dis)", has_text="Hatch").first.click()
        page.get_by_text("4 tiles for this hatchling", exact=True).wait_for()
        page.locator("#sheet button.btn:not(.dis)", has_text="Lay egg").click()
        land = next(enc for enc in encs if enc["kind"] == "land")
        js(page, f"Z.UI.Panel.open('enclosure', {land['id']})")
        page.get_by_text("0 / 49 tiles used · 4 reserved", exact=True).wait_for()

        # Existing overcrowding is visible and a booked egg waits until the habitat can fit it.
        crowded_ids = js(page, f"""(() => {{
          const a = Z.Sim.spawnAnimal('brachiosaurus', 12, 12);
          const b = Z.Sim.spawnAnimal('brachiosaurus', 14, 14);
          Z.UI.Panel.open('enclosure', {land['id']});
          return [a.id, b.id];
        }})()""")
        page.locator(".issues li", has_text="Overcrowded").first.wait_for()
        js(page, "Z.UI.Panel.species('dryosaurus')")
        full = page.locator("#sheet .sp-row", has=page.get_by_text("0 tiles free", exact=True))
        assert full.get_by_role("button", name="Hatch").is_disabled()
        js(page, """Z.UI.Panel.closeSheet(); Z.Sim.forceNext('hatch', true);
          Z.state.research.eggs[0].t = 0; Z.Sim._step(0.1);""")
        assert js(page, "Z.state.research.eggs[0]?.waiting === true")
        js(page, f"{crowded_ids}.forEach(id => Z.Sim.sellAnimal(id))")
        page.wait_for_timeout(150)
        _assert_world_rendered(page)

        js(page, "for (let k = 0; k < 3000 && Z.state.animals.length === 0; k++) Z.Sim._step(0.1);")
        assert js(page, "Z.state.animals.length >= 1") is True
        js(page, """(() => {
          const sea = Z.Sim.spawnAnimal('ichthyosaurus', 13, 22);
          const air = Z.Sim.spawnAnimal('pteranodon', 13, 30);
          for (let k = 0; k < 20; k++) Z.Sim._step(0.05);
          return [sea.id, air.id];
        })()""")
        for aid in js(page, "Z.state.animals.map(a => a.id)"):
            js(page, f"Z.UI.Panel.open('animal', {aid}); Z.UI.startFollow('animal', {aid});")
            page.wait_for_timeout(120)
            _assert_world_rendered(page)
        js(page, "Z.UI.exitFollow()")

        _exercise_camera_nan_guards(page)
        assert_no_browser_errors(problems)
    finally:
        context.close()


@pytest.mark.parametrize("mobile", [False, True])
def test_zoo_play_timer_app(browser, mobile):
    context, page, problems = open_zoo(browser, mobile=mobile)
    try:
        vp_w = 390 if mobile else 1280
        vp_h = 844 if mobile else 900

        # Title screen: session timer is not active yet
        assert js(page, "Boolean(Z.UI.PlayTimer) && Z.UI.PlayTimer.state().active === false") is True

        # Start a park: play timer starts at 00:00 and is visible in HUD without overlapping other HUD items
        new_zoo_park(page, map_id="meadow", difficulty="normal")
        chip = page.locator("#timerchip")
        assert chip.is_visible()
        assert js(page, "Z.UI.PlayTimer.state().active") is True

        # Ensure real time ticks even when simulation speed is paused (speed == 0)
        page.wait_for_function("Z.UI.PlayTimer.elapsed() >= 1.2", timeout=5000)
        assert js(page, "Z.UI.PlayTimer.formatted()") != "00:00"

        # Layout & non-overlap verification on both desktop and mobile
        boxes = js(page, """(() => {
          const get = s => {
            const e = document.querySelector(s);
            if (!e) return null;
            const r = e.getBoundingClientRect();
            return { x: r.left, y: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height };
          };
          return {
            timer: get('#timerchip'),
            clock: get('#clock'),
            wx: get('#wxchip'),
            speed: get('#speed'),
            goal: get('#goalchip'),
            side: get('#side')
          };
        })()""")
        tb = boxes["timer"]
        assert tb and tb["w"] > 40 and tb["h"] >= 28
        assert tb["x"] >= 0 and tb["r"] <= vp_w and tb["y"] >= 0 and tb["b"] <= vp_h
        for other_name in ["clock", "wx", "speed", "goal", "side"]:
            ob = boxes[other_name]
            if not ob or ob["w"] == 0 or ob["h"] == 0:
                continue
            overlap = (tb["x"] < ob["r"] - 1 and tb["r"] > ob["x"] + 1 and tb["y"] < ob["b"] - 1 and tb["b"] > ob["y"] + 1)
            assert not overlap, f"#timerchip overlapped #{other_name}: {tb} vs {ob}"

        # Open Play Timer app popover
        chip.click()
        page.wait_for_function("document.querySelector('#timerpop.on')")
        pop = page.locator("#timerpop.on")
        assert pop.is_visible()
        pop_box = pop.bounding_box()
        assert pop_box and pop_box["x"] >= 0 and pop_box["x"] + pop_box["width"] <= vp_w

        # Pause & Resume inside the Play Timer app
        pop.get_by_role("button", name="Pause").click()
        assert js(page, "Z.UI.PlayTimer.state().paused") is True
        paused_at = js(page, "Z.UI.PlayTimer.elapsed()")
        page.wait_for_timeout(350)
        assert js(page, "Z.UI.PlayTimer.elapsed()") == paused_at
        pop.get_by_role("button", name="Resume").click()
        assert js(page, "Z.UI.PlayTimer.state().paused") is False

        # Mark a checkpoint and clear it
        pop.get_by_role("button", name="Mark").click()
        assert page.locator(".pt-lap").count() == 1
        pop.get_by_role("button", name="Clear").click()
        assert page.locator(".pt-lap").count() == 0

        # Break reminder (15m) -> trigger -> snooze -> trigger -> dismiss
        pop.locator(".pt-seg button[data-m='15']").click()
        js(page, "Z.UI.PlayTimer.tick(900)")
        page.wait_for_function("Z.UI.PlayTimer.state().alertFired === true && document.querySelector('#timerpop .pt-banner').style.display !== 'none'")
        assert page.locator("#timerchip.pt-alert").is_visible()
        pop.get_by_role("button", name="Snooze +15m").click()
        assert js(page, "Z.UI.PlayTimer.state().alertFired") is False
        js(page, "Z.UI.PlayTimer.tick(900)")
        page.wait_for_function("Z.UI.PlayTimer.state().alertFired === true")
        pop.get_by_role("button", name="Dismiss").click()
        assert js(page, "Z.UI.PlayTimer.state().alertDismissed") is True

        # Reset (confirm two-step when >= 5s)
        # Both clicks in one evaluate: the confirm disarms after 3s, which a slow runner can exceed between Playwright clicks
        armed = js(page, "(() => { const b = document.querySelectorAll('#timerpop .pt-actions button')[2]; b.click(); const t = b.innerText; b.click(); return t; })()")
        assert "Reset?" in armed
        assert js(page, "Z.UI.PlayTimer.elapsed() < 5") is True

        # Close via close button, then reopen and close via Escape key
        pop.get_by_role("button", name="Close play timer").click()
        page.wait_for_function("!document.querySelector('#timerpop.on')")
        chip.click()
        page.wait_for_function("document.querySelector('#timerpop.on')")
        page.keyboard.press("Escape")
        page.wait_for_function("!document.querySelector('#timerpop.on')")

        # Verify Overview and Settings integration
        js(page, "Z.UI.openModal('ov')")
        page.wait_for_function("document.querySelector('#modal.on')")
        assert "Session play time" in page.locator("#mbody").inner_text()

        js(page, "Z.UI.Screens.open('set')")
        assert "Current play session" in page.locator("#mbody").inner_text()
        page.get_by_role("button", name="Show play timer on HUD").click()
        assert js(page, "Z.UI.PlayTimer.hudVisible()") is False
        assert not chip.is_visible()
        page.get_by_role("button", name="Show play timer on HUD").click()
        assert js(page, "Z.UI.PlayTimer.hudVisible()") is True
        assert chip.is_visible()
        page.get_by_role("button", name="Open Play Timer").click()
        page.wait_for_function("!Z.UI.modalOpen() && document.querySelector('#timerpop.on')")
        page.keyboard.press("Escape")
        page.wait_for_function("!document.querySelector('#timerpop.on')")

        # Return to title ends session, Continue starts a new session
        js(page, "Z.Main.toTitle()")
        page.wait_for_function("!Z.Main.playing && Z.UI.PlayTimer.state().active === false")
        page.get_by_role("button", name="Continue").click()
        page.wait_for_function("Z.Main.playing && Z.UI.PlayTimer.state().active === true")
        assert js(page, "Z.UI.PlayTimer.elapsed() < 60") is True
        assert_no_browser_errors(problems)
    finally:
        context.close()


def test_dino_tycoon_has_no_play_timer(browser):
    context, page, problems = open_game(browser)
    try:
        new_park(page)
        assert js(page, "Z.UI.PlayTimer === undefined") is True
        assert page.locator("#timerchip").count() == 0
        assert page.locator("#timerpop").count() == 0
        assert_no_browser_errors(problems)
    finally:
        context.close()


def _live_open_hq_tab(page, tab_id: str, subtab_id: str | None = None) -> None:
    page.wait_for_function("document.querySelector('#hq-tabs')?.dataset.hqWired === 'true'")
    page.locator(f'#hq-tabs [data-hq-tab="{tab_id}"]').click()
    page.wait_for_function(
        f"document.querySelector('#park')?.dataset.hqTab === {json.dumps(tab_id)}"
    )
    if subtab_id is not None:
        page.locator(
            f'#hq-pane-{tab_id} .hq-subtab[data-hq-subtab="{subtab_id}"]'
        ).click()
        page.wait_for_function(
            f"document.querySelector('#hq-pane-{tab_id} [data-hq-subpane=\"{subtab_id}\"]')"
            "?.classList.contains('is-sub-active')"
        )


def test_dino_live_lobby(browser):
    context = browser.new_context(viewport={"width": 390, "height": 844})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    worlds = []
    calls = []
    origin = BASE.rstrip("/")
    snapshot_holder = {}
    def reply(route, data):
        headers = {"Access-Control-Allow-Origin": origin,
                   "Access-Control-Allow-Headers": "authorization, apikey, content-type",
                   "Access-Control-Allow-Methods": "GET, POST, OPTIONS"}
        if route.request.method == "OPTIONS":
            return route.fulfill(status=204, headers=headers)
        return route.fulfill(status=200, headers=headers, json=data)

    def mock_backend(route):
        req = route.request
        headers = {"Access-Control-Allow-Origin": origin,
                   "Access-Control-Allow-Headers": "authorization, apikey, content-type",
                   "Access-Control-Allow-Methods": "GET, POST, OPTIONS"}
        if req.method == "OPTIONS":
            return route.fulfill(status=204, headers=headers)
        calls.append(req.url)
        path = req.url.split("?")[0]
        if path.endswith("/auth/v1/signup"):
            data = {"id": "test"}
        elif path.endswith("/auth/v1/token"):
            data = {"access_token": "test-token", "user": {"email": "player@example.com"}}
        elif path.endswith("/auth/v1/logout"):
            data = {}
        else:
            assert req.headers.get("authorization") == "Bearer test-token"
            if path.endswith("/worlds/join"):
                worlds.append({"id": "2", "name": "Friend world", "parkName": "Second park", "maxPlayers": 8, "isHost": False})
                data = {"id": "2"}
            elif path.endswith("/worlds") and req.method == "POST":
                body = req.post_data_json
                worlds.append({"id": "1", "name": body["name"], "parkName": body["parkName"], "maxPlayers": body["maxPlayers"], "isHost": True})
                data = {"id": "1", "invite": "a" * 43}
            else:
                data = worlds
        route.fulfill(status=200, headers=headers, json=data)

    def mock_simulation(route):
        req = route.request
        if req.method == "OPTIONS":
            return reply(route, {})
        world_id = req.url.split("/worlds/")[-1].split("/")[0]
        opening = req.url.endswith("/park/command")
        if opening:
            assert req.post_data_json == {"type": "setOpen", "open": True}
        if world_id == "1":
            own_park = snapshot_holder["opened"] if opening else snapshot_holder["opening"]
            if opening:
                snapshot_holder["opening"] = snapshot_holder["opened"]
        else:
            own_park = snapshot_holder["own_park"]
        return reply(route, {
            "worldId": world_id,
            "name": "Test world",
            "parkName": "First park" if world_id == "1" else "Second park",
            "ticks": 0,
            "members": ["First park" if world_id == "1" else "Second park"],
            "ownPark": own_park,
            **({"result": {"ok": True}} if opening else {}),
            "catalog": {},
            "industry": {"fleet": 0, "facilities": [], "counts": {
                "labs": {"online": 0}, "hatcheries": {"online": 0}, "coldStores": {"online": 0}
            }},
            "espionageSummary": {"unresolvedIncidents": 0},
            "visitSettings": {"enabled": False, "gridN": 56, "restricted": []},
        })

    page.route("https://ewpczljprkpgflasqlff.supabase.co/**", mock_backend)
    page.route("http://127.0.0.1:8787/**", mock_simulation)
    try:
        page.goto(BASE + "live.html")
        page.wait_for_function("window.Z && Z.Sim && Z.LiveBridge")
        snapshot_holder["own_park"] = page.evaluate("() => { Z.Sim.newGame({seed: 17}); return JSON.parse(Z.Sim.save()); }")
        snapshot_holder.update(json.loads(subprocess.check_output(["node", "-e", """
            const assert = require('node:assert/strict');
            const { createPark } = require('./server/live/park.cjs');
            const park = createPark({ seed: 17, identity: 'first-park' });
            const fences = [];
            for (let i = 29; i < 33; i++) {
              for (const j of [46, 50]) fences.push({ type: 'placeFence', fence: 'chainlink', edge: { axis: 'x', i, j } });
            }
            for (let j = 46; j < 50; j++) {
              for (const i of [29, 33]) fences.push({ type: 'placeFence', fence: 'chainlink', edge: { axis: 'z', i, j } });
            }
            assert.equal(park.command({ type: 'batch', actions: fences }).failed, 0);
            assert.equal(park.command({ type: 'addAnimal', species: 'dryosaurus', i: 31, j: 47 }).ok, true);
            for (let tick = 0; tick < 160; tick++) park.tick(0.25);
            const opening = JSON.parse(park.checkpoint());
            assert.equal(opening.s.animals.length, 1);
            assert.equal(park.command({ type: 'setOpen', open: true }).ok, true);
            for (let tick = 0; tick < 160; tick++) park.tick(0.25);
            const opened = JSON.parse(park.checkpoint());
            assert.ok(opened.s.finance.today.tickets > 0);
            process.stdout.write(JSON.stringify({ opening, opened }));
        """], cwd=ROOT, text=True)))
        page.get_by_label("Email").fill("player@example.com")
        page.get_by_label("Password").fill("test-password")
        page.get_by_role("button", name="Create account").click()
        page.get_by_role("status").get_by_text("Check your email", exact=False).wait_for()
        page.get_by_label("Password").fill("test-password")
        page.get_by_role("button", name="Sign in", exact=True).click()
        page.get_by_text("Create a world for your own park", exact=False).wait_for()
        create = page.locator("#create-form")
        create.get_by_label("World name").fill("Test world")
        create.get_by_label("Your park name").fill("First park")
        create.get_by_role("button", name="Create world").click()
        page.locator("body.in-park").wait_for()
        assert page.locator("#invite-code").input_value() == "a" * 43
        guide = page.get_by_role("region", name="Park objectives")
        with page.expect_response("**/worlds/1/park/command"):
            guide.get_by_role("button", name="Open gates").click()
        page.wait_for_function("Z.LiveBridge.getParkOpeningProgress().tickets > 0")
        expect(guide).to_contain_text("£")
        expect(page.locator("#live-game-root")).to_be_visible()
        page.locator("#live-hq-btn").click()
        page.locator("#hq-invitation").wait_for()
        assert page.locator("#hq-invite-code").input_value() == "a" * 43
        page.get_by_role("button", name="Copy invitation").last.click()
        page.get_by_role("button", name="Worlds").click()
        join = page.locator("#join-form")
        join.get_by_label("Invitation code").fill("b" * 43)
        join.get_by_label("Your park name").fill("Second park")
        join.get_by_role("button", name="Join world").click()
        page.locator("body.in-park").wait_for()
        page.locator("#live-hq-btn").click()
        page.locator("#park-members").get_by_text("Second park", exact=False).wait_for()
        assert page.locator("#hq-invitation").is_hidden()
        page.get_by_role("button", name="Worlds").click()
        page.get_by_role("button", name="Sign out").click()
        page.get_by_role("button", name="Sign in", exact=True).wait_for()
        assert page.locator("#lobby").is_hidden()
        assert page.get_by_role("link", name="Single-player", exact=False).get_attribute("href") == "index.html"
        assert not errors, errors
    finally:
        context.close()


def test_dino_live_enter_my_park_and_hq_tabs(browser):
    context = browser.new_context(viewport={"width": 1280, "height": 900})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    origin = BASE.rstrip("/")
    world_id = "00000000-0000-0000-0000-000000000001"
    snapshot_holder = {}
    pending = {}

    def reply(route, data):
        headers = {"Access-Control-Allow-Origin": origin,
                   "Access-Control-Allow-Headers": "authorization, apikey, content-type",
                   "Access-Control-Allow-Methods": "GET, POST, OPTIONS"}
        if route.request.method == "OPTIONS":
            return route.fulfill(status=204, headers=headers)
        return route.fulfill(status=200, headers=headers, json=data)

    def mock_auth(route):
        if route.request.method == "OPTIONS":
            return reply(route, {})
        if "/auth/v1/token" in route.request.url:
            email = route.request.post_data_json["email"]
            user_id = "player-1" if email == "player@example.com" else "player-2"
            return reply(route, {"access_token": "test-token", "user": {"id": user_id, "email": email}})
        return reply(route, [{"id": world_id, "name": "World", "parkName": "My park", "maxPlayers": 8}])

    def mock_sim(route):
        req = route.request
        if req.method == "OPTIONS":
            return reply(route, {})
        path = req.url.split("?")[0]
        if path.endswith("/park"):
            if pending.get("hold_refresh"):
                pending["refresh"] = route
                return
            return reply(route, snapshot_holder["snapshot"])
        if path.endswith("/shipments"):
            return reply(route, [{"id": "cargo", "kind": "amber", "from": "Other park", "to": "My park",
                                  "status": "awaiting collection", "km": 50, "fee": 20,
                                  "arrival": "2026-12-06T12:00:00Z", "canCollect": True, "role": "buyer"}])
        if path.endswith("/exchange"):
            return reply(route, {
                "bids": [], "asks": [], "recentFills": [],
                "overall": {"bestBid": None, "bestAsk": None, "spreadPct": None, "recentVolume": 0, "sampleSize": 0, "stale": True},
                "bySite": {}, "mySamples": []
            })
        if path.endswith("/proposals"):
            return reply(route, {"proposals": [], "directory": [], "members": [], "mySamples": []})
        if path.endswith("/supply"):
            return reply(route, {"agreements": [], "obligations": [], "reputation": {}, "members": [], "mySamples": []})
        if path.endswith("/warehouses"):
            return reply(route, {"warehouses": [], "lots": [], "mySamples": [], "commodities": {}, "carrierServices": []})
        if path.endswith("/freight"):
            return reply(route, {"services": [], "myServices": [], "reliability": {}, "activeShipments": []})
        if path.endswith("/production"):
            return reply(route, {"commodities": {}, "facilities": [], "recipes": [], "jobs": []})
        if path.endswith("/consortium"):
            return reply(route, {"organisations": [], "invitations": [], "availableMembers": []})
        if path.endswith("/economy"):
            return reply(route, {
                "playerToPlayerValue": 0, "distinctCounterparties": 0, "currencySinks": 0,
                "escrowLocked": 0, "orderFulfilmentRate": {"rate": None, "filled": 0, "sampleSize": 0},
                "contractCompletionRate": {"rate": None, "fulfilled": 0, "sampleSize": 0},
                "supplierHHI": None, "directory": [], "activity": []
            })
        if path.endswith("/espionage"):
            return reply(route, {
                "serverNowMs": 1700000000000, "securityLevel": 1, "opsLevel": 1, "heat": 0,
                "sweepActive": False, "sweepUntilMs": 0, "shieldUntilMs": 0,
                "incidents": [], "cooldowns": {}, "targets": [], "log": []
            })
        return reply(route, [])

    page.route("https://ewpczljprkpgflasqlff.supabase.co/**", mock_auth)
    page.route("http://127.0.0.1:8787/**", mock_sim)
    try:
        page.goto(BASE + "live.html")
        page.wait_for_function("window.Z && Z.Sim && Z.LiveBridge")
        own_park = page.evaluate("() => { Z.Sim.newGame({seed: 17}); return JSON.parse(Z.Sim.save()); }")
        snapshot_holder["snapshot"] = {
            "worldId": world_id,
            "name": "World",
            "parkName": "My park",
            "ticks": 0,
            "members": ["My park", "Other park"],
            "ownPark": own_park,
            "catalog": {},
            "research": {
                "summary": {"labOnline": False, "freeScientists": 0, "scientists": 0,
                            "samples": 0, "sampleCap": 10, "funding": 0},
                "sites": [], "species": [], "equipment": [], "traits": [],
            },
            "industry": {"fleet": 4, "facilities": [], "counts": {
                "labs": {"online": 0}, "hatcheries": {"online": 0}, "coldStores": {"online": 0}
            }},
            "espionageSummary": {"unresolvedIncidents": 2},
            "visitSettings": {"enabled": False, "gridN": 56, "restricted": []},
        }

        page.get_by_label("Email").fill("player@example.com")
        page.get_by_label("Password").fill("test-password")
        page.get_by_role("button", name="Sign in", exact=True).click()
        page.get_by_role("button", name="Company HQ").click()
        page.locator("#park").wait_for()
        assert page.evaluate("document.querySelector('#park')?.dataset.hqTab") == "world"

        # The optional HQ introduction opens on first visit and links to real desks.
        guide = page.locator("#hq-guide")
        assert guide.evaluate("(el) => el.open")
        assert not guide.locator(".hq-guide-more").first.evaluate("(el) => el.open")
        guide.get_by_role("button", name="Open the laboratory", exact=True).click()
        assert page.locator("#research-panel").is_visible()
        assert not guide.evaluate("(el) => el.open")
        page.wait_for_function("() => localStorage.getItem('dino-live:hq-guide:v2:player-1') === 'closed'")
        assert page.locator("#research-panel h3").evaluate("(el) => el === document.activeElement")
        page.locator("#hq-guide-open").click()
        assert guide.evaluate("(el) => el.open")
        guide.get_by_role("button", name="Close guide and explore HQ", exact=True).click()
        assert not guide.evaluate("(el) => el.open")
        assert guide.locator(":scope > summary").evaluate("(el) => el === document.activeElement")
        page.locator('#hq-tabs [data-hq-tab="world"]').click()
        assert page.locator("#geography-panel").is_visible()

        assert not page.locator("#status").evaluate("(el) => el.classList.contains('error')"), page.locator("#status").text_content()
        page.locator("#hq-attention").get_by_role("button", name="1 shipment ready to collect").click()
        assert page.locator("#shipments-panel").is_visible()
        page.get_by_role("button", name="Collect cargo").wait_for()
        page.locator("#hq-attention").get_by_role("button", name="2 unresolved incidents").click()
        assert page.locator("#espionage-panel").is_visible()
        assert page.locator('[data-hq-tab="world"] .hq-tab-badge').is_hidden()
        assert page.locator('[data-hq-tab="logistics"] .hq-tab-badge').inner_text() == "1"

        pending["hold_refresh"] = True
        with page.expect_request(lambda req: req.method == "GET" and req.url.endswith("/park")):
            page.locator("#refresh-park").click()
        expect(page.locator("#refresh-park")).to_have_attribute("aria-busy", "true")
        _live_open_hq_tab(page, "market")
        assert page.locator("#procurement-panel").is_visible()
        assert page.locator("#enter-park").is_enabled()
        assert page.locator("#refresh-park").is_disabled()
        pending["hold_refresh"] = False
        reply(pending["refresh"], snapshot_holder["snapshot"])
        expect(page.locator("#refresh-park")).not_to_have_attribute("aria-busy", "true")

        for tab_id in ("market", "logistics", "science", "finance", "covert", "world"):
            _live_open_hq_tab(page, tab_id)
            assert page.locator(f"#hq-pane-{tab_id}").is_visible()

        _live_open_hq_tab(page, "market", "marketplace")
        assert page.locator("#marketplace-panel").is_visible()

        page.locator("#enter-park").click()
        page.wait_for_function("document.body.classList.contains('in-park')")
        page.locator("#live-game-root").wait_for()
        page.locator("#world canvas").wait_for()
        page.locator("#hud").wait_for()
        page.locator("#live-hq-btn").wait_for()
        assert page.locator("#live-hq-btn").is_visible()

        page.locator("#live-hq-btn").click()
        page.wait_for_function("!document.body.classList.contains('in-park')")
        assert page.locator("#live-game-root").is_hidden()
        assert page.locator("#park").is_visible()

        # A returning account keeps its dismissal; a new account in the same
        # browser starts with the guide open, regardless of legacy preferences.
        page.evaluate("localStorage.setItem('dino-live:hq-guide:v1', 'closed')")
        for email, should_open in (("new@example.com", True), ("player@example.com", False)):
            page.get_by_role("button", name="Worlds").click()
            page.get_by_role("button", name="Sign out").click()
            page.get_by_label("Email").fill(email)
            page.get_by_label("Password").fill("test-password")
            page.get_by_role("button", name="Sign in", exact=True).click()
            page.get_by_role("button", name="Company HQ").click()
            page.locator("#park").wait_for()
            assert guide.evaluate("(el) => el.open") == should_open
            expect(page.locator("#hq-guide-open")).to_have_attribute(
                "aria-expanded", str(should_open).lower()
            )
        assert not errors, errors
    finally:
        context.close()


def test_dino_live_covert_ops_tab(browser):
    context = browser.new_context(viewport={"width": 1100, "height": 900})
    page = context.new_page()
    errors, espionage_actions = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    origin = BASE.rstrip("/")
    world_id = "00000000-0000-0000-0000-000000000001"
    snapshot = {
        "worldId": world_id,
        "name": "World",
        "parkName": "My park",
        "ticks": 0,
        "members": ["My park", "Rival Dino Co"],
        "ownPark": {"s": {"money": 5000, "staff": [], "animals": [], "open": True, "ticketPrice": 10, "research": {}}},
        "catalog": {"animals": [{"id": "dryosaurus", "name": "Dryosaurus"}]},
        "espionageSummary": {"unresolvedIncidents": 0, "unresolvedSabotage": 0, "unresolvedSpyCaught": 0, "securityLevel": 1, "opsLevel": 1, "sweepActive": False},
    }
    now_ms = int(time.time() * 1000)
    espionage_state = {
        "serverNowMs": now_ms,
        "securityLevel": 1,
        "opsLevel": 1,
        "heat": 0,
        "sweepActive": False,
        "sweepUntilMs": 0,
        "shieldUntilMs": 0,
        "incidents": [],
        "cooldowns": {},
        "catalog": {
            "upgrades": {"maxLevel": 5, "nextSecurityCost": 800, "nextOpsCost": 900, "sweepCost": 1200, "incidentRepairCost": 400}
        },
        "targets": [
            {"memberId": "rival-1", "parkName": "Rival Dino Co", "region": "northwest", "open": True, "lastKnownIntel": None}
        ],
        "log": [],
    }

    def reply(route, data):
        headers = {"Access-Control-Allow-Origin": origin,
                   "Access-Control-Allow-Headers": "authorization, apikey, content-type",
                   "Access-Control-Allow-Methods": "GET, POST, OPTIONS"}
        if route.request.method == "OPTIONS":
            return route.fulfill(status=204, headers=headers)
        return route.fulfill(status=200, headers=headers, json=data)

    def mock_auth(route):
        if "/auth/v1/token" in route.request.url:
            return reply(route, {"access_token": "test-token", "user": {"email": "player@example.com"}})
        return reply(route, [{"id": world_id, "name": "World", "parkName": "My park", "maxPlayers": 8}])

    def mock_sim(route):
        req = route.request
        if req.method == "OPTIONS":
            return reply(route, {})
        path = req.url.split("?")[0]
        if path.endswith("/park"):
            return reply(route, snapshot)
        if path.endswith("/espionage"):
            if req.method == "GET":
                return reply(route, espionage_state)
            action = req.post_data_json
            espionage_actions.append(action)
            if action["type"] == "upgradeSecurity":
                espionage_state["securityLevel"] = 2
                espionage_state["catalog"]["upgrades"]["nextSecurityCost"] = 1600
                snapshot["ownPark"]["s"]["money"] -= 800
                return reply(route, {"espionage": espionage_state, "ownPark": snapshot["ownPark"], "result": {"ok": True, "securityLevel": 2}})
            if action["type"] == "recon":
                espionage_state["targets"][0]["lastKnownIntel"] = {
                    "cash": 4200, "rating": 78, "dinoCount": 5, "securityLevel": 1,
                    "topGenomes": [{"species": "dryosaurus", "progress": 80}],
                    "activeJobs": [], "scannedAtMs": now_ms,
                }
                espionage_state["log"].insert(0, {
                    "op": "recon", "outcome": "success", "targetName": "Rival Dino Co",
                    "summary": "Dossier compiled for Rival Dino Co.", "atMs": now_ms,
                })
                snapshot["ownPark"]["s"]["money"] -= 250
                return reply(route, {"espionage": espionage_state, "ownPark": snapshot["ownPark"], "result": {"ok": True}})
        return reply(route, [])

    page.route("https://ewpczljprkpgflasqlff.supabase.co/**", mock_auth)
    page.route("http://127.0.0.1:8787/**", mock_sim)
    try:
        page.goto(BASE + "live.html")
        page.get_by_label("Email").fill("player@example.com")
        page.get_by_label("Password").fill("test-password")
        page.get_by_role("button", name="Sign in", exact=True).click()
        page.get_by_role("button", name="Company HQ").click()
        page.locator("#park").wait_for()

        _live_open_hq_tab(page, "covert")
        panel = page.locator("#espionage-panel")
        assert panel.is_visible()
        panel.locator("#espionage-head-badge").get_by_text("Ops Desk Ready", exact=True).wait_for()
        panel.get_by_text("Rival Dino Co", exact=True).wait_for()
        panel.get_by_text("CLASSIFIED — Run Industrial Recon to uncover intel.", exact=True).wait_for()

        panel.get_by_role("button", name="Upgrade Security (£800)").click()
        panel.get_by_text("Lv 2/5", exact=True).wait_for()

        panel.get_by_role("button", name="Industrial Recon").click()
        panel.get_by_text("RECONNED DOSSIER", exact=True).wait_for()
        panel.get_by_text("£4,200", exact=True).wait_for()
        panel.get_by_text("1 Entries", exact=True).wait_for()

        assert espionage_actions == [
            {"type": "upgradeSecurity"},
            {"type": "recon", "targetMemberId": "rival-1"},
        ]
        assert not errors, errors
    finally:
        context.close()


def test_dino_live_renderer_is_read_only(browser):
    context = browser.new_context(viewport={"width": 900, "height": 650})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    try:
        page.goto(BASE + "live-park.html")
        page.wait_for_function("window.Z && Z.Sim && Z.World")
        page.evaluate("""() => {
            Z.Sim.newGame({seed: 17});
            const checkpoint = JSON.parse(Z.Sim.save());
            window.postMessage({type:'park-snapshot', checkpoint}, location.origin);
        }""")
        page.locator("#world canvas").wait_for()
        page.wait_for_function("document.querySelector('#viewer-status').textContent === ''")
        before = page.evaluate("Z.state.time")
        page.wait_for_timeout(400)
        assert page.evaluate("Z.state.time") == before
        assert page.evaluate("!Z.Storage && !Z.Main")
        assert page.evaluate("localStorage.getItem('amberacres.save.v2')") is None
        assert not errors, errors
    finally:
        context.close()



def test_dino_live_visitor_walks_public_paths_only(browser):
    context = browser.new_context(viewport={"width": 900, "height": 650})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    try:
        page.goto(BASE + "live-park.html?visit=1")
        page.wait_for_function("window.Z && Z.Sim && Z.World")
        page.evaluate("""() => {
            Z.Sim.newGame({seed:17});
            const s=Z.state,n=Z.N,entry=Math.floor(n/2)-1+(n-1)*n;
            const layers={};
            for(const key of ['terrain','path','fenceX','fenceZ','elev','ditch','rail','coasterRail','coasterElev','coasterSpec','tileObj'])
                layers[key]=Z.packArray(s[key]);
            window.testScene={version:1,gridN:n,map:s.map,layers,objects:s.objects.map(o=>({id:o.id,kind:o.kind,type:o.type,i:o.i,j:o.j,rot:o.rot})),animals:[],
                graph:{entry,edges:[[entry,1],[entry-n,4]]}};
            window.postMessage({type:'visitor-scene',scene:window.testScene},location.origin);
        }""")
        page.locator("#world canvas").wait_for()
        page.wait_for_function("Z.World.isStreetView() && document.querySelector('#viewer-status').textContent === ''")
        before = page.evaluate("Z.World.svInfo().z")
        page.get_by_role("button", name="Walk forward").click()
        assert page.evaluate("Z.World.svInfo().z") == before - 2
        page.get_by_role("button", name="Walk forward").click()
        assert page.evaluate("Z.World.svInfo().z") == before - 2
        assert "Public path ends" in page.locator("#viewer-status").inner_text()
        page.evaluate("""() => {
            const s=window.testScene;
            s.graph.edges=[[s.graph.entry,0]];
            window.postMessage({type:'visitor-scene',scene:s},location.origin);
        }""")
        page.wait_for_function(f"Z.World.svInfo().z === {before}")
        assert page.evaluate("!Z.Storage && !Z.Main")
        assert page.evaluate("Z.state.research.samples.length") == 0
        assert page.evaluate("Z.state.staff.length") == 0
        assert not errors, errors
    finally:
        context.close()


def test_dino_live_visit_directory_and_owner_consent(browser):
    context = browser.new_context(viewport={"width": 1000, "height": 850})
    page = context.new_page()
    errors, commands = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    origin = BASE.rstrip("/")
    world_id = "00000000-0000-0000-0000-000000000001"
    target = "a" * 32
    snapshot = {"worldId": world_id, "name": "World", "parkName": "My park",
                "ticks": 0, "members": ["My park", "Host", "Private park"],
                "ownPark": {"s": {"money": 500, "staff": [], "animals": [], "open": False,
                                   "ticketPrice": 10, "research": {}}}, "catalog": {},
                "visitSettings": {"enabled": False, "gridN": 56, "restricted": []}}

    def reply(route, data):
        headers = {"Access-Control-Allow-Origin": origin,
                   "Access-Control-Allow-Headers": "authorization, apikey, content-type",
                   "Access-Control-Allow-Methods": "GET, POST, OPTIONS"}
        if route.request.method == "OPTIONS":
            return route.fulfill(status=204, headers=headers)
        return route.fulfill(status=200, headers=headers, json=data)

    def auth(route):
        if "/auth/v1/token" in route.request.url:
            return reply(route, {"access_token": "test-token", "user": {"email": "player@example.com"}})
        return reply(route, [{"id": world_id, "name": "World", "parkName": "My park", "maxPlayers": 8}])

    def simulation(route):
        req = route.request
        if req.method == "OPTIONS":
            return reply(route, {})
        if req.url.endswith("/park"):
            return reply(route, snapshot)
        if req.url.endswith("/park/command"):
            action = req.post_data_json
            commands.append(action)
            snapshot["visitSettings"]["enabled"] = action["enabled"]
            return reply(route, {**snapshot, "result": {"ok": True}})
        if req.url.endswith("/visits"):
            if req.method == "GET":
                return reply(route, [{"id": target, "name": "Host", "enabled": True},
                                     {"id": "b" * 32, "name": "Private park", "enabled": False}])
            commands.append(req.post_data_json)
            return reply(route, {"parkId": target, "parkName": "Host", "scene": {}})
        return reply(route, [])

    page.route("https://ewpczljprkpgflasqlff.supabase.co/**", auth)
    page.route("http://127.0.0.1:8787/**", simulation)
    page.route("**/live-park.html*", lambda r: r.fulfill(status=200, content_type="text/html", body="<html></html>"))
    try:
        page.goto(BASE + "live.html")
        page.get_by_label("Email").fill("player@example.com")
        page.get_by_label("Password").fill("test-password")
        page.get_by_role("button", name="Sign in", exact=True).click()
        page.get_by_role("button", name="Company HQ").click()
        _live_open_hq_tab(page, "world")
        page.get_by_label("Allow world members to visit my park").check()
        page.get_by_text("Park updated and saved.", exact=True).wait_for()
        assert commands[0] == {"type": "setVisitAccess", "enabled": True}
        page.get_by_role("button", name="Refresh park directory").click()
        page.get_by_role("button", name="Visit Host").wait_for()
        assert page.get_by_role("button", name="Visit Private park").count() == 0
        page.get_by_role("button", name="Visit Host").click()
        page.locator("#visit-screen").wait_for()
        assert page.locator("#park").is_hidden()
        assert commands[1] == {"parkId": target}
        page.get_by_role("button", name="Return to my park").click()
        page.locator("#park").wait_for()
        assert page.locator("#visit-screen").is_hidden()
        assert not errors, errors
    finally:
        context.close()


def test_dino_live_research_panel(browser):
    context = browser.new_context()
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    try:
        page.goto(BASE + "live.html")
        page.evaluate("""async () => {
            const {createResearchPanel} = await import('./src/live/research-ui.mjs');
            window.researchActions = [];
            window.testResearch = createResearchPanel(a => window.researchActions.push(a));
            document.querySelector('#park').hidden = false;
            window.testResearch.update({
                research: {
                    summary:{labOnline:true,freeScientists:1,scientists:1,samples:1,sampleCap:10,funding:0},
                    sites:[{id:'morrison',name:'Morrison',unlocked:true}],
                    equipment:[{id:'bench',name:'Bench',level:0,max:3,next:{cost:100}}],
                    traits:[{id:'docile',name:'Docile'}],
                    species:[{id:'dryosaurus',name:'Dryosaurus'}]
                },
                ownPark:{s:{research:{market:[{id:9,site:'morrison',grade:2,price:100}],
                    samples:[{id:7,site:'morrison',grade:1}],genomes:{dryosaurus:60},jobs:[],candidates:[]}}}
            });
        }""")
        _live_open_hq_tab(page, "science", "research")
        panel = page.locator("#research-panel")
        assert "Lab online" in panel.locator("#research-summary").inner_text()
        panel.locator("#research-action").select_option("researchExtract")
        panel.locator("#research-item").select_option("7")
        panel.get_by_role("button", name="Run research action").click()
        assert page.evaluate("window.researchActions") == [{"type": "researchExtract", "sampleId": 7}]
        panel.locator("#research-action").select_option("researchSplice")
        panel.locator("#research-item").select_option("dryosaurus")
        panel.locator("#research-trait").select_option("docile")
        panel.get_by_role("button", name="Run research action").click()
        assert page.evaluate("window.researchActions.at(-1)") == {
            "type": "researchSplice", "species": "dryosaurus", "trait": "docile"
        }
        page.evaluate("window.testResearch.update(null)")
        assert panel.is_hidden()
        assert not errors, errors
    finally:
        context.close()


@pytest.mark.parametrize("kind", ["amber", "genome", "egg", "stud", "shipment"])
def test_dino_live_specialist_market(browser, kind):
    shipping = kind == "shipment"
    if shipping:
        kind = "amber"
    shipments = []
    context = browser.new_context(viewport={"width": 1000, "height": 850})
    page = context.new_page()
    errors, commands = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    origin = BASE.rstrip("/")
    world_id = "00000000-0000-0000-0000-000000000001"
    offer_id = "00000000-0000-0000-0000-000000000002"
    state = {"money": 500, "staff": [], "animals": [], "open": False,
             "ticketPrice": 10, "research": {"samples": [
                 {"id": 7, "site": "morrison", "grade": 2, "day": 1}
             ]}}
    snapshot = {"worldId": world_id, "name": "Test world", "parkName": "Lab",
                "ticks": 0, "members": ["Lab", "Excavator"],
                "ownPark": {"s": state}, "catalog": {}}
    offers = [{"id": offer_id, "seller": "Excavator", "mine": False,
               "name": "Amber · grade 3", "species": "morrison", "price": 100,
               "kind": "amber", "metadata": {"site": "morrison", "grade": 3, "day": 1, "degraded": True}}]

    if kind == "genome":
        state["research"]["genomes"] = {"dryosaurus": 60}
        snapshot["catalog"]["animals"] = [{"id": "dryosaurus", "name": "Dryosaurus"}]
        offers[0].update({"name": "Dryosaurus genome", "species": "dryosaurus",
                          "kind": "genome", "metadata": {"quality": 85}})
    if kind == "egg":
        egg = {"id": 7, "species": "dryosaurus", "lineageId": "egg:7",
               "genomeQ": 85, "traits": ["vivid"], "chance": 0.8, "t": 5, "guaranteed": False}
        state["research"]["eggs"] = [egg]
        offers[0].update({"name": "Dryosaurus egg", "species": "dryosaurus",
                          "kind": "egg", "metadata": egg})
    if kind == "stud":
        state["animals"] = [
            {"id": 7, "species": "dryosaurus", "name": "Male", "sex": "m", "enc": 1, "health": 100, "baby": False, "lineageId": "male:7"},
            {"id": 8, "species": "dryosaurus", "name": "Female", "sex": "f", "enc": 1, "health": 100, "baby": False, "pregnant": 0, "lineageId": "female:8"},
        ]
        offers[0].update({"name": "Breeding service", "species": "dryosaurus",
                          "kind": "stud", "metadata": {"lineageId": "other:1", "genomeQ": 90}})
    snapshot["geography"] = {"version": 1, "size": 1000, "regions": [
        {"id": "northwest", "name": "Fern Coast", "x": 250, "y": 250}], "parks": [
        {"id": "lab", "name": "Lab", "region": "northwest", "x": 100, "y": 100, "mine": True, "km": 0},
        {"id": "excavator", "name": "Excavator", "region": "northwest", "x": 250, "y": 230, "mine": False, "km": 280}]}
    fee = {"amber": 29, "egg": 78}.get(kind, 0)
    if fee:
        offers[0]["freight"] = {"km": 280, "fee": fee}
    if shipping:
        offers[0]["freight"]["deliveryMinutes"] = 5
    buy_label = {"amber": "Buy amber", "genome": "Buy genome licence", "egg": "Buy egg", "stud": "Buy breeding service"}[kind]
    asset_id = "dryosaurus" if kind == "genome" else "7"
    expected_listing = {
        "amber": {"type": "listAmber", "sampleId": 7, "price": 125},
        "genome": {"type": "listGenome", "species": "dryosaurus", "price": 125},
        "egg": {"type": "listEgg", "eggId": 7, "price": 125},
        "stud": {"type": "listStud", "animalId": 7, "price": 125},
    }[kind]

    def respond(route, data):
        headers = {"Access-Control-Allow-Origin": origin,
                   "Access-Control-Allow-Headers": "authorization, apikey, content-type",
                   "Access-Control-Allow-Methods": "GET, POST, OPTIONS"}
        if route.request.method == "OPTIONS":
            return route.fulfill(status=204, headers=headers)
        route.fulfill(status=200, headers=headers, json=data)

    def mock_auth(route):
        if "/auth/v1/token" in route.request.url:
            return respond(route, {"access_token": "test-token", "user": {"email": "player@example.com"}})
        return respond(route, [{"id": world_id, "name": "Test world", "parkName": "Lab", "maxPlayers": 8, "isHost": True}])

    def mock_sim(route):
        req = route.request
        if req.method == "OPTIONS":
            return respond(route, {})
        assert req.headers.get("authorization") == "Bearer test-token"
        if req.url.endswith("/receipts"):
            return respond(route, [])
        if req.url.endswith("/park"):
            return respond(route, snapshot)
        if req.method == "GET":
            return respond(route, shipments if req.url.endswith("/shipments") else offers)
        action = req.post_data_json
        commands.append(action)
        if action["type"] in ("listAmber", "listGenome", "listEgg", "listStud"):
            return respond(route, {"offerId": "listed"})
        if action["type"] == "buy":
            offers.clear()
            state["money"] -= 100 + fee
            if shipping:
                shipments.append({"id": offer_id, "kind": "amber", "from": "Excavator", "to": "Lab", "status": "awaiting collection", "km": 280, "fee": fee, "arrival": "2026-12-06T12:00:00Z", "canCollect": True, "role": "buyer"})
                return respond(route, {**snapshot, "shipmentId": offer_id})
            return respond(route, snapshot)
        if action["type"] == "collect":
            shipments[0].update({"status": "collected", "canCollect": False})
            return respond(route, snapshot)
        raise AssertionError(action)

    page.route("https://ewpczljprkpgflasqlff.supabase.co/**", mock_auth)
    page.route("http://127.0.0.1:8787/**", mock_sim)
    page.route(BASE + "live-park.html", lambda r: r.fulfill(status=200, content_type="text/html", body="<html></html>"))
    page.on("dialog", lambda d: d.accept())
    try:
        page.goto(BASE + "live.html")
        page.get_by_label("Email").fill("player@example.com")
        page.get_by_label("Password").fill("test-password")
        page.get_by_role("button", name="Sign in", exact=True).click()
        page.get_by_role("button", name="Company HQ").click()
        _live_open_hq_tab(page, "world")
        assert "Excavator — Fern Coast · 280 km" in page.locator("#world-locations").inner_text()
        assert page.locator("#world-map circle").count() == 2
        _live_open_hq_tab(page, "market", "marketplace")
        page.get_by_role("button", name=buy_label).wait_for()
        if fee:
            assert f"£{fee} freight" in page.locator("#market-list").inner_text()
            assert f"£{100 + fee} total" in page.locator("#market-list").inner_text()
        page.locator("#sale-kind").select_option(kind)
        page.locator("#sale-animal").select_option(asset_id)
        page.locator("#sale-form").get_by_label("Asking price").fill("125")
        page.get_by_role("button", name="List for sale").click()
        page.get_by_text("Asset listed for sale.", exact=True).wait_for()
        assert commands[0] == expected_listing
        assert page.evaluate("window.Z?.LiveBridge?.getSelectedTile?.() ?? null") is None
        expected_buy = {"type": "buy", "offerId": offer_id}
        if fee:
            expected_buy["freightFee"] = fee
        if kind == "egg":
            page.evaluate("() => window.Z?.LiveBridge?.setSelectedTile?.({i: 5, j: 6})")
            expected_buy.update({"i": 5, "j": 6})
        if kind == "stud":
            page.get_by_label("Your female").select_option("8")
            expected_buy["femaleId"] = 8
        page.get_by_role("button", name=buy_label).click()
        page.locator("#action-confirmation").get_by_role("button", name="Cancel").click()
        assert len(commands) == 1
        page.get_by_role("button", name=buy_label).click()
        page.locator("#action-confirmation").get_by_role("button", name="Confirm").click()
        if shipping:
            page.get_by_text("Cargo dispatched. Track it on the freight board.", exact=True).wait_for()
            page.get_by_role("button", name="Collect cargo").click()
            page.get_by_text("Cargo collected.", exact=True).wait_for()
            assert commands[2] == {"type": "collect", "shipmentId": offer_id}
        else:
            page.get_by_text("Purchase completed and both parks saved.", exact=True).wait_for()
        assert commands[1] == expected_buy
        assert f"£{400 - fee}" in page.locator("#park-stats").inner_text()
        assert not errors, errors
    finally:
        context.close()


def test_dino_live_research_contract_board(browser):
    context = browser.new_context(viewport={"width": 1000, "height": 850})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    try:
        page.goto(BASE + "live.html")
        page.evaluate("""async () => {
            const {createContractPanel} = await import('./src/live/contracts-ui.mjs');
            window.contractActions = [];
            let records = [{id:'test-contract',species:'dryosaurus',target:85,reward:250,
                status:'open',customer:'Other park',provider:null,mine:false,assigned:false,minutesLeft:60}];
            const panel = createContractPanel({
                run: fn => fn(), getWorld: () => 'test-world',
                api: {
                    contracts: async () => records,
                    contractCommand: async (id,action) => {
                        window.contractActions.push(action);
                        if (action.type === 'claim') records[0] = {...records[0],status:'claimed',assigned:true,provider:'My lab'};
                        if (action.type === 'deliver') records[0] = {...records[0],status:'delivered'};
                        return {};
                    }
                },
                applySnapshot: () => {}, status: () => {}
            });
            document.querySelector('#park').hidden = false;
            panel.update({catalog:{animals:[{id:'dryosaurus',name:'Dryosaurus'}]}});
            await panel.refresh();
        }""")
        _live_open_hq_tab(page, "science", "contracts")
        panel = page.locator("#contracts-panel")
        panel.get_by_role("button", name="Claim contract").click()
        panel.get_by_role("button", name="Deliver genome").wait_for()
        panel.get_by_role("button", name="Deliver genome").click()
        panel.get_by_text("delivered", exact=False).wait_for()
        panel.locator("#contract-species").select_option("dryosaurus")
        panel.get_by_label("Genome target (%)").fill("90")
        panel.get_by_label("Reward (£ game currency)").fill("300")
        panel.get_by_label("Deadline (real-world minutes)").fill("45")
        panel.get_by_role("button", name="Fund research contract").click()
        page.wait_for_function("window.contractActions.length === 3")
        assert page.evaluate("window.contractActions") == [
            {"type": "claim", "contractId": "test-contract"},
            {"type": "deliver", "contractId": "test-contract"},
            {"type": "create", "species": "dryosaurus", "target": 90, "reward": 300, "minutes": 45},
        ]
        assert not errors, errors
    finally:
        context.close()


def test_dino_live_contract_default_and_debt(browser):
    context = browser.new_context()
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    try:
        page.goto(BASE + "live.html")
        page.evaluate("""async () => {
            const {createContractPanel} = await import('./src/live/contracts-ui.mjs');
            window.debtActions = [];
            const records = [{id:'defaulted',species:'dryosaurus',target:85,reward:250,
                status:'defaulted',customer:'Customer',provider:'My lab',mine:false,assigned:true,
                minutesLeft:0,deadlineAt:'2026-12-06T12:00:00Z',penaltyDue:25,penaltyPaid:10,defaultReason:'expired'},
                {id:'open',species:'dryosaurus',target:90,reward:300,status:'open',
                customer:'Other park',mine:false,assigned:false,minutesLeft:60}];
            const panel = createContractPanel({
                run: fn => fn(),getWorld:()=> 'world',
                api:{contracts:async()=>records,contractCommand:async(id,action)=>{
                    window.debtActions.push(action);
                    records[0].penaltyPaid=25;
                    return {commercial:{delivered:0,defaults:1,debt:0}};
                }},
                applySnapshot:s=>panel.update(s),status:()=>{}
            });
            document.querySelector('#park').hidden=false;
            panel.update({commercial:{delivered:0,defaults:1,debt:15}});
            await panel.refresh();
        }""")
        _live_open_hq_tab(page, "science", "contracts")
        panel = page.locator("#contracts-panel")
        assert "Compensation owed: £15" in panel.locator("#commercial-profile").inner_text()
        assert "Compensation £10 / £25" in panel.locator("#contract-list").inner_text()
        assert panel.get_by_role("button", name="Claim contract").count() == 0
        panel.get_by_role("button", name="Pay compensation debt").click()
        panel.get_by_role("button", name="Claim contract").wait_for()
        assert page.evaluate("window.debtActions") == [{"type": "repay", "contractId": "defaulted"}]
        assert "Compensation owed: £0" in panel.locator("#commercial-profile").inner_text()
        assert not errors, errors
    finally:
        context.close()


def test_dino_live_consortium_board(browser):
    context = browser.new_context(viewport={"width": 1000, "height": 850})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: d.accept())
    try:
        page.goto(BASE + "live.html")
        page.evaluate("""async () => {
            const {createConsortiumPanel} = await import('./src/live/consortium-ui.mjs');
            window.consortiumActions = [];
            const group={id:'group',name:'Genetics Alliance',founder:'My lab',isFounder:true,
                treasury:0,leaderId:'a',proposals:[],members:[{id:'a',name:'My lab'},{id:'b',name:'Partner lab'}],
                genomes:[{species:'dryosaurus',quality:85.25,contributor:'Partner lab'}],ledger:[]};
            let data={organisations:[group],invitations:[],availableMembers:[{id:'c',name:'Excavator'}]};
            const snapshot={catalog:{animals:[{id:'dryosaurus',name:'Dryosaurus'}]},
                ownPark:{s:{research:{genomes:{dryosaurus:40}}}}};
            const panel=createConsortiumPanel({
                run:fn=>fn(),getWorld:()=> 'world',
                api:{consortium:async()=>data,consortiumCommand:async(id,action)=>{
                    window.consortiumActions.push(action);
                    if(action.type==='contribute') {
                        group.treasury+=action.amount;
                        group.ledger.push({kind:'contribution',actor:'My lab',amount:action.amount});
                    }
                    if(action.type==='proposeGrant') {
                        group.proposals.push({id:'proposal',kind:'grant',target:'Partner lab',amount:action.amount,
                            status:'open',yes:1,no:0,electorate:2,myVote:null});
                    }
                    if(action.type==='vote') {
                        const proposal=group.proposals[0];
                        proposal.myVote=action.approve;
                        proposal.yes=2;
                        proposal.status='approved';
                        group.treasury-=proposal.amount;
                        group.ledger.push({kind:'grant',actor:'My lab',recipient:'Partner lab',amount:proposal.amount});
                    }
                    if(action.type==='import') snapshot.ownPark.s.research.genomes.dryosaurus=85.25;
                    return snapshot;
                }},
                applySnapshot:s=>panel.update(s),status:()=>{}
            });
            document.querySelector('#park').hidden=false;
            panel.update(snapshot);
            await panel.refresh();
        }""")
        _live_open_hq_tab(page, "science", "consortium")
        panel = page.locator("#consortium-panel")
        assert "Treasury: £0" in panel.inner_text()
        contribution = panel.locator("form").filter(has=page.get_by_role("button", name="Contribute to treasury"))
        contribution.get_by_label("Amount (£ game currency)").fill("200")
        contribution.get_by_role("button", name="Contribute to treasury").click()
        panel.get_by_text("Leader: My lab · Treasury: £200", exact=True).wait_for()
        grant = panel.locator("form").filter(has=page.get_by_role("button", name="Propose grant"))
        grant.get_by_label("Grant recipient").select_option("b")
        grant.get_by_label("Amount (£ game currency)").fill("100")
        grant.get_by_role("button", name="Propose grant").click()
        panel.get_by_role("button", name="Vote for").wait_for()
        assert "Treasury: £200" in panel.inner_text()
        panel.get_by_role("button", name="Vote for").click()
        panel.get_by_text("Leader: My lab · Treasury: £100", exact=True).wait_for()
        panel.get_by_role("button", name="Import genome").click()
        panel.get_by_role("button", name="Import genome").wait_for(state="detached")
        assert page.evaluate("window.consortiumActions") == [
            {"type": "contribute", "groupId": "group", "amount": 200},
            {"type": "proposeGrant", "groupId": "group", "target": "b", "amount": 100},
            {"type": "vote", "groupId": "group", "proposalId": "proposal", "approve": True},
            {"type": "import", "groupId": "group", "species": "dryosaurus"},
        ]
        assert not errors, errors
    finally:
        context.close()


def test_dino_live_patent_register(browser):
    context = browser.new_context(viewport={"width": 1000, "height": 850})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: d.accept())
    try:
        page.goto(BASE + "live.html")
        page.evaluate("""async () => {
            const {createPatentPanel}=await import('./src/live/patents-ui.mjs');
            window.patentActions=[];
            const snapshot={catalog:{animals:[{id:'dryosaurus',name:'Dryosaurus'}]},
              research:{traits:[{id:'docile',name:'Docile'},{id:'vivid',name:'Vivid'}]},
              ownPark:{s:{research:{genomes:{dryosaurus:90},traits:{dryosaurus:['vivid']}}}}};
            const records=[{id:'p1',species:'dryosaurus',trait:'docile',price:250,
              owner:'Other lab',mine:false,licensed:false,sales:null}];
            const panel=createPatentPanel({
              run:fn=>fn(),getWorld:()=> 'world',status:()=>{},
              applySnapshot:s=>panel.update(s),
              api:{patents:async()=>records,patentCommand:async(id,action)=>{
                window.patentActions.push(action);
                if(action.type==='register')records.push({id:'p2',species:action.species,
                  trait:action.trait,price:action.price,owner:'My lab',mine:true,licensed:false,sales:0});
                if(action.type==='buy'){
                  records[0].licensed=true;
                  snapshot.ownPark.s.research.traits.dryosaurus.push('docile');
                }
                return snapshot;
              }}
            });
            document.querySelector('#park').hidden=false;
            panel.update(snapshot);await panel.refresh();
        }""")
        _live_open_hq_tab(page, "science", "patents")
        panel = page.locator("#patents-panel")
        panel.get_by_label("Researched trait").select_option("0")
        panel.get_by_label("Licence price (£ game currency)").fill("300")
        panel.get_by_label("Royalty per incubation (£ game currency)").fill("25")
        panel.get_by_label("Exclusive third-party licence").check()
        panel.get_by_role("button", name="Register patent").click()
        panel.get_by_text("Licences sold: 0", exact=True).wait_for()
        panel.get_by_role("button", name="Buy trait licence").click()
        panel.get_by_text("Licence owned", exact=True).wait_for()
        assert page.evaluate("window.patentActions") == [
            {"type": "register", "species": "dryosaurus", "trait": "vivid", "price": 300, "royalty": 25, "exclusive": True},
            {"type": "buy", "patentId": "p1", "price": 250, "royalty": 0, "exclusive": False},
        ]
        assert not errors, errors
    finally:
        context.close()


def test_dino_live_loan_board(browser):
    context = browser.new_context(viewport={"width": 1000, "height": 850})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: d.accept())
    try:
        page.goto(BASE + "live.html")
        page.evaluate("""async () => {
            const {createLoanPanel}=await import('./src/live/loans-ui.mjs');
            window.loanActions=[];
            const records=[{id:'loan',principal:500,rateBps:1000,interest:50,termMinutes:1440,
                repaid:0,status:'offered',lender:'Other park',mine:false,borrowed:false,
                deadlineAt:'2026-12-07T12:00:00Z'}];
            const snapshot={commercial:{loanDebt:0,loanDefaults:0},ownPark:{s:{money:1000}}};
            const panel=createLoanPanel({
                run:fn=>fn(),getWorld:()=> 'world',applySnapshot:s=>panel.update(s),status:()=>{},
                api:{loans:async()=>records,loanCommand:async(id,action)=>{
                    window.loanActions.push(action);
                    if(action.type==='accept')Object.assign(records[0],{status:'active',borrowed:true,borrower:'My park'});
                    if(action.type==='repay')records[0].repaid+=action.amount;
                    return snapshot;
                }}
            });
            document.querySelector('#park').hidden=false;
            panel.update(snapshot);await panel.refresh();
        }""")
        _live_open_hq_tab(page, "finance", "loans")
        panel = page.locator("#loans-panel")
        panel.get_by_label("Principal (£ game currency)").fill("200")
        panel.get_by_label("Fixed interest (%)").fill("5")
        panel.get_by_label("Term (real-world minutes)").fill("60")
        panel.get_by_role("button", name="Fund loan offer").click()
        page.wait_for_function("window.loanActions.length === 1")
        panel.get_by_role("button", name="Accept loan").click()
        panel.get_by_label("Repayment amount (£ game currency)").fill("100")
        panel.get_by_role("button", name="Repay loan").click()
        panel.get_by_text("Outstanding: £450", exact=True).wait_for()
        assert page.evaluate("window.loanActions") == [
            {"type": "offer", "principal": 200, "rateBps": 500, "termMinutes": 60},
            {"type": "accept", "loanId": "loan", "principal": 500, "rateBps": 1000, "termMinutes": 1440},
            {"type": "repay", "loanId": "loan", "amount": 100},
        ]
        assert not errors, errors
    finally:
        context.close()


def test_dino_live_company_board(browser):
    context = browser.new_context(viewport={"width": 1000, "height": 850})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: d.accept())
    try:
        page.goto(BASE + "live.html")
        page.evaluate("""async () => {
            const {createCompanyPanel}=await import('./src/live/companies-ui.mjs');
            window.companyActions=[];
            const c={id:'company',name:'Genetics Ltd',description:'Research laboratory',mine:false,
                operator:'Founder',totalShares:1000,myShares:0,cash:null,discloseCash:false,
                holders:[{holder:'Founder',shares:1000}],receipts:[],
                proposals:[{id:'issue',kind:'issue',quantity:500,price:2,status:'offered',
                    deadline_at:new Date(Date.now()+3600000).toISOString(),voted:null}]};
            const snapshot={ownPark:{s:{money:2000}}};
            const panel=createCompanyPanel({
                run:fn=>fn(),getWorld:()=> 'world',applySnapshot:()=>{},status:()=>{},
                api:{companies:async()=>[c],companyCommand:async(id,action)=>{
                    window.companyActions.push(action);
                    if(action.type==='buy'){
                        c.totalShares=1500;c.myShares=500;
                        c.holders.push({holder:'Investor',shares:500});
                        c.proposals=[{id:'dividend',kind:'dividend',quantity:1500,price:1,status:'voting',
                            deadline_at:new Date(Date.now()+3600000).toISOString(),voted:null}];
                    }
                    if(action.type==='vote'){
                        c.proposals[0].voted=action.yes;c.proposals[0].status='rejected';
                        c.secondaryOffers=[{id:'secondary',seller:'Founder',quantity:100,price:3,mine:false,
                            status:'offered',deadline_at:new Date(Date.now()+3600000).toISOString()}];
                    }
                    if(action.type==='buyShares'){
                        c.myShares+=action.quantity;c.secondaryOffers[0].status='sold';
                        c.secondaryOffers[0].buyer='Investor';
                        c.holders[0].shares-=action.quantity;c.holders[1].shares+=action.quantity;
                    }
                    return snapshot;
                }}
            });
            document.querySelector('#park').hidden=false;
            await panel.refresh();
        }""")
        _live_open_hq_tab(page, "finance", "companies")
        panel = page.locator("#companies-panel")
        assert panel.get_by_text("Last saved cash:", exact=False).count() == 0
        panel.get_by_role("button", name="Buy share issue").click()
        panel.get_by_text("Issued shares: 1500 · Your holding: 500 (33.33%)", exact=True).wait_for()
        panel.get_by_role("button", name="Vote against").click()
        page.wait_for_function("window.companyActions.length === 2")
        panel.get_by_role("button", name="Buy existing shares").click()
        panel.get_by_text("Issued shares: 1500 · Your holding: 600 (40%)", exact=True).wait_for()
        assert page.evaluate("window.companyActions") == [
            {"type": "buy", "companyId": "company", "proposalId": "issue", "quantity": 500, "price": 2},
            {"type": "vote", "companyId": "company", "proposalId": "dividend", "yes": False},
            {"type": "buyShares", "companyId": "company", "offerId": "secondary", "quantity": 100, "price": 3},
        ]
        assert not errors, errors
    finally:
        context.close()


def test_dino_live_joint_expedition_board(browser):
    context = browser.new_context(viewport={"width": 1000, "height": 850})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: d.accept())
    try:
        page.goto(BASE + "live.html")
        page.evaluate("""async () => {
            const {createConsortiumPanel}=await import('./src/live/consortium-ui.mjs');
            window.jointActions=[];
            const group={id:'group',name:'Field science',founder:'My lab',isFounder:true,
                treasury:1000,leaderId:'a',proposals:[],members:[{id:'a',name:'My lab'},{id:'b',name:'Partner'}],
                genomes:[],ledger:[]};
            const snapshot={research:{sites:[{id:'morrison',name:'Morrison'}]},
                ownPark:{s:{research:{genomes:{}}}}};
            const data={organisations:[group],invitations:[],availableMembers:[],expeditions:[],
                expeditionQuotes:[{id:'morrison',name:'Morrison',canStart:true,cost:450,minDays:2,maxDays:4}]};
            const panel=createConsortiumPanel({
                run:fn=>fn(),getWorld:()=> 'world',status:()=>{},applySnapshot:s=>panel.update(s),
                api:{consortium:async()=>data,consortiumCommand:async(id,action)=>{
                    window.jointActions.push(action);
                    if(action.type==='proposeExpedition'){
                        data.expeditions.push({id:'project',groupId:'group',site:'morrison',operator:'My lab',
                            budget:450,status:'approved',mine:true,electorate:2,yes:2,no:0,myVote:true,
                            deadlineAt:new Date(Date.now()+3600000).toISOString(),samples:[],claimed:0});
                    }
                    if(action.type==='launchExpedition'){
                        const e=data.expeditions[0];e.status='active';e.cost=450;e.hoursRemaining=null;
                        e.samples=[{id:91,site:'morrison',grade:3,day:3}];
                        group.treasury-=450;
                    }
                    if(action.type==='claimExpeditionSample'){
                        const e=data.expeditions[0];e.samples=[];e.claimed=1;e.status='complete';
                    }
                    return snapshot;
                }}
            });
            document.querySelector('#park').hidden=false;panel.update(snapshot);await panel.refresh();
        }""")
        _live_open_hq_tab(page, "science", "consortium")
        panel = page.locator("#consortium-panel")
        panel.get_by_label("Joint dig site").select_option("morrison")
        panel.get_by_role("button", name="Propose expedition").click()
        panel.get_by_role("button", name="Launch expedition").click()
        panel.get_by_text("Leader: My lab · Treasury: £550", exact=True).wait_for()
        panel.get_by_role("button", name="Claim sample 91").click()
        panel.get_by_text("1 samples distributed.", exact=True).wait_for()
        assert page.evaluate("window.jointActions") == [
            {"type": "proposeExpedition", "groupId": "group", "site": "morrison"},
            {"type": "launchExpedition", "groupId": "group", "projectId": "project"},
            {"type": "claimExpeditionSample", "groupId": "group", "projectId": "project", "sampleId": 91},
        ]
        assert not errors, errors
    finally:
        context.close()


def test_dino_live_exchange_panel(browser):
    context = browser.new_context(viewport={"width": 1000, "height": 900})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    try:
        page.goto(BASE + "live.html")
        page.evaluate("""async () => {
            const { createExchangePanel } = await import('./src/live/exchange-ui.mjs');
            window.exchangeActions = [];
            window.exchangeConfirmations = [];
            window.shipmentsOpened = 0;
            const snapshot = {
                parkName: 'My Park',
                research: { sites: [{ id: 'morrison', name: 'Morrison Formation' }, { id: 'gobi', name: 'Djadochta Formation' }] },
                ownPark: { s: { money: 5000, research: { samples: [{ id: 101, site: 'morrison', grade: 2, day: 1, degraded: false }] } } }
            };
            const state = {
                bids: [
                    {
                        id: 'po-open-other', buyer: 'Genetics Co', mine: false, site: 'morrison', minGrade: 2,
                        allowDegraded: false, quantity: 2, filledQuantity: 0, remainingQuantity: 2,
                        maxUnitPrice: 150, maxFreightPerUnit: 40, expiresAt: new Date(Date.now() + 3600000).toISOString(),
                        freightEstimate: { km: 200, fee: 25 }, canFill: true, expired: false
                    },
                    {
                        id: 'po-mine', buyer: 'My Park', mine: true, site: 'gobi', minGrade: 1,
                        allowDegraded: false, quantity: 1, filledQuantity: 0, remainingQuantity: 1,
                        maxUnitPrice: 90, maxFreightPerUnit: 30, expiresAt: new Date(Date.now() + 3600000).toISOString(),
                        freightEstimate: null, canFill: false, expired: false
                    }
                ],
                asks: [],
                recentFills: [],
                overall: { bestBid: 150, bestAsk: null, spreadPct: null, recentVolume: 0, sampleSize: 0, medianPrice: null, vwapPrice: null, stale: true },
                bySite: {},
                mySamples: [{ id: 101, site: 'morrison', grade: 2, day: 1, degraded: false }]
            };
            const panel = createExchangePanel({
                run: fn => fn(),
                confirm: async message => { window.exchangeConfirmations.push(message); return true; },
                getWorld: () => 'world',
                applySnapshot: s => panel.update(s),
                status: () => {},
                openShipments: async () => { window.shipmentsOpened++; },
                refreshShipments: async () => {},
                api: {
                    exchange: async () => structuredClone(state),
                    exchangeCommand: async (_id, action) => {
                        window.exchangeActions.push(action);
                        if (action.type === 'createOrder') {
                            state.bids.push({
                                id: 'po-new', buyer: 'My Park', mine: true, site: action.site, minGrade: action.minGrade,
                                allowDegraded: action.allowDegraded, quantity: action.quantity, filledQuantity: 0,
                                remainingQuantity: action.quantity, maxUnitPrice: action.maxUnitPrice,
                                maxFreightPerUnit: action.maxFreightPerUnit, expiresAt: new Date(Date.now() + 3600000).toISOString(),
                                freightEstimate: null, canFill: false, expired: false
                            });
                        }
                        if (action.type === 'fillOrder') {
                            state.bids[0].filledQuantity += action.sampleIds.length;
                            state.bids[0].remainingQuantity -= action.sampleIds.length;
                            state.mySamples = [];
                            state.recentFills.unshift({
                                id: 'fill-1', orderId: action.orderId, buyer: 'Genetics Co', seller: 'My Park',
                                site: 'morrison', quantity: action.sampleIds.length, unitPrice: action.unitPrice,
                                subtotal: action.sampleIds.length * action.unitPrice, freightFee: 25, commercialFee: 2,
                                shipmentIds: ['11111111-2222-3333-4444-555555555555'], createdAt: new Date().toISOString()
                            });
                            state.overall = { bestBid: 150, bestAsk: null, spreadPct: null, recentVolume: 1, sampleSize: 1, medianPrice: action.unitPrice, vwapPrice: action.unitPrice, stale: false };
                            return { fillId: 'fill-1', shipmentIds: ['11111111-2222-3333-4444-555555555555'], ...snapshot };
                        }
                        if (action.type === 'cancelOrder') {
                            state.bids = state.bids.filter(b => b.id !== action.orderId);
                        }
                        return snapshot;
                    }
                }
            });
            document.querySelector('#park').hidden = false;
            panel.update(snapshot);
            await panel.refresh();
        }""")

        _live_open_hq_tab(page, "market", "exchange")
        panel = page.locator("#exchange-panel")
        panel.get_by_text("No trades yet", exact=True).first.wait_for()
        panel.get_by_text("Stale", exact=True).wait_for()

        # Verify live cost breakdown preview before creating PO
        panel.locator("#exchange-po-site").select_option("morrison")
        panel.locator("#exchange-po-grade").select_option("2")
        panel.locator("#exchange-po-qty").fill("2")
        panel.locator("#exchange-po-price").fill("100")
        panel.locator("#exchange-po-freight").fill("30")
        panel.locator("#exchange-po-preview").get_by_text(
            "Item subtotal: £200 · Max brokerage fee (2%): £4 · Max freight: £60 · Total escrow required: £264",
            exact=True
        ).wait_for()

        panel.get_by_role("button", name="Place purchase order").click()
        page.wait_for_function("window.exchangeActions.length === 1")

        # Fulfil open PO with matching sample
        bid_row = panel.locator("#exchange-bids li").first
        bid_row.locator("input[type='checkbox'][value='101']").check()
        bid_row.get_by_label("Fill unit price (£)").fill("120")
        panel.locator("#refresh-exchange").click()
        assert panel.evaluate("el => el.classList.contains('is-sub-active')")
        assert bid_row.locator("input[type=checkbox][value='101']").is_checked()
        assert bid_row.get_by_label("Fill unit price (£)").input_value() == "120"
        bid_row.get_by_role("button", name="Fulfil").click()
        page.wait_for_function("window.exchangeActions.length === 2")
        fill_confirmation = page.evaluate("window.exchangeConfirmations[0]")
        assert all(amount in fill_confirmation for amount in ("£120", "£25", "£2"))

        # Verify Recent Fills receipt & shipment link opens #shipments-panel
        ship_btn = panel.locator("#exchange-fills").get_by_role("button", name="Shipment 11111111")
        ship_btn.wait_for()
        ship_btn.click()
        page.wait_for_function("window.shipmentsOpened === 1")

        # Cancel own PO
        own_bid = panel.locator("#exchange-bids li").filter(has_text="My Park").first
        own_bid.get_by_role("button", name="Cancel").click()
        page.wait_for_function("window.exchangeActions.length === 3")

        actions = page.evaluate("window.exchangeActions")
        assert actions == [
            {
                "type": "createOrder", "site": "morrison", "minGrade": 2, "allowDegraded": False,
                "quantity": 2, "maxUnitPrice": 100, "maxFreightPerUnit": 30, "expiresHours": 48
            },
            {"type": "fillOrder", "orderId": "po-open-other", "sampleIds": [101], "unitPrice": 120},
            {"type": "cancelOrder", "orderId": "po-mine"},
        ]
        assert not errors, errors
    finally:
        context.close()


def test_dino_live_first_trade_from_inventory_to_restock(browser):
    world_id = "00000000-0000-0000-0000-000000000001"
    second_world = "00000000-0000-0000-0000-000000000002"
    starter = json.loads(subprocess.check_output(["node", "-e", """
        const assert = require('node:assert/strict');
        const { createPark } = require('./server/live/park.cjs');
        const { buildBoard, validateSelection, cycleAt } = require('./server/live/procurement.cjs');
        const park = createPark({ seed: 17, identity: 'first-trade', region: 'northwest' });
        const now = Date.now();
        const snapshot = () => ({
            parkName: 'Amber Works', name: 'Trading world', ticks: 0,
            members: ['Amber Works'], ownPark: JSON.parse(park.checkpoint()),
            catalog: park.catalog(), research: park.research(), industry: park.industry()
        });
        const board = state => buildBoard({
            state, now, samples: snapshot().ownPark.s.research.samples, sites: park.research().sites
        });
        const before = snapshot(), initialBoard = board(null);
        const offer = initialBoard.offers.find(item => item.slot === 'pair');
        const selected = validateSelection(initialBoard, offer.id, offer.eligibleSampleIds);
        assert.ok(selected && selected.length === 2);
        const receipt = {
            id: 'museum-receipt', offerId: offer.id, title: offer.title,
            sampleIds: selected.map(s => s.id), payout: selected.reduce((sum, s) => sum + s.payout, 0),
            completedAt: new Date(now).toISOString()
        };
        for (const sample of selected) assert.equal(park.releaseAmber(sample.id, sample.payout).ok, true);
        const sold = snapshot();
        const procurementState = { dayKey: cycleAt(now).dayKey, samplesSold: 2, receipts: [receipt] };
        const soldBoard = board(procurementState);
        const dig = sold.research.sites.filter(site => site.expedition?.local && site.expedition.canStart)
            .sort((a, b) => a.expedition.cost - b.expedition.cost)[0];
        assert.equal(park.command({ type: 'researchExpedition', site: dig.id }).ok, true);
        const digging = snapshot(), reserve = soldBoard.inventory[0];
        assert.equal(park.releaseAmber(reserve.id, 500).ok, true);
        process.stdout.write(JSON.stringify({
            before, initialBoard, sold, soldBoard, receipt, dig, digging,
            traded: snapshot(), tradedBoard: board(procurementState), tradedAt: new Date(now + 1000).toISOString()
        }));
    """], cwd=ROOT, text=True))
    context = browser.new_context(viewport={"width": 390, "height": 844})
    page = context.new_page()
    errors, commands = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    current = {"snapshot": starter["before"], "board": starter["initialBoard"], "bids": [],
               "fills": [], "procurement_error": False, "exchange_error": False}
    origin = BASE.rstrip("/")

    def reply(route, data, status=200):
        headers = {"Access-Control-Allow-Origin": origin,
                   "Access-Control-Allow-Headers": "authorization, apikey, content-type",
                   "Access-Control-Allow-Methods": "GET, POST, OPTIONS"}
        if route.request.method == "OPTIONS":
            return route.fulfill(status=204, headers=headers)
        return route.fulfill(status=status, headers=headers, json=data)

    def lobby(route):
        if route.request.url.endswith("/auth/v1/token?grant_type=password"):
            return reply(route, {"access_token": "test-token", "user": {"id": "player-1", "email": "player@example.com"}})
        if route.request.method == "POST" and route.request.url.endswith("/worlds"):
            return reply(route, {"id": world_id, "invite": "a" * 43})
        if route.request.method == "POST" and route.request.url.endswith("/worlds/join"):
            return reply(route, {"id": second_world})
        return reply(route, [])

    def simulation(route):
        req = route.request
        path = req.url.split("?")[0]
        if req.method == "OPTIONS":
            return reply(route, {})
        if f"/worlds/{second_world}/" in path:
            if path.endswith("/park"):
                return reply(route, {**starter["before"], "name": "Other world", "parkName": "Second company"})
            if path.endswith("/procurement"):
                return reply(route, starter["initialBoard"])
            if path.endswith("/exchange"):
                return reply(route, {"bids": [], "asks": [], "recentFills": [], "mySamples": []})
            return reply(route, [])
        if path.endswith("/park"):
            return reply(route, current["snapshot"])
        if path.endswith("/procurement"):
            if req.method == "GET":
                if current["procurement_error"]:
                    return reply(route, {"error": "Museum quotes temporarily unavailable"}, status=503)
                return reply(route, current["board"])
            commands.append(req.post_data_json)
            current.update(snapshot=starter["sold"], board=starter["soldBoard"])
            return reply(route, {"receipt": starter["receipt"], "board": current["board"]})
        if path.endswith("/exchange"):
            if req.method == "POST":
                commands.append(req.post_data_json)
                current.update(snapshot=starter["traded"], board=starter["tradedBoard"], bids=[], fills=[{
                    "id": "player-receipt", "role": "seller", "buyer": current["bids"][0]["buyer"], "quantity": 1,
                    "subtotal": 500, "commercialFee": 10, "freightFee": 35, "createdAt": starter["tradedAt"],
                }])
                return reply(route, {**current["snapshot"], "fillId": "player-receipt", "shipmentIds": ["first-shipment"]})
            if current["exchange_error"]:
                return reply(route, {"error": "Player bids temporarily unavailable"}, status=503)
            return reply(route, {"bids": current["bids"], "asks": [], "recentFills": current["fills"],
                                 "mySamples": current["board"]["inventory"]})
        if path.endswith("/park/command"):
            commands.append(req.post_data_json)
            current["snapshot"] = starter["digging"]
            return reply(route, {**current["snapshot"], "result": {"ok": True}})
        return reply(route, [])

    page.route("https://ewpczljprkpgflasqlff.supabase.co/**", lobby)
    page.route("http://127.0.0.1:8787/**", simulation)
    try:
        page.goto(BASE + "live.html")
        page.get_by_label("Email").fill("player@example.com")
        page.get_by_label("Password").fill("test-password")
        page.get_by_role("button", name="Sign in", exact=True).click()
        create = page.locator("#create-form")
        create.get_by_label("World name").fill("Trading world")
        create.get_by_label("Your park name").fill("Amber Works")
        create.get_by_role("button", name="Start with trade").click()

        lesson = page.locator("#trade-lesson")
        expect(lesson.locator("#trade-stock li")).to_have_count(3)
        expect(lesson.locator("summary")).to_be_focused()
        expect(lesson.locator("#trade-bid")).to_contain_text("No matching")
        expect(lesson.locator("#trade-offers article")).to_have_count(2)
        assert commands == []

        sample = starter["initialBoard"]["inventory"][0]
        current["bids"] = [{
            "id": "buyer-order", "buyer": "Fern Genetics", "mine": False, "site": sample["site"],
            "minGrade": sample["grade"], "allowDegraded": False, "quantity": 1,
            "filledQuantity": 0, "remainingQuantity": 1, "maxUnitPrice": 500,
            "maxFreightPerUnit": 80, "freightEstimate": {"km": 400, "fee": 35},
            "canFill": True, "expired": False,
        }]
        lesson.get_by_role("button", name="Refresh trade options").click()
        expect(lesson.locator("#trade-bid")).to_contain_text("£500")
        lesson.get_by_role("button", name="Review player bid").click()
        bid_row = page.locator("#exchange-bids li").filter(has_text="Fern Genetics")
        expect(bid_row.locator("input[type=checkbox]")).to_be_checked()
        bid_row.get_by_role("button", name="Fulfil").click()
        confirmation = page.get_by_role("dialog")
        expect(confirmation).to_contain_text("£500")
        expect(confirmation).to_contain_text("£35")
        confirmation.get_by_role("button", name="Cancel").click()
        current["exchange_error"] = True
        lesson.get_by_role("button", name="Review player bid").click()
        expect(page.locator("#exchange-bids").get_by_role("button", name="Fulfil")).to_have_count(0)
        current["exchange_error"] = False
        assert commands == []

        page.locator("#hq-trade-open").click()
        pair = lesson.locator("#trade-offers article").filter(has_text="Matched-site research order")
        pair.get_by_role("button", name="Review museum sale").click()
        procurement = page.locator("#procurement-panel")
        expect(procurement.locator("#procurement-inventory input:checked")).to_have_count(2)
        current["procurement_error"] = True
        pair.get_by_role("button", name="Review museum sale").click()
        expect(procurement.locator("#procurement-detail")).to_be_hidden()
        assert commands == []

        current["procurement_error"] = False
        lesson.get_by_role("button", name="Refresh trade options").click()
        pair.get_by_role("button", name="Review museum sale").click()
        expect(procurement.locator("#procurement-inventory input:checked")).to_have_count(2)
        procurement.get_by_role("button", name="Confirm amber sale").click()
        confirmation.get_by_role("button", name="Confirm", exact=True).click()
        payout = f"£{starter['receipt']['payout']:,}"
        expect(procurement.locator("#procurement-receipt")).to_contain_text(payout)

        expect(lesson.locator("#trade-receipt")).to_contain_text(payout)
        expect(lesson.locator("#trade-stock li")).to_have_count(1)
        expect(lesson.locator("#trade-expedition")).to_contain_text(starter["dig"]["name"])
        lesson.get_by_role("button", name="Buy amber at the laboratory").click()
        expect(page.locator("#research-action")).to_have_value("researchBuyLot")
        expect(page.locator("#research-item option:checked")).to_contain_text("£")
        lesson.get_by_role("button", name="Review expedition quote").click()
        expect(page.locator("#research-action")).to_have_value("researchExpedition")
        expect(page.locator("#research-item")).to_have_value(starter["dig"]["id"])
        assert commands == [{
            "type": "fill", "offerId": starter["receipt"]["offerId"], "sampleIds": starter["receipt"]["sampleIds"]
        }]
        page.get_by_role("button", name="Run research action").click()
        expect(page.locator("#research-jobs")).to_contain_text("Expedition:")
        assert commands[-1] == {"type": "researchExpedition", "site": starter["dig"]["id"]}

        page.locator("#enter-park").click()
        expect(page.locator("#live-hq-btn")).to_be_visible()
        current["bids"][0]["buyer"] = "Fern Genetics Ltd"
        page.locator("#live-hq-btn").click()
        expect(lesson.locator("#trade-bid")).to_contain_text("Fern Genetics Ltd")
        lesson.get_by_role("button", name="Review player bid").click()
        bid_row.get_by_role("button", name="Fulfil").click()
        confirmation.get_by_role("button", name="Confirm", exact=True).click()
        expect(lesson.locator("#trade-receipt")).to_contain_text("Fern Genetics")
        expect(lesson.locator("#trade-receipt")).to_contain_text("£500")
        assert commands[-1] == {"type": "fillOrder", "orderId": "buyer-order", "sampleIds": [sample["id"]], "unitPrice": 500}

        current["exchange_error"] = True
        lesson.get_by_role("button", name="Refresh trade options").click()
        expect(lesson.locator("#trade-bid")).to_contain_text("could not be loaded")
        expect(lesson.locator("#trade-receipt")).to_contain_text("£500")

        page.get_by_role("button", name="Worlds", exact=True).click()
        join = page.locator("#join-form")
        join.get_by_label("Invitation code").fill("b" * 43)
        join.get_by_label("Your park name").fill("Second company")
        join.get_by_role("button", name="Start with trade").click()
        expect(page.locator("#park-title")).to_have_text("Second company")
        expect(lesson.locator("#trade-stock li")).to_have_count(3)
        expect(lesson.locator("#trade-receipt")).to_be_empty()
        assert not errors, errors
    finally:
        context.close()


def test_dino_live_commercial_desk_sale_and_exchange_route(browser):
    context = browser.new_context(viewport={"width": 900, "height": 850})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    try:
        page.goto(BASE + "live.html")
        page.evaluate("""async () => {
            const { createProcurementPanel } = await import('./src/live/procurement-ui.mjs');
            window.confirmedTrade = '';
            window.procurementCalls = [];
            window.navigatedPanels = [];
            const board = {
                serverNow: '2026-12-07T12:00:00.000Z',
                cycle: { startsAt: '2026-12-07T12:00:00.000Z', expiresAt: '2026-12-08T12:00:00.000Z', sampleLimit: 2, samplesSold: 0 },
                offers: [{ id: 'quick', slot: 'quick', title: 'Starter buyer', buyer: 'Amber Exchange',
                    description: 'One sample, immediate payment.', requiredSamples: 1, minimumGrade: 1,
                    allowDegraded: false, available: true, remaining: 1, eligibleSampleIds: [501],
                    quotes: [{ sampleId: 501, site: 'morrison', grade: 1, payout: 480 }] }],
                inventory: [{ id: 501, site: 'morrison', grade: 1, day: 1, degraded: false, reserved: false }],
                receipts: []
            };
            const receipt = { id: 'receipt-1', offerId: 'quick', title: 'Starter buyer', sampleIds: [501],
                payout: 480, completedAt: '2026-12-07T12:01:00.000Z' };
            const panel = createProcurementPanel({
                root: document.querySelector('#park'), getWorld: () => 'world',
                api: {
                    procurement: async () => structuredClone(board),
                    procurementCommand: async (_world, command) => {
                        window.procurementCalls.push(command);
                        return { receipt, board: { ...structuredClone(board), cycle: { ...board.cycle, samplesSold: 1 }, receipts: [receipt], inventory: [] } };
                    },
                    snapshot: async () => ({ ownPark: { s: { money: 5480 } } })
                }, applySnapshot: () => {}, run: fn => fn(), confirm: async message => {
                    window.confirmedTrade = message;
                    return true;
                }, onNavigate: id => window.navigatedPanels.push(id)
            });
            document.querySelector('#park').hidden = false;
            await panel.refresh();
        }""")

        _live_open_hq_tab(page, "market")
        panel = page.locator("#procurement-panel")
        panel.get_by_role("button", name="Review this offer").click()
        panel.get_by_label("Sample #501 · Morrison Formation · Grade 1 · £480 net").check()
        panel.get_by_role("button", name="Confirm amber sale").click()
        page.wait_for_function("window.procurementCalls.length === 1")
        assert page.evaluate("window.procurementCalls") == [{"type": "fill", "offerId": "quick", "sampleIds": [501]}]
        assert "£480 net" in page.evaluate("window.confirmedTrade")
        assert "daily sample units" in page.evaluate("window.confirmedTrade")
        panel.locator("#procurement-receipt").get_by_text("£480 net credited", exact=False).wait_for()
        panel.get_by_role("button", name="Open player Exchange").click()
        assert page.evaluate("window.navigatedPanels") == ["exchange-panel"]
        assert not errors, errors
    finally:
        context.close()


def test_dino_live_commerce_and_economy_panels(browser):
    context = browser.new_context(viewport={"width": 1000, "height": 950})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    try:
        page.goto(BASE + "live.html")
        page.evaluate("""async () => {
            const { createSupplyAgreementsPanel } = await import('./src/live/supply-agreements-ui.mjs');
            const { createCommercialActivityPanel } = await import('./src/live/commercial-activity-ui.mjs');
            window.proposalActions = [];
            window.supplyActions = [];
            const sellerId = '30000000-0000-4000-8000-000000000001';
            const snapshot = {
                parkName: 'Genetics Co',
                research: { sites: [{ id: 'morrison', name: 'Morrison Formation' }] },
                ownPark: { s: { money: 4000, research: { samples: [{ id: 201, site: 'morrison', grade: 3, day: 1, degraded: false }] } } }
            };
            const proposalState = {
                proposals: [{
                    id: 'prop-in', threadId: 'prop-in', version: 1, direction: 'sell',
                    buyer: 'Genetics Co', seller: 'Excavation Co', proposer: 'Excavation Co',
                    mine: false, role: 'buyer', spec: { site: 'morrison', minGrade: 2, allowDegraded: false },
                    quantity: 1, unitPrice: 200, freightTotal: 30, commercialFee: 1, totalCost: 231,
                    note: 'Fresh Morrison amber', status: 'open', expiresAt: new Date(Date.now() + 3600000).toISOString(),
                    canAccept: true, canCounter: true, canReject: true, canCancel: false, shipmentIds: []
                }],
                directory: [{
                    id: 'dir-1', memberId: sellerId, name: 'Excavation Co',
                    freightEstimate: { km: 200, fee: 30 },
                    reputation: { supplier: { reliability: 0.75, resolvedCount: 2 } }
                }],
                members: [{ id: sellerId, name: 'Excavation Co', freightEstimate: { km: 200, fee: 30 } }],
                mySamples: [{ id: 201, site: 'morrison', grade: 3, day: 1, degraded: false }]
            };
            const supplyState = {
                agreements: [{
                    id: 'ag-1', buyer: 'Genetics Co', seller: 'Excavation Co', role: 'buyer', mine: true,
                    site: 'morrison', min_grade: 2, allow_degraded: false, quantity_per_delivery: 1,
                    unit_price: 180, interval_hours: 24, grace_hours: 6, total_deliveries: 3,
                    completed_deliveries: 0, allow_partial: false, status: 'active',
                    canAccept: false, canCancel: true
                }],
                obligations: [{
                    id: 'ob-1', agreement_id: 'ag-1', period_number: 1,
                    quantity_required: 1, quantity_delivered: 0, unit_price: 180,
                    freight_per_unit: 30, fee_per_unit: 1, escrow_required: 211, escrow_funded: 0,
                    shipment_ids: [], status: 'funding_required',
                    due_at: new Date(Date.now() + 3600000).toISOString(),
                    grace_until: new Date(Date.now() + 7200000).toISOString(),
                    buyer: 'Genetics Co', seller: 'Excavation Co', role: 'buyer',
                    canFund: true, canDeliver: false
                }],
                reputation: { supplier: { reliability: 0.5, resolvedCount: 0 }, buyer: { reliability: 0.8, resolvedCount: 3 } },
                members: [{ id: sellerId, name: 'Excavation Co', freightEstimate: { km: 200, fee: 30 } }],
                mySamples: [{ id: 201, site: 'morrison', grade: 3, day: 1, degraded: false }]
            };
            const economyState = {
                playerToPlayerValue: 1250,
                distinctCounterparties: 3,
                currencySinks: 85,
                escrowLocked: 400,
                orderFulfilmentRate: { rate: 0.75, filled: 3, sampleSize: 4 },
                contractCompletionRate: { rate: 1, fulfilled: 2, sampleSize: 2 },
                supplierHHI: 0.52,
                directory: proposalState.directory,
                activity: [
                    { id: 'ev-1', type: 'po_fill', flowType: 'transfer', amount: 450, counterparty: 'Excavation Co', role: 'buyer', createdAt: new Date().toISOString() },
                    { id: 'ev-2', type: 'supply_fill', flowType: 'transfer', amount: 180, counterparty: 'Excavation Co', role: 'buyer', createdAt: new Date().toISOString() }
                ]
            };

            const mockApi = {
                proposals: async () => structuredClone(proposalState),
                proposalCommand: async (_id, action) => {
                    window.proposalActions.push(action);
                    if (action.type === 'create') {
                        proposalState.proposals.unshift({
                            id: 'prop-new', threadId: 'prop-new', version: 1, direction: action.direction,
                            buyer: 'Genetics Co', seller: 'Excavation Co', proposer: 'Genetics Co',
                            mine: true, role: 'buyer', spec: { site: action.site, minGrade: action.minGrade, allowDegraded: action.allowDegraded },
                            quantity: action.quantity, unitPrice: action.unitPrice, freightTotal: 30, commercialFee: 1,
                            totalCost: action.quantity * action.unitPrice + 31, note: action.note || '', status: 'open',
                            expiresAt: new Date(Date.now() + 3600000).toISOString(),
                            canAccept: false, canCounter: false, canReject: false, canCancel: true, shipmentIds: []
                        });
                    }
                    if (action.type === 'counter') {
                        const orig = proposalState.proposals.find(p => p.id === action.proposalId);
                        orig.status = 'superseded'; orig.canAccept = orig.canCounter = orig.canReject = false;
                        proposalState.proposals.unshift({
                            ...orig, id: 'prop-v2', version: 2, direction: 'buy', proposer: 'Genetics Co', mine: true,
                            unitPrice: action.unitPrice, quantity: action.quantity, status: 'open',
                            canAccept: true, canCounter: false, canReject: false, canCancel: true
                        });
                    }
                    if (action.type === 'accept') {
                        const target = proposalState.proposals.find(p => p.id === action.proposalId);
                        target.status = 'fulfilled'; target.canAccept = target.canCounter = target.canReject = target.canCancel = false;
                        target.shipmentIds = ['sh-prop-1'];
                    }
                    return snapshot;
                },
                supply: async () => structuredClone(supplyState),
                supplyCommand: async (_id, action) => {
                    window.supplyActions.push(action);
                    if (action.type === 'propose') {
                        supplyState.agreements.push({
                            id: 'ag-new', buyer: 'Genetics Co', seller: 'Excavation Co', role: 'buyer', mine: true,
                            site: action.site, min_grade: action.minGrade, allow_degraded: action.allowDegraded,
                            quantity_per_delivery: action.quantityPerDelivery, unit_price: action.unitPrice,
                            interval_hours: action.intervalHours, grace_hours: action.graceHours,
                            total_deliveries: action.totalDeliveries, completed_deliveries: 0,
                            allow_partial: action.allowPartial, status: 'proposed', canAccept: false, canCancel: true
                        });
                    }
                    if (action.type === 'fund') {
                        const ob = supplyState.obligations.find(o => o.id === action.obligationId);
                        ob.status = 'funded'; ob.canFund = false; ob.canDeliver = true;
                    }
                    if (action.type === 'deliver') {
                        const ob = supplyState.obligations.find(o => o.id === action.obligationId);
                        ob.status = 'fulfilled'; ob.quantity_delivered = ob.quantity_required;
                        ob.canDeliver = false; ob.shipment_ids = ['sh-sup-1'];
                        supplyState.agreements[0].completed_deliveries = 1;
                    }
                    return snapshot;
                },
                economy: async () => structuredClone(economyState),
                shipments: async () => [{ id: 'sh-arrived', canCollect: true }]
            };

            const commerce = createSupplyAgreementsPanel({
                run: fn => fn(), getWorld: () => 'world', applySnapshot: () => {}, status: () => {},
                refreshShipments: async () => {}, openShipments: async () => {}, api: mockApi
            });
            const economy = createCommercialActivityPanel({
                run: fn => fn(), getWorld: () => 'world', status: () => {}, api: mockApi
            });

            document.querySelector('#park').hidden = false;
            commerce.update(snapshot);
            await commerce.refresh();
            await economy.refresh();
        }""")

        _live_open_hq_tab(page, "market", "commerce")
        commerce = page.locator("#commerce-panel")
        # 1. Create a direct proposal
        commerce.locator("#proposal-site").select_option("morrison")
        commerce.locator("#proposal-qty").fill("1")
        commerce.locator("#proposal-price").fill("150")
        commerce.locator("#proposal-note").fill("Quick lot")
        commerce.get_by_role("button", name="Send proposal").click()
        page.wait_for_function("window.proposalActions.length === 1")

        # 2. Counteroffer and accept incoming proposal
        incoming = commerce.locator("#proposal-list li").filter(has_text="Fresh Morrison amber")
        incoming.get_by_label("Counter price (£)").fill("190")
        commerce.locator("#refresh-commerce").click()
        assert commerce.evaluate("el => el.classList.contains('is-sub-active')")
        assert incoming.get_by_label("Counter price (£)").input_value() == "190"
        incoming.get_by_role("button", name="Counteroffer").click()
        page.wait_for_function("window.proposalActions.length === 2")

        v2 = commerce.locator("#proposal-list li").filter(has_text="v2").first
        v2.get_by_role("button", name="Accept").click()
        page.wait_for_function("window.proposalActions.length === 3")

        # 3. Propose recurring supply agreement, fund obligation, deliver obligation
        commerce.locator("#supply-site").select_option("morrison")
        commerce.locator("#supply-qty").fill("1")
        commerce.locator("#supply-price").fill("180")
        commerce.locator("#supply-total").fill("3")
        commerce.get_by_role("button", name="Propose agreement").click()
        page.wait_for_function("window.supplyActions.length === 1")

        commerce.get_by_role("button", name="Fund Next Delivery").click()
        page.wait_for_function("window.supplyActions.length === 2")

        ob_card = commerce.locator(".obligation-card.ready-delivery")
        ob_card.locator("input[type='checkbox'][value='201']").check()
        ob_card.get_by_role("button", name="Deliver").click()
        page.wait_for_function("window.supplyActions.length === 3")

        # 4. Verify World Economic Report metrics, alerts, and activity links
        _live_open_hq_tab(page, "finance", "economy")
        economy = page.locator("#economy-panel")
        economy.get_by_text("£1,250", exact=True).wait_for()
        economy.get_by_text("75% (3/4)", exact=True).wait_for()
        economy.get_by_text("100% (2/2)", exact=True).wait_for()
        economy.get_by_text("0.52", exact=True).wait_for()
        economy.get_by_text("1 supply delivery obligation(s) awaiting funding", exact=True).wait_for()
        economy.get_by_role("button", name="Open exchange").click()
        assert page.evaluate("document.querySelector('#park')?.dataset.hqTab") == "market"
        assert page.locator("#exchange-panel").is_visible()

        seller_id = "30000000-0000-4000-8000-000000000001"
        assert page.evaluate("window.proposalActions") == [
            {"type": "create", "counterpartyId": seller_id, "direction": "buy", "site": "morrison", "minGrade": 1, "allowDegraded": False, "quantity": 1, "unitPrice": 150, "note": "Quick lot"},
            {"type": "counter", "proposalId": "prop-in", "unitPrice": 190, "quantity": 1},
            {"type": "accept", "proposalId": "prop-v2"},
        ]
        assert page.evaluate("window.supplyActions") == [
            {"type": "propose", "counterpartyId": seller_id, "direction": "buy", "site": "morrison", "minGrade": 1, "allowDegraded": False, "quantityPerDelivery": 1, "unitPrice": 180, "intervalHours": 48, "graceHours": 6, "totalDeliveries": 3, "allowPartial": False},
            {"type": "fund", "obligationId": "ob-1"},
            {"type": "deliver", "obligationId": "ob-1", "sampleIds": [201]},
        ]
        assert not errors, errors
    finally:
        context.close()


def test_dino_live_industry_profile_and_shipment_origin(browser):
    context = browser.new_context(viewport={"width": 1000, "height": 900})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    try:
        page.goto(BASE + "live.html")
        page.evaluate("""async () => {
            const { createIndustryPanel } = await import('./src/live/industry-ui.mjs');
            const { createSupplyAgreementsPanel } = await import('./src/live/supply-agreements-ui.mjs');
            const { createShipmentPanel } = await import('./src/live/shipments-ui.mjs');
            window.industryCommands = [];
            const partnerId = '40000000-0000-4000-8000-000000000001';
            const snapshot = {
                industry: {
                    fleet: 1, parking: 2, capacity: 1, vehicleCost: 250,
                    advertise: true, canAdvertise: true,
                    buyingTags: ['amber'], sellingTags: ['dinosaurs'], profile: 'Initial profile',
                    counts: { depots: { built: 1, online: 1 }, coldStores: { built: 0, online: 0 }, terminals: { built: 0, online: 0 }, offices: { built: 1, online: 1 }, labs: { built: 0, online: 0 }, hatcheries: { built: 0, online: 0 } },
                    facilities: [], canCarryEgg: false, canCarryDinosaur: false
                },
                industryDirectory: [{ id: 'loc-1', name: 'Amber Co', services: ['Amber freight'] }]
            };
            const commerce = createSupplyAgreementsPanel({
                run: fn => fn(), getWorld: () => 'world', applySnapshot: () => {}, status: () => {},
                api: { proposals: async () => ({ proposals: [], directory: [], members: [] }), supply: async () => ({ agreements: [], obligations: [] }) }
            });
            const industry = createIndustryPanel({
                run: fn => fn(),
                sendCommand: async cmd => { window.industryCommands.push(cmd); },
                status: () => {},
                onRequestProposal: opts => commerce.prefillProposal(opts)
            });
            const shipments = createShipmentPanel({
                run: fn => fn(), getWorld: () => 'world', getTile: () => null, applySnapshot: () => {}, status: () => {},
                api: {
                    shipments: async () => [
                        { id: 's1', kind: 'amber', from: 'A', to: 'B', price: 100, fee: 20, km: 100, arrival: new Date().toISOString(), status: 'in transit', carrier: null, reward: 10, sourceKind: 'sale_offer', canCollect: false, canCarry: false, canPay: false, role: 'buyer' },
                        { id: 's2', kind: 'amber', from: 'A', to: 'B', price: 100, fee: 20, km: 100, arrival: new Date().toISOString(), status: 'in transit', carrier: null, reward: 10, sourceKind: 'order_fill', canCollect: false, canCarry: false, canPay: false, role: 'buyer' },
                        { id: 's3', kind: 'amber', from: 'A', to: 'B', price: 100, fee: 20, km: 100, arrival: new Date().toISOString(), status: 'in transit', carrier: null, reward: 10, sourceKind: 'proposal', canCollect: false, canCarry: false, canPay: false, role: 'buyer' },
                        { id: 's4', kind: 'amber', from: 'A', to: 'B', price: 100, fee: 20, km: 100, arrival: new Date().toISOString(), status: 'in transit', carrier: null, reward: 10, sourceKind: 'supply_obligation', canCollect: false, canCarry: false, canPay: false, role: 'buyer' }
                    ]
                }
            });
            document.querySelector('#park').hidden = false;
            industry.update(snapshot);
            industry.setDirectory([{
                id: 'loc-1', memberId: partnerId, name: 'Amber Co', region: 'northwest',
                services: ['Amber freight'], buyingTags: ['genomes'], sellingTags: ['amber'],
                profile: 'Morrison specialist',
                reputation: { supplier: { reliability: 0.85, resolvedCount: 5 }, buyer: { reliability: 0.75, resolvedCount: 2 } }
            }]);
            await shipments.refresh();
        }""")

        _live_open_hq_tab(page, "logistics", "premises")
        ind = page.locator("#industry-panel")
        ind.locator("#industry-buying-tags input[value='genomes']").check()
        ind.locator("#industry-selling-tags input[value='eggs']").check()
        ind.get_by_label("Business profile").fill("Bulk genomes and eggs")
        ind.get_by_role("button", name="Save profile").click()
        page.wait_for_function("window.industryCommands.length === 1")
        assert page.evaluate("window.industryCommands[0]") == {
            "type": "setTradeProfile",
            "buyingTags": ["amber", "genomes"],
            "sellingTags": ["eggs", "dinosaurs"],
            "profile": "Bulk genomes and eggs",
        }

        dir_el = ind.locator("#industry-directory")
        dir_el.get_by_text("Buying: genomes · Selling: amber", exact=True).wait_for()
        dir_el.get_by_text("Morrison specialist", exact=True).wait_for()
        dir_el.get_by_text("Supplier reliability: R 85% (n=5) · Buyer reliability: R 75% (n=2)", exact=True).wait_for()
        dir_el.get_by_role("button", name="Request Proposal").click()
        assert page.evaluate("document.querySelector('#park')?.dataset.hqTab") == "market"
        assert page.locator("#commerce-panel").is_visible()
        assert page.locator("#proposal-counterparty").input_value() == "40000000-0000-4000-8000-000000000001"

        _live_open_hq_tab(page, "logistics", "shipments")
        ship = page.locator("#shipment-list")
        for label in ("Sale offer", "Purchase order", "Direct proposal", "Supply agreement"):
            ship.get_by_text(label, exact=True).wait_for()
        assert not errors, errors
    finally:
        context.close()


def test_dino_live_warehouses_and_production_panels(browser):
    context = browser.new_context(viewport={"width": 1000, "height": 900})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    try:
        page.goto(BASE + "live.html")
        page.evaluate("""async () => {
            const { createWarehousesPanel } = await import('./src/live/warehouses-ui.mjs');
            const { createProductionPanel } = await import('./src/live/production-ui.mjs');
            window.warehouseActions = [];
            window.productionActions = [];
            window.warehouseUpdates = 0;
            window.shipmentCreatedCalls = 0;
            window.productionUpdates = 0;

            const whId = '50000000-0000-4000-8000-000000000001';
            const carrierSvcId = '50000000-0000-4000-8000-000000000099';
            const otherLotId = '50000000-0000-4000-8000-000000000010';
            const myLotId = '50000000-0000-4000-8000-000000000020';

            const whState = {
                warehouses: [
                    {
                        id: whId, name: 'World Exchange Vault', warehouseType: 'exchange', isExchange: true,
                        custodianId: null, custodian: 'Exchange', location: { region: 'central' },
                        handlingFee: 5, capacity: 50, usedCapacity: 4, availableCapacity: 46, mine: false, active: true
                    },
                    {
                        id: '50000000-0000-4000-8000-000000000002', name: 'Morrison Cold Hub', warehouseType: 'cold_chain', isExchange: false,
                        custodianId: 'cust-1', custodian: 'Logistics Co', location: { region: 'northwest' },
                        handlingFee: 12, capacity: 24, usedCapacity: 2, availableCapacity: 22, mine: false, active: true
                    }
                ],
                lots: [
                    {
                        id: otherLotId, warehouseId: whId, warehouseName: 'World Exchange Vault',
                        assetKind: 'lab_reagents', metadata: { commodity: 'lab_reagents' }, quantity: 5,
                        ownerId: 'seller-1', owner: 'Chemist Co', custodianId: null, custodian: 'Exchange',
                        location: { warehouseId: whId, warehouseName: 'World Exchange Vault', region: 'central' },
                        unitPrice: 50, forSale: true, status: 'listed', mine: false, canBuy: true, canWithdraw: false
                    }
                ],
                mySamples: [{ id: 301, site: 'morrison', grade: 3, day: 1, degraded: false }],
                commodities: { lab_reagents: 4 },
                carrierServices: [
                    {
                        id: carrierSvcId, carrierId: 'carrier-1', carrierName: 'Express Dino Freight',
                        assetKind: 'amber', speedTier: 'express', baseCharge: 25, ratePer100Km: 12, active: true
                    }
                ]
            };

            const prodState = {
                collaborationPreset: 'cooperative',
                commodities: { lab_reagents: 4 },
                facilities: [
                    { id: 12, type: 'live_cold_store', name: 'Cold-chain warehouse #12', connected: true, powered: true, online: true, commercial: true },
                    { id: 15, type: 'research_lab', name: 'Research laboratory #15', connected: true, powered: true, online: true, commercial: false }
                ],
                recipes: [
                    {
                        id: 'lab_reagents', name: 'Laboratory Reagents', outputCommodity: 'lab_reagents',
                        eligibleFacilities: ['research_lab', 'live_cold_store'],
                        baseQuote: { inputCost: 140, outputQuantity: 4, unitCost: 35, durationMinutes: 5, specialized: false }
                    }
                ],
                jobs: []
            };

            const mockApi = {
                warehouses: async () => structuredClone(whState),
                warehouseCommand: async (_worldId, action) => {
                    window.warehouseActions.push(action);
                    if (action.type === 'deposit') {
                        whState.lots.push({
                            id: myLotId, warehouseId: action.warehouseId, warehouseName: 'World Exchange Vault',
                            assetKind: 'amber', metadata: { id: action.sampleId, site: 'morrison', grade: 3, degraded: false },
                            quantity: 1, ownerId: 'me', owner: 'My Park', custodianId: null, custodian: 'Exchange',
                            location: { warehouseId: action.warehouseId, warehouseName: 'World Exchange Vault', region: 'central' },
                            unitPrice: null, forSale: false, status: 'stored', mine: true, canBuy: false, canWithdraw: true
                        });
                    }
                    if (action.type === 'listLot') {
                        const lot = whState.lots.find(l => l.id === action.lotId);
                        lot.unitPrice = action.askingUnitPrice;
                        lot.forSale = action.askingUnitPrice !== null;
                        lot.status = lot.forSale ? 'listed' : 'stored';
                    }
                    if (action.type === 'buyLot') {
                        const lot = whState.lots.find(l => l.id === action.lotId);
                        lot.quantity -= action.quantity;
                    }
                    if (action.type === 'withdraw') {
                        const lot = whState.lots.find(l => l.id === action.lotId);
                        lot.status = 'withdrawing';
                        lot.canWithdraw = false;
                        return { shipmentId: 'sh-wh-1' };
                    }
                    return { ok: true };
                },
                production: async () => structuredClone(prodState),
                productionCommand: async (_worldId, action) => {
                    window.productionActions.push(action);
                    if (action.type === 'start') {
                        prodState.jobs.push({
                            id: 'job-prod-1', recipeId: action.recipeId, facilityId: action.facilityId,
                            outputCommodity: 'lab_reagents', outputQuantity: 6, inputCost: 119,
                            specialized: true, readyToCollect: true, status: 'ready',
                            completesAt: new Date().toISOString(), collectedAt: null
                        });
                    }
                    if (action.type === 'collect') {
                        const job = prodState.jobs.find(j => j.id === action.jobId);
                        job.readyToCollect = false;
                        job.status = 'collected';
                        job.collectedAt = new Date().toISOString();
                        prodState.commodities.lab_reagents = 10;
                    }
                    return { ok: true };
                }
            };

            const warehouses = createWarehousesPanel({
                root: document.getElementById('warehouses-panel'),
                api: mockApi,
                onUpdate: () => { window.warehouseUpdates += 1; },
                onShipmentCreated: () => { window.shipmentCreatedCalls += 1; }
            });
            const production = createProductionPanel({
                root: document.getElementById('production-panel'),
                api: mockApi,
                onUpdate: () => { window.productionUpdates += 1; }
            });

            document.querySelector('#park').hidden = false;
            await warehouses.refresh('world-1');
            await production.refresh('world-1');
        }""")

        _live_open_hq_tab(page, "logistics", "warehouses")
        wh = page.locator("#warehouses-panel")
        wh.get_by_text("World Exchange Vault", exact=True).wait_for()
        wh.get_by_text("Owner: Chemist Co", exact=True).wait_for()
        wh.get_by_text("Custodian: World Exchange", exact=True).wait_for()
        wh.get_by_text("Location: World Exchange Vault (central)", exact=True).wait_for()

        # 1. Buy 2 units of other player's listed reagents in custody (2*50 = 100, 2% fee = 2, total = 102)
        other_lot = wh.locator("li").filter(has_text="Owner: Chemist Co")
        other_lot.get_by_label("Buy quantity").fill("2")
        other_lot.get_by_text("Item subtotal: £100 · 2% fee: £2 · Total cost: £102", exact=True).wait_for()
        other_lot.get_by_role("button", name="Buy in custody (no shipping)").click()
        page.wait_for_function("window.warehouseActions.length === 1")

        # 2. Deposit amber sample, list it, unlist it, and withdraw with competitive carrier
        wh.get_by_label("Asset kind").select_option("amber")
        wh.get_by_label("Select amber sample").select_option("301")
        wh.get_by_role("button", name="Deposit to custody").click()
        page.wait_for_function("window.warehouseActions.length === 2")

        my_lot = wh.locator("li").filter(has_text="Owner: My Park")
        my_lot.get_by_label("Asking unit price (£)").fill("175")
        my_lot.get_by_role("button", name="List for sale").click()
        page.wait_for_function("window.warehouseActions.length === 3")

        my_lot.get_by_role("button", name="Unlist").click()
        page.wait_for_function("window.warehouseActions.length === 4")

        my_lot.get_by_label("Carrier service").select_option("50000000-0000-4000-8000-000000000099")
        my_lot.get_by_role("button", name="Withdraw").click()
        page.wait_for_function("window.warehouseActions.length === 5")

        # 3. Production: start batch on specialized cold store, then collect output
        _live_open_hq_tab(page, "logistics", "production")
        prod = page.locator("#production-panel")
        prod.get_by_text("Collaboration preset: cooperative", exact=True).wait_for()
        prod.get_by_text("Lab reagents: 4", exact=True).wait_for()
        prod.get_by_text("£119", exact=True).wait_for()
        prod.get_by_text("6 reagents", exact=True).wait_for()
        prod.get_by_role("button", name="Start batch").click()
        page.wait_for_function("window.productionActions.length === 1")

        prod.get_by_role("button", name="Collect output").click()
        page.wait_for_function("window.productionActions.length === 2")
        prod.get_by_text("Lab reagents: 10", exact=True).wait_for()

        wh_actions = page.evaluate("window.warehouseActions")
        assert wh_actions == [
            {"type": "buyLot", "lotId": "50000000-0000-4000-8000-000000000010", "quantity": 2},
            {"type": "deposit", "warehouseId": "50000000-0000-4000-8000-000000000001", "assetKind": "amber", "sampleId": 301},
            {"type": "listLot", "lotId": "50000000-0000-4000-8000-000000000020", "askingUnitPrice": 175},
            {"type": "listLot", "lotId": "50000000-0000-4000-8000-000000000020", "askingUnitPrice": None},
            {"type": "withdraw", "lotId": "50000000-0000-4000-8000-000000000020", "quantity": 1, "carrierServiceId": "50000000-0000-4000-8000-000000000099"},
        ]
        assert page.evaluate("window.shipmentCreatedCalls") == 1
        assert page.evaluate("window.warehouseUpdates") == 5

        prod_actions = page.evaluate("window.productionActions")
        assert len(prod_actions) == 2
        assert prod_actions[0]["type"] == "start"
        assert prod_actions[0]["recipeId"] == "lab_reagents"
        assert prod_actions[0]["facilityId"] == 12
        assert isinstance(prod_actions[0]["idempotencyKey"], str) and len(prod_actions[0]["idempotencyKey"]) > 0
        assert prod_actions[1] == {"type": "collect", "jobId": "job-prod-1"}
        assert page.evaluate("window.productionUpdates") == 2
        assert not errors, errors
    finally:
        context.close()


def test_dino_live_freight_services_and_reagent_research(browser):
    context = browser.new_context(viewport={"width": 1000, "height": 900})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    try:
        page.goto(BASE + "live.html")
        page.evaluate("""async () => {
            const { createFreightServicesPanel } = await import('./src/live/freight-services-ui.mjs');
            const { createResearchPanel } = await import('./src/live/research-ui.mjs');
            const { createShipmentPanel } = await import('./src/live/shipments-ui.mjs');
            window.freightActions = [];
            window.researchActions = [];
            window.freightBookedCalls = 0;

            const svcId = '60000000-0000-4000-8000-000000000001';
            const shId = '60000000-0000-4000-8000-000000000010';
            const freightState = {
                services: [
                    {
                        id: svcId, carrierId: 'carrier-2', carrierName: 'Apex Express Hauling',
                        assetKind: 'amber', speedTier: 'express', baseCharge: 30, ratePer100Km: 18,
                        active: true, mine: false, availableVehicles: 2, reliability: 0.88, resolvedCount: 6
                    }
                ],
                myServices: [],
                reliability: { 'carrier-2': 0.88 },
                activeShipments: [
                    {
                        id: shId, kind: 'amber', from: 'Morrison Dig', to: 'My Park', km: 200,
                        comparison: {
                            km: 200,
                            assetKind: 'amber',
                            npcFallback: { carrierName: 'NPC Freight', isNpc: true, price: 35, deliveryMinutes: 4, speedTier: 'standard' },
                            quotes: [
                                {
                                    serviceId: svcId, carrierId: 'carrier-2', carrierName: 'Apex Express Hauling',
                                    price: 66, deliveryMinutes: 2, speedTier: 'express', reliability: 0.88, resolvedCount: 6
                                }
                            ]
                        }
                    }
                ]
            };

            const freight = createFreightServicesPanel({
                root: document.getElementById('freight-panel'),
                api: {
                    freightServices: async () => structuredClone(freightState),
                    freightCommand: async (_worldId, action) => {
                        window.freightActions.push(action);
                        if (action.type === 'upsertService') {
                            freightState.services.push({
                                id: '60000000-0000-4000-8000-000000000002',
                                carrierId: 'me', carrierName: 'My Park',
                                assetKind: action.assetKind, speedTier: action.speedTier,
                                baseCharge: action.baseCharge, ratePer100Km: action.ratePer100Km,
                                active: action.active, mine: true, availableVehicles: 1, reliability: 0.5, resolvedCount: 0
                            });
                        }
                        if (action.type === 'bookService') {
                            freightState.activeShipments = [];
                        }
                        return { ok: true };
                    }
                },
                onUpdate: () => {},
                onBooked: () => { window.freightBookedCalls += 1; }
            });

            const research = createResearchPanel(a => window.researchActions.push(a));
            const shipments = createShipmentPanel({
                run: fn => fn(), getWorld: () => 'world-1', getTile: () => null, applySnapshot: () => {}, status: () => {},
                api: {
                    shipments: async () => [
                        {
                            id: 'sh-wd-1', kind: 'amber', from: 'World Exchange', to: 'My Park',
                            price: 0, fee: 66, km: 200, arrival: new Date().toISOString(), status: 'in transit',
                            carrier: 'Apex Express Hauling', carrierSpeedTier: 'express', reward: 33,
                            sourceKind: 'warehouse_withdrawal', canCollect: false, canCarry: false, canPay: false, role: 'buyer'
                        }
                    ]
                }
            });

            document.querySelector('#park').hidden = false;
            await freight.refresh('world-1');
            await shipments.refresh();

            research.update({
                commodities: { lab_reagents: 3 },
                research: {
                    summary: { labOnline: true, freeScientists: 1, scientists: 1, samples: 1, sampleCap: 10, funding: 500 },
                    commodities: { lab_reagents: 3 },
                    sites: [{ id: 'morrison', name: 'Morrison', unlocked: true }],
                    equipment: [{ id: 'bench', name: 'Bench', level: 0, max: 3, next: { cost: 100 } }],
                    traits: [{ id: 'docile', name: 'Docile' }],
                    species: [{ id: 'dryosaurus', name: 'Dryosaurus' }]
                },
                ownPark: { s: { research: { market: [], samples: [{ id: 7, site: 'morrison', grade: 2 }], genomes: { dryosaurus: 60 }, jobs: [], candidates: [] } } }
            });
        }""")

        _live_open_hq_tab(page, "logistics", "freight")
        fr = page.locator("#freight-panel")
        fr.get_by_text("Freight reliability: R 88% (n=6)", exact=True).wait_for()
        fr.get_by_text("NPC Freight (Fallback)", exact=True).wait_for()

        # 1. Publish standing tariff
        fr.get_by_label("Asset kind").select_option("egg")
        fr.get_by_label("Speed tier").select_option("express")
        fr.get_by_label("Base charge (£)").fill("45")
        fr.get_by_label("Rate per 100 km (£)").fill("20")
        fr.get_by_role("button", name="Publish tariff").click()
        page.wait_for_function("window.freightActions.length === 1")

        # 2. Book express carrier for unassigned shipment
        fr.get_by_role("button", name="Book carrier").click()
        page.wait_for_function("window.freightActions.length === 2")
        assert page.evaluate("window.freightBookedCalls") == 1
        assert page.evaluate("window.freightActions") == [
            {"type": "upsertService", "assetKind": "egg", "speedTier": "express", "baseCharge": 45, "ratePer100Km": 20, "active": True},
            {"type": "bookService", "shipmentId": "60000000-0000-4000-8000-000000000010", "serviceId": "60000000-0000-4000-8000-000000000001"},
        ]

        # 3. Verify research reagent display and useReagent checkbox
        _live_open_hq_tab(page, "science", "research")
        res = page.locator("#research-panel")
        assert "Lab reagents: 3" in res.locator("#research-summary").inner_text()
        res.locator("#research-action").select_option("researchExtract")
        res.locator("#research-item").select_option("7")
        res.get_by_label("Use 1 player lab reagent (-50% cash, +5% efficiency)").check()
        res.get_by_role("button", name="Run research action").click()
        assert page.evaluate("window.researchActions") == [{"type": "researchExtract", "sampleId": 7, "useReagent": True}]

        # 4. Verify shipment warehouse_withdrawal label and Express badge
        _live_open_hq_tab(page, "logistics", "shipments")
        ship = page.locator("#shipment-list")
        ship.get_by_text("Warehouse withdrawal", exact=True).wait_for()
        ship.get_by_text("Express", exact=True).wait_for()
        assert not errors, errors
    finally:
        context.close()
