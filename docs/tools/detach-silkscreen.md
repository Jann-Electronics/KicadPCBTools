# Detach Silkscreen

Moves the default silkscreen of components onto the board as drawings you can edit, or deletes it.

![Detach Silkscreen shows which drawings move to the board](../images/detach-silkscreen.png)

## How to use it

1. Select components in KiCad, or choose All components on the board.
2. Keep an editable copy on the board moves the drawings out of the components. Uncheck it to delete them.
3. Check the preview: yellow drawings become editable on the board, gray ones stay in the component.
4. Press Move to board. One Ctrl+Z in KiCad undoes it.

## Good to know

- The drawings stay in the same place but no longer belong to the component: if you move it, they do not follow.
- References and texts with variables, such as `${REFERENCE}`, stay in the component.
- Pin 1 and polarity marks are part of the silkscreen, so they move or are deleted with it.
- Logos and other footprints without pads change only when you select them.
- If Update Footprints from Library brings the silkscreen back, running the tool again deletes it without making a second copy.
- The groups inside a changed footprint are lost, because the whole footprint is written again.
