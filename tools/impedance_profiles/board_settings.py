"""Stackup and net classes of the open board."""
from google.protobuf.empty_pb2 import Empty
from kipy.proto.board.board_pb2 import BoardStackupDielectricType, BoardStackupLayerType
from kipy.proto.board.board_types_pb2 import BoardLayer, ZoneType
from kipy.proto.common.commands.project_commands_pb2 import SetNetClasses
from kipy.proto.common.types import MapMergeMode
from kipy.proto.common.types.project_settings_pb2 import NetClassType

from host.errors import UserError
from pcb.geometry import mm_to_nm
from pcb.via_manager import read_board_rules

# Name in the interface and class field in the API.
NET_CLASS_FIELDS = {
    "trackWidth": "track_width",
    "pairWidth": "diff_pair_track_width",
    "pairGap": "diff_pair_gap",
    "clearance": "clearance",
}


def mm(nm: int) -> float:
    return round(nm / 1e6, 6)


def read_stackup(board) -> list[dict]:
    """Layers from top to bottom, in mm. The silkscreen does not affect the impedance."""
    layers = []
    for entry in board.get_stackup().layers:
        layer = entry._proto
        if not layer.enabled:
            continue
        if layer.type == BoardStackupLayerType.BSLT_COPPER:
            layers.append({"id": BoardLayer.Name(layer.layer), "name": layer.user_name, "kind": "copper",
                           "material": layer.material_name, "thickness": mm(layer.thickness.value_nm), "er": None})
        elif layer.type == BoardStackupLayerType.BSLT_SOLDERMASK:
            mask = layer.soldermask
            layers.append({"id": BoardLayer.Name(layer.layer), "name": layer.user_name, "kind": "mask",
                           "material": mask.material_name, "thickness": mm(mask.thickness.value_nm), "er": mask.epsilon_r})
        elif layer.type == BoardStackupLayerType.BSLT_DIELECTRIC:
            core = layer.dielectric.type == BoardStackupDielectricType.BSDT_CORE
            for sheet in layer.dielectric.layer:
                layers.append({"id": f"dielectric-{len(layers)}", "name": "Core" if core else "Prepreg",
                               "kind": "core" if core else "prepreg", "material": sheet.material_name,
                               "thickness": mm(sheet.thickness.value_nm), "er": sheet.epsilon_r})
    return layers


def read_checks(board) -> dict:
    """What makes a result wrong or a width not allowed. Slower than the stackup: it reads the zones and the board text."""
    planes = {layer for zone in board.get_zones() for layer in zone.proto.layers
              if zone.proto.type == ZoneType.ZT_COPPER and zone.proto.copper_settings.net.name}
    return {
        "minTrackWidth": mm(read_board_rules(board).min_track_width),
        # Without one, the API gives KiCad's default as if it were the one of the board.
        "hasStackup": "\n\t\t(stackup" in board.get_as_string(),
        "planes": [BoardLayer.Name(layer) for layer in sorted(planes)],
    }


def read_net_classes(board) -> list[dict]:
    """A None value is inherited from Default."""
    classes = []
    for net_class in board.get_project().get_net_classes():
        proto = net_class._proto
        if proto.type != NetClassType.NCT_EXPLICIT:
            continue
        values = {name: mm(getattr(proto.board, field).value_nm) if proto.board.HasField(field) else None
                  for name, field in NET_CLASS_FIELDS.items()}
        classes.append({"name": proto.name, "priority": proto.priority, **values})
    return sorted(classes, key=lambda c: (c["name"] == "Default", c["priority"]))


def write_net_class(kicad, board, name: str, create: bool, values: dict[str, float]) -> None:
    """KiCad changes only the fields it receives, except the priority: if missing, it sets it to 0."""
    name = name.strip()
    existing = read_net_classes(board)
    current = next((c for c in existing if c["name"] == name), None)
    if create:
        if not name or "," in name:
            raise UserError("Write a name for the net class, without commas.")
        if current:
            raise UserError(f"The net class {name} already exists. Choose it in the list to change it.")
    elif not current:
        raise UserError(f"The net class {name} is no longer in this project.")
    if not values or any(value <= 0 for value in values.values()):
        raise UserError("Widths and gaps must be greater than zero.")

    request = SetNetClasses(merge_mode=MapMergeMode.MMM_MERGE)
    net_class = request.net_classes.add(name=name)
    # The lowest number wins; a new class goes behind the ones already there.
    last = max((c["priority"] for c in existing if c["name"] != "Default"), default=-1)
    net_class.priority = current["priority"] if current else last + 1
    for key, value in values.items():
        getattr(net_class.board, NET_CLASS_FIELDS[key]).value_nm = mm_to_nm(value)
    kicad._client.send(request, Empty)

    written = next((c for c in read_net_classes(board) if c["name"] == name), None)
    if written is None or any(written[key] != mm(mm_to_nm(value)) for key, value in values.items()):
        raise UserError(f"KiCad did not accept the new values for {name}.")
