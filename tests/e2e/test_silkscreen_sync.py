"""Silkscreen Art in a browser, with a real KiCad that changes the drawings while it is open."""
import json
import os
import queue
import shutil
import subprocess
import threading
import time
import unittest
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from kipy import KiCad
from kipy.geometry import Vector2

from host.app_tool import AppTool
from host.bridge import Bridge
from host.session import Host
from tools import TOOLS

from .isolated_kicad import SHORT, SOCKET, KiCadTestCase, undo

WEB = os.path.join(os.path.dirname(__file__), "..", "..", "web")
EDGE = next((p for p in (
    os.path.join(os.environ.get(name, ""), "Microsoft", "Edge", "Application", "msedge.exe")
    for name in ("ProgramFiles(x86)", "ProgramFiles")) if os.path.exists(p)), "")
# What pywebview gives to the page, and a loop that runs what the test asks for.
SHIM = """<script>
const post = (path, body) => fetch(path, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json());
const send = (method) => (...args) => post('/bridge/' + method, args);
window.pywebview = { api: { call: send('call'), progress: send('progress'), cancel: send('cancel') } };
const press = (key, more) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...more }));
(async () => {
  for (let result = null; ; ) {
    const { code } = await post('/next', result);
    try { result = { value: await eval(code) ?? null }; } catch (e) { result = { error: String(e) }; }
  }
})();
</script>"""


