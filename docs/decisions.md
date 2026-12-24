# Decisions and status

PCB Tools joins eight earlier plugins: Via Stitching, Route Shielding, Zone Corner Rounding, Pad Rounding, Toggle References, Fabrication Exporter, SlimeKi Board Rotate and SlimeKi Project Export. Tested on 2026-12-24 with KiCad 10.0.9 on Windows 11.

Each point below is a decision that should not be reverted without reading why it was made.

## Install

- `--no-binary proxy_tools` in `requirements.txt`: KiCad installs with `--only-binary :all:`, and that package, which pywebview needs, has no wheel. Without that line the plugin does not install.
- `web/` ships built: KiCad does not run npm.
- The identifier is `com.jannelectronics.pcb-tools`. KiCad's official repository asks for a domain the author controls, and with another identifier KiCad would treat it as a different plugin.
- The package is only for Windows until it is tested on Linux and macOS.

## Window

- KiCad stays usable while the window is open. That is why every operation reads the board again and keeps nothing it read.
- The window starts on top because it cannot be a child of KiCad, which is another process. The padlock turns that off, and the choice is kept for all the projects.
- What is common to all the tools is in one bar, on every screen, and is not repeated inside them.
- Import from another project always goes to the home page first: a tool in use would keep what it had read and could write it over what was imported.
- A bug is reported in the browser, with the form of the repository. GitHub does not take images from its API, and sending the report from here would need an account or a token inside the plugin.
- Closing the window during a write waits for it to finish. Cutting it would leave a commit open in KiCad.
- Commands go in a queue, because the connection serves one request at a time. Polls use another connection with a short timeout. What does not use KiCad has its own queue: Differential Pairs checks what is drawn while the board is read, against the one from before.
- Screens keep their values when you switch tools. They reset only when KiCad switches to another board.
- Losing the selection never widens the scope to the whole board.
- What is selected in a preview is selected in KiCad. There is a single selection, and it can be changed on both sides.
- The previews of Zone Corner Rounding and of the via tools are computed in Python, so they match what is written.
- Which zones are refilled is one choice for all the tools: all, only those within 2 mm of the change or their own clearance, or none. Project Exporter keeps its own, because it protects what is sent to be made.
- Up to 1.1.0 each tool had its own choice. If one was off, none is refilled after updating, because refilling without asking changes the board. The home page says so until something is chosen.
- The API of KiCad 10 refuses to refill some zones only. They are selected, filled with the action of KiCad for that, and the selection of the user is given back.
- The About button shows the version of `ui/package.json`, written in `web/` when it is built. `packaging/build.py` stops if it is not the one of the package.
- The via preview does keep the board it read, because it is recalculated on every change. Placing vias always reads it again, and drops the one that was kept.
- If KiCad is busy, as it can be after a refill, the via preview tries again for 10 s. If it still fails, it says so and removes the drawing: the old one would hide the new vias.
- The last options of the via tools are kept in the plugin settings, without the net or the zones, and raised to the minimums of the open board.
- If reading the board takes more than 1.5 s, the preview does not read it again on its own when you come back to the window: there is Reload board.

## Warnings

- Each tool says what it made that the board no longer agrees with, wherever the change was made: old cuts and overlaps, tracks and classes that left their profile, shields away from their track, vias that join fewer than two layers, and a turned board. The DRC is still needed: clearances are not checked here.
- They are on the home page, the sidebar and Project Exporter, and they never stop anything.
- The board is reviewed when it opens, when you come back to the window or change of tool, and after each operation, never in a poll. If it takes more than 3 s, only where the warnings are listed and after an operation. A board of 900 tracks and 1000 vias takes about 1.5 s.
- A shield is right if its vias have any track of another net at their gap, and not only the tracks it was made with: a new route has other ids.
- Where each via of a shield was placed is kept in `pcb_tools.json`. A via that is not there any more was moved by hand, on purpose, and gives no warning. The group is compared as a whole, so turning or flipping the board moves no via.
- How much of the shielded nets had no vias beside it is kept too. If it grows by more than the pitch, the route got longer. What was left out on purpose does not count, and a via deleted by hand still covers its place.
- Shields from before this are remembered the first time they are reviewed, except their vias that are already wrong. Nobody knows what they left out on purpose, so all of it is said until it is ignored.
- An ignored warning comes back when what it is about changes, even if the count is the same: the cut a drawing would have, what two drawings share, the gap of the vias. What is ignored is kept in the plugin settings, for each board.

