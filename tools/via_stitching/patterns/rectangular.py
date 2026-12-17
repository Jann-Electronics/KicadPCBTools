from typing import Iterator

from pcb.geometry import XY

from .base import StitchingPattern
from .points import BBoxNm, iter_grid_points


class RectangularPattern(StitchingPattern):

    def points(self, bbox: BBoxNm, step_nm: int) -> Iterator[XY]:
        yield from iter_grid_points(bbox, step_nm)
