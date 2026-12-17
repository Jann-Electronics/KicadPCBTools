"""Builds a board with a library footprint that has reference points, inside a group.

    "<KiCad>/bin/python.exe" -I tests/e2e/boards/points.py <folder>
"""
import os
import sys

import pcbnew

LIBRARY = os.path.join(os.path.dirname(os.path.dirname(sys.executable)), "share", "kicad", "footprints")
# The switch has points; the resistor does not.
PARTS = (
    ("SW1", "Button_Switch_SMD", "SW_DIP_SPSTx01_Slide_6.7x4.1mm_W6.73mm_P2.54mm_LowProfile_JPin"),
    ("R1", "Resistor_SMD", "R_0402_1005Metric"),
)


def mm(x, y):
    return pcbnew.VECTOR2I(pcbnew.FromMM(x), pcbnew.FromMM(y))


board = pcbnew.BOARD()
edge = pcbnew.PCB_SHAPE(board, pcbnew.SHAPE_T_RECTANGLE)
edge.SetStart(mm(0, 0))
edge.SetEnd(mm(40, 20))
edge.SetLayer(pcbnew.Edge_Cuts)
board.Add(edge)

group = pcbnew.PCB_GROUP(board)
group.SetName("parts")
board.Add(group)
for i, (reference, library, name) in enumerate(PARTS):
    fp = pcbnew.FootprintLoad(os.path.join(LIBRARY, f"{library}.pretty"), name)
    fp.SetReference(reference)
    fp.SetPosition(mm(12 + 14 * i, 10))
    board.Add(fp)
    group.AddItem(fp)

pcbnew.SaveBoard(os.path.join(sys.argv[1], "points.kicad_pcb"), board)
