"""Saved profiles and net class changes, against a fake KiCad."""
import json
import os
import tempfile
import unittest
from types import SimpleNamespace

from kipy.board import BoardStackup
from kipy.board_types import ArcTrack, Pad, Track, Via, Zone
from kipy.geometry import Vector2
from kipy.project_types import NetClass
from kipy.proto.board import board_commands_pb2, board_pb2
from kipy.proto.board.board_types_pb2 import BoardLayer, ZoneType
from kipy.proto.common.commands.editor_commands_pb2 import AddToSelection, CreateItems, ItemStatusCode, UpdateItems
from kipy.proto.common.types import DocumentSpecifier
from kipy.proto.common.types.project_settings_pb2 import NetClass as NetClassProto, NetClassType

from host.errors import UserError
from host.project_file import FILENAME, OLD_FILES
from tools.impedance_profiles.tool import ImpedanceProfilesTool

PROFILE = {
    "id": "p1", "name": "USB 90 Ω", "type": "pair", "coplanar": True, "target": 90, "tolerance": 10.0,
    "layer": "BL_F_Cu", "netClass": "", "setClearance": False,
    "lines": {"BL_F_Cu": {"used": True, "above": "", "below": "BL_B_Cu", "width": 0.173, "gap": 0.127,
                          "ground": 0.102, "etch": 0, "mask": True, "c1": 0.03, "c2": None, "flipped": False}},
}


FREE = {"locked": 0, "tuned": 0}


def net_class(name: str, priority: int, **sizes) -> NetClassProto:
    proto = NetClassProto(name=name, priority=priority, type=NetClassType.NCT_EXPLICIT)
    for field, value in sizes.items():
        getattr(proto.board, field).value_nm = value
    return proto


def track(net: str, width: float, layer=BoardLayer.BL_F_Cu, length: float = 10, y: float = 0) -> Track:
    item = Track()
    item.proto.net.name = net
    item.width, item.layer = round(width * 1e6), layer
    item.start, item.end = Vector2.from_xy_mm(0, y), Vector2.from_xy_mm(length, y)
    return item


def change(width, to_width, gap=None, to_gap=None, layer="BL_F_Cu") -> dict:
    return {"layer": layer, "width": width, "gap": gap, "toWidth": to_width, "toGap": to_gap}


def stackup() -> BoardStackup:
    proto = board_pb2.BoardStackup()
    add = proto.layers.add
    add(enabled=True, type=board_pb2.BSLT_SILKSCREEN, layer=BoardLayer.BL_F_SilkS)
    mask = add(enabled=True, type=board_pb2.BSLT_SOLDERMASK, layer=BoardLayer.BL_F_Mask, user_name="F.Mask")
    mask.soldermask.epsilon_r = 3.5
    mask.soldermask.thickness.value_nm = 15240
    add(enabled=True, type=board_pb2.BSLT_COPPER, layer=BoardLayer.BL_F_Cu, user_name="Top").thickness.value_nm = 35000
    dielectric = add(enabled=True, type=board_pb2.BSLT_DIELECTRIC).dielectric
    dielectric.type = board_pb2.BSDT_PREPREG
    for thickness in (100000, 110400):
        dielectric.layer.add(epsilon_r=4.4, material_name="7628").thickness.value_nm = thickness
    add(enabled=True, type=board_pb2.BSLT_COPPER, layer=BoardLayer.BL_B_Cu, user_name="B.Cu").thickness.value_nm = 35000
    return BoardStackup(proto)


