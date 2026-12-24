# Developers

PCB Tools runs in its own process and talks to KiCad through the IPC API. The window is a web page made with Angular, shown with pywebview; the logic is in Python.

## Layout

- `pcb_tools.py`: entry point. Opens the pywebview window with `web/index.html`.
- `plugin.json`: the KiCad plugin manifest. `requirements.txt`: the Python packages KiCad installs for the plugin.
- `host/`: connection, errors, settings and `bridge.py`, the only door between the interface and Python.
- `pcb/`: what the tools share: reading the board, rules, obstacles, commits, via groups and the refill of zones.
- `tools/`: one folder per tool. `via_tool.py` has the commands shared by the two tools that place vias.
- `ui/`: the Angular source. `web/`: its build, which is what the plugin loads. It is committed because KiCad does not run npm.
- `tests/`: Python tests, the development bridge and the end-to-end tests in `tests/e2e/`.
- `packaging/`: the metadata and icon for KiCad's Plugin and Content Manager, and the script that builds the package.
- `.github/`: the form to report a bug. The links of About fill its fields by their `id`.
- `docs/`: this file, the decisions, a page per tool and the README images.

The root folder has no `__init__.py`: KiCad's SWIG plugin loader would import it.

## Run from source

Clone the repository into the KiCad plugins folder (`Documents\KiCad\10.0\plugins` on Windows), turn on the API in Preferences > Plugins and restart KiCad. KiCad creates a Python environment for the plugin and installs `requirements.txt` in it. On Windows its Python is:

```
%LOCALAPPDATA%\KiCad\10.0\python-environments\com.jannelectronics.pcb-tools\Scripts\python.exe
```

Changes to `.py` files and to `web/` show when the window is opened again. Changes to `plugin.json` and `requirements.txt` need a KiCad restart.

## Change the interface

It needs Node. Build `ui/` into `web/`:

```
cd ui
npm install
npm run build
```

To work on it in a browser, with a board open in KiCad, run each command in its own terminal, with the plugin's Python:

```
python -m tests.dev_bridge
npm --prefix ui start
```

`tests/dev_bridge.py` serves the same commands as the window on `127.0.0.1:4311`, and `ng serve` forwards `/bridge` to it. It only accepts JSON from this machine.

What is common to all the tools goes in the bar at the top, `ui/src/app/shared/global-bar.ts`.

Interface text is in English, in sentence case. Each component style has a budget of 4 kB.

## Add a tool

In Python:

1. Create `tools/<name>/tool.py` with a class that inherits from `host.tool.Tool` and has an `id`.
2. Mark with `@command` what the interface can ask for. If the method takes `progress`, it can report its steps and be cancelled.
3. Mark with `@poll` the quick reads that repeat on their own, such as the selection, and with `@local` what does not use KiCad and must not wait for it.
4. Add the class to `TOOLS` in `tools/__init__.py`.
5. To keep something in the project, use a section of `host/project_file.py`. If it makes sense in another project, add it to `PARTS` in `tools/project_import.py`.

In Angular:

1. Create `ui/src/app/tools/<id>/` with the screen, inside `<app-tool-page>`, and the drawing for the home page.
2. Call the commands with `Bridge.call(id, command, arguments)`.
3. Add the entry to `TOOLS` in `ui/src/app/core/tools.ts`, with the same `id`, and its name to the list in `.github/ISSUE_TEMPLATE/bug_report.yml`.
4. If what the tool makes can stop being right when the board changes, give that entry a `review`, and the home page will say it.
5. Build.

## Tests

```
python -m unittest discover -s tests -t .
npm --prefix ui test -- --watch=false
```

The tests in `tests/e2e` are skipped unless `PCB_TOOLS_E2E=1` is set. They start a separate KiCad with its own settings, build their boards with the scripts in `tests/e2e/boards/`, and close KiCad at the end. Some also check the result with the `kicad-cli` DRC.

## Release

1. Put the new version in `packaging/metadata.json`, `ui/package.json`, `ui/package-lock.json` and `README.md`. KiCad only accepts numbers, such as `1.0.1`; a trial version is marked with `"status": "testing"`.
2. Build `web/`, run the tests and commit.
3. Run `python packaging/build.py`. It stops if the versions are not the same or `web/` was built with another one. It leaves the ZIP and a `metadata.json` with its download data in `dist/`.
4. Install the ZIP in KiCad with Plugin and Content Manager > Install from File, and check that it opens.
5. Tag the commit as `v<version>`, push it and create a GitHub release with that same ZIP.
6. In a branch of a fork of [kicad/addons/metadata](https://gitlab.com/kicad/addons/metadata), copy `dist/metadata.json` and `packaging/icon.png` to `packages/com.jannelectronics.pcb-tools/` and open a merge request. From the second version on, add the new version to the ones already in that file.

## Commits

Commit messages follow Conventional Commits, in English.
