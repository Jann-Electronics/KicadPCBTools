"""Builds the board of test_refill.py: two zones far apart, with a pad each. Run with KiCad's python.exe:

    python tests/e2e/boards/refill.py <folder>
"""
import os
import sys

import pcbnew


def at(x, y):
    return pcbnew.VECTOR2I(pcbnew.FromMM(x), pcbnew.FromMM(y))


path = os.path.join(sys.argv[1], "zones.kicad_pcb")
board = pcbnew.NewBoard(path)
for name in ("GND", "VCC", "SIG"):
    board.Add(pcbnew.NETINFO_ITEM(board, name))
edge = pcbnew.PCB_SHAPE(board, pcbnew.SHAPE_T_RECT)
edge.SetStart(at(100, 100))
edge.SetEnd(at(170, 130))
edge.SetLayer(pcbnew.Edge_Cuts)
board.Add(edge)
for name, x in (("GND", 101), ("VCC", 140)):
    zone = pcbnew.ZONE(board)
    layers = pcbnew.LSET()
    layers.AddLayer(pcbnew.F_Cu)
    layers.AddLayer(pcbnew.B_Cu)
    zone.SetLayerSet(layers)
    zone.SetNet(board.FindNet(name))
    zone.SetZoneName(name)
    zone.SetLocked(name == "VCC")
    outline = zone.Outline()
    outline.NewOutline()
    for px, py in ((x, 101), (x + 28, 101), (x + 28, 129), (x, 129)):
        outline.Append(at(px, py))
    board.Add(zone)
    footprint = pcbnew.FOOTPRINT(board)
    footprint.SetReference(f"R{name[0]}")
    footprint.SetPosition(at(x + 5, 120))
    pad = pcbnew.PAD(footprint)
    pad.SetNumber("1")
    pad.SetAttribute(pcbnew.PAD_ATTRIB_SMD)
    pad.SetShape(pcbnew.PAD_SHAPE_RECT)
    pad.SetSize(at(2, 1))
    pad.SetLayerSet(pcbnew.PAD.SMDMask())
    pad.SetPosition(at(x + 5, 120))
    pad.SetNet(board.FindNet("SIG"))
    footprint.Add(pad)
    board.Add(footprint)
board.Save(path)