class Page:
    """The interface in Edge without a window."""

    def __init__(self, route: str):
        self._codes: queue.Queue = queue.Queue()
        self._results: queue.Queue = queue.Queue()
        bridge = Bridge(Host(connect=lambda **a: KiCad(socket_path=SOCKET, **a)), [*TOOLS, AppTool])
        page = self

        class Handler(SimpleHTTPRequestHandler):
            def __init__(self, *args):
                super().__init__(*args, directory=WEB)

            def log_message(self, *args):
                pass

            def reply(self, body: bytes, kind: str):
                self.send_response(200)
                self.send_header("Content-Type", kind)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                if self.path != "/":
                    super().do_GET()
                    return
                with open(os.path.join(WEB, "index.html"), encoding="utf-8") as file:
                    self.reply(file.read().replace("<head>", "<head>" + SHIM, 1).encode(), "text/html")

            def do_POST(self):
                data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                if self.path == "/next":
                    if data is not None:
                        page._results.put(data)
                    answer = {"code": page._codes.get()}
                else:
                    answer = getattr(bridge, self.path.rsplit("/", 1)[1])(*data)
                self.reply(json.dumps(answer).encode(), "application/json")

        class Server(ThreadingHTTPServer):
            def handle_error(self, *args):
                """The browser is closed with a question in progress."""

        self._server = Server(("127.0.0.1", 0), Handler)
        self._server.daemon_threads = True
        threading.Thread(target=self._server.serve_forever, daemon=True).start()
        self._profile = os.path.join(SHORT, "edge")
        shutil.rmtree(self._profile, ignore_errors=True)
        self._process = subprocess.Popen(
            [EDGE, "--headless=new", "--disable-gpu", "--window-size=1400,900", "--remote-debugging-port=0",
             f"--user-data-dir={self._profile}", f"http://127.0.0.1:{self._server.server_port}/#/{route}"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def run(self, code: str):
        self._codes.put(code)
        result = self._results.get(timeout=30)
        if "error" in result:
            raise AssertionError(result["error"])
        return result["value"]

    def wait(self, code: str) -> None:
        deadline = time.monotonic() + 30
        while not self.run(code):
            if time.monotonic() > deadline:
                raise AssertionError(f"It never happened: {code}\n{self.run('document.body.innerText')}")
            time.sleep(0.2)

    def close(self) -> None:
        self._process.kill()
        self._process.wait(30)
        self._codes.put("0")
        self._server.shutdown()


@unittest.skipUnless(EDGE, "It needs Microsoft Edge")
class SilkscreenSync(KiCadTestCase):
    SCRIPT = "pads"
    BOARD = "pads"

    def setUp(self):
        self.page = Page("label-editor")
        self.addCleanup(self.page.close)
        self.page.wait("!!document.querySelector('svg.canvas')")

    def labels(self) -> list:
        return [fp for fp in self.kicad.get_board().get_footprints() if fp.definition.id.name == "Silkscreen_Art"]

    def place_of(self) -> tuple[float, float]:
        """The only drawing in KiCad, in mm."""
        [label] = self.labels()
        return round(label.position.x / 1e6, 3), round(label.position.y / 1e6, 3)

    def box(self) -> list[float]:
        """The only shape in the editor: its center from the origin, its width and its height."""
        return self.page.run("""(() => { const b = document.querySelector('.shape').getBBox();
            return [b.x + b.width / 2, b.y + b.height / 2, b.width, b.height].map((v) => Math.round(v * 1000) / 1000); })()""")

    def settle(self) -> None:
        self.page.wait("/Everything is on the board|Draw something/.test(document.querySelector('.status').textContent)")

    def come_back(self, shapes: int) -> None:
        """To the window of the editor, after doing something in KiCad."""
        self.page.run("window.dispatchEvent(new Event('focus'))")
        self.page.wait(f"document.querySelectorAll('.shape').length === {shapes}")
        time.sleep(1)
        self.settle()

    def act(self, action: str) -> None:
        board = self.kicad.get_board()
        board.clear_selection()
        board.add_to_selection(self.labels())
        self.kicad.run_action(action)
        time.sleep(0.5)

    def undo_here(self) -> None:
        self.page.run("press('z', { ctrlKey: true })")
        time.sleep(1.5)
        self.settle()

    def test_what_is_done_in_kicad_is_seen_and_undone_in_the_editor(self):
        self.page.run("press('b')")
        time.sleep(0.3)
        self.page.run("press('Enter')")
        time.sleep(0.3)
        # Without cuts, the drawing in KiCad is centered on the shape.
        self.page.run("document.querySelectorAll('.check input:checked').forEach((i) => i.closest('section').textContent.includes('Cut the drawing') && i.click())")
        time.sleep(0.3)
        self.page.run("press('Escape')")
        time.sleep(1.5)
        self.settle()
        start, drawn = self.place_of(), self.box()
        self.assertEqual(drawn[2:], [6, 3])

        # Moved.
        board = self.kicad.get_board()
        [label] = self.labels()
        label.position = Vector2.from_xy(label.position.x + 5_000_000, label.position.y - 2_000_000)
        commit = board.begin_commit()
        board.update_items(label)
        board.push_commit(commit)
        self.come_back(1)
        self.assertEqual(self.box(), [drawn[0] + 5, drawn[1] - 2, 6, 3])
        self.assertEqual(self.place_of(), (start[0] + 5, start[1] - 2))
        self.undo_here()
        self.assertEqual((self.place_of(), self.box()), (start, drawn))

        # Turned.
        self.act("pcbnew.InteractiveEdit.rotateCcw")
        self.come_back(1)
        self.assertEqual(self.box()[2:], [3, 6])
        self.undo_here()
        self.assertEqual((self.place_of(), self.box()), (start, drawn))

        # Flipped: it is no longer on the side that is seen.
        self.act("pcbnew.InteractiveEdit.flip")
        self.come_back(0)
        self.undo_here()
        self.assertEqual((self.place_of(), self.box()), (start, drawn))

        # Deleted, and brought back by each one.
        self.act("common.Interactive.delete")
        self.assertEqual(self.labels(), [])
        self.come_back(0)
        undo(self.kicad)
        self.come_back(1)
        self.assertEqual((self.place_of(), self.box()), (start, drawn))
        self.act("common.Interactive.delete")
        self.come_back(0)
        self.undo_here()
        self.assertEqual((self.place_of(), self.box()), (start, drawn))
        self.assertEqual(len(self.labels()), 1)