## Project file

- All the tools keep their data in `pcb_tools.json`, next to the project, with a section for each one. Not in the `.kicad_pro`: KiCad deletes from it what it does not know.
- Up to 1.1.0 there were eight files. A section that is missing is read from its old file, which is never changed or deleted. Earlier versions do not see the new file.
- If the file is damaged nothing is written to it, and each tool says so. One damaged file stops every tool: that is the price of having only one.
- Import from another project replaces the outputs, the BOM and the Pick and Place, and adds profiles, templates and views without touching the ones there. What replaces starts unchecked.
- Groups of vias and the home of Board Rotate are not imported: they hold ids of the items of one board.
- After an import, only the screens of those tools start again. The others keep their typed values.

## Reading

- Footprints and groups are read as protos (`pcb/footprints.py`): the kipy wrapper fails on types it does not know, such as reference points.

## Writing

- `begin_commit` carries the document (`pcb/commits.py`). The one in kipy 0.8.0 does not, and KiCad rejects it when the schematic editor is open.
- The via group goes in a separate commit: KiCad 10 rejects a group whose vias are created in the same commit. Undoing takes 2 Ctrl+Z, plus 1 if the zones were refilled.
- The state of every created item is checked: kipy's `create_items` ignores rejections.
- Reading, planning and writing are separate. Cancelling before writing leaves the board untouched.

## Rules and geometry

- The board minimums come from the `.kicad_pro`, because the API does not give them. A change in Board Setup that is not saved is not seen.
- Custom rules (`.kicad_dru`) are not evaluated, except the distance to holes in Differential Pairs.
- Clearance is resolved by hand: pad, footprint and net class, with the board minimum as the floor.
- A pad with a drill and no copper only adds the drill circle. An empty polygon has NaN bounds.
- Rule areas without copper layers do not block vias.
- A spot closer than half the grid or the pitch to a via of the same net is skipped. With only the clearance, another spacing put new vias between the old ones.
- A zone that is not marked still counts as copper to connect to. Making it block left a small zone over a plane without any via.
- Zones that overlap share one grid: with one each, two zones of different size on two layers got twice the vias. The grid moves only where few vias fit, because every position is tried, and it ignores the vias of the net, or a second run would move away from the first.
- Route Shielding places vias whether their net has zones or not, because the zones are often drawn later. It only says how many are not connected yet. Pads do not count as a connection: vias never touch them.
- The pitch of a wall is the straight distance between its vias. Along the track, it left openings of almost twice the pitch outside the corners.
- The vias of a wall are placed 2 nm farther than the gap: with the gap equal to the clearance, rounding a position left some of them 1 nm too close.
- The via tools ask for an extra clearance and not for the whole one: a value below the board rule did nothing, without saying it.
- A row along the edge follows each zone and not their union, because the vias need the copper of two layers. Zones with almost the same edge share one row.
- Highlighting a group leaves the tracks selected in KiCad, because Route Shielding works on them.
- A zone with copper on one layer gets vias only if asked: they connect nothing and the DRC reports them.
- Zones of other nets block vias on every layer: each gap takes copper from a zone that is often carrying current. The user allows them one by one, because a ground plane inside can be covered by other nets on both sides.
- The options of each group are kept next to the board, to edit it later. Route Shielding also keeps the ids of the tracks: they survive a drag, but not a new route. Groups that are no longer on the board stay in the file, because Ctrl+Z can bring them back.
- Replacing a group deletes its vias in the same commit that creates the new ones.
- The inside of the outline of those zones blocks, not only their fill: a deleted via leaves its gap until the next refill.

