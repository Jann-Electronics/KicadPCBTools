# Via Stitching

Fills copper zones with stitching vias of one net, usually GND.

![Via Stitching fills the GND zone with a 1 mm grid](../images/via-stitching.png)

## How to use it

1. Choose the net in Fill > Net. Every zone of that net is filled. To fill only some of them, select those zones in KiCad.
2. Set the via size, the grid and the pattern. The preview shows the new vias and the ones already on the board, and the bottom line says how many will be placed and how many spots were skipped.
3. Press Place vias.

## Options

- **Copper diameter, drill diameter:** the size of each via. They cannot be smaller than the minimums of the board.
- **Clearance:** the space between a new via and copper of other nets. The tool uses the largest of this value, the clearance of the pad, footprint or net class it meets, and the board minimum.
- **Grid and pattern:** Rectangular places vias in rows and columns. Concentric places them in circles around the center of the zone.
- **Refill zones after placing:** refills the zones so the vias connect.

## Groups

Each placement goes into a KiCad group. The Groups tab lists them with their net and number of vias, and deletes a whole group in one step.

## Good to know

- Undo takes 2 Ctrl+Z in KiCad, plus 1 if the zones were refilled: KiCad needs the group in a separate commit.
- Custom rules in `.kicad_dru` are not evaluated, and changes in Board Setup count only after the project is saved.
- Rule areas that do not allow vias are respected.
