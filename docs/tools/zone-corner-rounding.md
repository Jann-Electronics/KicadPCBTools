# Zone Corner Rounding

Rounds the corners of a copper zone, each with its own radius.

![Zone Corner Rounding sets a 1 mm radius on every corner of a zone](../images/zone-corner-rounding.png)

## How to use it

1. Select a copper zone in KiCad. It loads on its own; Load selected zone loads it again.
2. Type a radius and press Set all, or change the radius of each corner in the table. To change several at once, select them with Ctrl+click or Shift+click, in the table or in the preview, or with Shift+drag around them in the preview. Then press Set selected, or change one of them: the others follow. Uncheck a corner to leave it sharp, or double-click it in the preview.
3. Press Apply to zone. Remove rounding turns the rounded corners back into sharp ones.

## Options

- **Arc precision:** the maximum error of the arc, since a zone outline is made of points. A larger error uses fewer points.
- **Overlap fit:** when two arcs meet on one side, how much of the largest radius that fits is used. 90% leaves a short straight stretch between them.
- **Refill zones afterwards:** all of them, only those the change touches, or none. It is the same choice in every tool, and it is remembered.

## Good to know

- A corner whose radius does not fit is reduced and marked in Status. The same happens if the arc would cut through another side or a hole.
- The holes of a zone are drawn, but keep their corners.
- Zones are rounded one at a time. With several selected, the first one is loaded.
- Undo takes 1 Ctrl+Z, or 2 if the zones were refilled.
- The last radius and precision come back the next time the window is opened.
- A locked zone is refused, and hatch smoothing is asked about first, because the API loses both when it writes a zone.
- If the zone changed in KiCad after it was loaded, it is reloaded instead of overwritten.