class FakeKiCad:
    """Merges the net classes field by field, as KiCad does. Priority always overrides."""

    def __init__(self, folder: str):
        self.classes = {c.name: c for c in (
            net_class("Default", 2147483647, track_width=200000, diff_pair_gap=250000, clearance=200000),
            net_class("USB", 3, diff_pair_track_width=200000, clearance=150000),
        )}
        self._client = SimpleNamespace(send=self._send)
        project = SimpleNamespace(path=folder, name="board", get_net_classes=lambda: [NetClass(c) for c in self.classes.values()])
        self.tracks = []
        self.selected = []
        self.text = ""
        self.zones = []
        self.vias = []
        self.pads = []
        self.nets = {}  # Net to its net classes, as KiCad returns them.
        self.board = SimpleNamespace(
            get_project=lambda: project, get_stackup=stackup, get_tracks=lambda: self.tracks, document=DocumentSpecifier(),
            get_as_string=lambda: self.text, get_zones=lambda: self.zones, get_pads=lambda: self.pads, get_vias=lambda: self.vias, clear_selection=lambda: self.selected.clear(),
            get_netclass_for_nets=lambda nets: {n.name: self._effective(self.nets.get(n.name, ["Default"])) for n in nets},
            client=SimpleNamespace(send=self._send_to_board))

    def _effective(self, names):
        if len(names) == 1:
            return NetClass(self.classes[names[0]])
        return NetClass(NetClassProto(name=",".join(names), type=NetClassType.NCT_IMPLICIT, constituents=names))

    def _send_to_board(self, command, response_type):
        reply = response_type()
        if isinstance(command, UpdateItems):
            changed = {}
            for packed in command.items:
                reply.updated_items.add().status.code = ItemStatusCode.ISC_OK
                new = Track()
                packed.Unpack(new.proto)
                changed[new.id.value] = new
            self.tracks = [changed.get(t.id.value, t) for t in self.tracks]
        if isinstance(command, board_commands_pb2.GetPadShapeAsPolygon):
            for pad in (p for p in self.pads if p.id in command.pads):
                reply.pads.append(pad.id)
                outline = reply.polygons.add().outline
                outline.closed = True
                for dx, dy in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                    point = outline.nodes.add().point
                    point.x_nm, point.y_nm = pad.position.x + dx * 150000, pad.position.y + dy * 150000
        if isinstance(command, AddToSelection):
            self.selected += [i.value for i in command.items]
        if isinstance(command, CreateItems):
            for packed in command.items:
                reply.created_items.add().status.code = ItemStatusCode.ISC_OK
                self.tracks.append(Track())
                packed.Unpack(self.tracks[-1].proto)
        return reply

    def _send(self, request, _response):
        for changed in request.net_classes:
            current = self.classes.setdefault(changed.name, NetClassProto(type=NetClassType.NCT_EXPLICIT))
            current.MergeFrom(changed)
            current.priority = changed.priority


