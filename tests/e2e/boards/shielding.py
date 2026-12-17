"""Builds the boards of the e2e tests that use SCRIPT = "shielding". Run with KiCad's python.exe:

    python tests/e2e/boards/shielding.py <folder>

Each board gets a .kicad_pro with its design rules, and its zones filled.
"""
import json
import os
import sys
import uuid

import pcbnew


def U():
    return str(uuid.uuid4())


def _pts(x0, y0, x1, y1):
    return f"(xy {x0} {y0}) (xy {x1} {y0}) (xy {x1} {y1}) (xy {x0} {y1})"


def zone(net, name, layers, x0=100, y0=100, x1=200, y1=160):
    lay = " ".join(f'"{layer}"' for layer in layers)
    return f'''(zone (net {net}) (net_name "{name}") (layers {lay}) (uuid "{U()}") (hatch edge 0.5)
      (connect_pads (clearance 0.2)) (min_thickness 0.25)
      (fill yes (thermal_gap 0.5) (thermal_bridge_width 0.5))
      (polygon (pts {_pts(x0, y0, x1, y1)})))'''


def keepout(x0, y0, x1, y1):
    return f'''(zone (net 0) (net_name "") (layers "F.Cu" "B.Cu") (uuid "{U()}") (hatch edge 0.5)
      (connect_pads (clearance 0)) (min_thickness 0.25)
      (keepout (tracks allowed) (vias not_allowed) (pads allowed) (copperpour allowed) (footprints allowed))
      (fill (thermal_gap 0.5) (thermal_bridge_width 0.5))
      (polygon (pts {_pts(x0, y0, x1, y1)})))'''


def smd_pad(x, y, net, name):
    pad = f'(pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu") (net {net} "{name}") (uuid "{U()}"))'
    return f'(footprint "t:f" (layer "F.Cu") (uuid "{U()}") (at {x} {y}) {pad})'


def segment(a, b, net, width=0.25, layer="F.Cu"):
    return f'(segment (start {a[0]} {a[1]}) (end {b[0]} {b[1]}) (width {width}) (layer "{layer}") (net {net}) (uuid "{U()}"))'


def arc(a, m, b, net, width=0.25, layer="F.Cu"):
    return (f'(arc (start {a[0]} {a[1]}) (mid {m[0]} {m[1]}) (end {b[0]} {b[1]}) (width {width}) '
            f'(layer "{layer}") (net {net}) (uuid "{U()}"))')


def edge_rect(x0, y0, x1, y1):
    return (f'(gr_rect (start {x0} {y0}) (end {x1} {y1}) (stroke (width 0.1) (type default)) (fill none) '
            f'(layer "Edge.Cuts") (uuid "{U()}"))')


DEFAULT_RULES = {
    "min_clearance": 0.0,
    "min_via_diameter": 0.5,
    "min_through_hole_diameter": 0.3,
    "min_via_annular_width": 0.1,
    "min_copper_edge_clearance": 0.5,
    "min_hole_clearance": 0.25,
    "min_hole_to_hole": 0.25,
}


def straight_route(y=130):
    """A SIG route that starts and ends on pads.

    A track that reaches no pad gets its net changed by KiCad when the board is
    loaded, which would hide a short.
    """
    return [smd_pad(110, y, 3, "SIG"), smd_pad(190, y, 3, "SIG"), segment((110, y), (190, y), 3)]


def write_board(folder, name, parts, rules=None, inner=False):
    path = os.path.join(folder, f"{name}.kicad_pcb")
    inner_layers = '(1 "In1.Cu" signal) (2 "In2.Cu" signal)' if inner else ""
    with open(path, "w", encoding="utf-8") as f:
        f.write(f'''(kicad_pcb (version 20240108) (generator "tests") (generator_version "8.0")
  (general (thickness 1.6)) (paper "A4")
  (layers (0 "F.Cu" signal) {inner_layers} (31 "B.Cu" signal)
    (36 "B.SilkS" user "B.Silkscreen") (37 "F.SilkS" user "F.Silkscreen")
    (38 "B.Mask" user) (39 "F.Mask" user)
    (44 "Edge.Cuts" user) (46 "B.CrtYd" user "B.Courtyard") (47 "F.CrtYd" user "F.Courtyard"))
  (setup (pad_to_mask_clearance 0))
  (net 0 "") (net 1 "GND") (net 2 "VCC") (net 3 "SIG")
  {chr(10).join(parts)}
)
''')
    with open(os.path.join(folder, f"{name}.kicad_pro"), "w", encoding="utf-8") as f:
        json.dump({
            "board": {"design_settings": {"rules": {**DEFAULT_RULES, **(rules or {})}}},
            "meta": {"filename": f"{name}.kicad_pro", "version": 3},
        }, f, indent=2)
    board = pcbnew.LoadBoard(path)
    pcbnew.ZONE_FILLER(board).Fill(board.Zones())
    pcbnew.SaveBoard(path, board)


def build(folder):
    os.makedirs(folder, exist_ok=True)
    gnd_both = zone(1, "GND", ["F.Cu", "B.Cu"])

    # A route with a straight, an arc and a straight, and something on each stretch to avoid:
    # a VCC track above the first straight, a keepout below the second, a board cutout above it.
    write_board(folder, "features", [
        edge_rect(100, 100, 200, 160),
        gnd_both,
        smd_pad(110, 130, 3, "SIG"),
        smd_pad(190, 130, 3, "SIG"),
        segment((110, 130), (140, 130), 3),
        arc((140, 130), (150, 120), (160, 130), 3),
        segment((160, 130), (190, 130), 3),
        smd_pad(120, 128.6, 2, "VCC"),
        smd_pad(135, 128.6, 2, "VCC"),
        segment((120, 128.6), (135, 128.6), 2),
        keepout(165, 130, 175, 135),
        edge_rect(178, 125, 186, 128.9),
    ])

    # A plane of another net that has to open around the new vias.
    write_board(folder, "planes", [edge_rect(100, 100, 200, 160), gnd_both, zone(2, "VCC", ["In1.Cu"])]
                + straight_route(), inner=True)

    # Plain board for groups and undo; stricter via minimums than KiCad's defaults.
    write_board(folder, "groups", [edge_rect(100, 100, 200, 160), gnd_both] + straight_route(),
                rules={"min_via_diameter": 0.7, "min_through_hole_diameter": 0.35})


if __name__ == "__main__":
    build(sys.argv[1])
