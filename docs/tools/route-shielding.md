# Route Shielding

Lines a track with vias of a net you choose, usually GND, on one or both sides. It follows straight segments, arcs and corners.

![Route Shielding places a row of vias on each side of a track](../images/route-shielding.png)

## How to use it

1. Select the track in KiCad. Selecting the whole route (press U in KiCad) gives a continuous wall.
2. Choose the net of the vias, the pitch and the gap from the track to the vias.
3. Choose Left, Right or Both. Left and right follow the direction of the route, which the preview marks with arrows.
4. Press Place vias.

## Options

- **Pitch:** the distance between two vias, in a straight line. The wall turns around the corners without openings. Check against a frequency works as in [Via Stitching](via-stitching.md).
- **Gap, track to via:** the distance from the edge of the track to the edge of the via.
- **Extra clearance,** in Advanced: the vias always keep the clearance the board asks for. This is added to it, to keep them farther from the copper of other nets. The gap to the shielded track does not change.
- **Copper diameter, drill diameter, refill:** as in [Via Stitching](via-stitching.md).
- **Other nets in the way,** in Advanced: zones of other nets block the vias until marked, as in Via Stitching. The preview outlines the ones that block.

## Vias without a zone

The vias are placed with the net you choose, whether it has zones there or not, so the zones can be drawn later. The screen says how many have no copper of the net on two layers yet: until they do, they connect nothing and the DRC of KiCad reports them as dangling.

## Groups

Placed vias go into a group. Edit loads its options and its tracks, whatever is selected in KiCad. To move the wall to another route, select it and press Use the tracks selected in KiCad. The options are kept in `pcb_tools.json`, next to the board. A group made before its options were kept only keeps its net and via size, and uses the selected tracks.

If the track moves, gets another width or is routed somewhere else, the group says how many of its vias no longer keep their gap to it, here and on the home page. Edit the group and place it again. Vias that you move by hand do not count.

If the route gets longer than what was shielded, the group says how many mm have no vias beside them. Edit includes the new tracks, and Leave them out takes them away again.

## Good to know

- With both tracks of a differential pair selected, no via goes between them. The pair is known by the names of its nets, ending in `+` and `-`, or in `_P` and `_N`.
- A spot closer than half the pitch to a via of the same net is skipped, so another pitch does not mix with the vias already placed. To change the pitch, edit the group.
- "Why spots are skipped", in Advanced, counts every reason.
- The last values used come back the next time the window is opened, except the net and the zones.
- Undo takes 2 Ctrl+Z, plus 1 if the zones were refilled.
