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
| V | Vias to the other layer. Again, to the next one. The layer buttons and the keys 1, 2, 3... choose one. |
| Enter, or a click on the last corner | Leaves the pair there. Click its last corner to go on, or end another one at its tips. It can be placed half way. |
| Backspace | Goes one step back. |
| Esc | Takes the vias away from the pointer, or cancels what is being drawn. |
| Ctrl+Z, Ctrl+Y | Undo and redo what is drawn. |
| Click a drawn pair | Selects it, to change its sizes or delete it. |
| Drag a corner, the vias or the pair | Moves it. Dragging the pair makes a new corner. |
| Delete | Takes away the chosen corner or vias, or the whole pair. |
| Drag the board, wheel | Moves the view and zooms, also while drawing. |

How the tracks open towards the pads and the vias is not drawn by hand, because those are farther apart than the pair.

What is drawn and not placed is kept in the project, in `pcb_tools.json`. It is there after closing the window.

## Pairs already routed

They are in the list as In KiCad, and in the drawing in the colors of N and P. Click one to see its lengths and their difference.

- **Change it:** drag the track, a corner or its vias, or type another width or gap. It keeps the sizes it had. To go on with one left half way, click its last corner.
- **Delete it:** press Delete. It is seen dashed, and its pads can be drawn again.
- **Go back:** Ctrl+Z, Keep the one in KiCad, or Do not delete it. Reload board does it with all of them, and keeps the new ones you drew.

Nothing changes in KiCad until you press Apply to KiCad. What is new, changed and deleted goes in one step.

What you change is drawn again with straight tracks in steps of 45 degrees, up to the next vias. The rest stays exactly as it was. If it can lose its curves, its meanders or its different widths, or if its tracks go far apart and would be brought together, the plugin says so when you select it, before you change it.

A pair whose tracks branch, or whose N and P do not go together, can be seen and deleted but not dragged. The plugin says why. The ground vias beside a pair always stay: move or delete them in KiCad.

If you change or delete those tracks in KiCad meanwhile, what you did with them here is discarded, and the plugin tells you.

## Vias

The size comes from the net class. They are through vias, measured against the copper of every layer. The pair opens only what they need: the clearance, the distance between holes, or the via gap of the net class.

**A via of GND beside each one** gives the return current a way to change layer too. It matters in fast pairs, such as USB or Ethernet. It appears when the board has ground zones on several layers. If one does not fit straight beside, it looks around, and the line below says how many do not fit.

## What is too close

The pair goes around what is in the middle, through the corners you fixed. If N and P are mixed, as in a USB-C connector, each one goes on its own track. If there is no way on that layer, the part that breaks a clearance turns red, and the line below says what it is close to: something on the board, or another pair that is drawn. It does not stop you: the button changes to Place anyway.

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
