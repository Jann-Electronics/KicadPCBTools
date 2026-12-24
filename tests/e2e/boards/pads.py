"""Builds a board with rectangular, rounded and special pads, and a footprint with a group inside.

    "<KiCad>/bin/python.exe" -I tests/e2e/boards/pads.py <folder>
"""
import os
import sys

import pcbnew


def mm(x, y):
    return pcbnew.VECTOR2I(pcbnew.FromMM(x), pcbnew.FromMM(y))


board = pcbnew.BOARD()
edge = pcbnew.PCB_SHAPE(board, pcbnew.SHAPE_T_RECTANGLE)
edge.SetStart(mm(0, 0))
edge.SetEnd(mm(50, 30))
edge.SetLayer(pcbnew.Edge_Cuts)
board.Add(edge)


def footprint(reference, x, y):
    fp = pcbnew.FOOTPRINT(board)
    fp.SetReference(reference)
    fp.SetPosition(mm(x, y))
    board.Add(fp)
    return fp


def pad(fp, number, x, size, shape=pcbnew.PAD_SHAPE_RECT, through=False):
    new = pcbnew.PAD(fp)
    new.SetNumber(number)
    new.SetAttribute(pcbnew.PAD_ATTRIB_PTH if through else pcbnew.PAD_ATTRIB_SMD)
    new.SetLayerSet(new.PTHMask() if through else new.SMDMask())
    new.SetShape(pcbnew.F_Cu, shape)
    new.SetSize(pcbnew.F_Cu, mm(*size))
    if through:
        new.SetDrillSize(mm(0.8, 0.8))
    new.SetFPRelativePosition(mm(x, 0))
    fp.Add(new)
    return new


# With everything that could be lost when a pad is sent again, and a group inside the footprint.
u1 = footprint("U1", 10, 8)
special = pad(u1, "1", 0, (1, 0.5))
special.SetLocalClearance(pcbnew.FromMM(0.33))
special.SetLocalSolderMaskMargin(pcbnew.FromMM(0.07))
special.SetLocalSolderPasteMargin(pcbnew.FromMM(-0.04))
special.SetLocalZoneConnection(pcbnew.ZONE_CONNECTION_FULL)
special.SetLocalThermalSpokeWidthOverride(pcbnew.FromMM(0.4))
special.SetPinFunction("VDD")
special.SetPinType("power_in")
special.SetPadToDieLength(pcbnew.FromMM(1.5))
special.SetOffset(pcbnew.F_Cu, mm(0.2, 0.1))
pad(u1, "2", 2, (1, 0.5))
pad(u1, "3", 4, (1, 0.5), pcbnew.PAD_SHAPE_OVAL)
mark = pcbnew.PCB_SHAPE(u1, pcbnew.SHAPE_T_SEGMENT)
mark.SetLayer(pcbnew.F_SilkS)
mark.SetStart(mm(9, 6))
mark.SetEnd(mm(12, 6))
u1.Add(mark)
inner = pcbnew.PCB_GROUP(u1)
inner.SetName("inside")
u1.Add(inner)
inner.AddItem(mark)
u1.SetOrientationDegrees(30)

j1 = footprint("J1", 25, 8)
pad(j1, "1", 0, (1.6, 1.6), through=True)
pad(j1, "2", 2.54, (1.6, 1.6), pcbnew.PAD_SHAPE_CIRCLE, through=True)

# The large tab shows the radius limit.
q1 = footprint("Q1", 38, 8)
pad(q1, "1", 0, (6, 5))

r1 = footprint("R1", 10, 20)
pad(r1, "1", 0, (0.6, 0.6))
pad(r1, "2", 1, (0.6, 0.6))
r1.Flip(r1.GetPosition(), pcbnew.FLIP_DIRECTION_LEFT_RIGHT)

r2 = footprint("R2", 25, 20)
pad(r2, "1", 0, (1, 1), pcbnew.PAD_SHAPE_ROUNDRECT).SetRoundRectRadiusRatio(pcbnew.F_Cu, 0.1)

# One shape per layer: not changed.
j2 = footprint("J2", 38, 20)
stacked = pad(j2, "1", 0, (2, 2), through=True)
stacked.Padstack().SetMode(pcbnew.PADSTACK.MODE_FRONT_INNER_BACK)

zone = pcbnew.ZONE(board)
zone.SetLayer(pcbnew.F_Cu)
zone.AddPolygon(pcbnew.VECTOR_VECTOR2I([mm(1, 1), mm(49, 1), mm(49, 29), mm(1, 29)]))
board.Add(zone)

pcbnew.SaveBoard(os.path.join(sys.argv[1], "pads.kicad_pcb"), board)
