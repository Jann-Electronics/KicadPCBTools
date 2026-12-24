# Silkscreen Art

Draws labels and other silkscreen art with exact sizes: rectangles, circles, ellipses, polygons, lines, text and text cut out of a filled shape. It also imports drawings, such as a logo, from an SVG file. It works like a drawing app, on top of your board.

![Silkscreen Art builds a label from the pins of a 4-pin connector](../images/silkscreen-art.png)

## How to use it

1. Select a connector in KiCad and press Start from its pins. The label gets one text for each pin, from its net names, and a title with the reference. Or draw from scratch, import an SVG file, or start from a template.
2. Edit the texts in the panel, and the shapes in the drawing.
3. Click outside the drawing, or go back to KiCad. It is saved on the board by itself, and you can click it again at any time to change it.

## Each piece is a drawing

- Everything you draw is a drawing of its own in KiCad: a rectangle, a logo, a text. Click one to change it, right where it is.
- **Group:** select several and press Ctrl+G to make one drawing of them, which moves together. Double-click an item to change it on its own. Ctrl+Shift+G takes the group apart, and every item stays where it is.
- **Merge:** the toolbar button makes one shape of the selected ones that touch, with a single outline and the fill of the one behind. What was cut out is a hole in it. Lines are merged with their width, and the result is filled if the one behind is a line. Texts are not merged: they stay over it, in the same drawing. Its corners and sides can no longer be edited, and it can only be taken apart with Ctrl+Z, so group them if you may need them apart.
- What is cut out of a shape joins that shape by itself, and stays with it when you ungroup: alone it would not print anything. A shape that follows the length of a text joins it too.
- **Saving:** what is selected is not on the board yet. It is saved when you select something else, click outside it, go back to KiCad or open another tool. The bar at the bottom says if everything is on the board. Each save is one Ctrl+Z in KiCad.
- Labels and groups made with earlier versions open as one group. Nothing changes on the board until you change it.

## Drawing

- **Tools:** select, polygon, rectangle, circle or ellipse, line and text. Hold Shift for a circle or a square. The star button has ready shapes: triangle, hexagon, star, arrow, half circle, plus, minus and pin 1 dot. The grid sets the step; you can add your own grid steps.
- **Shapes:** drag a corner to move it, drag the round dot to round it (hold Shift for all corners), double-click a side to add a point. Corners can be rounded or chamfered, with typed sizes and angles.
- **Hatch:** any filled shape can be drawn with lines instead. Choose their width, space and angle, cross them, and leave the outline out.
- **Curves:** click a side to choose it, then drag the dot in its middle. It stops at straight and at half a circle. You can also type how far it curves.
- **Texts:** drag a corner or side to change the height. Choose the font, bold, and whether it is drawn or cut out of the shape behind it.
- **Keys:** Space or R turns 90 degrees, Shift+H and Shift+V mirror, F moves what is selected to the other side, Ctrl+C, Ctrl+V and Ctrl+D copy, paste and duplicate, Ctrl+G and Ctrl+Shift+G group and ungroup, Ctrl+Z undoes.
- **Mouse:** as in KiCad. Drag on empty space to select. With Shift, a click or a drag adds to the selection, and with Ctrl it adds or takes away. Drag with the right or middle button to move the view, right-click for the menu. With several selected, a right-click on one of them is for all. Where drawings overlap, a click takes the smallest one, no matter which was made first.
- While dragging, the drawing snaps to nearby pads, to the center of their component and to other drawings.

## Import an SVG

Press the import button in the toolbar, or right-click where it goes and choose SVG file here. On Windows you can also paste it with Ctrl+V: copy the drawing in a program that copies SVG, such as Inkscape, or copy the code of the SVG, or the file in the File Explorer. It becomes one more drawing: move it, turn it, mirror it, drag a corner to resize it (hold Shift to stretch it), and print it filled, hatched, as an outline or cut out of what is behind it.

- Silkscreen has one color. Everything that is not white prints, and white is a hole. A drawing that is all white prints too. Invert prints the background instead.
- Files in mm, cm, inches or points keep their real size if they fit on the board. The rest start with 10 mm on the longest side.
- Convert the texts to paths before you save the SVG. Texts, images, masks and effects are left out, and gradients print as a plain fill. The editor says what it left out.
- To use a logo in other boards, save it as a template for all projects.
- For PNG and JPG, use the Image Converter that comes with KiCad.

## Front and back

Front and Back choose the side you look at. F moves what is selected to the other side. It is mirrored so every item stays beside its pad, and the texts and imported drawings still read right. With nothing selected, F only looks at the other side.

## Cut around pads, silkscreen and the edge

The drawing is cut around pads and exposed copper (vias without solder mask and other openings in the mask), and around the silkscreen of the components with its references. It is also cut at the edge of the board, cutouts included: what is outside looks faint in the editor and does not reach KiCad. Each one can be turned off, and you choose the space left around all of them. So is the silkscreen drawn on the board, outside the components. The other drawings made with this tool are only cut around if you turn on Other drawings made here, which is off at first: without it, the editor only warns. Turn it on in the drawing that gives way, such as a background, and the other one stays whole. If both have it on, the one you are editing gives way. The inside of the letters of the other drawing is left free too, so they can still be read. You see the cut while you draw. It is on for new drawings, 0.2 mm; your last choice is used for the next ones, and each drawing keeps its own.

If you move a component, another drawing it is cut around, or the drawing in KiCad, the cut stays where it was. The editor looks for this each time it reads the board: the list marks those drawings with Old cut, and Cut again cuts them all around what is there now, as one Ctrl+Z in KiCad. The home page and Project Exporter say it too, without opening Silkscreen Art.

## Warnings

The editor checks the drawing while you draw. It only stops you if nothing would be printed, and says why.

- **Pads and exposed copper:** only if the cut is off. Silkscreen there is not printed. The components are named and the overlap is marked in red.
- **Other drawings:** two that overlap are a warning in the DRC of KiCad. The list marks them, and Group them joins them with a click: as a group there is no warning.
- **Other silkscreen:** that of the components and of the board if their cut is off.
- **Edge:** the part that is outside the board, if it is not cut there, or if the lines on Edge.Cuts do not close.
- **Small details:** lines and parts of an imported drawing under 0.15 mm, and texts under 0.8 mm. These are common limits; your manufacturer may have others.

## Templates

Select one or more drawings and save them as a template to use them again, with other texts or without any. It is placed as one group, and cut around the same things as when it was saved. Choose if it is kept for this project, next to it in `pcb_tools.json`, or for all your projects. Changing a template does not change what is already placed.

## Good to know

- Each drawing is one footprint with only silkscreen, left out of the BOM and the Pick and Place. It moves as one piece.
- The panel lists the drawings of the board. Click one there, in the drawing or in KiCad to select it. The design is stored inside it, so it survives turning, flipping and saving.
- If you close the window with something selected that was not saved, it is offered the next time you open the editor on that board. The board has to be saved in KiCad.
- What you do in KiCad with a drawing, such as moving or deleting it, is one more step in the editor: Ctrl+Z here undoes it too.
- A drawing does not follow its connector if you move the connector.
- In version 1.1.0 and older this tool was called Label Editor. Those versions cannot edit drawings with ellipses, curves or an imported SVG. They look and print the same.
- If a font is not installed, KiCad uses another one. The editor warns about it.
