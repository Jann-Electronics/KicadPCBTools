"""Builds a board with differential pairs to route. Run with KiCad's python.exe:

    python tests/e2e/boards/differential.py <folder>
"""
import json
import os
import sys
import uuid

NETS = ["", "GND", "CAN_N", "CAN_P", "USB_DN", "USB_DP", "ETH-", "ETH+"]


def U():
    return str(uuid.uuid4())


def pad(number, x, y, net, size=(1, 1), drill=0.0):
    kind, layers = ("thru_hole circle", '"*.Cu"') if drill else ("smd rect", '"F.Cu"')
    hole = f"(drill {drill})" if drill else ""
    return (f'(pad "{number}" {kind} (at {x} {y}) (size {size[0]} {size[1]}) {hole} (layers {layers}) '
            f'(net {NETS.index(net)} "{net}") (uuid "{U()}"))')


def footprint(name, x, y, pads):
    return (f'(footprint "t:{name}" (layer "F.Cu") (uuid "{U()}") (at {x} {y}) '
            f'(property "Reference" "{name}" (at 0 0 0) (layer "F.Fab") (uuid "{U()}")) {" ".join(pads)})')


def segment(net, *points, width=0.2):
    return "".join(f'(segment (start {a[0]} {a[1]}) (end {b[0]} {b[1]}) (width {width}) (layer "F.Cu") '
                   f'(net {NETS.index(net)}) (uuid "{U()}"))' for a, b in zip(points, points[1:]))


def rectangle(x0, y0, x1, y1):
    return f"(xy {x0} {y0}) (xy {x1} {y0}) (xy {x1} {y1}) (xy {x0} {y1})"


def area(net, box, rules, layer="F.Cu"):
    return (f'(zone (net {NETS.index(net)}) (net_name "{net}") (layers "{layer}") (uuid "{U()}") (hatch edge 0.5) '
            f'(connect_pads (clearance 0.2)) (min_thickness 0.25) {rules} (polygon (pts {rectangle(*box)})))')


FILL = "(fill yes (thermal_gap 0.3) (thermal_bridge_width 0.3))"
NO_TRACKS = ("(keepout (tracks not_allowed) (vias allowed) (pads allowed) (copperpour allowed) (footprints allowed)) "
             "(fill (thermal_gap 0.5) (thermal_bridge_width 0.5))")
PARTS = [
    f'(gr_rect (start 100 100) (end 150 150) (stroke (width 0.1) (type default)) (fill none) (layer "Edge.Cuts") (uuid "{U()}"))',
    area("GND", (100.5, 100.5, 149.5, 149.5), FILL),
    area("GND", (100.5, 100.5, 149.5, 149.5), FILL, "B.Cu"),
    # Wide pads that open the pair, a ground pad between them, and an area without tracks right in the middle.
    footprint("J1", 105, 110, [pad(1, 0, -2.5, "CAN_N", (1.6, 1.6), 0.9), pad(2, 0, 2.5, "CAN_P", (1.6, 1.6), 0.9),
                               pad(3, 0, 0, "GND", (1.6, 1.6), 0.9)]),
    footprint("U1", 125, 110, [pad(1, 0, -0.635, "CAN_N", (1.5, 0.6)), pad(2, 0, 0.635, "CAN_P", (1.5, 0.6)),
                               pad(3, 0, -1.905, "GND", (1.5, 0.6)), pad(4, 0, 1.905, "GND", (1.5, 0.6))]),
    area("", (113, 109, 117, 111), NO_TRACKS),
    # A pair left half way, with its tracks far apart.
    footprint("J2", 105, 125, [pad(1, 0, -2, "USB_DN"), pad(2, 0, 2, "USB_DP")]),
    segment("USB_DN", (105, 123), (110, 123), (111, 124)),
    segment("USB_DP", (105, 127), (110, 127), (111, 126)),
    footprint("U2", 125, 125, [pad(1, 0, -0.5, "USB_DN", (1.2, 0.4)), pad(2, 0, 0.5, "USB_DP", (1.2, 0.4))]),
    # Through hole pads at both ends: the pair can go on either side.
    footprint("J3", 105, 140, [pad(1, 0, -1.27, "ETH-", (1.6, 1.6), 0.9), pad(2, 0, 1.27, "ETH+", (1.6, 1.6), 0.9)]),
    footprint("J4", 125, 140, [pad(1, 0, -1.27, "ETH-", (1.6, 1.6), 0.9), pad(2, 0, 1.27, "ETH+", (1.6, 1.6), 0.9)]),
]

# Larger than what the pair keeps from the pads on its own, so that it has to be read.
HOLE_RULE = """(version 1)
(rule "PTH hole to track"
  (condition "A.Type == 'Pad' && A.Pad_Type == 'Through-hole'")
  (constraint hole_clearance (min 1.5mm)))
"""


def net_class(name, priority, width, gap):
    return {"name": name, "priority": priority, "clearance": 0.15, "track_width": 0.2, "via_diameter": 0.6, "via_drill": 0.3,
            "diff_pair_width": width, "diff_pair_gap": gap, "diff_pair_via_gap": 0.25}


def build(folder):
    import pcbnew

    path = os.path.join(folder, "pairs.kicad_pcb")
    with open(path, "w", encoding="utf-8") as f:
        f.write(f'''(kicad_pcb (version 20240108) (generator "tests") (generator_version "8.0")
  (general (thickness 1.6)) (paper "A4")
  (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (38 "B.Mask" user) (39 "F.Mask" user) (44 "Edge.Cuts" user) (49 "F.Fab" user))
  (setup (pad_to_mask_clearance 0))
  {" ".join(f'(net {i} "{net}")' for i, net in enumerate(NETS))}
  {chr(10).join(PARTS)}
)
''')
    with open(os.path.join(folder, "pairs.kicad_pro"), "w", encoding="utf-8") as f:
        json.dump({
            "board": {"design_settings": {"rules": {
                "min_clearance": 0.1, "min_track_width": 0.15, "min_copper_edge_clearance": 0.5, "min_hole_clearance": 0.25}}},
            "net_settings": {
                "classes": [net_class("Default", 2147483647, 0.2, 0.2), net_class("USB", 0, 0.25, 0.15)],
                "netclass_patterns": [{"netclass": "USB", "pattern": "USB_*"}],
                "meta": {"version": 4},
            },
            "meta": {"filename": "pairs.kicad_pro", "version": 3},
        }, f, indent=2)
    with open(os.path.join(folder, "pairs.kicad_dru"), "w", encoding="utf-8") as f:
        f.write(HOLE_RULE)
    board = pcbnew.LoadBoard(path)
    pcbnew.ZONE_FILLER(board).Fill(board.Zones())
    pcbnew.SaveBoard(path, board)


if __name__ == "__main__":
    build(sys.argv[1])
