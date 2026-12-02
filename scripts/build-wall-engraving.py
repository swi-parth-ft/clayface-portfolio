# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "pillow", "scipy", "pydelatin"]
# ///
"""Bake a recessed wall surface for the inscription. Run with uv run --script."""
import gzip
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from pydelatin import Delatin
from scipy import ndimage


def make_engraving():
    width, height = 1200, 225
    supersample = 3
    text = "iOS Developer"
    font_path = Path("/Library/Fonts/SF-Pro-Rounded-Bold.otf")
    if font_path.exists():
        font = ImageFont.truetype(str(font_path), 177 * supersample)
    else:
        font = ImageFont.truetype("/System/Library/Fonts/SFNSRounded.ttf", 177 * supersample)
        font.set_variation_by_name("Bold")
    mask = Image.new("L", ((width + 1) * supersample, (height + 1) * supersample))
    draw = ImageDraw.Draw(mask)
    left, top, right, bottom = draw.textbbox((0, 0), text, font)
    draw.text(((mask.width - left - right) / 2, (mask.height - top - bottom) / 2),
              text, fill=255, font=font)
    inside = np.asarray(mask) >= 128
    distance = ndimage.distance_transform_edt(inside)
    distance -= .5
    # A rounded lip transitions into two steep cut faces and a softened trough.
    center = supersample // 2
    t = np.clip(distance[center::supersample, center::supersample] / (13 * supersample), 0, 1)
    depth = 13.5 * t**2 * (3 - 2*t)
    dz_drow, dz_dx = np.gradient(-depth)

    # Reserve a completely flat collar. Approximation error along a long, thin triangle
    # can otherwise interpolate a slightly tilted cut normal all the way to the patch edge.
    collar = 14
    core = depth[collar:-collar, collar:-collar]
    surface = Delatin(core, max_error=.22, max_triangles=14000)
    x, y, depths = surface.vertices.astype(np.float64).T
    x += collar
    y += collar
    rows, cols = (height - y).astype(int), x.astype(int)
    normals = np.column_stack([-dz_dx[rows, cols], dz_drow[rows, cols], np.ones(len(x))])
    depths[depths < .45] = 0
    normals[depths == 0] = [0, 0, 1]
    normals /= np.linalg.norm(normals, axis=1)[:, None]
    positions = np.column_stack([x - width/2, y - height/2, -depths]) / width
    faces = surface.triangles.tolist()
    corners = np.array([[0, 0], [width, 0], [width, height], [0, height]])
    inner_corners = np.clip(corners, [collar, collar], [width-collar, height-collar])
    inner = [np.flatnonzero((x == a) & (y == b))[0].item() for a, b in inner_corners]
    # Delatin leaves four boundary edges on this flat core perimeter.
    outer = list(range(len(x), len(x) + 4))
    for i in range(4):
        j = (i + 1) % 4
        faces.extend([[outer[i], outer[j], inner[j]], [outer[i], inner[j], inner[i]]])
    outer_positions = np.column_stack([corners - [width/2, height/2], np.zeros(4)]) / width
    positions = np.vstack([positions, outer_positions])
    normals = np.vstack([normals, np.tile([0, 0, 1], (4, 1))])
    depths = np.append(depths, np.zeros(4))

    def attribute(array, item_size):
        return {"type": "Float32Array", "itemSize": item_size, "array": array.round(6).ravel().tolist()}

    geometry = {"data": {"attributes": {
        "position": attribute(positions, 3), "normal": attribute(normals, 3),
        "cavity": attribute(depths / depth.max(), 1),
    }, "index": {"type": "Uint16Array", "array": np.asarray(faces).ravel().tolist()}}}

    # Light leaking out of the open cuts has a tight core and a broader, weaker falloff.
    # The texture spans the cut rectangle plus 0.10 stage units of clear wall on every side.
    emission = np.pad(depth / depth.max(), int(width * .10))
    spread = sum(weight * ndimage.gaussian_filter(emission, sigma * width)
                 for weight, sigma in ((.50, .005), (.34, .014), (.16, .030)))
    # The mesh is sampled on vertices. Texture pixels represent the centers between vertices.
    texels = (spread[1:, 1:] + spread[:-1, 1:] + spread[1:, :-1] + spread[:-1, :-1]) * .25
    spill = Image.fromarray(np.uint8(np.rint(255 * texels / texels.max())))
    return geometry, spill


if __name__ == "__main__":
    mesh, spill = make_engraving()
    output = Path(__file__).resolve().parents[1] / "media" / "wall-engraving.json.gz"
    output.write_bytes(gzip.compress(json.dumps(mesh, separators=(",", ":")).encode(), mtime=0))
    spill.save(output.with_name("engraving-spill.png"), optimize=True)
    print(f"{len(mesh['data']['index']['array']) // 3} triangles, {output.stat().st_size} bytes")
