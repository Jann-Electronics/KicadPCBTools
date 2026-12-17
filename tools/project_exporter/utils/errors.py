from host.errors import UserError


class ExportError(UserError):
    """Error whose message is meant to be shown to the user as is."""
