"""KiCad starts a new process on each click of the button; one window is enough."""
import hashlib
import os
import sys
import tempfile


def _lock(file) -> None:
    if sys.platform == "win32":
        import msvcrt
        msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
    else:
        import fcntl
        fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)


def acquire(name: str):
    """Returns the locked file, or None if another instance has it.

    The returned value must be kept: the system releases the lock when the process ends,
    even if it ends badly. Each open KiCad has its token, so it has its window.
    """
    token = hashlib.sha256(os.environ.get("KICAD_API_TOKEN", "").encode()).hexdigest()[:16]
    file = open(os.path.join(tempfile.gettempdir(), f"{name}-{token}.lock"), "w")
    try:
        _lock(file)
    except OSError:
        file.close()
        return None
    return file
