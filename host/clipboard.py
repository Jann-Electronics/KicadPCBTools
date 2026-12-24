"""What other programs copied. Only on Windows: elsewhere it always looks empty."""
import ctypes
import sys
import time
from contextlib import contextmanager

UNICODE_TEXT = 13
FILES = 15
ATTEMPTS = 5
RETRY_S = 0.02

if sys.platform == "win32":
    from ctypes import wintypes

    _user32 = ctypes.WinDLL("user32")
    _kernel32 = ctypes.WinDLL("kernel32")
    _shell32 = ctypes.WinDLL("shell32")
    _user32.OpenClipboard.argtypes = [wintypes.HWND]
    _user32.GetClipboardData.argtypes, _user32.GetClipboardData.restype = [wintypes.UINT], wintypes.HANDLE
    _user32.RegisterClipboardFormatW.argtypes = [wintypes.LPCWSTR]
    _kernel32.GlobalLock.argtypes, _kernel32.GlobalLock.restype = [wintypes.HGLOBAL], ctypes.c_void_p
    _kernel32.GlobalUnlock.argtypes = [wintypes.HGLOBAL]
    _kernel32.GlobalSize.argtypes, _kernel32.GlobalSize.restype = [wintypes.HGLOBAL], ctypes.c_size_t
    _shell32.DragQueryFileW.argtypes = [wintypes.HANDLE, wintypes.UINT, wintypes.LPWSTR, wintypes.UINT]


def change_count() -> int:
    """Goes up each time something is copied, in any program."""
    return _user32.GetClipboardSequenceNumber() if sys.platform == "win32" else 0


def read_text() -> str:
    return _read(UNICODE_TEXT).decode("utf-16-le", "replace").split("\0")[0]


def read_format(name: str) -> bytes:
    """What a program copied with a format of its own, such as 'image/svg+xml'."""
    return _read(_user32.RegisterClipboardFormatW(name)) if sys.platform == "win32" else b""


def read_files() -> list[str]:
    """Paths of the files copied in the file explorer."""
    with _opened() as is_open:
        handle = _user32.GetClipboardData(FILES) if is_open else None
        if not handle:
            return []
        paths = []
        for index in range(_shell32.DragQueryFileW(handle, 0xFFFFFFFF, None, 0)):
            path = ctypes.create_unicode_buffer(_shell32.DragQueryFileW(handle, index, None, 0) + 1)
            _shell32.DragQueryFileW(handle, index, path, len(path))
            paths.append(path.value)
        return paths


def _read(kind: int) -> bytes:
    with _opened() as is_open:
        handle = _user32.GetClipboardData(kind) if is_open else None
        address = _kernel32.GlobalLock(handle) if handle else None
        if not address:
            return b""
        try:
            return ctypes.string_at(address, _kernel32.GlobalSize(handle))
        finally:
            _kernel32.GlobalUnlock(handle)


@contextmanager
def _opened():
    # Another program can have it open for a moment.
    is_open = sys.platform == "win32" and any(_try_open() for _ in range(ATTEMPTS))
    try:
        yield is_open
    finally:
        if is_open:
            _user32.CloseClipboard()


def _try_open() -> bool:
    if _user32.OpenClipboard(None):
        return True
    time.sleep(RETRY_S)
    return False
