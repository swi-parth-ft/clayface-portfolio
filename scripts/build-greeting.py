# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "scipy", "scikit-image", "fast-simplification", "freetype-py", "uharfbuzz"]
# ///
"""Run with uv and the path to MacintoshSkeletalFilled.otf from iOSClient/Fonts.

The matching OnboardingStrokes.json and LICENSE-MacintoshSkeletal.txt sit beside
the OTF. Only the shaped greeting is needed by the browser.
"""
import argparse
import gzip
import json
from pathlib import Path
import shutil

import fast_simplification
import freetype
import numpy as np
from scipy import ndimage, sparse
from scipy.sparse.linalg import spsolve
from skimage.measure import marching_cubes
import uharfbuzz as hb

MEDIA = Path(__file__).resolve().parents[1] / "media"
GREETING = "hello, I'm Parth"
EM = 256  # Raster samples per em, independent of the eventual stage size.


def shaped_glyphs(path, strokes):
    """Apply the font's contextual substitutions, zero-advance joins and positioning."""
    hb_font = hb.Font(hb.Face(path.read_bytes()))
    line = hb.Buffer()
    line.add_str(GREETING)
    line.guess_segment_properties()
    hb.shape(hb_font, line)
    face = freetype.Face(str(path))
    face.set_pixel_sizes(0, EM)
    transform = freetype.Matrix(1 << 16, 0, 0, 1 << 16)
    factor = EM / hb_font.face.upem
    advance = 0
    for glyph, placement in zip(line.glyph_infos, line.glyph_positions):
        origin = np.array([(advance + placement.x_offset) * factor, placement.y_offset * factor])
        advance += placement.x_advance
        whole = np.floor(origin).astype(int)
        dx, dy = np.rint((origin - whole) * 64).astype(int)
        face.set_transform(transform, freetype.Vector(dx, dy))
        face.load_glyph(glyph.codepoint, freetype.FT_LOAD_RENDER | freetype.FT_LOAD_NO_HINTING)
        bitmap = face.glyph.bitmap
        if not bitmap.width or not bitmap.rows:
            continue
        # Pixel rows in this mesh increase upwards from the text baseline.
        mask = np.array(bitmap.buffer, np.uint8).reshape(bitmap.rows, bitmap.pitch)[::-1, :bitmap.width]
        offset = whole + [face.glyph.bitmap_left, face.glyph.bitmap_top - bitmap.rows]
        name = face.get_glyph_name(glyph.codepoint).decode()
        if name.startswith("_br."):
            width, height = bitmap.width, bitmap.rows
            endpoints = np.array([[0, height / 2], [width, height / 2]]) + offset
            yield mask, offset, [endpoints], width, height / 2 + EM / 42
        else:
            paths = [np.array(points) * EM + origin for points in strokes[name]]
            length = sum(np.linalg.norm(np.diff(points, axis=0), axis=1).sum() for points in paths)
            yield mask, offset, paths, max(length, .12 * EM), .08 * EM


def smooth_path(points):
    """Same Catmull-Rom cubic controls as WrittenTitleLabel.smoothPath in the iOS app."""
    if len(points) == 1:
        return np.repeat(points, 2, axis=0)
    padded = np.vstack([points[0], points, points[-1]])
    samples = [points[:1]]
    for p0, p1, p2, p3 in zip(padded, padded[1:], padded[2:], padded[3:]):
        t = np.linspace(0, 1, max(3, int(np.linalg.norm(p2 - p1) / 2) + 1))[1:, None]
        c1, c2 = p1 + (p2 - p0) / 6, p2 - (p3 - p1) / 6
        samples.append((1 - t)**3*p1 + 3*(1 - t)**2*t*c1 + 3*(1 - t)*t**2*c2 + t**3*p2)
    return np.concatenate(samples)


def ink_times(pixels, paths, radius):
    """First arc length at which the round pen covers each pixel of the filled outline."""
    distance = np.full(len(pixels), np.inf)
    travelled = 0
    for path in paths:
        curve = smooth_path(path)
        for start, end in zip(curve, curve[1:]):
            segment = end - start
            length = np.linalg.norm(segment)
            if length < 1e-6:
                continue
            direction = segment / length
            delta = pixels - start
            along = delta @ direction
            across = delta[:, 0] * direction[1] - delta[:, 1] * direction[0]
            reach = np.sqrt(np.maximum(0, radius**2 - across**2))
            hit = (np.abs(across) <= radius) & (along + reach >= 0) & (along - reach <= length)
            distance[hit] = np.minimum(distance[hit], travelled + np.maximum(0, along[hit] - reach[hit]))
            travelled += length
    # The iOS renderer fills any ink outside its moving mask when each glyph finishes.
    return np.minimum(1, distance / max(travelled, 1e-6))


