"""Builds a board with a differential pair: straights, a bend, an arc and pads at the ends.

    "<KiCad>/bin/python.exe" -I tests/e2e/boards/pairs.py <board>
"""
import math
import sys

import pcbnew

WIDTH, GAP = 0.2, 0.15


def mm(x, y):
    return pcbnew.VECTOR2I(pcbnew.FromMM(x), pcbnew.FromMM(y))


def route(net, offset):
    """The path of the pair, shifted 'offset' to the right of its center."""
    corner = offset * math.tan(math.radians(22.5))
    radius = 5 - offset
    turn = [(150 + radius * math.sin(a), 115 - radius * math.cos(a)) for a in (0, math.pi / 4, math.pi / 2)]
    lines = [((110, 100 + offset), (130 - corner, 100 + offset)),
             ((130 - corner, 100 + offset), (140 - corner, 110 + offset)),
             ((140 - corner, 110 + offset), turn[0]), (turn[2], (turn[2][0], 135))]
    for start, end in lines:
        track(pcbnew.PCB_TRACK(board), net, start, end)
    arc = pcbnew.PCB_ARC(board)
    arc.SetMid(mm(*turn[1]))
    track(arc, net, turn[0], turn[2])
    for at in (lines[0][0], lines[-1][1]):
        pad(net, at)


def track(item, net, start, end):
    item.SetStart(mm(*start))
    item.SetEnd(mm(*end))
    item.SetWidth(pcbnew.FromMM(WIDTH))
    item.SetLayer(pcbnew.F_Cu)
    item.SetNet(net)
    board.Add(item)


def pad(net, at):
    footprint = pcbnew.FOOTPRINT(board)
    board.Add(footprint)
    item = pcbnew.PAD(footprint)
    item.SetNumber("1")
    item.SetAttribute(pcbnew.PAD_ATTRIB_SMD)
    item.SetShape(pcbnew.PAD_SHAPE_RECTANGLE)
    item.SetSize(mm(0.2, 0.2))
    item.SetLayerSet(pcbnew.PAD.SMDMask())
    item.SetNet(net)
    footprint.Add(item)
    footprint.SetPosition(mm(*at))


board = pcbnew.BOARD()
edge = pcbnew.PCB_SHAPE(board, pcbnew.SHAPE_T_RECTANGLE)
edge.SetLayer(pcbnew.Edge_Cuts)
edge.SetStart(mm(100, 90))
edge.SetEnd(mm(170, 145))
board.Add(edge)
for name, side in (("USB_P", -1), ("USB_N", 1)):
    net = pcbnew.NETINFO_ITEM(board, name)
    board.Add(net)
    route(net, side * (WIDTH + GAP) / 2)
pcbnew.SaveBoard(sys.argv[1], board)
