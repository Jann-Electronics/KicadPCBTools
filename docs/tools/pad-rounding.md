# Pad Rounding

Turns rectangular pads into rounded rectangles.

![Pad Rounding shows the rounded pads of the selected components](../images/pad-rounding.png)

## How to use it

1. Select components or pads, in KiCad or in the preview, or choose All pads on the board.
2. Set the corner size. The preview shows the result: bright pads change, dim ones stay. Zoom in to compare the corners.
3. Press Round pads.

In the preview, a click selects one pad, and a drag selects those with their center inside the rectangle. With Shift they are added to the selection, and with Ctrl they are added or taken away. A click on an empty place clears the selection. To move the view, drag with the middle or right button. It is the selection of KiCad, so what was selected there is replaced.

## Options

- **Corner size:** a percent of the shorter side. 50% gives round ends, 0% makes rounded pads square again. It is half of the roundness value in Eagle.
- **Limit the radius of large pads:** keeps big pads, such as thermal pads, from getting a huge radius.
- **Pads:** rectangular SMD pads, rectangular through-hole pads (usually pin 1), and pads that are already rounded. Below, a list says how many pads can't be rounded and why.
- **Refill zones afterwards:** all of them, only those the change touches, or none. It is the same choice in every tool, and it is remembered. It only shows if the board has zones.

## Good to know

- Rounding more adds no DRC errors. Rounding less makes the copper larger: the window says on how many pads before applying. Refill the zones and run the DRC.
- KiCad updates the teardrops by itself.
- Undo takes 1 Ctrl+Z, or 2 if the zones were refilled.
- Pads with a different shape on each layer are not changed.
- The groups inside a changed footprint are lost, because the whole footprint is written again. The items stay. Hatched drawings inside it lose their fill and dimensions are deleted. The window names those components first.
