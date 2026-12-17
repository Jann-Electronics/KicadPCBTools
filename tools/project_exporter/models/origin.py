from dataclasses import dataclass

# Indexes of the origin list shown in the UI
ORIGIN_GRID = 0
ORIGIN_DRILL = 1
ORIGINS_VALUES = ["Grid origin", "Drill/Place file origin"]


@dataclass
class Coordinates:
    x: float
    y: float


@dataclass
class BoardOrigins:
    grid: Coordinates   # Grid origin
    drill: Coordinates  # Drill/place origin ("aux origin" in the KiCad API)
