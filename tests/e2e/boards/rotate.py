"""Builds a hexagonal board with a bit of everything, to rotate it.

    "<KiCad>/bin/python.exe" -I tests/e2e/boards/rotate.py <folder>
"""
import math
import os
import sys

import pcbnew


def mm(x, y):
    return pcbnew.VECTOR2I(pcbnew.FromMM(x), pcbnew.FromMM(y))


def shape(kind, start, end, layer):
    item = pcbnew.PCB_SHAPE(board, kind)
    item.SetLayer(layer)
    item.SetStart(mm(*start))
    item.SetEnd(mm(*end))
    board.Add(item)
    return item


board = pcbnew.BOARD()
net = pcbnew.NETINFO_ITEM(board, "GND")
board.Add(net)
corners = [(100 + 25 * math.cos(math.radians(60 * i)), 100 + 25 * math.sin(math.radians(60 * i))) for i in range(6)]
for a, b in zip(corners, corners[1:] + corners[:1]):
    shape(pcbnew.SHAPE_T_SEGMENT, a, b, pcbnew.Edge_Cuts)
shape(pcbnew.SHAPE_T_RECTANGLE, (95, 112), (105, 116), pcbnew.F_SilkS)

for number, (x, y, angle) in enumerate(((90, 95, 0), (105, 95, 90), (100, 105, 30)), 1):
    fp = pcbnew.FOOTPRINT(board)
    fp.SetReference(f"R{number}")
    board.Add(fp)
    for name, offset in (("1", -1), ("2", 1)):
        pad = pcbnew.PAD(fp)
        pad.SetNumber(name)
        pad.SetAttribute(pcbnew.PAD_ATTRIB_SMD)
        pad.SetLayerSet(pad.SMDMask())
        pad.SetShape(pcbnew.F_Cu, pcbnew.PAD_SHAPE_ROUNDRECT)
        pad.SetSize(pcbnew.F_Cu, mm(1, 0.6))
        pad.SetFPRelativePosition(mm(offset, 0))
        fp.Add(pad)
    body = pcbnew.PCB_SHAPE(fp, pcbnew.SHAPE_T_RECTANGLE)
    body.SetLayer(pcbnew.F_SilkS)
    body.SetStart(mm(-2, -1))
    body.SetEnd(mm(2, 1))
    fp.Add(body)
    fp.SetPosition(mm(x, y))
    fp.SetOrientationDegrees(angle)
    fp.SetLocked(number == 1)

track = pcbnew.PCB_TRACK(board)
track.SetStart(mm(92, 100))
track.SetEnd(mm(108, 101))
track.SetLayer(pcbnew.F_Cu)
track.SetWidth(pcbnew.FromMM(0.3))
track.SetNet(net)
track.SetLocked(True)
board.Add(track)
arc = pcbnew.PCB_ARC(board)
arc.SetStart(mm(108, 101))
arc.SetMid(mm(109.4, 101.6))
arc.SetEnd(mm(110, 103))
arc.SetLayer(pcbnew.F_Cu)
arc.SetWidth(pcbnew.FromMM(0.3))
arc.SetNet(net)
board.Add(arc)
via = pcbnew.PCB_VIA(board)
via.SetPosition(mm(110, 103))
via.SetDrill(pcbnew.FromMM(0.3))
via.SetWidth(pcbnew.FromMM(0.6))
via.SetNet(net)
board.Add(via)

zone = pcbnew.ZONE(board)
zone.SetLayer(pcbnew.B_Cu)
zone.SetNet(net)
outline = zone.Outline()
outline.NewOutline()
for x, y in ((88, 90), (112, 90), (112, 110), (88, 110)):
    outline.Append(mm(x, y))
board.Add(zone)
pcbnew.ZONE_FILLER(board).Fill(board.Zones())

text = pcbnew.PCB_TEXT(board)
text.SetText("USB")
text.SetPosition(mm(100, 88))
text.SetLayer(pcbnew.F_SilkS)
board.Add(text)
box = pcbnew.PCB_TEXTBOX(board)
box.SetText("note")
box.SetStart(mm(60, 60))
box.SetEnd(mm(70, 65))
box.SetLayer(pcbnew.Dwgs_User)
board.Add(box)
upright = pcbnew.PCB_TEXTBOX(board)
upright.SetText("upright")
upright.SetStart(mm(60, 90))
upright.SetEnd(mm(70, 95))
upright.SetLayer(pcbnew.Dwgs_User)
upright.Rotate(mm(60, 90), pcbnew.ANGLE_90)
board.Add(upright)
size = pcbnew.PCB_DIM_ALIGNED(board)
size.SetStart(mm(95, 118))
size.SetEnd(mm(105, 118))
size.SetLayer(pcbnew.Dwgs_User)
board.Add(size)

folder = sys.argv[1]
pcbnew.SaveBoard(os.path.join(folder, "rotate.kicad_pcb"), board)