def title_fields(glyphs):
    bounds = np.array([offset for _, offset, *_ in glyphs])
    ends = np.array([offset + mask.shape[::-1] for mask, offset, *_ in glyphs])
    origin = bounds.min(axis=0) - 5
    shape = (ends.max(axis=0) + 5 - origin)[::-1]
    coverage = np.zeros(shape, dtype=np.float32)
    times = np.full(shape, np.inf, dtype=np.float32)
    total = sum(weight for _, _, _, weight, _ in glyphs)
    previous = 0
    for mask, offset, paths, weight, radius in glyphs:
        x, y = offset - origin
        height, width = mask.shape
        window = np.s_[y:y+height, x:x+width]
        coverage[window] += mask / 255
        rows, cols = np.nonzero(mask)
        pixels = np.column_stack([cols, rows]) + offset + .5
        arrivals = (previous + weight * ink_times(pixels, paths, radius)) / total
        times[window][rows, cols] = np.minimum(times[window][rows, cols], arrivals)
        previous += weight
    return coverage >= .5, times


def rounded_mesh(mask):
    # Solve for squared depth over the entire silhouette. Joined letters share
    # one continuous crown, including where the font substitutes a joining glyph.
    rows, cols = np.where(mask)
    ids = np.full(mask.shape, -1, dtype=int)
    count = len(rows)
    ids[mask] = np.arange(count)
    matrix = sparse.eye(count, format="csr") * 4
    for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        neighbors = ids[rows + dy, cols + dx]
        valid = neighbors >= 0
        matrix -= sparse.csr_matrix((np.ones(valid.sum()), (ids[mask][valid], neighbors[valid])), shape=(count, count))
    depth_squared = np.zeros(mask.shape, dtype=np.float32)
    depth_squared[mask] = spsolve(matrix, np.full(count, 2.0))
    outside, nearest = ndimage.distance_transform_edt(~mask, return_indices=True)
    depth_squared[~mask] = -(outside * depth_squared[tuple(nearest)])[~mask]
    depth_squared = ndimage.gaussian_filter(depth_squared, 1)
    z_limit = int(np.ceil(np.sqrt(depth_squared.max()))) + 2
    z = np.arange(-z_limit, z_limit + 1, dtype=np.float32)
    volume = depth_squared[None] - z[:, None, None]**2
    vertices, faces, _, _ = marching_cubes(volume, level=0, allow_degenerate=False)
    vertices = np.ascontiguousarray(vertices[:, ::-1] - [0, 0, z_limit])
    faces = np.ascontiguousarray(faces, dtype=np.int32)
    vertices, faces = fast_simplification.simplify(vertices, faces, target_reduction=.982)
    a, b, c = vertices[faces].transpose(1, 0, 2)
    if np.einsum("ij,ij->i", a, np.cross(b, c)).sum() < 0:
        faces = faces[:, ::-1]
    return vertices, faces


def main():
    options = argparse.ArgumentParser(description=__doc__)
    options.add_argument("font", type=Path)
    font = options.parse_args().font
    strokes = json.loads(font.with_name("OnboardingStrokes.json").read_text())
    mask, times = title_fields(list(shaped_glyphs(font, strokes)))
    # Pad silhouette samples outwards so sidewalls and both faces share the same pen time.
    nearest = ndimage.distance_transform_edt(~mask, return_distances=False, return_indices=True)
    times = times[tuple(nearest)]
    vertices, faces = rounded_mesh(mask)
    ink = ndimage.map_coordinates(times, vertices[:, [1, 0]].T, order=1, mode="nearest")
    geometry = {"data": {"attributes": {
        "position": {"itemSize": 3, "type": "Float32Array", "array": (vertices * 100 / EM).round(2).ravel().tolist()},
        "strokeTime": {"itemSize": 1, "type": "Float32Array", "array": ink.astype(float).round(4).tolist()},
    }, "index": {"type": "Uint16Array" if len(vertices) <= 65535 else "Uint32Array", "array": faces.ravel().tolist()}}}
    destination = MEDIA / "macintosh-greeting.json.gz"
    destination.write_bytes(gzip.compress(json.dumps(geometry, separators=(",", ":"), allow_nan=False).encode(), mtime=0))
    shutil.copyfile(font.with_name("LICENSE-MacintoshSkeletal.txt"), MEDIA / "LICENSE-MacintoshSkeletal.txt")
    print(f"{len(vertices)} vertices, {len(faces)} triangles, {destination.stat().st_size} bytes")


if __name__ == "__main__":
    main()
