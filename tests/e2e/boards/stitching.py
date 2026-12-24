"""Builds the boards of the e2e tests that use SCRIPT = "stitching". Run with KiCad's python.exe:

    python tests/e2e/boards/stitching.py <folder>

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


def zone(net, name, layers, x0=100, y0=100, x1=200, y1=160, priority=0):
    lay = " ".join(f'"{layer}"' for layer in layers)
    return f'''(zone (net {net}) (net_name "{name}") (layers {lay}) (uuid "{U()}") (hatch edge 0.5) (priority {priority})
      (connect_pads (clearance 0.2)) (min_thickness 0.25)
      (fill yes (thermal_gap 0.5) (thermal_bridge_width 0.5))
      (polygon (pts {_pts(x0, y0, x1, y1)})))'''


def keepout(x0, y0, x1, y1):
    return f'''(zone (net 0) (net_name "") (layers "F.Cu" "B.Cu") (uuid "{U()}") (hatch edge 0.5)
      (connect_pads (clearance 0)) (min_thickness 0.25)
      (keepout (tracks allowed) (vias not_allowed) (pads allowed) (copperpour allowed) (footprints allowed))
      (fill (thermal_gap 0.5) (thermal_bridge_width 0.5))
      (polygon (pts {_pts(x0, y0, x1, y1)})))'''


def footprint(x, y, content):
    return f'(footprint "t:f" (layer "F.Cu") (uuid "{U()}") (at {x} {y}) {content})'


def smd_pad(clearance=None):
    extra = f" (clearance {clearance})" if clearance is not None else ""
    return f'(pad "1" smd rect (at 0 0) (size 1 1) (layers "B.Cu") (net 3 "SIG"){extra} (uuid "{U()}"))'


def thru_pad(drill=0.8):
    return f'(pad "1" thru_hole circle (at 0 0) (size 1.6 1.6) (drill {drill}) (layers "*.Cu") (net 3 "SIG") (uuid "{U()}"))'


EDGE_RECT = '(gr_rect (start 100 100) (end 200 160) (stroke (width 0.1) (type default)) (fill none) (layer "Edge.Cuts") (uuid "{}"))'
DEFAULT_RULES = {
    "min_clearance": 0.0,
    "min_via_diameter": 0.5,
    "min_through_hole_diameter": 0.3,
    "min_via_annular_width": 0.1,
    "min_copper_edge_clearance": 0.5,
    "min_hole_clearance": 0.25,
    "min_hole_to_hole": 0.25,
}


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

    # Everything a via must avoid. Tracks end on pads: a track that reaches no pad
    # gets its net changed by KiCad when the board is loaded, hiding a short.
    write_board(folder, "features", [
        EDGE_RECT.format(U()),
        f'(gr_arc (start 110 160) (mid 120 165) (end 130 160) (stroke (width 0.1) (type default)) (layer "Edge.Cuts") (uuid "{U()}"))',
        f'(gr_circle (center 170 145) (end 172 145) (stroke (width 0.1) (type default)) (fill none) (layer "Edge.Cuts") (uuid "{U()}"))',
        gnd_both,
        f'(arc (start 130 130) (mid 140 120) (end 150 130) (width 0.25) (layer "B.Cu") (net 3) (uuid "{U()}"))',
        footprint(130, 130, smd_pad()),
        footprint(150, 130, smd_pad()),
        footprint(120, 110, smd_pad(clearance=1.0)),
        footprint(185, 130, thru_pad()),
        keepout(160, 105, 170, 115),
        footprint(185, 110, keepout(180, 105, 190, 115)),  # Footprint zones use board coordinates.
        footprint(180, 152, f'(fp_line (start -2 0) (end 2 0) (stroke (width 0.1) (type default)) (layer "Edge.Cuts") (uuid "{U()}"))'),
        f'(gr_rect (start 105 145) (end 125 155) (stroke (width 0.2) (type default)) (fill solid) (layer "B.Cu") (uuid "{U()}"))',
        footprint(192, 150, f'(fp_rect (start -1 -1) (end 1 1) (stroke (width 0.1) (type default)) (fill solid) (layer "B.Cu") (uuid "{U()}"))'),
        f'(gr_text "TXT" (at 150 150) (layer "B.Cu") (uuid "{U()}") (effects (font (size 3 3) (thickness 0.5)) (justify mirror)))',
    ], rules={"min_hole_clearance": 0.5})

    # A plane of another net that has to open around the new vias.
    write_board(folder, "planes", [
        EDGE_RECT.format(U()),
        gnd_both,
        zone(2, "VCC", ["In1.Cu"]),
    ], inner=True)

    # A power zone on B.Cu, over the GND zone, on a board where GND is also on an inner layer.
    write_board(folder, "power", [
        EDGE_RECT.format(U()),
        zone(1, "GND", ["F.Cu", "In1.Cu", "B.Cu"]),
        zone(2, "VCC", ["B.Cu"], 120, 115, 170, 145, priority=1),
    ], inner=True)

    # GND only shows on the inner layers: another net takes both outer ones.
    write_board(folder, "inner", [
        EDGE_RECT.format(U()),
        zone(1, "GND", ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"]),
        zone(2, "VCC", ["F.Cu", "B.Cu"], priority=1),
    ], inner=True)

    # GND on B.Cu covers only the left half; stricter via minimums than KiCad's defaults.
    write_board(folder, "two_layers", [
        EDGE_RECT.format(U()),
        zone(1, "GND", ["F.Cu"]),
        zone(1, "GND", ["B.Cu"], x1=150),
    ], rules={"min_via_diameter": 0.7, "min_through_hole_diameter": 0.35})


if __name__ == "__main__":
    build(sys.argv[1])
