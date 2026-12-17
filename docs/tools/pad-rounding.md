# Pad Rounding

Turns rectangular pads into rounded rectangles.

![Pad Rounding shows the rounded pads of the selected components](../images/pad-rounding.png)

## How to use it

1. Select components or pads in KiCad, or choose All pads on the board.
2. Set the corner size. The preview shows the result: bright pads change, dim ones stay. Zoom in to compare the corners.
3. Press Round pads.

## Options

- **Corner size:** a percent of the shorter side. 50% gives round ends, 0% makes rounded pads square again. It is half of the roundness value in Eagle.
- **Limit the radius of large pads:** keeps big pads, such as thermal pads, from getting a huge radius.
- **Pads:** rectangular SMD pads, rectangular through-hole pads (usually pin 1), and pads that are already rounded.

## Good to know

- Rounding more adds no DRC errors. Rounding less makes the copper larger, so refill the zones and run the DRC.
- Pads with a different shape on each layer are not changed.
- The groups inside a changed footprint are lost, because the whole footprint is written again.