## Differential Pairs

- The user draws the pair. The plugin only opens it at the pads, and a route is searched only when it is asked for. It never routes several pairs at once: the order matters, because one can close the way of another.
- A drawing that breaks a clearance is shown in red and can be placed anyway, as KiCad allows. A suggested route never breaks one.
- Everything drawn stays in the plugin until it is placed, in one commit. Placing each part to go on with the next one was slow.
- What is drawn is kept in `pcb_tools.json` with the ids of the pads. If they are gone, it is hidden, not deleted. If those tracks were routed, changed or deleted in KiCad meanwhile, it is discarded and the plugin says so: KiCad has the last word.
- Reload board leaves the routed pairs as they are in KiCad, and Ctrl+Z brings back what was changed or deleted here. New drawings stay, because they are nowhere else.
- Out of the pads and from the last corner, the pair is first tried right to the pointer, and the grid of the search is for when that does not fit. From cell to cell it jumped up to 2 mm, even to the other side of the pads, while the pointer hardly moved, and less than 1 mm from a corner it stayed where it was. If the pair does not fit at the pointer it waits at the closest place where it does. What is on screen is sent with each request, to keep its form unless another one is clearly better.
- While a pair is dragged it keeps the way it opens until that one is not free, or another one is clearly shorter. This is only for when the search has no way.
- What is drawn is searched on the board, through the corners of the user, with a cost for what looks bad at a pad: a wide triangle, a tiny piece, or turning back beside another track. The `/` key changes how it leaves the pads, as in KiCad.
- If N and P are mixed, as in a USB-C connector, each net goes on its own track. If another drawing of the same pair closes the way, it is drawn again to leave room. Taking the best one at each move made it shake.
- The ways out of the pads and the turns of the vias are measured on the board before they are drawn, and only the free ones are used. Drawn without knowing what is around, the pair touched a pad between its own ones although it could go past it. If the pointer is closer than where the pair can close, it is drawn past the pointer. With the pointer over one of the pads, and not between them, it comes out where it looks best and not at the pointer: one track went around the other pad.
- Each part between vias is drawn like a whole pair, and the two vias are one more place where it opens. They turn every 45 degrees to where the pair goes through best.
- Dragging a track moves its straight piece in both tracks, as KiCad does with one, and it is drawn at once without a search. Before, it added a corner in the middle of the pair, which bent towards the pointer. A corner is only shown once a click chooses it: a mark beside the pointer got in the way, and took the drag for itself.
- While a piece is dragged, the small steps in the rest of that part, up to a third of the distance between N and P, are joined. Each drag could leave one, and nothing took them away. Larger turns are taken as wanted.
- A drag moves the line in the middle of the pair, and N and P are drawn at their distance from it. They only go apart next to the pads and vias, where the way out is chosen again with each move: the one that leaves them together the longest, around what is beside it. The one on screen stays unless another one saves more than 1.5 mm: two that were almost as good took turns while the pointer hardly moved. It still changes where it does not fit anymore. Kept as it was, it grew with the piece and left both tracks parallel but as far apart as the pads.
- A drag always moves both tracks, wherever it is taken. From a way out of the pads, both slide at once if they come from both sides of the pair. If they come from the same side, the piece that is held becomes one of the pair and the other track goes beside it: sliding both left them as far apart as the pads. A track in line with its pad, or almost, comes from no side: it stays, and only the other one slides. Taken as the same side, the whole pair got a zigzag. When they close far from the pads, the one that is held keeps its form and the other goes beside it, along the whole way out or only along its diagonal, if it fits past its pad and that is shorter apart: only sliding, what they were apart grew with each mm. Led always by the one closer to its pad, the piece that was held left the pointer. Their turn can be dragged back in another drag, and near the pads they open as before. With Shift only one way out moves. As the normal behavior it opened the pair, and each side had to be arranged twice.
- A way out stays as it was while the piece after it does not move, unless another one is much better: the user may have arranged it. When that piece moves, it is still preferred by 1 mm of track, and next to a pad that is in its way it closes farther before another one is chosen: with less, a small move left a zigzag, and with 1.5 mm the tracks went apart for longer. One that was dragged is remembered with the pair, and stays also when that piece moves: only not fitting or touching something changes it, and then it is chosen by itself again. Chosen again with each drag, it had to be arranged once more after each move. A pair that is already on the board does not remember it.
- Near a pad, a click on a track selects it, and only inside the mark of the pad it draws from there. Next to a pad it started another pair instead of choosing the track.
- From the last corner to the pads, the straight ways with up to two turns are tried too, besides the search. The search goes from cell to cell with longer pieces, and where they did not fit it left a hump or a step.
- After a search, both tracks are drawn again beside one line in the middle, if that still fits. A jog up to 1.1 times that distance goes away too, if the part has no corners of the user, and so does any step before the last pads when the pair was already going between them. The search left tiny pieces and spots where N and P were up to 1.4 times farther apart, which cut the pair in parts that could not be dragged or joined.
- A split is a point on the line between N and P, kept beside the traces and not as a corner of one. A corner in line would be cleaned up as a leftover, and splitting a routed pair would already count as a change. It only counts while the pair goes through it.
- While it is drawn, the pair is compared with each track going straight on its own, by length, bends, difference and how much of it goes side by side. If they go side by side for at least twice their distance, they stay together, even if that is longer: it is what a pair is for. Under that, going together for a moment only made both tracks longer. The corners of the user are for the pair. The form only changes while the pointer moves, never after, and the other one has to be clearly better, not to jump between both.
- A drag never separates N and P or brings them together: the user does it in the menu, as in Altium. Chosen by the plugin while the pointer moved, the pair jumped between both. A track that is on its own moves alone, even when it is beside the other one, except in a pair with vias, where only some parts may be separate.
- A dragged piece stays where the user leaves it, in red if it is too close to something. A search would move it somewhere else.
- Vias are through vias, and they are measured on every layer. The ground vias are optional, and only go where they fit.
- A click places what is on screen, up to where the pair fits, and only what comes after the last corner is drawn again. At the last pads, the end of what was placed can be shorter, and the last lane can move a bit to go straight into a pad: kept as it was, the pair went around the pads or got there with a step. Kept at the pointer, a corner between two pads left no way, and what was already placed changed with each move.
- A click whose place is not measured yet waits, and the keys and buttons pressed after it wait for their turn. Before, Enter could leave the pair without its last corner.
- What follows the pointer never goes more than 1.5 times the direct way, or 2 mm more if that is longer. Past that it stays as close as it gets, and the user goes around with corners: a long detour nobody asked for looked like an error.
- A suggested route stays on one layer, and keeps away from what is on the board.
- The pair is searched as one wide track on a grid, and a fan at each end opens it to the pads. The grid goes from 0.05 to 0.2 mm, depending on the distance.
- What is missing is the shortest set of joints between the parts of each net that tracks and vias do not join yet. Zones do not count. If only one net misses a track, it is not a pair to route, and the list says so.
- The points dragged by the user are stops of the same search, so the clearance is always kept. The route is not free.
- Every route is measured again on its final tracks before it is shown. Everything drawn is measured against the board as it is when it is placed.
- A suggestion tries one straight lane with an opening at each end first. Tracks on their own are only offered when the pair cannot go together.
- With two routes for the pair, the one with even lengths is proposed first.
- A pair that is already joined is not routed twice, because the old tracks would be left under the new ones. It is changed or marked to be deleted, and then its pads are free.
- A routed pair is seen in sections, from the pads or shared vias of one end to those of the next. It stays as it is until the first change, which turns it into a drawing with the sizes it had.
- The identity of a section comes from its tracks and vias. If anything in it changes in KiCad, it is another one, and what was going to replace or delete it is not applied.
- Only the part between vias that is touched is drawn again, and dragging a track keeps the rest of that part too, unless it has curves, several widths or tracks far apart. What that would lose is said before the first change, not avoided: curves and meanders are not drawn here.
- The ground vias beside a pair are never deleted with it, because they can be of another use.
- Of the custom rules (`.kicad_dru`), it reads the distance from holes to copper (`hole_clearance`), with conditions about types, nets, net classes and layers. With any other condition, such as an area, the rule counts as if it applied: the pair stays farther than needed, never closer. A custom rule never goes below the minimum of the board.

