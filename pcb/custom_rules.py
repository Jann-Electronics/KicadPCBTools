"""The custom rules of the board (.kicad_dru), for the constraints that a tool asks for.

The IPC API does not return them. Conditions that need more than names and types, such as areas, are not
evaluated: a rule with one of them counts as if it applied, which only keeps things farther apart.
"""
import os
import re
from dataclasses import dataclass, field
from fnmatch import fnmatchcase

from .geometry import mm_to_nm

_WORDS = re.compile(r'\s+|#[^\n]*|(\(|\)|"(?:[^"\\]|\\.)*"|[^\s()"]+)')
_TOKENS = re.compile(r"""\s*(&&|\|\||==|!=|[!()]|'[^']*'|"[^"]*"|[AB]\.\w+(?:\([^()]*\))?|[^\s&|=!()'"]+)""")
_LENGTH = re.compile(r"([\d.]+)\s*(mm|um|mil|mils|in)$")
_MM = {"mm": 1, "um": 0.001, "mil": 0.0254, "mils": 0.0254, "in": 25.4}
_OUTER = ("F.Cu", "B.Cu")


@dataclass
class Item:
    """The properties the conditions can ask for, by their name in the rules. One can have several values."""
    values: dict[str, tuple[str, ...]]


@dataclass
class _Rule:
    condition: str
    layer: str
    is_ignored: bool
    minimums: dict[str, int]


@dataclass
class CustomRules:
    rules: list[_Rule] = field(default_factory=list)

    def minimum(self, constraint: str, one: Item, other: Item, layer: str) -> int | None:
        """In nm, or None if no rule says it. The last rule that applies wins, as in KiCad."""
        doubtful = []
        for rule in reversed(self.rules):
            if constraint not in rule.minimums or not _is_on(rule.layer, layer):
                continue
            value = 0 if rule.is_ignored else rule.minimums[constraint]
            answers = [_evaluate(rule.condition, a, b) for a, b in ((one, other), (other, one))]
            if True in answers:
                return max([value, *doubtful])
            if None in answers:
                doubtful.append(value)
        return max(doubtful, default=None)


def read_custom_rules(board, constraints: tuple[str, ...]) -> CustomRules:
    project = board.get_project()
    path = os.path.join(project.path or "", f"{project.name}.kicad_dru")
    if not project.path or not project.name or not os.path.isfile(path):
        return CustomRules()
    try:
        with open(path, encoding="utf-8") as f:
            return parse_rules(f.read(), constraints)
    except (OSError, ValueError) as e:
        raise RuntimeError(f"Could not read the custom rules from {path}: {e}") from None


def parse_rules(text: str, constraints: tuple[str, ...]) -> CustomRules:
    rules = []
    for item in _parse(text):
        if not isinstance(item, list) or item[:1] != ["rule"]:
            continue
        parts = [part for part in item[2:] if isinstance(part, list) and len(part) > 1]
        texts = {part[0]: part[1] for part in parts if isinstance(part[1], str)}
        minimums = {part[1]: _length(limit[1]) for part in parts if part[0] == "constraint" and part[1] in constraints
                    for limit in part[2:] if isinstance(limit, list) and limit[0] == "min" and len(limit) == 2}
        if minimums:
            rules.append(_Rule(texts.get("condition", ""), texts.get("layer", ""), texts.get("severity") == "ignore", minimums))
    return CustomRules(rules)


def _parse(text: str) -> list:
    stack, at = [[]], 0
    while at < len(text):
        found = _WORDS.match(text, at)
        if not found:
            raise ValueError("a quote is not closed")
        at, word = found.end(), found.group(1)
        if word == "(":
            stack.append([])
        elif word == ")":
            if len(stack) < 2:
                raise ValueError("there is a parenthesis too many")
            done = stack.pop()
            stack[-1].append(done)
        elif word:
            stack[-1].append(re.sub(r"\\(.)", r"\1", word[1:-1]) if word[0] == '"' else word)
    if len(stack) > 1:
        raise ValueError("a parenthesis is not closed")
    return stack[0]


def _length(text) -> int:
    found = _LENGTH.match(text) if isinstance(text, str) else None
    if not found:
        raise ValueError(f"'{text}' is not a length")
    return mm_to_nm(float(found.group(1)) * _MM[found.group(2)])


def _is_on(rule_layer: str, layer: str) -> bool:
    if rule_layer in ("outer", "inner"):
        return (layer in _OUTER) == (rule_layer == "outer")
    return not rule_layer or fnmatchcase(layer, rule_layer)


def _evaluate(condition: str, a: Item, b: Item) -> bool | None:
    """None if it cannot be known."""
    if not condition.strip():
        return True
    tokens, at = [], 0
    condition = condition.strip()
    while at < len(condition):
        found = _TOKENS.match(condition, at)
        if not found:
            return None
        tokens.append(found.group(1))
        at = found.end()
    try:
        answer = _either(tokens, a, b)
    except IndexError:
        return None
    return None if tokens else answer


def _either(tokens: list[str], a: Item, b: Item) -> bool | None:
    answers = [_both(tokens, a, b)]
    while tokens and tokens[0] == "||":
        tokens.pop(0)
        answers.append(_both(tokens, a, b))
    return True if True in answers else None if None in answers else False


def _both(tokens: list[str], a: Item, b: Item) -> bool | None:
    answers = [_single(tokens, a, b)]
    while tokens and tokens[0] == "&&":
        tokens.pop(0)
        answers.append(_single(tokens, a, b))
    return False if False in answers else None if None in answers else True


def _single(tokens: list[str], a: Item, b: Item) -> bool | None:
    token = tokens.pop(0)
    if token == "!":
        answer = _single(tokens, a, b)
        return None if answer is None else not answer
    if token == "(":
        answer = _either(tokens, a, b)
        if tokens.pop(0) != ")":
            raise IndexError
        return answer
    if not tokens or tokens[0] not in ("==", "!="):
        return None
    is_equal = tokens.pop(0) == "=="
    left, right = (_values(word, a, b) for word in (token, tokens.pop(0)))
    if left is None or right is None:
        return None
    # The text can have * and ?, and it does not matter which side it is on.
    same = any(fnmatchcase(x.lower(), y.lower()) or fnmatchcase(y.lower(), x.lower()) for x in left for y in right)
    return same == is_equal


def _values(word: str, a: Item, b: Item) -> tuple[str, ...] | None:
    if word[0] in "'\"":
        return (word[1:-1],)
    if word[:2] in ("A.", "B."):
        return (a if word[0] == "A" else b).values.get(word[2:])
    return None
