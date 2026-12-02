import * as T from "./runtime/Web/vendor/three.js";

export function createStickerLinks(host, stickers, stage, canvas) {
  const nav = document.createElement("nav");
  nav.className = "wall-sticker-links";
  nav.setAttribute("aria-label", "Parth’s links");
  const links = stickers.map(({name, href}) => {
    const link = document.createElement("a");
    link.href = href;
    link.hidden = true;
    link.draggable = false;
    const email = href.startsWith("mailto:");
    link.setAttribute("aria-label", email ? "Email Parth" : "Parth on " + name);
    nav.append(link);
    return link;
  });
  host.append(nav);

  function corner(sticker, x, y) {
    const {width, height} = sticker.mesh.geometry.parameters;
    const world = new T.Vector3(x * width, y * height, 0).applyQuaternion(sticker.twist).add(sticker.target);
    return stage.projectWallPoint(world);
  }

  return {
    layout(inEditor) {
      nav.hidden = inEditor;
      if (inEditor) return;
      stickers.forEach((sticker, i) => {
        const origin = corner(sticker, -.5, .5);
        const across = corner(sticker, .5, .5).sub(origin);
        const down = corner(sticker, -.5, -.5).sub(origin);
        // The link is a 100px square transformed onto the projected sticker face.
        links[i].style.transform = `matrix(${across.x/100},${across.y/100},${down.x/100},${down.y/100},${origin.x},${origin.y})`;
      });
    },
    sync() {
      stickers.forEach(({linkReady}, i) => {
        if (links[i].hidden === linkReady) links[i].hidden = !linkReady;
      });
    },
    at(clientX, clientY) {
      const rect = canvas.getBoundingClientRect();
      const x = Math.floor((clientX - rect.left) * canvas.width / rect.width);
      const y = canvas.height - 1 - Math.floor((clientY - rect.top) * canvas.height / rect.height);
      return links[stage.stickerAtPixel(x, y)] ?? null;
    },
    dispose() { nav.remove(); },
  };
}