## Board Rotate

- It turns the board itself, not the view: it is the only way for 45 degree routing to follow a slanted side. Everything goes in one commit and is undone with one Ctrl+Z.
- The angle is not stored: it comes from the orientation of the components compared with the home position. A saved turn that explains where the components are wins; if none does, it is by majority. Before, turning most components by hand passed for a turn of the board. That way a Ctrl+Z in KiCad cannot leave it wrong.
- Home, turns and views are kept with the same names as in the file of the original plugin, `slimeki-rotate.json`.
- The turning point is chosen for each turn: board center, grid or drill origin, component, pad, corner, middle of a side or a free point. Several turns around different points equal a single turn around another point: that one is stored, and going home leaves the board exactly where it was.
- If a Ctrl+Z goes back to an angle that was used with several points, the right turn comes from where the components are.
- The center of a component is the center of its pads. The origin of a connector is often its pin 1.
- Turning 60 degrees and back leaves differences of up to 2 nm, and the DRC result is the same.
- With length tuning patterns it does not turn: the API does not see them and they would be left apart from their tracks. They are searched for in the board text. Ungrouped in KiCad, only their tracks remain and the board turns.
- For a tilted text box the API gives only one corner: it is recognized by its angle and the board is refused.
- The API does not know hatch fills: shapes come back without them.
- Tables, barcodes and reference points do not move, also inside components. Text boxes and images move without tilting. The screen warns about it.
- Zone locks, hatch smoothing, and the groups and dimensions inside footprints are lost.
- A rectangle turned to an angle that is not square becomes a polygon, also when it comes back. KiCad does the same.
- Horizontal and vertical dimensions take the axis closest to the board angle, counted from home and not from each turn, so they come back right by any path.
- Origins, the grid and DRC exclusions do not turn. An exclusion includes the position, so 1 nm of rounding is enough to lose it.
- Project Exporter warns when the board is turned: the files would come out turned.

