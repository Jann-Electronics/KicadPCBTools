"""Single gate between the interface and the tools."""
import inspect
import threading

from .errors import UserError, describe
from .job import Job
from .session import Host
from .tool import Tool


class Bridge:
    """pywebview exposes the public methods to JavaScript and runs each call in its own thread.

    The KiCad connection serves one request at a time, so commands are
    queued. Polls have their own queue and their own connection, and what
    does not use KiCad has its own queue.
    """

    def __init__(self, host: Host, tools: list[type[Tool]]):
        self._host = host
        self._types = {tool.id: tool for tool in tools}
        self._tools: dict[str, Tool] = {}
        self._create_lock = threading.Lock()
        self._locks = {"command": threading.Lock(), "poll": threading.Lock(), "local": threading.Lock()}
        self._jobs: dict[str, Job] = {}
        self._on_idle = None

    def call(self, tool_id: str, name: str, args: dict | None = None, job_id: str = "") -> dict:
        """Returns {'value': ...} or {'error': {'kind', 'message'}}; never raises."""
        job = Job()
        if job_id:
            self._jobs[job_id] = job
        try:
            method = self._method(tool_id, name)
            kwargs = dict(args or {})
            if "progress" in inspect.signature(method).parameters:
                kwargs["progress"] = job
            with self._locks[method.exposed]:
                return {"value": method(**kwargs)}
        except Exception as e:
            return {"error": describe(e)}
        finally:
            self._jobs.pop(job_id, None)
            self._notify_idle()

    def progress(self, job_id: str) -> dict | None:
        job = self._jobs.get(job_id)
        return {"step": job.step, "canCancel": job.can_cancel} if job else None

    def cancel(self, job_id: str) -> None:
        job = self._jobs.get(job_id)
        if job:
            job.cancel()

    def _method(self, tool_id: str, name: str):
        with self._create_lock:
            if tool_id not in self._tools:
                if tool_id not in self._types:
                    raise UserError(f"Unknown tool: {tool_id}")
                self._tools[tool_id] = self._types[tool_id](self._host)
        method = getattr(self._tools[tool_id], name, None)
        if getattr(method, "exposed", None) not in self._locks:
            raise UserError(f"Unknown command: {tool_id}.{name}")
        return method

    # The leading underscore keeps pywebview from exposing them to JavaScript.
    def _cancel_all(self, on_idle) -> bool:
        """Cancels what is running. Returns False if there was nothing to wait for."""
        self._on_idle = on_idle
        jobs = list(self._jobs.values())
        for job in jobs:
            job.cancel()
        return bool(jobs)

    def _notify_idle(self) -> None:
        if self._on_idle and not self._jobs:
            on_idle, self._on_idle = self._on_idle, None
            on_idle()

    def _close(self) -> None:
        with self._locks["command"]:
            for tool in self._tools.values():
                try:
                    tool.close()
                except Exception as e:
                    describe(e)
