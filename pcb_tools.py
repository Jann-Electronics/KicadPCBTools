"""Plugin entry point: KiCad runs this file on each click of the button."""
import os
import sys
import threading
import traceback

from host import single_instance

TITLE = "PCB Tools"
ROOT = os.path.dirname(os.path.abspath(__file__))
WEB_INDEX = os.path.join(ROOT, "web", "index.html")
ICON = os.path.join(ROOT, "resources", "icon.ico" if sys.platform == "win32" else "icon@2x.png")
# Background while the page loads, so the window does not flash.
BACKGROUND = {"light": "#eef3f1", "dark": "#1a2422"}
OPEN_FILES = {
    "sheet": ("Drawing sheets (*.kicad_wks)", "All files (*.*)"),
    "svg": ("SVG drawings (*.svg)", "All files (*.*)"),
    "image": ("Images (*.png;*.jpg;*.jpeg)", "All files (*.*)"),
}


def show_fatal_error(message: str) -> None:
    """For when the window cannot even be opened."""
    if sys.platform == "win32":
        import ctypes
        icon_error, topmost = 0x10, 0x40000
        ctypes.windll.user32.MessageBoxW(None, message, TITLE, icon_error | topmost)
    else:
        print(message, file=sys.stderr)


def bring_to_front() -> None:
    """The user clicked the button with the window already open, maybe minimized."""
    if sys.platform == "win32":
        import ctypes
        user32 = ctypes.windll.user32
        user32.FindWindowW.restype = ctypes.c_void_p
        handle = ctypes.c_void_p(user32.FindWindowW(None, TITLE))
        if handle:
            show_restored = 9
            if user32.IsIconic(handle):
                user32.ShowWindow(handle, show_restored)
            user32.SetForegroundWindow(handle)


def separate_from_python() -> None:
    """Without its own id, the taskbar groups the window with Python and shows its icon."""
    if sys.platform == "win32":
        import ctypes
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("com.jannelectronics.pcb-tools")


class WindowDialogs:
    def __init__(self):
        self.window = None

    def _ask(self, kind, start: str, **options) -> str:
        directory = start if os.path.isdir(start) else ""
        chosen = self.window.create_file_dialog(kind, directory=directory, **options)
        if not chosen:
            return ""
        return chosen if isinstance(chosen, str) else chosen[0]

    def folder(self, start: str) -> str:
        from webview import FileDialog
        return self._ask(FileDialog.FOLDER, start)

    def open_file(self, start: str, kind: str) -> str:
        from webview import FileDialog
        return self._ask(FileDialog.OPEN, start, file_types=OPEN_FILES[kind])

    def keep_on_top(self, on: bool) -> None:
        def change():
            self.window.on_top = on

        if sys.platform == "win32":
            # From another thread, pywebview holds Python while the window waits for it, and both hang.
            from System import Action
            self.window.native.Invoke(Action(change))
        else:
            change()


def system_prefers_dark() -> bool:
    if sys.platform != "win32":
        return False
    import winreg
    try:
        path = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, path) as key:
            return winreg.QueryValueEx(key, "AppsUseLightTheme")[0] == 0
    except OSError:
        return False


def run() -> None:
    import webview

    from host.app_tool import AppTool
    from host.bridge import Bridge
    from host.session import Host
    from tools import TOOLS
    from tools.project_import import ImportTool

    dialogs = WindowDialogs()
    host = Host(dialogs)
    bridge = Bridge(host, [AppTool, ImportTool, *TOOLS])

    theme = host.settings["theme"]
    if theme == "kicad":
        theme = host.kicad_theme()
    if theme == "auto":
        theme = "dark" if system_prefers_dark() else "light"

    window = dialogs.window = webview.create_window(
        TITLE,
        # With PCB_TOOLS_UI the 'ng serve' interface is used instead of the built one.
        os.environ.get("PCB_TOOLS_UI") or WEB_INDEX,
        js_api=bridge,
        width=host.settings["width"],
        height=host.settings["height"],
        min_size=(720, 520),
        # Stands in for having KiCad as the parent window, which another process cannot do.
        on_top=host.settings["onTop"],
        text_select=True,
        background_color=BACKGROUND[theme],
    )

    def on_closing() -> bool:
        # Closing in the middle of a write would leave a commit open in KiCad.
        return not bridge._cancel_all(on_idle=window.destroy)

    size = {}
    maximized = threading.Event()
    window.events.resized += lambda width, height: size.update(width=int(width), height=int(height))
    window.events.maximized += lambda: maximized.set()
    window.events.restored += lambda: maximized.clear()
    window.events.closing += on_closing
    webview.start(icon=ICON)

    if size and not maximized.is_set():
        host.settings.update(**size)
    bridge._close()


def main() -> None:
    lock = single_instance.acquire("pcb-tools")
    if lock is None:
        bring_to_front()
        return
    try:
        separate_from_python()
        run()
    except Exception as e:
        traceback.print_exc()
        show_fatal_error(f"PCB Tools could not start.\n\n{type(e).__name__}: {e}")
    finally:
        lock.close()


if __name__ == "__main__":
    main()
    # The pywebview server cannot be stopped: if Python closes the network before it, KiCad shows an error.
    os._exit(0)
