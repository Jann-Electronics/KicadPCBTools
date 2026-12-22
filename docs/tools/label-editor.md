# Label Editor

Draws silkscreen labels with exact sizes: shapes, text and text cut out of a filled shape. It works like a drawing app, on top of your board.

![Label Editor builds a label from the pins of a 4-pin connector](../images/label-editor.png)

## How to use it

1. Select a connector in KiCad and press Start from its pins. The label gets one text for each pin, from its net names, and a title with the reference. Or draw from scratch, or start from a template.
2. Edit the texts in the panel, and the shapes in the drawing.
3. Press Place label. Later changes are sent with Update label.

## Drawing

- **Tools:** select, polygon, rectangle, line and text. The grid sets the step; you can add your own grid steps.
- **Shapes:** drag a corner to move it, drag the round dot to round it (hold Shift for all corners), double-click a side to add a point. Corners can be rounded or chamfered, with typed sizes and angles.
- **Texts:** drag a corner or side to change the height. Choose the font, bold, and whether it is drawn or cut out of the shape behind it.
- **Keys:** Space or R turns 90 degrees, Shift+H and Shift+V mirror, F moves the label to the other side, Ctrl+C, Ctrl+V and Ctrl+D copy, paste and duplicate, Ctrl+G and Ctrl+Shift+G group and ungroup, Ctrl+Z undoes.
- **Mouse:** as in KiCad. Drag on empty space to select, drag with the right or middle button to move the view, right-click for the menu.
- While dragging, the label snaps to nearby pads, to the center of their component and to other labels.

## Front and back

Front and Back, or F, move the whole label to the other side. The design is mirrored so every item stays beside its pad, and the texts still read right.

## Warnings

The editor checks the label while you draw. It never stops you from placing it.

- **Pads:** silkscreen over a pad is not printed. The components are named and the overlap is marked in red.
- **Other silkscreen:** drawings, references, loose texts and other labels.
- **Edge:** the part that is outside the board.
- **Small details:** lines under 0.15 mm and texts under 0.8 mm. These are common limits; your manufacturer may have others.

Vias are not checked, even if they are not covered with solder mask.

## Templates

Save a design as a template to use it again with other texts. Choose if it is kept for this project, next to it in `label_templates.json`, or for all your projects. Changing a template does not change labels already placed.

## Good to know

- Each label is one footprint with only silkscreen, left out of the BOM and the Pick and Place. It moves as one piece and one Ctrl+Z undoes it.
- Select a placed label in KiCad to edit it again. The design is stored inside it, so it survives turning, flipping and saving.
- If you close the window without placing a label, it is offered the next time you open the editor on that board. The board has to be saved in KiCad.
- A label does not follow its connector if you move the connector.
- If a font is not installed, KiCad uses another one. The editor warns about it.