class ImpedanceProfiles(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = folder.name
        self.path = os.path.join(self.folder, FILENAME)
        self.kicad = FakeKiCad(self.folder)
        self.tool = ImpedanceProfilesTool(SimpleNamespace(
            kicad=self.kicad, get_board=lambda: self.kicad.board, get_poll_board=lambda: self.kicad.board))

    def apply(self, name, create, values, tracks=()) -> dict:
        return self.tool.apply(self.folder, name, create, values, "pairWidth", list(tracks))

    def classes(self) -> dict:
        return {c["name"]: c for c in self.tool.state()["classes"]}

    def test_the_stackup_has_every_dielectric_sheet(self):
        layers = self.tool.state()["stackup"]
        self.assertEqual([(l["kind"], l["name"], l["thickness"], l["er"]) for l in layers], [
            ("mask", "F.Mask", 0.01524, 3.5), ("copper", "Top", 0.035, None),
            ("prepreg", "Prepreg", 0.1, 4.4), ("prepreg", "Prepreg", 0.1104, 4.4), ("copper", "B.Cu", 0.035, None)])
        self.assertEqual(layers[1]["id"], "BL_F_Cu")
        self.assertEqual(len({l["id"] for l in layers}), len(layers))

    def test_classes_say_what_they_inherit(self):
        self.assertEqual([c["name"] for c in self.tool.state()["classes"]], ["USB", "Default"])
        self.assertEqual(self.classes()["USB"]["pairWidth"], 0.2)
        self.assertIsNone(self.classes()["USB"]["pairGap"])

    def test_applying_touches_only_the_given_values(self):
        classes = self.apply("USB", False, {"pairWidth": 0.1725, "pairGap": 0.127})["classes"]
        usb = next(c for c in classes if c["name"] == "USB")
        self.assertEqual((usb["pairWidth"], usb["pairGap"], usb["clearance"], usb["priority"]), (0.1725, 0.127, 0.15, 3))

    def test_a_new_class_goes_after_the_others(self):
        self.apply(" ETH ", True, {"trackWidth": 0.3})
        self.assertEqual((self.classes()["ETH"]["priority"], self.classes()["ETH"]["trackWidth"]), (4, 0.3))

    def test_what_is_refused(self):
        for args in ((self.folder, "USB", True, {"pairGap": 0.1}), (self.folder, "Gone", False, {"pairGap": 0.1}),
                     (self.folder, "A,B", True, {"pairGap": 0.1}), (self.folder, " ", True, {"pairGap": 0.1}),
                     (self.folder, "USB", False, {"pairGap": 0}), (self.folder, "USB", False, {}),
                     ("other", "USB", False, {"pairGap": 0.1})):
            with self.subTest(args), self.assertRaises(UserError):
                self.tool.apply(*args, "pairWidth", [])
        self.assertEqual(set(self.classes()), {"USB", "Default"})

    def test_a_value_kicad_did_not_take_is_reported(self):
        self.kicad._client.send = lambda *_args: None
        with self.assertRaises(UserError):
            self.apply("USB", False, {"pairGap": 0.1})

    def route(self, *tracks):
        for number, item in enumerate(tracks):
            item.proto.id.value = str(number)
        self.kicad.tracks = list(tracks)

    def test_the_tracks_of_a_class_by_layer_and_width(self):
        self.kicad.nets = {"D+": ["USB"], "D-": ["USB"]}
        arc = ArcTrack()
        arc.proto.net.name, arc.width, arc.layer = "D+", 200000, BoardLayer.BL_B_Cu
        arc.start, arc.mid, arc.end = (Vector2.from_xy_mm(*p) for p in ((1, 0), (0, 1), (-1, 0)))
        self.route(track("D+", 0.2), track("D-", 0.2, length=5), track("D-", 0.15, length=1), arc, track("GND", 0.2))
        self.assertEqual(self.tool.tracks("USB", "pairWidth"), [
            {"layer": "BL_F_Cu", "width": 0.15, "gap": None, "count": 1, "length": 1, **FREE},
            {"layer": "BL_F_Cu", "width": 0.2, "gap": None, "count": 2, "length": 15, **FREE},
            {"layer": "BL_B_Cu", "width": 0.2, "gap": None, "count": 1, "length": 3.14, **FREE}])
        self.assertEqual([t["count"] for t in self.tool.tracks("Default", "pairWidth")], [1])

    def test_a_net_with_several_classes_belongs_to_the_one_that_sets_its_width(self):
        self.kicad.classes["Slow"] = net_class("Slow", 1, clearance=100000)
        self.kicad.nets = {"A": ["Slow", "USB", "Default"]}
        self.route(track("A", 0.2))
        self.assertEqual(len(self.tool.tracks("USB", "pairWidth")), 1)
        # Writing a width to it would make Slow win: it has a better priority.
        self.assertEqual(len(self.tool.tracks("Slow", "pairWidth")), 1)
        self.kicad.classes["Slow"].board.diff_pair_track_width.value_nm = 100000
        self.assertEqual(self.tool.tracks("USB", "pairWidth"), [])

    def test_only_the_chosen_widths_of_the_class_change(self):
        self.kicad.nets = {"D+": ["USB"]}
        self.route(track("D+", 0.2), track("D+", 0.15), track("D+", 0.2, BoardLayer.BL_B_Cu), track("GND", 0.2))
        changes = [change(0.2, 0.1725), change(0.2, 0.18, layer="BL_B_Cu")]
        self.assertEqual(self.apply("USB", False, {"pairWidth": 0.1725}, changes)["resized"], 2)
        self.assertEqual([t.width for t in self.kicad.tracks], [172500, 150000, 180000, 200000])

    def test_the_tracks_of_a_class_are_selected_in_kicad(self):
        self.kicad.nets = {"D+": ["USB"], "D-": ["USB"]}
        self.route(track("D+", 0.2), track("D-", 0.2, y=0.33), track("D-", 0.2, y=3, length=2), track("GND", 0.2))
        pair = {"layer": "BL_F_Cu", "width": 0.2, "gap": 0.13}
        for group, expected in ((None, ["0", "1", "2"]), (pair, ["0", "1"]), ({**pair, "gap": None}, ["2"]), ({**pair, "width": 0.3}, [])):
            with self.subTest(group):
                self.assertEqual(self.tool.select("USB", "pairWidth", group), len(expected))
                self.assertEqual(self.kicad.selected, expected)

    def test_a_pair_shows_its_own_gap_and_takes_the_new_one(self):
        self.kicad.nets = {"D+": ["USB"], "D-": ["USB"]}
        self.route(track("D+", 0.2), track("D-", 0.2, y=0.33), track("D-", 0.2, y=3, length=2))
        self.assertEqual([(g["gap"], g["count"]) for g in self.tool.tracks("USB", "pairWidth")], [(0.13, 2), (None, 1)])
        self.assertEqual([(g["gap"], g["count"]) for g in self.tool.tracks("USB", "trackWidth")], [(None, 3)])
        done = self.apply("USB", False, {"pairWidth": 0.224, "pairGap": 0.15}, [change(0.2, 0.224, 0.13, 0.15)])
        self.assertEqual((done["resized"], done["stuck"]), (2, 0))
        # The four ends stay in place, each with a short segment.
        self.assertEqual([(g["width"], g["gap"], g["count"]) for g in self.tool.tracks("USB", "pairWidth")],
                         [(0.224, 0.15, 2), (0.2, None, 1), (0.224, None, 4)])
        self.assertEqual([t.start.y for t in self.kicad.tracks[:3]], [-22000, 352000, 3000000])

    def test_the_short_ways_out_of_vias_and_pads_are_not_a_pair(self):
        self.kicad.nets = {"D+": ["USB"], "D-": ["USB"]}

        def via(net, y):
            item = Via()
            item.proto.net.name, item.position, item.diameter = net, Vector2.from_xy_mm(0, y), 450000
            return item

        def pad(net, y):
            item = Pad()
            item.proto.net.name, item.proto.id.value, item.position = net, net, Vector2.from_xy_mm(0, y)
            item.proto.pad_stack.layers.append(BoardLayer.BL_F_Cu)
            return item

        # Across the centers of two vias 0.577 mm apart, and the pair itself farther on.
        self.route(*(track(net, 0.224, length=length, y=y) for length, ys in ((0.1, (0, 0.577)), (10, (5, 5.375))) for net, y in zip(("D+", "D-"), ys)))
        gaps = lambda: [(g["gap"], g["count"]) for g in self.tool.tracks("USB", "pairWidth")]
        self.assertEqual(gaps(), [(0.151, 2), (0.353, 2)])
        for name, make in (("vias", via), ("pads", pad)):
            with self.subTest(name):
                self.kicad.vias, self.kicad.pads = [], []
                setattr(self.kicad, name, [make("D+", 0), make("D-", 0.577)])
                self.assertEqual(gaps(), [(0.151, 2), (None, 2)])
                # Those of another net do not count.
                setattr(self.kicad, name, [make("GND", 0), make("GND", 0.577)])
                self.assertEqual(gaps(), [(0.151, 2), (0.353, 2)])
        # A long track that only starts in a via is still a pair.
        self.kicad.pads, self.kicad.vias = [], [via("D+", 5), via("D-", 5.375)]
        self.assertEqual(gaps(), [(0.151, 2), (0.353, 2)])

    def route_two_pairs(self):
        self.kicad.nets = {"D+": ["USB"], "D-": ["USB"]}
        self.route(track("D+", 0.2), track("D-", 0.2, y=0.33), track("D+", 0.2, y=9), track("D-", 0.2, y=9.33))
        self.kicad.classes["USB"].board.diff_pair_track_width.value_nm = 200000

    def test_locked_tracks_and_their_partners_stay(self):
        self.route_two_pairs()
        self.kicad.tracks[1].locked = True
        self.assertEqual([(g["count"], g["locked"]) for g in self.tool.tracks("USB", "pairWidth")], [(4, 2)])
        done = self.apply("USB", False, {"pairWidth": 0.224}, [change(0.2, 0.224, 0.13, 0.15)])
        self.assertEqual((done["resized"], done["stuck"]), (2, 0))
        self.assertEqual([t.width for t in self.kicad.tracks[:4]], [200000, 200000, 224000, 224000])

    def test_a_locked_track_does_not_follow_the_one_before_it(self):
        self.kicad.nets = {"D+": ["USB"], "D-": ["USB"]}
        ahead = track("D+", 0.2)
        ahead.start, ahead.end = Vector2.from_xy_mm(10, 0), Vector2.from_xy_mm(12, -2)
        ahead.locked = True
        self.route(track("D+", 0.2), track("D-", 0.2, y=0.33), ahead)
        self.apply("USB", False, {"pairWidth": 0.2}, [change(0.2, 0.2, 0.13, 0.2)])
        self.assertEqual((self.kicad.tracks[0].start.y, self.kicad.tracks[2].start.y), (-35000, 0))

    def test_tuning_patterns_only_change_when_asked(self):
        self.route_two_pairs()
        self.kicad.text = '(kicad_pcb\n\t(generated\n\t\t(type tuning_pattern)\n\t\t(members "2" "x"\n\t\t\t"y"\n\t\t)\n\t)\n\t(group ""\n\t\t(members "0")\n\t)\n)'
        self.assertEqual([(g["count"], g["tuned"]) for g in self.tool.tracks("USB", "pairWidth")], [(4, 2)])
        for tuned, resized in ((False, 2), (True, 2)):
            done = self.tool.apply(self.folder, "USB", False, {"pairWidth": 0.224}, "pairWidth", [change(0.2, 0.224, 0.13, 0.15)], tuned)
            self.assertEqual((done["resized"], self.kicad.tracks[2].width), (resized, 224000 if tuned else 200000))

    def test_the_checks_of_the_board(self):
        found = self.tool.checks()
        self.assertEqual(found, {"minTrackWidth": 0.2, "hasStackup": False, "planes": []})
        self.kicad.text = "(kicad_pcb\n\t(setup\n\t\t(stackup\n\t\t)\n\t)\n)"
        for kind, net, layer in ((ZoneType.ZT_COPPER, "GND", "BL_In1_Cu"), (ZoneType.ZT_COPPER, "", "BL_In2_Cu"),
                                 (ZoneType.ZT_TEARDROP, "A", "BL_F_Cu")):
            zone = Zone()
            zone.proto.type = kind
            zone.proto.layers.append(BoardLayer.Value(layer))
            zone.proto.copper_settings.net.name = net
            self.kicad.zones.append(zone)
        with open(os.path.join(self.folder, "board.kicad_pro"), "w", encoding="utf-8") as file:
            json.dump({"board": {"design_settings": {"rules": {"min_track_width": 0.1}}}}, file)
        self.assertEqual(self.tool.checks(), {"minTrackWidth": 0.1, "hasStackup": True, "planes": ["BL_In1_Cu"]})

    def plane(self, *rectangles, hole=None, layer="BL_B_Cu"):
        zone = Zone()
        zone.proto.type = ZoneType.ZT_COPPER
        zone.proto.layers.append(BoardLayer.Value(layer))
        zone.proto.copper_settings.net.name = "GND"
        if rectangles:
            fill = zone.proto.filled_polygons.add(layer=BoardLayer.Value(layer))
        for rectangle in rectangles:
            polygon = fill.shapes.polygons.add()
            for ring, box in ((polygon.outline, rectangle), *([(polygon.holes.add(), hole)] if hole else [])):
                x0, y0, x1, y1 = box
                ring.closed = True
                for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1)):
                    node = ring.nodes.add()
                    node.point.x_nm, node.point.y_nm = round(x * 1e6), round(y * 1e6)
        self.kicad.zones = [zone]

    def test_tracks_off_their_plane_are_found(self):
        self.kicad.nets = {"D+": ["USB"], "D-": ["USB"]}
        self.route(track("D+", 0.2), track("D-", 0.2, y=5), track("GND", 0.2, y=5))

        def uncovered(planes=("BL_B_Cu",)):
            found = self.tool.uncovered("USB", "pairWidth", {"BL_F_Cu": list(planes), "BL_In1_Cu": ["BL_B_Cu"]})
            return [(u["filled"], u["length"], u["tracks"]) for u in found]

        self.plane((-1, -1, 11, 6))
        self.assertEqual(uncovered(), [])
        self.plane((-1, -1, 7, 1))
        self.assertEqual(uncovered(), [(True, 13, ["0", "1"])])
        # Crossing a split counts, the clearance of a via does not.
        self.plane((-1, -1, 4, 6), (4.25, -1, 11, 6))
        self.assertEqual(uncovered(), [(True, 0.5, ["0", "1"])])
        self.plane((-1, -1, 11, 6), hole=(5, -0.5, 6, 0.5))
        self.assertEqual(uncovered(), [])
        self.plane((-1, -1, 11, 6), hole=(3, -0.5, 7, 0.5))
        self.assertEqual(uncovered(), [(True, 4, ["0"])])
        self.plane()
        self.assertEqual(uncovered(), [(False, 0, [])])
        self.assertEqual(uncovered(["BL_In1_Cu"]), [])
        self.tool.select_tracks(["1"])
        self.assertEqual(self.kicad.selected, ["1"])

    def test_a_pair_that_cannot_move_keeps_its_width(self):
        self.kicad.nets = {"D+": ["USB"], "D-": ["USB"]}
        self.route(track("D+", 0.2, length=0.03), track("D-", 0.2, length=0.03, y=0.33))
        done = self.apply("USB", False, {"pairWidth": 0.224}, [change(0.2, 0.224, 0.13, 0.15)])
        self.assertEqual((done["resized"], done["stuck"]), (0, 2))
        self.assertEqual([t.width for t in self.kicad.tracks], [200000, 200000])

    def test_profiles_come_back_as_saved(self):
        self.assertEqual(self.tool.open()["profiles"], [])
        self.tool.save(self.folder, [PROFILE])
        self.assertEqual(self.tool.open()["profiles"], [PROFILE])
        following = {**PROFILE, "lines": {"BL_F_Cu": {**PROFILE["lines"]["BL_F_Cu"], "ground": None}}}
        self.tool.save(self.folder, [following])
        self.assertEqual(self.tool.open()["profiles"], [following])
        self.assertEqual(os.listdir(self.folder), [FILENAME])

    def test_a_profile_without_mask_thickness_uses_the_one_of_the_board(self):
        line = {k: v for k, v in PROFILE["lines"]["BL_F_Cu"].items() if k not in ("c1", "c2")}
        self.tool.save(self.folder, [{**PROFILE, "lines": {"BL_F_Cu": line}}])
        self.assertEqual(self.tool.open()["profiles"][0]["lines"]["BL_F_Cu"], {**line, "c1": None, "c2": None})

    def test_a_damaged_file_is_not_overwritten(self):
        line = {**PROFILE["lines"]["BL_F_Cu"], "width": "0.2"}
        self.path = os.path.join(self.folder, OLD_FILES["impedance-profiles"])
        for content in ("{", "[]", json.dumps({"version": 2, "profiles": []}), '{"version": 1, "profiles": [3]}',
                        json.dumps({"version": 1, "profiles": [{**PROFILE, "lines": {"BL_F_Cu": line}}]}),
                        json.dumps({"version": 1, "profiles": [{**PROFILE, "target": float("nan")}]})):
            with self.subTest(content):
                with open(self.path, "w", encoding="utf-8") as file:
                    file.write(content)
                with self.assertRaises(UserError):
                    self.tool.open()
                with open(self.path, encoding="utf-8") as file:
                    self.assertEqual(file.read(), content)

    def test_invalid_profiles_are_not_saved(self):
        self.tool.save(self.folder, [PROFILE])
        with self.assertRaises(ValueError):
            self.tool.save(self.folder, [{**PROFILE, "target": None}])
        self.assertEqual(self.tool.open()["profiles"], [PROFILE])

    def test_a_folder_that_is_gone(self):
        with self.assertRaises(UserError):
            self.tool.save(os.path.join(self.folder, "gone"), [PROFILE])


if __name__ == "__main__":
    unittest.main()
