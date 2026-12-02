// Run against the local portfolio with NODE_PATH pointing at Playwright's installation.
const {chromium} = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const {gzipSync} = require('node:zlib');

(async () => {
  const site = new URL(process.argv[2] || 'http://127.0.0.1:5187/');
  const browser = await chromium.launch({channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome'});
  try {
    const page = await browser.newPage({viewport: {width: 1280, height: 800}, reducedMotion: 'reduce', colorScheme: 'dark'});
    await page.route(url => url.pathname.endsWith('/physical-stage.js'), async route => {
      const response = await route.fetch();
      const source = await response.text();
      const marker = '  return {\n    stickerAtPixel,';
      if (!source.includes(marker)) throw Error('Could not locate physical stage');
      await route.fulfill({response, body: source.replace(marker,
        '  window.reflectionSource = {T, renderer, scene, camera, letters, anchor, cordRig};\n' + marker)});
    });
    await page.goto(site.href);
    await page.waitForSelector('.studio-scene[data-live]');
    const baked = await page.evaluate(() => {
      const {T, renderer, scene, camera, letters, anchor, cordRig} = window.reflectionSource;
      const gl = renderer.getContext();
      if (!gl.getExtension('EXT_color_buffer_float')) throw Error('HDR readback requires EXT_color_buffer_float');
      const generator = new T.PMREMGenerator(renderer);
      const panelScene = new T.Scene();
      panelScene.background = new T.Color(.11, .12, .14);
      const panel = new T.PlaneGeometry(1, 1);
      const diffuser = new T.MeshBasicMaterial({color: new T.Color(2.8, 2.7, 2.55)});
      for (const [x, y, z, width, height] of [[-2, 2, 2, 2.2, 3], [2, .4, 1, .75, 3.6], [0, 1, -2, 3.1, 1.2]]) {
        const card = new T.Mesh(panel, diffuser);
        card.scale.set(width, height, 1);
        card.position.set(x, y, z);
        card.lookAt(0, 0, 0);
        panelScene.add(card);
      }
      const light = generator.fromScene(panelScene, 0, .1, 10, {size: 64});
      const cube = new T.WebGLCubeRenderTarget(64, {type: T.HalfFloatType, colorSpace: T.LinearSRGBColorSpace});
      const capture = new T.CubeCamera(.08, 35, cube);
      capture.position.copy(letters.position);
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
      renderer.shadowMap.autoUpdate = false;
      letters.visible = anchor.visible = cordRig.visible = false;
      capture.update(renderer, scene);
      const dark = generator.fromCubemap(cube.texture);
      function read(target, face, mip, flipX) {
        const size = target.width >> mip;
        renderer.setRenderTarget(target, face, mip);
        const pixels = new Uint16Array(size * size * 4);
        gl.readPixels(0, 0, size, size, gl.RGBA, gl.HALF_FLOAT, pixels);
        if (gl.getError() !== gl.NO_ERROR) throw Error("Failed to read HDR mip level");
        if (!pixels.some((v, i) => i % 4 !== 3 && v > 0)) throw Error('Empty HDR texture');
        // Glossy materials sample these already-filtered levels. Average each
        // 2x2 group in linear light while preserving all six roughness levels.
        const scale = flipX ? 2 : 1, outSize = size / scale, count = outSize * outSize;
        const bytes = new Uint8Array(count * 6);
        for (let c = 0; c < 3; c++) {
          for (let y = 0; y < outSize; y++) {
            let last = 0;
            for (let x = 0; x < outSize; x++) {
              const sx = (flipX ? outSize - 1 - x : x) * scale, sy = y * scale;
              let value = 0;
              for (let j = 0; j < scale; j++) for (let k = 0; k < scale; k++) {
                value += T.DataUtils.fromHalfFloat(pixels[((sy+j)*size + sx+k)*4 + c]);
              }
              // Keep the HDR exponent and eight fractional bits; spatial differences compress well.
              const bits = (T.DataUtils.toHalfFloat(value / (scale * scale)) + 2) >> 2;
              const delta = bits - last, at = y*outSize + x;
              bytes[2*c*count + at] = delta & 255;
              bytes[(2*c+1)*count + at] = (delta >> 8) & 255;
              last = bits;
            }
          }
        }
        const chunks = [];
        for (let i = 0; i < bytes.length; i += 8192) chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
        return btoa(chunks.join(''));
      }
      const buffers = [];
      // Three's file-backed cube convention mirrors X relative to a render
      // target. Flip the prefiltered faces when exporting; the raw eye shader
      // samples its cube directly and keeps the render-target convention.
      for (const target of [light, dark]) {
        for (let mip = 0; mip < target.texture.mipmaps.length; mip++) {
          for (const face of [1, 0, 2, 3, 4, 5]) buffers.push(read(target, face, mip, true));
        }
      }
      for (let i = 0; i < 6; i++) buffers.push(read(cube, i, 0, false));
      return {size: light.width / 2, levels: light.texture.mipmaps.length, cubeSide: cube.width, buffers};
    });
    const header = Buffer.alloc(8);
    header.writeUInt16LE(baked.size, 0);
    header.writeUInt16LE(baked.levels, 2);
    header.writeUInt16LE(baked.cubeSide, 4);
    header.writeUInt16LE(2, 6);
    const binary = gzipSync(Buffer.concat([header, ...baked.buffers.map(s => Buffer.from(s, 'base64'))]), {level: 9});
    await fs.writeFile(path.join(__dirname, '../media/stage-reflections.bin.gz'), binary);
    console.log('Baked both HDR environments and six cube faces:', baked.size, baked.levels, binary.length, 'bytes');
  } finally {await browser.close();}
})().catch(error => {console.error(error);process.exitCode = 1;});