## Zone Corner Rounding

- When a zone is sent again, the API loses its lock and hatch smoothing. A locked zone is refused and hatch smoothing is asked about first.
- The proto is edited, not `Zone.outline`, which deletes the holes.
- The fill is removed in the same commit, so one Ctrl+Z restores everything. The refill is another step.
- An arc that would cut through another side or a hole is reduced. Before, the outline crossed itself and the corner was marked OK.
- If the zone changed in KiCad since it was loaded, it is reloaded instead of overwritten.
- The selected zone loads on its own, unless there are radii not yet applied: then the screen warns and the user decides.
- Real arcs are not written: the point editor treats them like points.
- The default limit of 90% leaves a straight stretch between arcs. At 100% a square becomes a circle and its corners are no longer recognized.

## Pad Rounding

- The whole footprint is sent again. With loose pads, KiCad 10.0.9 answers OK but changes one pad per footprint and ignores the rest.
- So the groups inside the footprint are lost, as in Detach Silkscreen. The original plugin did not lose them.
- The API does not list those groups. The screen finds them in the text of the board, to warn before applying, along with hatched fills and dimensions.
- Pads with a different shape per layer are not changed.
- Rounding more adds no DRC errors. Rounding less makes the copper larger: the screen says so before applying, and asks to refill the zones and run the DRC.

## Impedance Profiles

