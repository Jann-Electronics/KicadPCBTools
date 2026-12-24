# PCB Tools

Eleven tools for the KiCad 10 PCB editor, in one window. Select something in KiCad, open a tool, and see the result on your board before anything is written. Every change can be undone with Ctrl+Z in KiCad.

![The home page lists the eleven tools](docs/images/home.png)

The bar at the top is the same on every screen, with what is common to all the tools:

- **Import from another project:** brings its export settings, impedance profiles, silkscreen templates and saved views. It opens on the home page.
- **Refill zones:** what happens to the zones after a tool changes the copper: all of them are refilled, only those the change touches, or none. It is remembered.
- **Theme:** light, dark, or the same as KiCad.
- **About:** the version of the plugin, the website of Jann Electronics, the source code and Report a bug.
- **Padlock:** closed, the window stays on top of the others. Open, they can cover it. It is remembered.

The home page also lists the warnings: what a tool made and no longer matches the board, such as a shield whose track moved. Ignore hides one until it changes.

PCB Tools talks to KiCad through its IPC API, so it runs next to the editor: you can keep working in KiCad while the window is open.

## Tools

### Via Stitching

Fills copper zones with stitching vias, on a rectangular or concentric grid, or in a row along the edge. Vias that would be too close to other copper are skipped, and the preview shows every new via before it is placed. Placed vias are kept in a group, so you can remove them later in one step.

![Via Stitching fills the GND zone with a 1 mm grid](docs/images/via-stitching.png)

[More about Via Stitching](docs/tools/via-stitching.md)

### Route Shielding

Lines one or both sides of a track with vias of a net you choose, usually GND, following straight segments and arcs. Choose the gap to the track and the pitch along it.

![Route Shielding places a row of vias on each side of a track](docs/images/route-shielding.png)

[More about Route Shielding](docs/tools/route-shielding.md)

### Differential Pairs

Draws both tracks of a differential pair at once, with the width and gap of its net class. Click a pad, click each corner, press V to change layer with vias, and click the pads at the other end: the pair snaps to them. What is too close turns red. Draw all the pairs and place them in one step. The pairs already routed are there too, to change or delete them. It also lists what is missing in each pair, and can suggest a route.

![Differential Pairs with three routed pairs, one of them being changed](docs/images/differential-pairs.png)

[More about Differential Pairs](docs/tools/differential-pairs.md)

### Board Rotate

Turns the whole board so any side is level, then turns it back. It is meant for boards with hexagonal, triangular or other odd outlines, so you can route at 0 and 45 degrees along a slanted side. You choose the turning point, save named views, and the board always returns to the same place.

![Board Rotate previews the board turned 30 degrees around a component](docs/images/board-rotate.png)

[More about Board Rotate](docs/tools/board-rotate.md)

### Zone Corner Rounding

Rounds the corners of a copper zone, each with its own radius. Corners that cannot take the full radius are reduced and marked.

![Zone Corner Rounding sets a 1 mm radius on every corner of a zone](docs/images/zone-corner-rounding.png)

[More about Zone Corner Rounding](docs/tools/zone-corner-rounding.md)

### Pad Rounding

Turns rectangular pads into rounded rectangles, on the selected components or on the whole board. The preview shows which pads change.

![Pad Rounding shows the rounded pads of the selected components](docs/images/pad-rounding.png)

[More about Pad Rounding](docs/tools/pad-rounding.md)

### Impedance Profiles

Calculates the track width and gap for a target impedance, single-ended or differential, from the stackup of your board. A field solver draws the cross section. A profile can become a net class, and the routed tracks of that class can be resized to match.

![Impedance Profiles shows a 90 ohm differential pair and its field](docs/images/impedance-profiles.png)

[More about Impedance Profiles](docs/tools/impedance-profiles.md)

### Toggle References

Shows or hides the reference designators of the selected components, or of every component on the board.

![Toggle References previews which references stay visible](docs/images/toggle-references.png)

[More about Toggle References](docs/tools/toggle-references.md)

### Silkscreen Art

Draws labels and other silkscreen art with exact sizes: shapes, curves, text and cut-out text. It also imports a logo from an SVG file. Select a connector and it starts from its pins, with one text for each net. The drawing is cut around pads and the silkscreen of the components, and the editor warns about what else it covers. Templates are kept for the project or for all of them, and a drawing can be placed on the front or the back.

![Silkscreen Art builds a label from the pins of a 4-pin connector](docs/images/silkscreen-art.png)

[More about Silkscreen Art](docs/tools/silkscreen-art.md)

### Detach Silkscreen

Moves the default silkscreen of components onto the board as drawings you can edit, or deletes it.

![Detach Silkscreen shows which drawings move to the board](docs/images/detach-silkscreen.png)

[More about Detach Silkscreen](docs/tools/detach-silkscreen.md)

### Project Exporter

Exports the files of a project in one step: schematic and layer PDFs, 3D views, Gerbers and drills, ODB++, IPC-2581, DXF, BOM, Pick and Place, a 3D model, netlists and DRC or ERC reports. The list of outputs and their folders is saved in the project.

![Project Exporter lists the outputs of the project and the pages of a layers PDF](docs/images/project-exporter.png)

[More about Project Exporter](docs/tools/project-exporter.md)

## Install

You need KiCad 10.0 or later on Windows, and WebView2, which comes with Windows 11.

1. In KiCad, open Plugin and Content Manager, search for PCB Tools in the official repository, install it and apply the changes.
2. Turn on the API in Preferences > Plugins, then restart KiCad.
3. Wait while KiCad installs the Python packages of the plugin. When it is done, the PCB Tools button appears in the toolbar of the PCB editor.

You can also download the ZIP from [Releases](https://github.com/Jann-Electronics/KicadPCBTools/releases) and choose Install from File in the manager. To run it from source, see [docs/developers.md](docs/developers.md#run-from-source).

## Status

Version 1.2.1. Tested with KiCad 10.0.9 on Windows 11. It has not been tested on Linux or macOS yet.

New in 1.2.1: Silkscreen Art selects several drawings as KiCad does, reaches a small one under a larger one, and can cut a drawing around the others.

New since 1.1.0:

- Differential Pairs, a new tool.
- Label Editor is now Silkscreen Art: it imports SVG files, has ellipses, curves and ready shapes, and cuts the drawing around pads and silkscreen.
- The bar at the top, with the padlock, a single choice of which zones are refilled, and Import from another project.
- Warnings about what no longer matches the board.
- Pads, components and tracks can be selected in the previews, and Board Rotate turns around the pad or component you click.
- Via Stitching places a row along the edge and lets you choose the zones. In both via tools a placed group can be edited, and the spacing can be checked against a frequency.
- All the tools keep their data in one file, `pcb_tools.json`. What earlier versions saved is still read.

## Report a bug

Press About, then Report a bug: it opens a form on GitHub with the versions filled in. You need a GitHub account, and the report is public, so check that the screenshots show nothing private.

## Development

How it is built, how to change the interface, add a tool and run the tests: [docs/developers.md](docs/developers.md). The design decisions and known limits: [docs/decisions.md](docs/decisions.md).

## License

[MIT](LICENSE). The licenses of the packages inside `web/` are in [web/3rdpartylicenses.txt](web/3rdpartylicenses.txt).

## Screenshots

The screenshots use the RoyalBlue54L Feather demo board that comes with KiCad, under the CERN-OHL-P-2.0 license. The Impedance Profiles one uses the CM5 MINIMA demo board, and the Route Shielding, Differential Pairs and Silkscreen Art ones use small test boards.
