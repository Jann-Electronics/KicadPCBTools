# Differential Pairs

Draws both tracks of a pair at once, from pad to pad, with the width and the gap of their net class. It snaps to the pads, changes layer with vias, and shows in red what is too close. Draw all the pairs you need and place them together. It also shows the pairs that are already routed, to change or delete them.

![Differential Pairs with three routed pairs, one of them being changed](../images/differential-pairs.png)

## How to use it

1. Click any marked pad. The tracks of both nets leave together and follow the pointer. The list on the left takes you to each pair.
2. Click to fix each corner. The tracks turn in steps of 45 degrees.
3. Press V to change layer. The pointer carries the two vias, and a click places them.
4. Click the marked pads at the other end to finish there. A dashed mark means that those pads are on another layer.
5. Click other pads to draw the next pair, as many as you need.
6. Press Place in KiCad. Nothing is written to the board before that, and everything goes in one step.

| | |
|---|---|
| V | Vias to the other layer. Again, to the next one, also if you just placed them. After the last layer, they go away. The layer buttons and the keys 1, 2, 3... choose one. |
| Enter, or a click on the last corner | Leaves the pair there. Click its last corner to go on, or end another one at its tips. It can be placed half way. |
| / | Changes how the pair leaves the pads. |
| Backspace | Goes one step back. |
| Esc | Takes the vias away from the pointer, or cancels what is being drawn. |
| Ctrl+Z, Ctrl+Y | Undo and redo what is drawn. |
| Click a drawn pair | Selects it, also beside its pads, to change its sizes or delete it. |
| Drag one of the tracks | Moves that straight piece of both tracks, or only of that one if N and P go on their own. It keeps its angle, and the pieces beside it follow. |
| Drag one of the vias, or the circle between them | Moves both. The tracks beside them follow, on the two layers. |
| Right-click one of the tracks | Opens a menu to split that piece in two, take a split away, separate N and P or bring them together, or delete the pair. |
| Click a corner | Chooses it. Then the arrows move it and Delete takes it away. |
| Delete | Takes away the chosen corner or vias, or the whole pair. |
| Drag the board, wheel | Moves the view and zooms, also while drawing. |

How the tracks open towards the pads and the vias is not drawn by hand, because those are farther apart than the pair.

N and P go together wherever there is room for it, also if that makes them a bit longer. Only when they would hardly be side by side, in a short way between pads that are far apart, each track goes straight to its own pad. While you draw, the plugin shows the better of both. To keep them together, click corners on the way: those are for the pair.

A drag never separates them or brings them together: that is your choice, in the menu of the right button. Separate N and P sends each track straight to its own pad, and then a drag moves only the one you hold. Bring N and P together makes them a pair again. It is not for ends more than 15 mm apart. In a pair with vias it is only for the part you click, and there the pieces that are still side by side move together.

Split a piece to move only one half: a small gap marks the split, in N and P. Drag one half and the other stays, joined to it at 45 degrees. Until then the pair does not change. Take the half back in line and they are one piece again. Splits are not sent to KiCad.

The piece that will move is marked when the pointer is over it. Pads and vias stay in their place. The tracks only go apart next to them, and the plugin chooses that way out while you drag, for the pair to be together as long as it can. It keeps the one on screen unless it does not fit or another one is clearly better. Drag one of those ways out to arrange them: both tracks move, and the pair closes closer to the pads or farther from them. Far from them, the track you hold leads, and the other one goes beside it where it fits, to be at the gap sooner. It stays like that when you move the piece after it, unless it does not fit anymore or touches something. Once the pair is on the board, the plugin chooses again. If only one track has the piece you hold, the other one goes beside it. Hold Shift to move only one way out. A piece stops where it does not fit anymore. Close to being in line with another one, it snaps to it and both become one. The small steps left in the rest of that part join by themselves while you drag. What you drag does not go around what is in the middle: it stays where you leave it, and turns red if it is too close.

What is drawn and not placed is kept in the project, in `pcb_tools.json`. It is there after closing the window.

