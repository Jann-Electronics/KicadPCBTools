from abc import ABC, abstractmethod
from typing import Iterator

from pcb.geometry import XY

from .points import BBoxNm


class StitchingPattern(ABC):

    @abstractmethod
    def points(self, bbox: BBoxNm, step_nm: int) -> Iterator[XY]:
        ...
