# Via Stitching

Fills copper zones with stitching vias of one net, usually GND.

![Via Stitching fills the GND zone with a 1 mm grid](../images/via-stitching.png)

## How to use it

1. Choose the net. All its zones are filled.
2. Set the via size, the grid and the pattern. The preview shows the new vias and the ones already on the board, and the bottom line says how many will be placed and how many spots were skipped.
3. Press Place vias.

Open Advanced to choose the zones, let vias cross zones of other nets, and change the pattern, the extra clearance or the refill. While it is closed, a line says if a zone gets no vias, and the button counts the advanced options that are not the usual ones, except the refill: they still apply.

## Options

- **Copper diameter, drill diameter:** the size of each via. They cannot be smaller than the minimums of the board.
- **Extra clearance,** in Advanced: the vias always keep the clearance the board asks for: the largest of the board minimum and the one of the pad, footprint or net class. This is added to it, to keep them farther from the copper of other nets.
- **Area or Edge:** Area fills the zones. Edge places one row along the outer edge of each zone, or of the board where the zone reaches it, with a via in each corner. To have both, place the edge first and then the area: the grid skips the spots next to a via.
- **Spacing, distance to edge,** in Edge: the spacing is the most two vias are apart; each side is divided evenly. The distance goes from the edge to the copper of the via. A spot taken by a pad or a track moves a little along the edge.
- **Check against a frequency:** warns if the vias are farther apart than a twentieth of the wavelength inside the board, a common rule. It is a maximum: closer vias also work. It never changes the value nor stops you. For digital signals, take the frequency of the edges, about 0.35 divided by the rise time.
- **Grid and pattern,** in Area: Rectangular places vias in rows and columns. Concentric places them in circles around the center of the zone. A spot closer than half the grid to a via of the same net is skipped, so a zone that is already filled only gets more vias with a smaller grid.
- **Refill zones afterwards:** for the vias to connect: all of them, only those the change touches, or none. It is the same choice in every tool, and it is remembered.

## Zones, in Advanced

- **Zones to stitch:** the zones of the net, each with its filled copper area, all its layers together, and the vias it will get. They are all marked at first. Clear one in the list, or with a click on the preview. A cleared zone is not filled, but it still connects the vias of the marked ones: a via goes through the whole board, so where both overlap there are vias. To keep an area free, draw a rule area that does not allow vias.
- **Place vias anyway:** appears in a zone with copper on only one layer. Its vias connect nothing, and the DRC of KiCad reports them as dangling until another layer has copper of the net.
- **Other nets in the way:** each zone shows how many vias it blocks. They all block until marked. Mark one when the vias have to cross it, such as a full power plane, or a zone on the front that covers a GND plane inside. KiCad leaves a gap around each via when the zones are refilled.

The zones that block vias have a dashed orange outline in the preview. Point at a zone in the list to see it there.

## Why a zone gets no vias

The list says it under each zone; open the message to see what to do. "Why spots are skipped", at the end of the panel, counts every reason.

- **Only one layer:** a stitching via joins copper of the net on two layers or more. Draw a zone of the net on another layer.
- **Not filled:** without the fill there is no copper to connect. Press B in KiCad, then Reload board.
- **Zones of other nets in the way:** mark the ones the vias can go through.
- **No room:** pads, tracks, the board edge or a copper too narrow for the via. Use a smaller via or less extra clearance.
- **It already has them:** use a smaller grid to add more.

## Groups

Each placement goes into a KiCad group. The list shows the ones made with this tool.

- **Edit** loads the options of the group. Change the grid, the via, the net or the zones, check the preview, and press Replace group. Cancel edit leaves the group as it was.
- **Delete** removes the whole group in one step.

The options of each group are kept in `pcb_tools.json`, next to the board. A group made before its options were kept can be edited too, but only its net and via size are loaded.

## Good to know

- Edge does not follow the cutouts inside the board.
- Zones that overlap share one grid. In a small or narrow area the rectangular grid moves up to half a step to fit more vias.
- Vias always go through the whole board: blind and buried vias are not made.
- Vias are not placed on pads, because the solder can run down an open hole.
- Undo takes 2 Ctrl+Z in KiCad, plus 1 if the zones were refilled: KiCad needs the group in a separate commit.
- Custom rules in `.kicad_dru` are not evaluated, and changes in Board Setup count only after the project is saved.
- The last values used come back the next time the window is opened, except the net and the zones.
- Rule areas that do not allow vias are respected.
