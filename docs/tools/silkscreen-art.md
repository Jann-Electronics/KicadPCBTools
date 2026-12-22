# Silkscreen Art

Draws labels and other silkscreen art with exact sizes: rectangles, circles, ellipses, polygons, lines, text and text cut out of a filled shape. It also imports drawings, such as a logo, from an SVG file. It works like a drawing app, on top of your board.

![Silkscreen Art builds a label from the pins of a 4-pin connector](../images/silkscreen-art.png)

## How to use it

1. Select a connector in KiCad and press Start from its pins. The label gets one text for each pin, from its net names, and a title with the reference. Or draw from scratch, import an SVG file, or start from a template.
2. Edit the texts in the panel, and the shapes in the drawing.
3. Press Place drawing. Later changes are sent with Update drawing.

## Drawing

- **Tools:** select, polygon, rectangle, circle or ellipse, line and text. Hold Shift for a circle or a square. The star button has ready shapes: triangle, hexagon, star, arrow, half circle, plus, minus and pin 1 dot. The grid sets the step; you can add your own grid steps.
- **Shapes:** drag a corner to move it, drag the round dot to round it (hold Shift for all corners), double-click a side to add a point. Corners can be rounded or chamfered, with typed sizes and angles.
- **Hatch:** any filled shape can be drawn with lines instead. Choose their width, space and angle, cross them, and leave the outline out.
- **Curves:** click a side to choose it, then drag the dot in its middle. It stops at straight and at half a circle. You can also type how far it curves.
- **Texts:** drag a corner or side to change the height. Choose the font, bold, and whether it is drawn or cut out of the shape behind it.
- **Keys:** Space or R turns 90 degrees, Shift+H and Shift+V mirror, F moves the drawing to the other side, Ctrl+C, Ctrl+V and Ctrl+D copy, paste and duplicate, Ctrl+G and Ctrl+Shift+G group and ungroup, Ctrl+Z undoes.
- **Mouse:** as in KiCad. Drag on empty space to select, drag with the right or middle button to move the view, right-click for the menu.
- While dragging, the drawing snaps to nearby pads, to the center of their component and to other drawings.

## Import an SVG

Press the import button in the toolbar, or right-click where it goes and choose SVG file here. On Windows you can also paste it with Ctrl+V: copy the drawing in a program that copies SVG, such as Inkscape, or copy the code of the SVG, or the file in the File Explorer. It becomes one more item: move it, turn it, mirror it, drag a corner to resize it (hold Shift to stretch it), and print it filled, hatched, as an outline or cut out of what is behind it.

- Silkscreen has one color. Everything that is not white prints, and white is a hole. A drawing that is all white prints too. Invert prints the background instead.
- Files in mm, cm, inches or points keep their real size if they fit on the board. The rest start with 10 mm on the longest side.
- Convert the texts to paths before you save the SVG. Texts, images, masks and effects are left out, and gradients print as a plain fill. The editor says what it left out.
- To use a logo in other boards, save it as a template for all projects.
- For PNG and JPG, use the Image Converter that comes with KiCad.

## Front and back

Front and Back, or F, move the whole drawing to the other side. It is mirrored so every item stays beside its pad, and the texts and imported drawings still read right.

## Cut around pads, silkscreen and the edge

The drawing is cut around pads and exposed copper (vias without solder mask and other openings in the mask), and around the silkscreen of the components with its references. It is also cut at the edge of the board, cutouts included: what is outside looks faint in the editor and does not reach KiCad. Each one can be turned off, and you choose the space left around all of them. So is the silkscreen drawn on the board, outside the components. Other drawings placed with this tool are not cut around: the editor only warns. You see the cut while you draw. It is on for new drawings, 0.2 mm; your last choice is used for the next ones, and each drawing keeps its own.

If you move a component after placing the drawing, open the drawing and press Update drawing to cut it again.

## Warnings

The editor checks the drawing while you draw. It never stops you from placing it.

- **Pads and exposed copper:** only if the cut is off. Silkscreen there is not printed. The components are named and the overlap is marked in red.
- **Other silkscreen:** other placed drawings, and that of the components and of the board if their cut is off.
- **Edge:** the part that is outside the board, if it is not cut there, or if the lines on Edge.Cuts do not close.
- **Small details:** lines and parts of an imported drawing under 0.15 mm, and texts under 0.8 mm. These are common limits; your manufacturer may have others.

## Templates

Save a design as a template to use it again with other texts. Choose if it is kept for this project, next to it in `label_templates.json`, or for all your projects. Changing a template does not change what is already placed.

## Good to know

- Each drawing is one footprint with only silkscreen, left out of the BOM and the Pick and Place. It moves as one piece and one Ctrl+Z undoes it.
- The panel lists the drawings of the board. Click one there, in the drawing or in KiCad to select it, then press Edit or Delete. Double-click also edits it. The design is stored inside it, so it survives turning, flipping and saving.
- If you close the window without placing a drawing, it is offered the next time you open the editor on that board. The board has to be saved in KiCad.
- A drawing does not follow its connector if you move the connector.
- In version 1.1.0 and older this tool was called Label Editor. Those versions cannot edit drawings with ellipses, curves or an imported SVG. They look and print the same.
- If a font is not installed, KiCad uses another one. The editor warns about it.