- `solver.js` is a copy of the Impedance Profiler field solver, with its error messages translated. It runs in a worker: a normal case takes 0.1 s and an odd one several seconds.
- Compared with four Altium screenshots, the impedance differs by less than 1% and the delay by 1 to 4%. Those cases are tests.
- Roughness and copper resistance are left out: the solver does not calculate losses.
- The stackup always comes from the board and is not edited here, so there are never two versions of it.
- The API cannot create KiCad 10 Tuning Profiles. So width and gap are written in the net class, which keeps one value for all layers.
- `SetNetClasses` merges field by field, but sets the priority to 0 if it is not sent.
- A new class only gets the values of the profile and takes the rest from Default.
- Applying also changes the width of the routed tracks of the class, each with the width of its layer. Each width can be left out, for the thin stretches that reach a pad.
- In a pair both tracks are also moved, the same amount each, to leave the gap of the profile: changing only the width leaves them off impedance. Pads, vias and crossings do not move. What does not fit stays as it was, width included. So does a pair that would leave a via or a branch in the middle of a track.
- Locked tracks and their partners stay. The tracks of length tuning patterns too, unless asked: KiCad keeps the old measures in the pattern. They are searched for in the board text.
- Without a stackup in the board, the API gives the KiCad default as if it were real: the board text tells. The minimum track width comes from the project file.
- The plane under the routed tracks is checked against the fill of the zones, along the center of each track. Holes under 3 mm are clearances of vias and pads, and do not count; a split between two zones does.
- Two segments are a pair if they run parallel, close, and at least half of the length of each runs beside the other. The impedance shown comes from the real gap. A track with more than half of its length inside the pads and vias of its net is only the way out of them, and is not measured or moved as a pair: two vias are farther apart than the pair, and it was marked as wrong.
- The distance to ground is the clearance of the class, unless another is typed. With a fixed value per layer, two equal layers gave different widths. The zone clearance is not read: if it is larger, it has to be typed.
- A net can have several classes. Its tracks count for the first one by priority, which sets the width.
- Looking at a layer and feeding the net class are apart: before, a click in the table changed what was going to be written.
- Tracks are read for every profile with a class, so the list can tell how each one is. They are read on opening, on changing class and on coming back to the window. Reading them all is too slow for a poll, except to retry a read that failed.

## Silkscreen Art

