from dataclasses import dataclass


@dataclass
class FieldItem:
    index: int
    parameter: str
    show: bool = False
    rename: str = ""
