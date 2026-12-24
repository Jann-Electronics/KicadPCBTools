"""The bridge between the UI and the tools, with fake tools. No KiCad needed."""
import threading
import time
import unittest

from kipy.errors import ApiError, ConnectionError
from kipy.proto.common.envelope_pb2 import ApiStatusCode

from host.bridge import Bridge
from host.tool import Tool, command, local, poll
from tools import TOOLS


class FakeTool(Tool):
    id = "fake"

    def __init__(self, host):
        super().__init__(host)
        self.running = threading.Event()
        self.closed = False

    def close(self):
        self.closed = True

    @command
    def add(self, a: int, b: int) -> int:
        return a + b

    @command
    def fail(self, error) -> None:
        raise error

    @command
    def work(self, progress) -> str:
        self.running.set()
        while progress("Working"):
            time.sleep(0.01)
        return "stopped"

    @poll
    def peek(self) -> str:
        return "seen"

    @local
    def measure(self) -> str:
        return "measured"

    def hidden(self) -> None:
        raise AssertionError("must not be reachable from the window")


class BridgeTests(unittest.TestCase):
    def setUp(self):
        self.bridge = Bridge(None, [FakeTool])

    def start_work(self) -> tuple[threading.Thread, list]:
        answers = []
        thread = threading.Thread(target=lambda: answers.append(self.bridge.call("fake", "work", {}, "job")))
        thread.start()
        while "fake" not in self.bridge._tools:
            time.sleep(0.005)
        self.assertTrue(self.bridge._tools["fake"].running.wait(5))
        while not self.bridge.progress("job")["step"]:
            time.sleep(0.005)
        return thread, answers

    def test_call_returns_the_value(self):
        self.assertEqual(self.bridge.call("fake", "add", {"a": 2, "b": 3}), {"value": 5})

    def test_only_marked_methods_can_be_called(self):
        for name in ("hidden", "close", "__init__", "host", "nope"):
            self.assertIn("error", self.bridge.call("fake", name), name)
        self.assertIn("error", self.bridge.call("nope", "add"))

    def test_errors_say_what_to_do(self):
        cases = {
            "busy": ApiError("x", code=ApiStatusCode.AS_BUSY),
            "connection": ConnectionError("x"),
            "no-board": ApiError("x", code=ApiStatusCode.AS_UNHANDLED),
            "error": ValueError("Grid is too small"),
        }
        for kind, error in cases.items():
            answer = self.bridge.call("fake", "fail", {"error": error})
            self.assertEqual(answer["error"]["kind"], kind)
        self.assertEqual(answer["error"]["message"], "Grid is too small")
        restarted = ApiError("x", code=ApiStatusCode.AS_TOKEN_MISMATCH)
        self.assertEqual(self.bridge.call("fake", "fail", {"error": restarted})["error"]["kind"], "connection")

    def test_a_job_reports_its_step_and_can_be_cancelled(self):
        thread, answers = self.start_work()
        self.assertEqual(self.bridge.progress("job"), {"step": "Working", "canCancel": True})
        self.bridge.cancel("job")
        thread.join(5)
        self.assertEqual(answers, [{"value": "stopped"}])
        self.assertIsNone(self.bridge.progress("job"))

    def test_polls_and_what_needs_no_kicad_do_not_wait_for_a_job(self):
        thread, _ = self.start_work()
        self.assertEqual(self.bridge.call("fake", "peek"), {"value": "seen"})
        self.assertEqual(self.bridge.call("fake", "measure"), {"value": "measured"})
        self.bridge.cancel("job")
        thread.join(5)

    def test_closing_waits_for_the_job(self):
        self.assertFalse(self.bridge._cancel_all(lambda: None))
        thread, _ = self.start_work()
        idle = threading.Event()
        self.assertTrue(self.bridge._cancel_all(idle.set))
        thread.join(5)
        self.assertTrue(idle.is_set())
        self.bridge._close()
        self.assertTrue(self.bridge._tools["fake"].closed)

    def test_every_tool_has_its_own_id(self):
        ids = [tool.id for tool in TOOLS]
        self.assertEqual(len(ids), len(set(ids)))


if __name__ == "__main__":
    unittest.main()
