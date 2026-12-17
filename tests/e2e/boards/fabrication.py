"""Builds the board of the Project Exporter and Toggle References e2e tests. Run it with KiCad's Python (it needs pcbnew):

    "<KiCad>/bin/python.exe" -I tests/e2e/boards/fabrication.py <folder>

It is the same board as make_snapshot() in tests/test_project_exporter.py.
"""

import os
import sys

import pcbnew


def mm(x, y):
    return pcbnew.VECTOR2I(pcbnew.FromMM(x), pcbnew.FromMM(y))


def add_footprint(board, ref, value, x, y, rot=0.0, smd=True, bottom=False, dnp=False,
                  ex_bom=False, ex_pos=False, fpid="Lib:R_0402", fields=None):
    fp = pcbnew.FOOTPRINT(board)
    fp.SetReference(ref)
    fp.SetValue(value)
    fp.SetFPID(pcbnew.LIB_ID(*fpid.split(":")))
    fp.SetPosition(mm(x, y))
    fp.SetAttributes(pcbnew.FP_SMD if smd else pcbnew.FP_THROUGH_HOLE)
    fp.SetDNP(dnp)
    fp.SetExcludedFromBOM(ex_bom)
    fp.SetExcludedFromPosFiles(ex_pos)
    for name, text in (fields or {}).items():
        fp.SetField(name, text)
    board.Add(fp)
    if bottom:
        fp.Flip(fp.GetPosition(), pcbnew.FLIP_DIRECTION_LEFT_RIGHT)
    fp.SetOrientationDegrees(rot)
    return fp


def make_board(directory):
    os.makedirs(directory, exist_ok=True)
    path = os.path.join(directory, "demo.kicad_pcb")
    board = pcbnew.NewBoard(path)
    settings = board.GetDesignSettings()
    settings.SetAuxOrigin(mm(100, 100))   # Drill/Place file origin
    settings.SetGridOrigin(mm(50, 50))    # Grid origin

    title_block = board.GetTitleBlock()
    title_block.SetTitle("Demo")
    title_block.SetCompany("ACME")
    title_block.SetRevision("B")

    add_footprint(board, "R1", "10k", 110, 90, fields={"MPN": "RC0402-10K"})
    add_footprint(board, "R10", "10k", 125, 90, fields={"MPN": "RC0402-10K"})
    add_footprint(board, "R2", "10k", 120, 90, fpid="Lib:R_0603", fields={"MPN": "RC0603-10K"})
    add_footprint(board, "R3", "1k", 130, 90, dnp=True)
    add_footprint(board, "FID1", "Fiducial", 140, 90, ex_bom=True)      # placed, not bought
    add_footprint(board, "H1", "MountingHole", 150, 90, ex_pos=True)    # not placed
    add_footprint(board, "C1", "100nF", 160, 90, rot=90.0, bottom=True)
    add_footprint(board, "C2", "4.7µF", 170, 90, fpid="Lib:C_0805")
    add_footprint(board, "J1", "Conn", 180, 90, smd=False, fpid="Lib:Conn")
    add_footprint(board, "Z1", "Origin", 100, 100)                      # right on the drill origin

    board.SetFileName(path)
    pcbnew.SaveBoard(path, board)
    return path


if __name__ == "__main__":
    print(make_board(sys.argv[1]))
