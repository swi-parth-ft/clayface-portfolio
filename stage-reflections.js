import * as T from "./runtime/Web/vendor/three.js";

// The two packed roughness maps are the stage's own prefiltered HDR captures.
// The binary stores spatial differences per RGB channel at each roughness level.
export async function loadStageReflections() {
  const url = new URL("./media/stage-reflections.bin.gz", import.meta.url);
  const response = await fetch(url);
  if (!response.ok) throw Error("Could not load stage reflections.");
  let bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const header = new DataView(bytes.buffer);
  const size = header.getUint16(0, true), levels = header.getUint16(2, true), side = header.getUint16(4, true);
  const shift = header.getUint16(6, true);
  let offset = 8;
  if (levels < 1 || levels > 1 + Math.log2(size) || shift !== 2) throw Error("Invalid stage reflections.");
  function image(width) {
    const count = width * width;
    const data = new Uint16Array(4 * count);
    for (let c = 0; c < 3; c++) {
      for (let y = 0; y < width; y++) {
        let value = 0;
        for (let i = y * width; i < (y + 1) * width; i++) {
          const sample = bytes[offset+i] | (bytes[offset+count+i] << 8);
          value = (value + sample) & 65535;
          data[4*i + c] = value << shift;
        }
      }
      offset += 2 * count;
    }
    for (let i = 3; i < data.length; i += 4) data[i] = 0x3c00;
    return {width, height: width, data};
  }
  function filteredCube() {
    const faces = Array.from({length: 6}, () => ({width: size, height: size, mipmaps: []}));
    for (let mip = 0; mip < levels; mip++) {
      for (const face of faces) face.mipmaps.push(image(size >> mip));
    }
    // CompressedCubeTexture also accepts raw RGBA data with an explicit mip chain.
    const result = new T.CompressedCubeTexture(faces, T.RGBAFormat, T.HalfFloatType);
    result.isPMREMTexture = true;
    result.colorSpace = T.LinearSRGBColorSpace;
    result.magFilter = T.LinearFilter;
    result.minFilter = T.LinearMipmapLinearFilter;
    result.needsUpdate = true;
    return result;
  }
  const light = filteredCube(), dark = filteredCube();
  const faces = Array.from({length: 6}, () => new T.DataTexture(image(side).data, side, side, T.RGBAFormat, T.HalfFloatType));
  if (offset !== bytes.length) throw Error("Invalid stage reflections.");
  const cube = new T.CubeTexture(faces);
  cube.type = T.HalfFloatType;
  cube.colorSpace = T.LinearSRGBColorSpace;
  cube.magFilter = cube.minFilter = T.LinearFilter;
  cube.generateMipmaps = false;
  cube.needsUpdate = true;
  return {light, dark, cube};
}
