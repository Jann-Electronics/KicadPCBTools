# Board Rotate

Turns the whole board so that any side is level, and turns it back later. KiCad routes at 0, 45 and 90 degrees, so a slanted side of a hexagonal or triangular board is hard to follow. Level that side, route it, and go back home.

![Board Rotate previews the board turned 30 degrees around a component](../images/board-rotate.png)

## How to use it

1. Click a side of the board in the preview to level it, or type an angle from home.
2. Choose the turning point in Around: board center, grid origin, drill origin, a component, a pad, a corner, the middle of a side or a free point. In the preview, click a pad to choose it, or click between the pads of a component to choose its center. With Component or Pad in the list, the next click only takes one of those. For the other places, drag the cross.
3. Press Turn board. The whole turn is one Ctrl+Z in KiCad.
4. To come back, choose Home in Views. The board returns to the same place, whatever points you turned it around.

## Views and home

- Give the current angle a name, such as "USB side", to come back to it later.
- Set as home makes the current position the 0 degree position.
- Home and views are saved next to the project in `pcb_tools.json`. The file of the SlimeKi Board Rotate plugin is read if there is one.

## Good to know

- The angle is not stored: it comes from the orientation of the components. A Ctrl+Z in KiCad cannot leave it wrong.
- It does not turn a board with length tuning patterns, because the API cannot see them and they would be left behind. Ungroup them in KiCad first: the tracks stay, but they can no longer be tuned as a pattern.
- It does not turn a board with tilted text boxes, because the API would break them. At 90 or 180 degrees they are fine.
- Tables, barcodes and reference points do not move, also inside components. Text boxes and images move without tilting. The screen lists what will not turn well before you apply.
- Shapes with hatch fill lose it, and going back home does not restore it.
- DRC exclusions do not turn: the violations can show again, and after going home some may have to be excluded again.
- Zone locks, hatch smoothing, and groups and dimensions inside footprints are lost.
- A rectangle turned to an angle that is not square becomes a polygon, as in KiCad.
- Turn the board back to home before you export Gerbers or Pick and Place files. Project Exporter warns when it is turned.
