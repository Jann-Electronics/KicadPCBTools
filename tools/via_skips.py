"""Why a via tool leaves a spot without via."""
from enum import Enum


class Skip(Enum):
    ITEM = "item"
    EDGE = "edge"
    NO_COPPER = "noCopper"
    ONE_LAYER = "oneLayer"
    PAIR = "pair"
    EXISTING_VIA = "existingVia"
    NEW_VIA = "newVia"
    OTHER_ZONE = "otherZone"


# In the order they are listed.
SKIPPED = {
    Skip.ITEM: "On or too close to pads, tracks, vias of other nets, drawings, rule areas or the board edge.",
    Skip.EDGE: "The via would stick out of the copper.",
    Skip.NO_COPPER: "The zone has no copper there. KiCad leaves it out around other items and under zones with priority.",
    Skip.ONE_LAYER: "The net has copper on fewer than two layers there, so the via would connect nothing.",
    Skip.PAIR: "Between the two tracks of a differential pair.",
    Skip.EXISTING_VIA: "There is already a via of the net closer than half the spacing.",
    Skip.NEW_VIA: "Another new via is too close.",
    Skip.OTHER_ZONE: "A zone of another net is in the way.",
}


def main_reason(reasons: dict[str, int]) -> Skip | None:
    # It is checked last: those spots only need the zone to be marked.
    if Skip.OTHER_ZONE.value in reasons:
        return Skip.OTHER_ZONE
    return Skip(max(reasons, key=reasons.get)) if reasons else None
