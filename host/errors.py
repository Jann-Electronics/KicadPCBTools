import traceback

from kipy.errors import ApiError, ConnectionError
from kipy.proto.common.envelope_pb2 import ApiStatusCode

BUSY_CODES = (ApiStatusCode.AS_BUSY, ApiStatusCode.AS_NOT_READY)


class UserError(Exception):
    """Error whose message is meant to be shown as is."""


def describe(error: Exception) -> dict:
    """Error ready for the interface: 'kind' says what the window can do with it."""
    if isinstance(error, ConnectionError):
        return _payload("connection", "There is no connection with KiCad. Check that the API server is enabled in "
                                      "Preferences > Plugins, then close this window and open it again.")
    if isinstance(error, ApiError):
        if error.code in BUSY_CODES:
            return _payload("busy", "KiCad is busy. Finish or cancel the active tool in the PCB editor (Esc) "
                                    "and try again.")
        if error.code == ApiStatusCode.AS_TOKEN_MISMATCH:
            return _payload("connection", "KiCad was restarted. Close this window and open it again from KiCad.")
        # With only the project manager open, nobody serves board requests.
        if error.code == ApiStatusCode.AS_UNHANDLED or "retrieve at least one board" in str(error):
            return _payload("no-board", "No board is open. Open one in the PCB editor and try again.")
        return _payload("api", f"KiCad refused the request: {error}")
    if not isinstance(error, (UserError, ValueError, RuntimeError)):
        traceback.print_exception(error)
    return _payload("error", str(error) or type(error).__name__)


def _payload(kind: str, message: str) -> dict:
    return {"kind": kind, "message": message}
