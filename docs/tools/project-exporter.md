# Project Exporter

Exports the files of a project in one step, each into the folder you choose. The list of outputs is saved in the project, so the next export is one click.

![Project Exporter lists the outputs of the project and the pages of a layers PDF](../images/project-exporter.png)

## Outputs

- **Documentation:** schematic PDF, layers PDF and 3D views.
- **Fabrication:** Gerbers and drills, ODB++, IPC-2581 and DXF.
- **Assembly:** BOM and Pick and Place.
- **3D and reports:** 3D model, netlist, DRC report and ERC report.

## How to use it

1. Check the outputs you want, and use Add output for more.
2. Choose an output to set its folder, its file name and its options. Names can use variables such as `${PROJECTNAME}`, `${REVISION}` or `${DATE}`.
3. Press Save and export. Export this one makes only the output you are looking at.

## Layers PDF

One file with the pages you choose. Each page combines layers and can be mirrored. Pages can be added, removed and put in order.

## BOM and Pick and Place

Choose the columns, rename them, group the BOM rows by the field you choose, and set the origin, units and rotation of the Pick and Place. The preview table shows the file before it is written. When the BOM is grouped, a component without a value in that field keeps its own row and the screen says how many there are. It also warns when a row joins components with different values in the visible columns, such as one MPN with two values. The settings are kept in `bom_config.json` and `pnp_config.json`.

## Good to know

- The BOM and the Pick and Place come from the open board. The other files are made by `kicad-cli` from the saved files, so the screen warns when the board has unsaved changes and offers to save it first.
- The schematic cannot be checked for unsaved changes: the screen only warns when it is open.
- Each file replaces the previous one only when it was made without errors. If one output fails, the others go on.
- Gerbers, ODB++ and the DRC refill the zones first, without changing your board. On very large boards it takes longer and can be turned off. The other files use the saved fill and warn if a zone has none.
- Gerbers without ZIP do not delete the files that were in the folder: if some are not from this export, the result names them.
- The 3D model names the 3D models it did not find. The 3D views cannot tell.
- If the board is turned with Board Rotate, the screen warns: the files would come out turned.
- The list of outputs is kept in `project_export.json` next to the project. Configuration > Copy from another project brings in the list of another project.
