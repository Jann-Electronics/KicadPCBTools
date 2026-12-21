# Route Shielding

Lines a track with vias of a net you choose, usually GND, on one or both sides. It follows straight segments and arcs.

![Route Shielding places a row of vias on each side of a track](../images/route-shielding.png)

## How to use it

1. Select the track in KiCad. Selecting the whole route (press U in KiCad) gives a continuous wall.
2. Choose the net of the vias, the pitch along the track and the gap from the track to the vias.
3. Choose Left, Right or Both. Left and right follow the direction of the route, which the preview marks with arrows.
4. Press Place vias.

## Options

- **Copper diameter, drill diameter, clearance:** as in [Via Stitching](via-stitching.md).
- **Pitch along track:** the distance between two vias of the same wall.
- **Gap, track to via:** the distance from the edge of the track to the edge of the via.
- **Refill zones after placing:** as in Via Stitching.
- **Allow vias through inner planes of other nets:** off by default. On the front and the back, zones of other nets always block.

## Good to know

- The last values used come back the next time the window is opened, except the net.
- Spots where a via does not fit, such as next to pads, other tracks, zones of other nets, keepouts or the board edge, are skipped and counted.
- Placed vias go into a group, listed on the same screen. They can be deleted, not edited. Undo takes 2 Ctrl+Z, plus 1 if the zones were refilled.
