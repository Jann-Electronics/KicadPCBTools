# Zone Corner Rounding

Rounds the corners of a copper zone, each with its own radius.

![Zone Corner Rounding sets a 1 mm radius on every corner of a zone](../images/zone-corner-rounding.png)

## How to use it

1. Select a copper zone in KiCad. It loads on its own; Load selected zone loads it again.
2. Type a radius in Radius for all and press Set all, or change the radius of each corner in the table. Uncheck a corner to leave it sharp, or double-click it in the preview.
3. Press Apply to zone. Remove rounding turns the rounded corners back into sharp ones.

## Options

- **Arc precision:** the maximum error of the arc, since a zone outline is made of points. A larger error uses fewer points.
- **Overlap fit:** when two arcs meet on one side, how much of the largest radius that fits is used. 90% leaves a short straight stretch between them.

## Good to know

- A corner whose radius does not fit is reduced and marked in Status.
- The fill of the zone is removed in the same commit, so one Ctrl+Z restores everything. Refill the zones after applying.
- A locked zone is refused, and hatch smoothing is asked about first, because the API loses both when it writes a zone.
- If the zone changed in KiCad after it was loaded, it is reloaded instead of overwritten.
