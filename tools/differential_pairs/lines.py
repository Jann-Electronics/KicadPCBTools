"""Straight and diagonal lines, as arrays of points."""
import numpy as np


def bent_paths(start: np.ndarray, end: np.ndarray) -> list[np.ndarray]:
    """Both ways to go from one to the other with a straight and a diagonal piece."""
    way = end - start
    short = abs(way).min(-1, keepdims=True)
    diagonal = np.sign(way) * short
    return [np.stack([start, start + diagonal, end], -2), np.stack([start, end - diagonal, end], -2)]


def angles_to(vectors: np.ndarray, other: np.ndarray) -> np.ndarray:
    """In degrees; 0 for a vector without length."""
    sizes = np.linalg.norm(vectors, axis=-1) * np.linalg.norm(other)
    cosines = np.divide(vectors @ other, sizes, out=np.ones(len(vectors)), where=sizes > 1e-9)
    return np.degrees(np.arccos(np.clip(cosines, -1, 1)))


def parallel_path(points: np.ndarray, distance: float) -> np.ndarray:
    """The parallel path, on the left if the distance is positive, with sharp corners."""
    steps = np.diff(points, axis=0)
    steps = steps / np.linalg.norm(steps, axis=1, keepdims=True)
    normals = np.stack([steps[:, 1], -steps[:, 0]], -1)
    corners = normals[:-1] + normals[1:]
    # A line that turns back has no corner to share.
    corners *= 2 / np.maximum((corners ** 2).sum(-1, keepdims=True), 0.1)
    return points + distance * np.vstack([normals[:1], corners, normals[-1:]])


def joined_path(points, same: float = 1e-6) -> np.ndarray:
    """Without repeated points, or those in the middle of a straight piece."""
    kept = [np.asarray(points[0], float)]
    for point in points[1:]:
        point = np.asarray(point, float)
        if np.linalg.norm(point - kept[-1]) < same:
            continue
        if len(kept) > 1:
            a, b = kept[-1] - kept[-2], point - kept[-1]
            if abs(a[0] * b[1] - a[1] * b[0]) <= 1e-5 * np.linalg.norm(a) * np.linalg.norm(b) and a @ b > 0:
                kept[-1] = point
                continue
        kept.append(point)
    return np.array(kept)
