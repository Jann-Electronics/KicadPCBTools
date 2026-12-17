from ..types import PatternKind
from .base import StitchingPattern
from .concentric import ConcentricPattern
from .rectangular import RectangularPattern


_REGISTRY: dict[PatternKind, type[StitchingPattern]] = {
    PatternKind.RECTANGULAR: RectangularPattern,
    PatternKind.CONCENTRIC: ConcentricPattern,
}


def get_pattern(kind: PatternKind) -> StitchingPattern:
    cls = _REGISTRY.get(kind)
    if cls is None:
        raise ValueError(f"Unknown pattern: {kind}")
    return cls()


__all__ = ["StitchingPattern", "get_pattern"]
