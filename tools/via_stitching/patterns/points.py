"""Candidate positions inside a bounding box, in nm."""
import math
from dataclasses import dataclass
from typing import Iterator

from shapely.geometry.base import BaseGeometry

from pcb.geometry import XY


@dataclass(frozen=True)
class BBoxNm:
    x_min: int
    y_min: int
    x_max: int
    y_max: int

    @classmethod
    def of(cls, geometry: BaseGeometry) -> "BBoxNm":
        x0, y0, x1, y1 = geometry.bounds
        return cls(int(math.floor(x0)), int(math.floor(y0)), int(math.ceil(x1)), int(math.ceil(y1)))

    def grown(self, margin: int) -> "BBoxNm":
        return BBoxNm(self.x_min - margin, self.y_min - margin, self.x_max + margin, self.y_max + margin)

    @property
    def center_x(self) -> int:
        return (self.x_min + self.x_max) // 2

    @property
    def center_y(self) -> int:
        return (self.y_min + self.y_max) // 2

    @property
    def width(self) -> int:
        return self.x_max - self.x_min

    @property
    def height(self) -> int:
        return self.y_max - self.y_min


def iter_grid_points(bbox: BBoxNm, step_nm: int) -> Iterator[XY]:
    if step_nm <= 0:
        return
    cx, cy = bbox.center_x, bbox.center_y
    nx = (bbox.width // 2) // step_nm
    ny = (bbox.height // 2) // step_nm
    for j in range(-ny, ny + 1):
        y = cy + j * step_nm
        for i in range(-nx, nx + 1):
            yield cx + i * step_nm, y


def iter_concentric_points(bbox: BBoxNm, step_nm: int) -> Iterator[XY]:
    if step_nm <= 0:
        return
    cx, cy = bbox.center_x, bbox.center_y
    max_radius = max(bbox.width, bbox.height)
    yield cx, cy
    r = step_nm
    while r <= max_radius:
        circumference = 2 * math.pi * r
        count = max(6, int(circumference // step_nm))
        for i in range(count):
            angle = 2 * math.pi * i / count
            yield int(cx + r * math.cos(angle)), int(cy + r * math.sin(angle))
        r += step_nm
