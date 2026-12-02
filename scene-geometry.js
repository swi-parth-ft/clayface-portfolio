import * as T from "./runtime/Web/vendor/three.js";

export async function loadSceneGeometry(file) {
  const response = await fetch(new URL("./media/" + file, import.meta.url));
  if (!response.ok) throw Error("Could not load " + file);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const stream = new Blob([bytes]).stream();
  const json = await new Response(bytes[0] === 0x1f && bytes[1] === 0x8b
    ? stream.pipeThrough(new DecompressionStream("gzip")) : stream).json();
  return new T.BufferGeometryLoader().parse(json);
}
