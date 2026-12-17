"""Builds the board of tests/e2e/test_zone_corner_rounding.py. Run with KiCad's python.exe:

    python tests/e2e/boards/zones.py <path>.kicad_pcb
"""
import sys

import pcbnew

mm = pcbnew.FromMM


def square(ox, oy, side=25):
    return [(ox, oy), (ox + side, oy), (ox + side, oy + side), (ox, oy + side)]


def add_chain(chain, points):
    for x, y in points:
        chain.Append(mm(x), mm(y))
    chain.SetClosed(True)


def make_zone(board, net, name, points, hole=None, layers=(pcbnew.F_Cu,)):
    zone = pcbnew.ZONE(board)
    layer_set = pcbnew.LSET()
    for layer in layers:
        layer_set.AddLayer(layer)
    zone.SetLayerSet(layer_set)
    zone.SetZoneName(name)
    if net is not None:
        zone.SetNet(net)
    zone.SetIslandRemovalMode(pcbnew.ISLAND_REMOVAL_MODE_NEVER)
    poly = zone.Outline()
    add_chain(poly.Outline(poly.NewOutline()), points)
    if hole:
        poly.NewHole(0)
        add_chain(poly.Hole(0, 0), hole)
    zone.HatchBorder()
    board.Add(zone)
    return zone


def build(path):
    board = pcbnew.CreateEmptyBoard()
    net = pcbnew.NETINFO_ITEM(board, "GND")
    board.Add(net)

    make_zone(board, net, "ZSIMPLE", square(100, 50))
    make_zone(board, net, "ZHOLE", square(135, 50), hole=square(143, 58, 8))
    make_zone(board, net, "ZARC", square(170, 50))
    make_zone(board, net, "ZTEAR", square(205, 50))

    smooth = make_zone(board, net, "ZSMOOTH", square(100, 85))
    smooth.SetCornerSmoothingType(pcbnew.ZONE_SETTINGS.CORNER_SMOOTHING_FILLET)
    smooth.SetCornerRadius(mm(3))

    custom = make_zone(board, net, "ZCUSTOM", square(135, 85), layers=(pcbnew.F_Cu, pcbnew.B_Cu))
    custom.SetAssignedPriority(7)
    custom.SetMinThickness(mm(0.3))
    custom.SetLocalClearance(mm(0.4))
    custom.SetThermalReliefGap(mm(0.6))
    custom.SetThermalReliefSpokeWidth(mm(0.7))
    custom.SetFillMode(pcbnew.ZONE_FILL_MODE_HATCH_PATTERN)
    custom.SetHatchThickness(mm(0.5))
    custom.SetHatchGap(mm(0.9))

    make_zone(board, net, "ZLOCKED", square(170, 85)).SetLocked(True)

    hatch = make_zone(board, net, "ZHATCH", square(205, 85))
    hatch.SetFillMode(pcbnew.ZONE_FILL_MODE_HATCH_PATTERN)
    hatch.SetHatchThickness(mm(0.4))
    hatch.SetHatchGap(mm(1.1))
    hatch.SetHatchSmoothingLevel(2)
    hatch.SetHatchSmoothingValue(0.3)

    grouped = make_zone(board, net, "ZGROUP", square(100, 120))
    group = pcbnew.PCB_GROUP(board)
    group.SetName("GRP")
    board.Add(group)
    group.AddItem(grouped)

    make_zone(board, None, "ZNONET", square(135, 120))

    rule = make_zone(board, None, "ZRULE", square(170, 120))
    rule.SetIsRuleArea(True)
    rule.SetDoNotAllowTracks(True)

    pcbnew.SaveBoard(path, board)


def block_range(text, name):
    start = text.index(f'(name "{name}")')
    pts = text.index("(pts", start)
    depth, i = 0, pts
    while True:
        depth += {"(": 1, ")": -1}.get(text[i], 0)
        if depth == 0:
            return start, pts, i + 1
        i += 1


def add_real_arc(path):
    """A real arc is not easy to create with pcbnew from Python."""
    with open(path, encoding="utf-8") as f:
        text = f.read()

    # Top right corner of ZARC rounded with R=5 mm.
    _, pts, end = block_range(text, "ZARC")
    mid_x, mid_y = 190 + 5 * 0.7071067811865476, 55 - 5 * 0.7071067811865476
    text = text[:pts] + (
        "(pts (xy 170 50) (xy 190 50) "
        f"(arc (start 190 50) (mid {mid_x:.6f} {mid_y:.6f}) (end 195 55)) "
        "(xy 195 75) (xy 170 75))"
    ) + text[end:]

    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def fill(path):
    board = pcbnew.LoadBoard(path)
    pcbnew.ZONE_FILLER(board).Fill(board.Zones())
    pcbnew.SaveBoard(path, board)


def add_teardrop_attribute(path):
    """After filling: the pcbnew fill does not keep a teardrop zone this way."""
    with open(path, encoding="utf-8") as f:
        text = f.read()
    marker = '(name "ZTEAR")'
    at = text.index(marker) + len(marker)
    text = text[:at] + "\n\t\t(attr\n\t\t\t(teardrop\n\t\t\t\t(type padvia)\n\t\t\t)\n\t\t)" + text[at:]
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


if __name__ == "__main__":
    target = sys.argv[1]
    build(target)
    add_real_arc(target)
    fill(target)
    add_teardrop_attribute(target)
