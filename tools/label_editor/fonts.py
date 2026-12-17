"""Installed font families. They are suggestions: KiCad accepts any name and replaces the ones it does not have."""
import ctypes
import shutil
import subprocess
import sys


def installed_fonts() -> list[str]:
    try:
        names = _windows() if sys.platform == "win32" else _fontconfig()
    except (OSError, subprocess.SubprocessError):
        return []
    # With @ they are the variants for vertical text in Chinese, Japanese and Korean.
    return sorted({n for n in names if n and not n.startswith("@")}, key=str.casefold)


def _windows() -> list[str]:
    from ctypes import wintypes

    class LogFont(ctypes.Structure):
        _fields_ = [("sizes", wintypes.LONG * 5), ("flags", ctypes.c_ubyte * 8), ("face", wintypes.WCHAR * 32)]

    names = []
    callback_type = ctypes.WINFUNCTYPE(
        ctypes.c_int, ctypes.POINTER(LogFont), ctypes.c_void_p, wintypes.DWORD, wintypes.LPARAM)
    callback = callback_type(lambda font, _metrics, _type, _data: names.append(font.contents.face) or 1)
    user32, gdi32 = ctypes.WinDLL("user32"), ctypes.WinDLL("gdi32")
    user32.GetDC.restype = wintypes.HDC
    user32.GetDC.argtypes = [wintypes.HWND]
    user32.ReleaseDC.argtypes = [wintypes.HWND, wintypes.HDC]
    gdi32.EnumFontFamiliesExW.argtypes = [
        wintypes.HDC, ctypes.POINTER(LogFont), callback_type, wintypes.LPARAM, wintypes.DWORD]
    screen = user32.GetDC(None)
    try:
        every = LogFont()
        every.flags[3] = 1  # DEFAULT_CHARSET: those of all alphabets.
        gdi32.EnumFontFamiliesExW(screen, ctypes.byref(every), callback, 0, 0)
    finally:
        user32.ReleaseDC(None, screen)
    return names


def _fontconfig() -> list[str]:
    if not shutil.which("fc-list"):
        return []
    listed = subprocess.run(["fc-list", ":", "family"], capture_output=True, text=True, timeout=10).stdout
    return [line.split(",")[0].strip() for line in listed.splitlines()]
