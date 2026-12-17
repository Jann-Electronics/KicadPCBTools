from dataclasses import dataclass
from typing import List


@dataclass
class TableData:
    headers: List[str]
    components: List[List[str]]