- It was called Label Editor up to version 1.1.0. The id, the folders, the hidden field, the settings and the templates file keep the old name, so what was made before still opens. In the code, a label is a placed drawing.
- Each label is a footprint with only silkscreen, left out of the BOM and the Pick and Place. A group of drawings would take 2 Ctrl+Z, because KiCad rejects it in the same commit.
- One polygon per drawing: with several, KiCad keeps only the first in the file.
- The design is stored in a hidden field of the footprint, "PCB Tools label". That way it can be opened again, and it survives turning, flipping and saving.
- On the back, a footprint that reads right has orientation 180.
- If a label is moved, turned, flipped or deleted in KiCad, the editor follows it as one more step of its own, so undoing here also undoes what was done there. A change that was not saved is kept and moves with its label.
- KiCad draws the letters (`GetTextAsShapes`). The polygons come without the fill flag, and a missing font is replaced without warning: that is why the editor warns.
- The preview (`artwork.ts`) and what is written (`artwork.py`) follow the same steps. Compared pixel by pixel, they do not differ.
- Corners, sides and angles are changed in the drawing, with handles, typed sizes and the right-click menu. The card with every value only opens from the menu or with Enter. The panel only has what applies to the whole item. A rectangle becomes a polygon when it no longer has 4 right angles.
- The mouse works as in KiCad: dragging on empty space selects, and the view moves with the right or middle button. The right button without dragging opens the menu. A group remembers one level of the groups it was made of, to give them back when it is ungrouped.
- Space and R turn 90 degrees, also while dragging; the rectangle uses B. `turned` keeps how much a shape turned, because its points cannot tell. When turned by an angle that is not a multiple of 90, a rectangle becomes a polygon and stops following the length of its text.
- Moving the label to the other side mirrors the design, so every item stays beside its pad. Texts are never mirrored, there or with Mirror: they only change place and angle.
- Dragging a corner or side of a text changes its height, in steps of 0.1 mm and not by the grid: the letters do not stretch, and a grid step is too coarse.
- The grid step and the steps the user adds are kept in the plugin settings, not in the project.
- While dragging, the center snaps to pads closer than 5 mm, to the center of their component and to the other labels, even off the grid.
- A piece is a group, or an item without one, and each piece is one label. Up to version 1.1.0 the editor opened one label at a time and had buttons to place it; people drew several things without noticing that they were one label. `pieces.ts` has the rules and `sync.ts` writes them.
- The editor and the board are compared, and only what differs is written, so undo and redo need nothing of their own. What is selected waits, because each save is one Ctrl+Z in KiCad. A group and the parts it replaces go in the same commit, and nothing is deleted if what replaces it cannot be printed.
- What cuts cannot be a label alone: it prints nothing. It joins the shape behind it, stays with it when ungrouped, and becomes solid if that shape is deleted.
- KiCad allows overlapping silkscreen inside a footprint, and its DRC warns between two (`silk_overlap`). That is why the editor offers to group them. The pieces with cuts go behind, so they do not cut the others.
- A merged shape is kept as an imported drawing, because a polygon has no holes. Each piece is merged with its own cuts, so nothing that was seen changes, except where a text or a cut that is kept goes over another piece.
- Saving says which board it is for, because it happens by itself and KiCad may have switched to another one.
- Templates are kept in the project or, for all projects, in the plugin settings folder. They keep what they are cut around; those of version 1.1.0 take the last one used. Each change reads the file again, so two windows do not lose what the other saved. Changing one does not change labels already placed, and a label does not follow its connector.
- A label selected in KiCad is selected here only while this window is not in use, and only the list selects in KiCad: a click in the drawing would lose the connector selected there.
- An ellipse keeps its angle in `turned`. A curved side keeps the tangent of a quarter of its arc, which does not change when the label is moved, turned or scaled. A corner that touches a curved side is always square.
- Crossed lines are placed as two sets of polygons that overlap. Joined, a whole board has more than 30000 holes and each check takes over 5 seconds.
- The lines of a hatch are measured from the 0 point of the design and do not turn with the shape, so they continue from one shape to the next.
- Ready shapes become common polygons, rectangles or ellipses when they are placed.
- Python gets ellipses and arcs as points, less than 0.005 mm away from the curve, so `artwork.py` does not know about them.
- What the label runs into is found with exact shapes, in `collisions.py`: pads with an opening in the solder mask on that side, all visible silkscreen, and the edge of the board. It only warns: placing over something can be on purpose.
- When it is placed, a label is cut around the silkscreen of the components, the one drawn on the board and exposed copper: pads and vias without solder mask on that side, and what is drawn on the mask layer. The design is stored whole, with what it is cut around and the clearance, so the cut is made again on each update. It does not follow a pad that is moved later: the editor compares what is printed with the cut it would make now, and offers to cut again. It is not done by itself, because opening the tool would change the board and a text could end up cut without anyone seeing it. With a font that is not installed, only what came closer is looked for, because the letters would always differ. The space is measured from the copper, not from the opening of the mask. Labels made before this are not cut until it is turned on in them. KiCad lists the mask layer only in vias that are not tented, also when they follow the board rules.
- Cutting around other labels is an option apart, off at first: two labels that cut each other would both lose what they share. Only the one with the option gives way, around what the other has printed, and of those saved together each one gives way to the ones before it. The holes of letters and hatches count as part of a label, and the others do not: filling the hole that one label left for another would erase the second one.
- The interface reads an SVG in a sandboxed frame with no scripts and nothing loaded from outside, so the browser solves its styles, units and transforms. Python joins the pieces (`tracing.py`) and gives back rings with the even-odd rule. The rings are kept from -0.5 to 0.5 of the size, so moving or resizing does not wear them out.
- The clipboard is read from Python, because the paste event of the browser does not give the SVG format that Inkscape uses. It is only done on Windows. Ctrl+V pastes what was copied last, inside or outside the editor: Windows counts the copies.
- An imported drawing is simplified by 1/5000 of its longest side, or up to 1/1000 if it has more than 8000 points. With more than 30000 it is refused.
- Everything in an SVG that is not white is ink: a threshold would lose light colors without saying so. A gradient is ink too, because many logos have one. An imported drawing is not mirrored when it goes to the other side, like the texts, but it is with Mirror.
- What is outside the edges of the board is cut too, with the same space: exactly at the edge, the DRC of KiCad warns about each line. The design is stored whole, so it can still be moved.
- 0.15 mm lines and 0.8 mm texts are common limits, not a rule. They are shown as a warning.
- What did not reach the board is kept in the plugin settings, by board file, for the last 10 boards. It is offered and not opened by itself, because the board may have changed. A board that was never saved has no file to tell it apart, so nothing is kept.

