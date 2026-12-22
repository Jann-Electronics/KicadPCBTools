# Detach Silkscreen

Moves the default silkscreen of components onto the board as drawings you can edit, or deletes it.

![Detach Silkscreen shows which drawings move to the board](../images/detach-silkscreen.png)

## How to use it

1. Select components in KiCad, or choose All components on the board.
2. Keep an editable copy on the board moves the drawings out of the components. Uncheck it to delete them.
3. Check the preview: yellow drawings become editable on the board, gray ones stay in the component.
4. Press Move to board. One Ctrl+Z in KiCad undoes it, or two if the drawings were grouped.

## Options

- **Group the drawings of each component:** makes a KiCad group for each component with more than one drawing, such as `U1 silkscreen`. It is selected and moved as one; double-click it to edit one drawing. The choice is remembered.
- **What stays in the components:** a list that says how many things do not move and why.

## Good to know

- The drawings stay in the same place but no longer belong to the component: if you move it, they do not follow.
- References and texts with variables, such as `${REFERENCE}`, stay in the component.
- Text boxes, dimensions and barcodes stay in the component: a copy would not look the same.
- Components with hatched drawings or dimensions are not changed: KiCad would empty the hatches and delete the dimensions.
- Pin 1 and polarity marks are part of the silkscreen, so they move or are deleted with it.
- Logos and other footprints without pads change only when you select them.
- If Update Footprints from Library brings the silkscreen back, running the tool again deletes it without making a second copy.
- The groups inside a changed footprint are lost, because the whole footprint is written again. The window names those components first. The items stay.
