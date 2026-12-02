// Binary packets are length-prefixed JSON followed by aligned, little-endian arrays.
export async function json(url) {
  const response = await fetch(url);
  if (!response.ok) throw Error(`Could not load ${url} (${response.status})`);
  return response.json();
}
export class PacketStore {
  constructor(root) {
    this.root = root;
    this.portraitPack = fetch(new URL("portrait-v2.pack", root)).then(async response => {
      if (!response.ok) return null;
      const bytes = await response.arrayBuffer();
      const start = 4 + new DataView(bytes).getUint32(0, true);
      const index = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 4, start - 4)));
      return {bytes, start, index};
    }).catch(() => null);
    this.cache = new Map();
  }
  get(entry) {
    if (!entry?.$ref) throw Error("Missing asset in the Clayfaces catalog");
    const key = entry.$ref;
    if (this.cache.has(key)) return this.cache.get(key);
    const pending = this.load(key).catch((error) => {
      this.cache.delete(key);
      throw error;
    });
    this.cache.set(key, pending);
    if (this.cache.size > 64) this.cache.delete(this.cache.keys().next().value);
    return pending;
  }
  async load(key) {
    const url = new URL("chunks/" + key + ".cf", this.root);
    const pack = await this.portraitPack;
    const range = pack?.index[key];
    const response = range
      ? new Response(new Uint8Array(pack.bytes, pack.start + range[0], range[1]))
      : await fetch(url);
    if (!response.ok) throw Error("Missing Clayfaces asset " + key);
    const data = await new Response(
      response.body.pipeThrough(new DecompressionStream("gzip")),
    ).arrayBuffer();
    if (range) {
      // Restore the interleaved vertex records before handing byte views to the kit.
      const bytes = new Uint8Array(data);
      for (const [offset, length, stride, delta] of range[2]) {
        const planes = bytes.slice(offset, offset + length);
        let source = 0;
        for (let lane = 0; lane < stride; lane++) {
          let previous = 0;
          for (let i = offset + lane; i < offset + length; i += stride) {
            const value = planes[source++];
            previous = delta ? (previous + value) & 255 : value;
            bytes[i] = previous;
          }
        }
      }
    }
    const length = new DataView(data).getUint32(0, true);
    const base = 4 + Math.ceil(length / 4) * 4;
    return JSON.parse(
      new TextDecoder().decode(new Uint8Array(data, 4, length)),
      (k, v) =>
        v?.$bytes ? new Uint8Array(data, base + v.$bytes[0], v.$bytes[1]) : v,
    );
  }
}
export const floats = (b) =>
  new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);
export const uints = (b) =>
  new Uint32Array(b.buffer, b.byteOffset, b.byteLength / 4);
export const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
export const half = (() => {
  const values = new Float32Array(65536);
  for (let i = 0; i < 65536; i++) {
    const exp = (i >> 10) & 31,
      m = i & 1023;
    values[i] =
      (i & 32768 ? -1 : 1) *
      (exp ? 2 ** (exp - 15) * (1 + m / 1024) : m / 16777216);
  }
  return values;
})();
export const mix = (a, b, t) => a + (b - a) * t;
export function ramp(array, row, width, channels, shade) {
  const x = Math.max(0, Math.min(1, (shade + 1) / 2)) * (width - 1);
  const a = (row * width + Math.floor(x)) * channels,
    b = (row * width + Math.ceil(x)) * channels;
  return Array.from({ length: channels }, (_, i) =>
    mix(array[a + i], array[b + i], x % 1),
  );
}