## Detach Silkscreen

- The silkscreen is deleted by sending the footprint again without it. `DeleteItems` answers OK but leaves part of it inside the footprint.
- Sending a footprint again loses its inner groups. The DRC result does not change.
- It also empties hatched fills and deletes dimensions, and the API does not say that they are there. Detach Silkscreen and Toggle References skip those components; Pad Rounding only warns. Silkscreen Art is not affected: it only writes its own labels.
- Sending only the reference instead of the footprint does not work: KiCad 10.0.9 refuses a field, and with its text it answers OK but changes nothing.
- Text boxes and barcodes are not copied: the API does not give the border or margins of a text box.
- The groups go in a second commit, as in the via tools. They are optional and off at first, because a group makes it harder to edit one drawing.
- The UUID of each copy comes from the UUID of the component. That way what was already copied is known without storing anything, and a Ctrl+Z also undoes it. Update Footprints from Library keeps the UUID of the component.
- With a copy on the board, silkscreen that comes back from the library is only deleted: copying it again would land on top of what was edited.
- Texts with variables, such as `${REFERENCE}`, stay in the component: on the board they would not resolve.
- Footprints without pads, such as logos, only change when selected.

## Project Exporter

- The BOM and the Pick and Place come from the open board. Everything else is made by `kicad-cli` from the saved files, up to four at a time.
- The API does not say whether there are unsaved changes: the file is compared with a copy of what is in the editor. The schematic cannot be checked; the screen only warns when it is open.
- The board is read again on export, so the Pick and Place and the Gerbers come from the same version.
- Each file is made in a temporary folder and then replaces the previous one. If one output fails, the others go on.
- Every change is saved, so there is no button for it. The outputs, the BOM and the Pick and Place have their own sections, so that each one can be imported alone. A section that could not be read is not overwritten.
- The factory options for Gerbers and drills are those of SlimeKi Project Export. Drills always use the same origin as the Gerbers.
- Each `kicad-cli` call that makes a layers PDF takes 2 to 5 seconds, with one page or ten. So pages that differ only in their first layer are made together and then put in order with `pypdf`.
- With the Fit scale, the board does not cover the frame or the title block. KiCad's automatic scale does cover them.
- `kicad-cli render` does not warn when the preset does not exist.
- The result of the DRC and the ERC is read from the report. What `kicad-cli` prints is in the language of KiCad, and the report is always in English.
- `kicad-cli` ends a STEP export with an error code when it skips a VRML model, although the file is complete. The file is kept, with a warning, only if it has its closing line.
- `--check-zones` always refills: 48 s instead of 10 s in vme-wren. That is why it can be turned off.
- Grouping the BOM never joins components without a value in the field, because they may be different parts.
- Leftover Gerbers are reported and not deleted: the folder may have files from someone else.
- Left out: variants, video, simulation and printing.

## Pending

- Detach Silkscreen: a real update from the library has not been tested.
- Impedance Profiles: a width per layer would need rules in `.kicad_dru`.
- Board Rotate: test a real board with tables, images or length tuning patterns.
- Not tested: writing with the schematic editor open, Linux and macOS.

## Left for later in Via Stitching

- A staggered grid.
- Vias in pads, for the heat of a part. Off by default, because open holes take the solder.
- Blind and buried vias.

## Left for later in Differential Pairs

- Vias in a suggested route.
- Meanders to make the lengths equal in long pairs.

## Left for later in Route Shielding

- Shield a whole net without selecting it. In KiCad, U selects the whole route.
