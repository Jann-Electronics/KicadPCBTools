"""Builds a board with silkscreen of every kind inside the components, or compares the silkscreen of two boards.

    "<KiCad>/bin/python.exe" -I tests/e2e/boards/silk.py <folder>
    "<KiCad>/bin/python.exe" -I tests/e2e/boards/silk.py <one board> <other board>

The comparison prints the area in mm2 that is drawn in only one of them.
"""
import os
import sys

import pcbnew


def mm(x, y):
    return pcbnew.VECTOR2I(pcbnew.FromMM(x), pcbnew.FromMM(y))


def footprint(board, reference, x, y, angle, back, *drawings):
    fp = pcbnew.FOOTPRINT(board)
    fp.SetReference(reference)
    fp.Reference().SetVisible(False)
    fp.SetPosition(mm(x, y))
    board.Add(fp)
    pad = pcbnew.PAD(fp)
    pad.SetAttribute(pcbnew.PAD_ATTRIB_SMD)
    pad.SetLayerSet(pad.SMDMask())
    pad.SetSize(pcbnew.F_Cu, mm(1, 1))
    pad.SetPosition(mm(x, y))
    fp.Add(pad)
    for draw in drawings:
        item = draw(fp, x, y)
        item.SetLayer(pcbnew.F_SilkS)
        fp.Add(item)
    if back:
        fp.Flip(fp.GetPosition(), pcbnew.FLIP_DIRECTION_LEFT_RIGHT)
    fp.SetOrientationDegrees(angle)
    return fp


def text(justify, upright=True, knockout=False, content="Ab1"):
    def draw(fp, x, y):
        item = pcbnew.PCB_TEXT(fp)
        item.SetText(content)
        item.SetPosition(mm(x + 1, y + 1))
        item.SetTextSize(mm(1, 1))
        item.SetTextThickness(pcbnew.FromMM(0.15))
        item.SetHorizJustify(justify)
        item.SetKeepUpright(upright)
        item.SetIsKnockout(knockout)
        return item
    return draw


def shape(kind, fill=pcbnew.FILL_T_NO_FILL):
    def draw(fp, x, y):
        item = pcbnew.PCB_SHAPE(fp, kind)
        item.SetWidth(pcbnew.FromMM(0.15))
        item.SetStart(mm(x, y + 1))
        item.SetEnd(mm(x + 3, y + 3))
        if kind == pcbnew.SHAPE_T_POLY:
            item.SetPolyPoints(pcbnew.VECTOR_VECTOR2I([mm(x, y + 1), mm(x + 3, y + 1), mm(x + 2, y + 4)]))
        elif kind == pcbnew.SHAPE_T_ARC:
            item.SetArcGeometry(mm(x, y + 1), mm(x + 2, y + 2), mm(x, y + 3))
        elif kind == pcbnew.SHAPE_T_BEZIER:
            item.SetBezierC1(mm(x + 2, y + 1))
            item.SetBezierC2(mm(x, y + 3))
        item.SetFillMode(fill)
        return item
    return draw


def text_box(fp, x, y):
    item = pcbnew.PCB_TEXTBOX(fp)
    item.SetText("box")
    item.SetStart(mm(x, y + 5))
    item.SetEnd(mm(x + 4, y + 7))
    item.SetTextSize(mm(1, 1))
    return item


def dimension(fp, x, y):
    item = pcbnew.PCB_DIM_ALIGNED(fp)
    item.SetStart(mm(x, y + 5))
    item.SetEnd(mm(x + 4, y + 5))
    item.SetHeight(pcbnew.FromMM(1))
    return item


def build(folder):
    board = pcbnew.BOARD()
    edge = pcbnew.PCB_SHAPE(board, pcbnew.SHAPE_T_RECTANGLE)
    edge.SetStart(mm(0, 0))
    edge.SetEnd(mm(60, 70))
    edge.SetLayer(pcbnew.Edge_Cuts)
    board.Add(edge)
    left, right = pcbnew.GR_TEXT_H_ALIGN_LEFT, pcbnew.GR_TEXT_H_ALIGN_RIGHT
    y = 5
    for back in (False, True):
        for justify in (left, right):
            for i, angle in enumerate((0, 45, 90, 135, 180, 270)):
                footprint(board, f"T{y}{i}", 6 + i * 9, y, angle, back, text(justify))
            y += 9
    footprint(board, "X1", 6, y, 180, False, text(left, upright=False), text(right, knockout=True))
    footprint(board, "X2", 15, y, 0, False, text_box, text(left, content="${REFERENCE}"), shape(pcbnew.SHAPE_T_SEGMENT))
    # KiCad damages these two if they are sent again.
    footprint(board, "H1", 27, y, 30, False, shape(pcbnew.SHAPE_T_POLY, pcbnew.FILL_T_HATCH))
    footprint(board, "D1", 39, y, 0, False, dimension, shape(pcbnew.SHAPE_T_SEGMENT))
    y += 12
    kinds = (pcbnew.SHAPE_T_SEGMENT, pcbnew.SHAPE_T_ARC, pcbnew.SHAPE_T_BEZIER, pcbnew.SHAPE_T_RECT)
    for i, kind in enumerate(kinds):
        footprint(board, f"S{i}", 6 + i * 9, y, 30, i % 2, shape(kind))
    footprint(board, "S4", 42, y, 30, False, shape(pcbnew.SHAPE_T_POLY, pcbnew.FILL_T_FILLED_SHAPE))
    pcbnew.SaveBoard(os.path.join(folder, "silk.kicad_pcb"), board)


def drawn(board, layer):
    area = pcbnew.SHAPE_POLY_SET()
    items = [i for fp in board.GetFootprints() for i in fp.GraphicalItems()] + list(board.GetDrawings())
    for item in items:
        if item.IsOnLayer(layer):
            item.TransformShapeToPolySet(area, layer, 0, 1000, pcbnew.ERROR_INSIDE)
    area.Simplify()
    return area


def difference(one, other):
    total = 0
    for layer in (pcbnew.F_SilkS, pcbnew.B_SilkS):
        a, b = drawn(one, layer), drawn(other, layer)
        for first, second in ((a, b), (b, a)):
            rest = pcbnew.SHAPE_POLY_SET(first)
            rest.BooleanSubtract(second)
            total += rest.Area()
    return total / 1e12


if __name__ == "__main__":
    if len(sys.argv) == 2:
        build(sys.argv[1])
    else:
        print(difference(pcbnew.LoadBoard(sys.argv[1]), pcbnew.LoadBoard(sys.argv[2])))
