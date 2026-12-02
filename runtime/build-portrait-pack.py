"""Build portrait-v2.pack from the original .cf entries. Optional arguments replace its list of packet keys."""
import gzip
import json
from pathlib import Path
import struct
import sys
import zlib


assets = Path(__file__).resolve().parent / "WebAssets"
output = assets / "portrait-v2.pack"
strides = {"colors": 16, "vertices": 16, "indices": 4, "anchors": 4, "detailUVs": 8, "faceDetailUVs": 8}


def byte_fields(metadata, path=()):
    if not isinstance(metadata, dict):
        return
    if "$bytes" in metadata:
        offset, length = metadata["$bytes"]
        stride = 10 if "rig" in path else strides.get(path[-1]) if path else None
        if stride and length >= 4096 and length % stride == 0:
            yield offset, length, stride
    else:
        for key, value in metadata.items():
            yield from byte_fields(value, (*path, key))


def pack_entry(original):
    data = bytearray(gzip.decompress(original))
    header_size = int.from_bytes(data[:4], "little")
    metadata = json.loads(data[4:4 + header_size])
    start = (4 + header_size + 3) // 4 * 4
    filters = []
    for offset, length, stride in byte_fields(metadata):
        offset += start
        field = data[offset:offset + length]
        planes = [field[lane::stride] for lane in range(stride)]
        shuffled = b"".join(planes)
        delta = b"".join(p[:1] + bytes((n - prev) & 255 for n, prev in zip(p[1:], p)) for p in planes)
        choices = [field, shuffled, delta]
        sizes = [len(zlib.compress(b, 2)) for b in choices]
        best = min(range(3), key=sizes.__getitem__)
        if sizes[best] < sizes[0] * .98:
            data[offset:offset + length] = choices[best]
            filters.append([offset, length, stride, best == 2])
    if filters:
        compressed = gzip.compress(data, compresslevel=6, mtime=0)
        if len(compressed) < len(original):
            return compressed, filters
    return original, []


keys = sys.argv[1:]
if not keys:
    with output.open("rb") as stream:
        keys = list(json.loads(stream.read(int.from_bytes(stream.read(4), "little"))))
index, payload = {}, bytearray()
for key in keys:
    block, filters = pack_entry((assets / "chunks" / (key + ".cf")).read_bytes())
    index[key] = [len(payload), len(block), filters]
    payload.extend(block)
header = json.dumps(index, separators=(",", ":")).encode()
output.write_bytes(struct.pack("<I", len(header)) + header + payload)
