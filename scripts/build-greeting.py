# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "pillow", "scipy", "scikit-image", "fast-simplification"]
# ///
"""Bake rounded front and back surfaces from the greeting's positioned font outlines."""
import gzip
import json
from pathlib import Path

import fast_simplification
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage, sparse
from scipy.sparse.linalg import spsolve
from skimage.measure import marching_cubes

media = Path(__file__).resolve().parents[1] / "media"
source = (media / "greeting-outlines.js").read_text().split("export default ")[1]
glyphs = json.loads(source.rstrip(";\n"))
spacing = 0.55  # Font-outline units per sample.


def contours(commands):
    lines = []
    for op, *coordinates in commands:
        points = np.array(coordinates).reshape(-1, 2)
        if op == "M":
            contour = [points[0]]
            lines.append(contour)
        elif op == "L":
            contour.append(points[0])
        elif op in ("C", "Q"):
            control = np.vstack([contour[-1], points])
            for t in np.linspace(0, 1, 17)[1:]:
                curve = control
                while len(curve) > 1:
                    curve = (1 - t) * curve[:-1] + t * curve[1:]
                contour.append(curve[0])
    return [np.array(line) for line in lines]


def inflate(glyph):
    rings = contours(glyph)
    samples = np.concatenate(rings)
    origin = np.floor(samples.min(axis=0)) - 3
    size = np.ceil((samples.max(axis=0) - origin + 3) / spacing).astype(int)
    raster = np.zeros(tuple(size[::-1] * 4), dtype=bool)
    for ring in rings:
        image = Image.new("1", tuple(size * 4))
        ImageDraw.Draw(image).polygon([tuple(p) for p in (ring - origin) * 4 / spacing], fill=1)
        raster ^= np.asarray(image)
    mask = raster.reshape(size[1], 4, size[0], 4).mean(axis=(1, 3)) > 0.5

    # On a straight stroke this solution is proportional to R² - x².
    # Using it as squared depth also gives junctions a continuous crown.
    count = mask.sum()
    ids = np.full(mask.shape, -1, dtype=int)
    ids[mask] = np.arange(count)
    rows, cols = np.where(mask)
    matrix = sparse.eye(count, format="csr") * 4
    for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        neighbors = ids[rows + dy, cols + dx]
        valid = neighbors >= 0
        matrix -= sparse.csr_matrix((np.ones(valid.sum()), (ids[mask][valid], neighbors[valid])), shape=(count, count))
    squared_height = np.zeros(mask.shape)
    squared_height[mask] = spsolve(matrix, np.full(count, 2 * spacing**2))
    # Continue the slope across the silhouette so the two halves meet smoothly.
    outside, nearest = ndimage.distance_transform_edt(~mask, return_indices=True)
    squared_height[~mask] = -(outside * squared_height[tuple(nearest)])[~mask]
    squared_height = ndimage.gaussian_filter(squared_height, 1.15)
    zmax = int(np.ceil(np.sqrt(squared_height.max()) / spacing)) + 2
    z = np.arange(-zmax, zmax + 1) * spacing
    volume = squared_height[None] - z[:, None, None]**2
    verts, faces, _, _ = marching_cubes(volume, level=0, allow_degenerate=False)
    # Reordering z,y,x into x,y,z also changes the winding.
    verts = np.ascontiguousarray(verts[:, ::-1] * spacing + [origin[0], origin[1], -zmax * spacing])
    faces = np.ascontiguousarray(faces, dtype=np.int32)
    verts, faces = fast_simplification.simplify(verts, faces, target_reduction=.92)
    signed_volume = np.einsum("ij,ij->i", verts[faces[:, 0]], np.cross(verts[faces[:, 1]], verts[faces[:, 2]])).sum()
    if signed_volume < 0:
        faces = faces[:, ::-1]
    return verts, faces


positions, indices = [], []
for glyph in glyphs:
    verts, triangles = inflate(glyph)
    offset = len(positions) // 3
    positions.extend(verts.round(3).flatten().tolist())
    indices.extend((triangles + offset).flatten().tolist())

geometry = {"data": {"attributes": {"position": {"itemSize": 3, "type": "Float32Array", "array": positions}},
                     "index": {"type": "Uint32Array", "array": indices}}}
(media / "greeting-geometry.json.gz").write_bytes(gzip.compress(json.dumps(geometry, separators=(",", ":")).encode(), mtime=0))
print(f"{len(positions)//3} vertices, {len(indices)//3} triangles")
