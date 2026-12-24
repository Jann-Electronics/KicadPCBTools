"""Runs the chosen outputs and puts the files in place."""
import os
import re
import shutil
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Callable

from host.errors import UserError

from .jobs import Jobs, Source
from .kicad_cli import Cancelled, KiCadCli
from .managers.project_manager import ProjectManager
from .outputs import KINDS, extension
from .utils.errors import ExportError
from .utils.output_path import build_output_file, join_folder
from .utils.variable_resolver import resolve_variables

Table = Callable[[], str]
GERBER_FILE = r"(?:[-.].*)?\.(?:gbr|gbrjob|drl|g[tb][lopsa]|g\d+|gm\d+|gko)$"


class Exporter:
    """'tables' builds the outputs that do not go through kicad-cli: the BOM and the Pick and Place, by type. 'notes' are their warnings."""

    def __init__(self, project: ProjectManager, source: Source, tables: dict[str, Table], progress: Callable[[str], bool],
                 notes: dict[str, list[str]] | None = None):
        self._project = project
        self._source = source
        self._tables = tables
        self._progress = progress
        self._notes = notes or {}
        self._step = ""
        self._lock = threading.Lock()

    def run(self, base: str, outputs: list[dict], names: dict[str, str], cli_path: str) -> list[dict]:
        """One result per output: {'id', 'files', 'notes', 'error'}. One failing does not stop the others."""
        targets = {output["id"]: self.target(base, output) for output in outputs}
        self._check_targets(outputs, targets, names)
        jobs = Jobs(KiCadCli(cli_path, self._is_cancelled), self._source)
        results: dict[str, dict] = {}
        running = {output["id"]: names[output["id"]] for output in outputs}
        self._show(results, running)
        with ThreadPoolExecutor(max(1, len(outputs))) as pool:
            futures = {pool.submit(self._one, jobs, output, targets[output["id"]]): output["id"] for output in outputs}
            for future in as_completed(futures):
                identifier = futures[future]
                results[identifier] = {"id": identifier, **future.result()}
                running.pop(identifier)
                self._show(results, running)
        return [results[output["id"]] for output in outputs]

    def target(self, base: str, output: dict) -> str:
        default = resolve_variables(KINDS[output["kind"]].file, self._project)
        return build_output_file(self._project, join_folder(base, output["folder"]), output["file"], default, extension(output))

    def _one(self, jobs: Jobs, output: dict, target: str) -> dict:
        result = {"files": [], "notes": [], "error": ""}
        try:
            if output["kind"] in self._tables:
                if self._is_cancelled():
                    raise Cancelled
                result["files"] = [self._tables[output["kind"]]()]
                result["notes"] = self._notes.get(output["kind"], [])
                return result
            with tempfile.TemporaryDirectory(prefix="pcb-tools-", ignore_cleanup_errors=True) as temp:
                made = jobs.make(self._with_paths(output), os.path.splitext(os.path.basename(target))[0], temp)
                folder = os.path.dirname(target)
                result["notes"] = made.notes
                for path, name in made.files:
                    result["files"].append(_place(path, os.path.join(folder, name)))
                if _is_loose(output):
                    result["notes"] += self._leftovers(folder, result["files"])
        except Cancelled:
            result["error"] = "Cancelled."
        except UserError as e:
            result["error"] = str(e)
        except OSError as e:
            result["error"] = f"The files could not be written: {e.strerror or e}"
        return result

    def _leftovers(self, folder: str, written: list[str]) -> list[str]:
        """They are not deleted: they may belong to someone else."""
        board = re.escape(os.path.splitext(self._project.get_filename())[0])
        own = {os.path.basename(path).lower() for path in written}
        old = [name for name in sorted(os.listdir(folder))
               if re.match(board + GERBER_FILE, name, re.IGNORECASE) and name.lower() not in own]
        if not old:
            return []
        return [f"The folder also has fabrication files that are not from this export. Do not send them: {', '.join(old)}."]

    def _with_paths(self, output: dict) -> dict:
        """Option paths may be relative to the project and contain variables."""
        options = dict(output["options"])
        for name in ("sheet", "logo"):
            path = resolve_variables(options.get(name, ""), self._project).strip()
            if path:
                options[name] = os.path.normpath(os.path.join(self._project.get_project_path(), path))
        return {**output, "options": options}

    @staticmethod
    def _check_targets(outputs: list[dict], targets: dict[str, str], names: dict[str, str]) -> None:
        seen: dict[str, str] = {}
        for output in outputs:
            loose = _is_loose(output)
            target = os.path.dirname(targets[output["id"]]) if loose else targets[output["id"]]
            path = os.path.normcase(target)
            if path in seen:
                what, change = ("the same files in", "folder") if loose else ("the same file:", "name")
                raise ExportError(f"{names[seen[path]]} and {names[output['id']]} would write {what} "
                                  f"{target}. Change the {change} of one of them.")
            seen[path] = output["id"]

    def _show(self, results: dict, running: dict) -> None:
        if running:
            total = len(results) + len(running)
            with self._lock:
                self._step = f"{len(results)} of {total} done. Exporting {', '.join(running.values())}..."
                self._progress(self._step)

    def _is_cancelled(self) -> bool:
        with self._lock:
            return not self._progress(self._step)


def _is_loose(output: dict) -> bool:
    """Gerbers without ZIP: KiCad names the files after the board, not after the output."""
    return output["kind"] == "gerbers" and not output["options"]["zip"]


def _place(source: str, target: str) -> str:
    """Replaces the file in one go: if something fails, the previous one stays complete."""
    partial = target + ".tmp"
    try:
        os.makedirs(os.path.dirname(target), exist_ok=True)
        shutil.copyfile(source, partial)
        os.replace(partial, target)
    except OSError as e:
        if os.path.exists(partial):
            os.remove(partial)
        if isinstance(e, PermissionError):
            raise ExportError(f"Could not write {target}. Close it if it is open in another program and try again.") from e
        raise
    return target
