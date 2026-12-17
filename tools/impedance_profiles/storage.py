"""The profiles, in a file next to the project."""
from host.project_file import check_fields, check_list, read_file, write_file

FILENAME = "impedance_profiles.json"
VERSION = 1

PROFILE = {"id": str, "name": str, "type": str, "coplanar": bool, "target": float, "tolerance": float,
           "layer": str, "netClass": str, "setClearance": bool, "lines": dict}
LINE = {"used": bool, "above": str, "below": str, "width": float, "gap": float, "ground": float,
        "etch": float, "mask": bool, "c1": float, "c2": float, "flipped": bool}
# With None, the mask has the stackup thickness, and the ground the class clearance.
OPTIONAL = {"c1", "c2", "ground"}


def read_profiles(folder: str) -> list[dict]:
    return read_file(folder, FILENAME, _check)


def write_profiles(folder: str, profiles: list[dict]) -> None:
    data = {"version": VERSION, "profiles": profiles}
    _check(data)
    write_file(folder, FILENAME, data)


def _check(data) -> list[dict]:
    profiles = [check_fields(p, PROFILE, "a profile") for p in check_list(data, "profiles", VERSION)]
    for profile in profiles:
        if profile["type"] not in ("single", "pair"):
            raise ValueError(f"the type of {profile['name']} must be single or pair.")
        profile["lines"] = {
            layer: check_fields(line, LINE, profile["name"], OPTIONAL) for layer, line in profile["lines"].items()
        }
    return profiles
