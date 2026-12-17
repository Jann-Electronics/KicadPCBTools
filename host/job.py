import threading


class Job:
    """Long operation that the interface can poll and cancel.

    Calling it reports the step and returns False if it must stop, as ProgressCallback expects.
    """

    def __init__(self):
        self.step = ""
        self.can_cancel = True
        self._cancelled = threading.Event()

    def __call__(self, step: str, can_cancel: bool = True) -> bool:
        """can_cancel=False tells that from this step on there is no going back."""
        self.step, self.can_cancel = step, can_cancel
        return not self._cancelled.is_set()

    def cancel(self) -> None:
        self._cancelled.set()