## Pairs already routed

They are in the list as In KiCad, and in the drawing in the colors of N and P. Click one to see its lengths and their difference.

- **Change it:** drag one of its tracks or its vias, or type another width or gap. It keeps the sizes it had. To go on with one left half way, click its last corner.
- **Delete it:** press Delete. It goes away from the drawing and stays in the list as Deleted. Its pads can be drawn again.
- **Go back:** Ctrl+Z, Keep the one in KiCad, or Do not delete it. Reload board does it with all of them, and keeps the new ones you drew.

Nothing changes in KiCad until you press Apply to KiCad. What is new, changed and deleted goes in one step.

Dragging a track only moves that piece and those beside it. Any other change draws the pair again with straight tracks in steps of 45 degrees, up to the next vias. The rest stays exactly as it was. If it can lose its curves, its meanders or its different widths, or if its tracks go far apart and would be brought together, the plugin says so when you select it, before you change it.

A pair whose tracks branch, or whose N and P do not go together in a long way, can be seen and deleted but not dragged. The plugin says why. The ground vias beside a pair always stay: move or delete them in KiCad.

If you change or delete those tracks in KiCad meanwhile, what you did with them here is discarded, and the plugin tells you.

## Vias

What you placed stays as it is. If the pointer is too close to it for the pair to open, the vias wait a bit ahead, where they fit. They stay across the pair and only turn if it changes direction or they do not fit.

The size comes from the net class. They are through vias, measured against the copper of every layer. The pair opens only what they need: the clearance, the distance between holes, or the via gap of the net class.

**A via of GND beside each one** gives the return current a way to change layer too. It matters in fast pairs, such as USB or Ethernet. It appears when the board has ground zones on several layers. If one does not fit straight beside, it looks around, and the line below says how many do not fit.

## What is too close

The pair goes around what is in the middle, through the corners you fixed. If N and P are mixed, as in a USB-C connector, each one goes on its own track. What follows the pointer takes the short way. If only a long detour gets to the pads, it stops as close as it can and the plugin says so: click there and go on with your own corners.

If there is no way on that layer, the part that breaks a clearance turns red, and the line below says what it is close to: something on the board, or another pair that is drawn. It does not stop you: the button changes to Place anyway.

## Suggest a route

The plugin can look for the route. It is optional: choose a pair in the list and press Suggest a route. It stays on one layer and keeps away from what is drawn. Use this route adds it to the drawing, to be placed with the rest. From and To change its ends. Drag the route to make it go through a point; a click on a point takes it away.

It tries first the simplest one, straight with an opening at each end, and looks for another way if that does not fit. It proposes:

- **Even lengths:** the smallest difference between both tracks. It only appears when it improves on the next one.
- **Side by side:** the best balance between going together and not going around.
- **Separate tracks:** each track on its own, straight to its pad. They do not work as a pair, and the plugin says so. It only appears when going side by side does not fit or takes a long detour, and it cannot be dragged.

Each one says the length of both tracks, their difference, and how much of the way they go side by side.

## Options

- **Width and gap:** they come from the net class. Another value can be typed for each layer. Below the minimums of the board there is a warning.
- **Refill zones afterwards:** the zones open around the new tracks, and fill where there were others. All of them, only those the change touches, or none. It is the same choice in every tool, and it is remembered.

If there is no route, the red mark shows the closest the pair gets, or the ends it cannot leave. Move what is there, choose another layer, or draw it by hand with vias.

## Good to know

- The pair is known by the names of its nets, ending in `+` and `-`, or in `P` and `N`.
- The pads already joined are not marked. Delete what joins them to draw it again.
- It keeps the clearance of the net classes, pads and board, the distance to holes and edges, and the areas that do not allow tracks. Of the custom rules of the board (`.kicad_dru`), it reads the distance to holes. With custom rules about anything else, run the DRC after placing.
- The board is read again when you place the pair. If something new is too close, it is not placed and you see it in red.
- Undo takes 1 Ctrl+Z, plus 1 if the zones were refilled.
