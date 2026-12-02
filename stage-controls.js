const storageKey = "clayfaces.parth.stage.v1";

const stickerGroups = [
  ["sticker", "App Store"], ["mail", "Mail"], ["github", "GitHub"], ["threads", "Threads"], ["xSocial", "X"],
].map(([id, name]) => ({
  id, name, sliders: [
    [id + "X", "Sticker horizontal (X)", -2.5, 2.5, .01],
    [id + "Y", "Sticker height (Y)", -1.5, 2, .01],
    [id + "Depth", "Sticker distance from wall", 0, 1.5, .01],
  ],
}));
const placementSliders = stickerGroups.flatMap(sticker => sticker.sliders);

// Lengths use the 3D stage's world coordinates; angles are in degrees.
const groups = [
  ["Wall spacing", [
    ["headDistance", "Head distance from wall", 0, 3.5, .01],
    ["textDistance", "Text distance from wall", 0, 3.5, .01],
  ]],
  ["Sticker placement", placementSliders],
  ["Dark-mode spotlight", [
    ["x", "Light horizontal (X)", -5, 5, .05],
    ["y", "Light height (Y)", -1.2, 5, .05],
    ["z", "Light depth (Z)", -5, 7, .05],
    ["yaw", "Yaw", -180, 180, 1, "°"],
    ["tilt", "Tilt", -89, 90, 1, "°"],
    ["intensity", "Intensity", 0, 120, .5, " cd"],
    ["angle", "Cone half-angle", 5, 65, .5, "°"],
    ["penumbra", "Edge softness", 0, 1, .01],
    ["distance", "Light reach", 1, 20, .1],
    ["red", "Red", 0, 255, 1],
    ["green", "Green", 0, 255, 1],
    ["blue", "Blue", 0, 255, 1],
    ["shadow", "Shadow strength", 0, 1, .01],
    ["fill", "Fill intensity", 0, 3, .01],
  ]],
];

export function readStageOverrides() {
  const result = {};
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    for (const key of ["lightTextColor", "darkTextColor"]) {
      if (typeof saved?.[key] === "string" && /^#[0-9a-f]{6}$/i.test(saved[key])) {
        result[key] = saved[key].toLowerCase();
      }
    }
    for (const [, sliders] of groups) {
      for (const [key, , min, max] of sliders) {
        const value = saved?.[key];
        if (Number.isFinite(value) && value >= min && value <= max) result[key] = value;
      }
    }
  } catch { /* Storage can be unavailable in private browsing. */ }
  return result;
}

export function bindStageControls(player, initialOverrides = readStageOverrides()) {
  document.querySelector("#page").insertAdjacentHTML("beforeend", `
    <aside class="stage-controls" aria-label="Stage controls">
      <button type="button" id="stage-controls-toggle" aria-expanded="false" aria-controls="stage-controls-panel" disabled>Stage controls</button>
      <section id="stage-controls-panel" aria-labelledby="stage-controls-toggle" hidden>
        <div id="stage-controls-fields">
          <label class="stage-text-color" for="stage-textColor">Text color
            <input type="color" id="stage-textColor" name="textColor">
          </label>
        </div>
        <footer><button type="button" data-stage-action="reset">Reset all</button></footer>
      </section>
    </aside>`);
  const toggle = document.querySelector("#stage-controls-toggle");
  const panel = document.querySelector("#stage-controls-panel");
  const fields = document.querySelector("#stage-controls-fields");
  const textColor = document.querySelector("#stage-textColor");
  const controls = new Map();
  let overrides = {...initialOverrides};

  function appendSliders(group, sliders) {
    for (const [key, label, min, max, step, unit = ""] of sliders) {
      const row = document.createElement("div");
      row.className = "stage-control-row";
      const caption = document.createElement("label");
      const input = document.createElement("input");
      const output = document.createElement("output");
      input.type = "range";
      input.id = "stage-" + key;
      input.name = key;
      input.min = min;
      input.max = max;
      input.step = step;
      caption.htmlFor = input.id;
      caption.textContent = label;
      output.htmlFor.add(input.id);
      // The slider announces the formatted value, including the unit.
      output.setAttribute("aria-hidden", "true");
      row.append(caption, output, input);
      group.append(row);
      controls.set(key, {input, output, unit});
    }
  }

  for (const [title, sliders] of groups) {
    const group = document.createElement("details");
    group.open = controls.size === 0;
    group.name = "stage-settings";
    const summary = document.createElement("summary");
    summary.textContent = title;
    group.append(summary);
    if (sliders === placementSliders) {
      const label = document.createElement("label");
      label.className = "stage-control-row stage-sticker-picker";
      label.textContent = "Sticker";
      const select = document.createElement("select");
      select.id = "stage-sticker-picker";
      label.append(select);
      group.append(label);
      const placements = new Map();
      for (const {id, name, sliders} of stickerGroups) {
        select.add(new Option(name, id));
        const placement = document.createElement("div");
        placement.hidden = id !== select.value;
        appendSliders(placement, sliders);
        group.append(placement);
        placements.set(id, placement);
      }
      select.addEventListener("change", () => {
        for (const [id, placement] of placements) placement.hidden = id !== select.value;
      });
    } else appendSliders(group, sliders);
    fields.append(group);
  }

  function activeColorKey() {
    return document.documentElement.dataset.stageTheme === "dark" ? "darkTextColor" : "lightTextColor";
  }

  function sync(settings) {
    const color = settings[activeColorKey()];
    if (textColor.value !== color) textColor.value = color;
    for (const [key, {input, output, unit}] of controls) {
      input.value = settings[key];
      const value = input.value + unit;
      if (output.value !== value) {
        output.value = value;
        input.setAttribute("aria-valuetext", value);
      }
    }
  }
  const resize = new ResizeObserver(() => sync(player.getStageSettings()));
  function show(open) {
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    if (open) {
      sync(player.getStageSettings());
      resize.observe(document.querySelector("#live-stage"));
    } else resize.disconnect();
  }

  function applySetting(key, value) {
    const settings = player.setStageSettings({[key]: value});
    overrides[key] = settings[key];
    sync(settings);
    try { localStorage.setItem(storageKey, JSON.stringify(overrides)); } catch {}
  }
  function applyTextColor() {
    const key = activeColorKey();
    if (textColor.value !== player.getStageSettings()[key]) applySetting(key, textColor.value);
  }
  document.addEventListener("stagethemechange", () => sync(player.getStageSettings()));
  textColor.addEventListener("input", applyTextColor);
  textColor.addEventListener("change", applyTextColor);
  fields.addEventListener("input", event => {
    const key = event.target.name;
    if (controls.has(key)) applySetting(key, event.target.valueAsNumber);
  });
  panel.querySelector('[data-stage-action="reset"]').addEventListener("click", () => {
    overrides = {};
    try { localStorage.removeItem(storageKey); } catch {}
    sync(player.resetStageSettings());
  });
  toggle.addEventListener("click", () => show(panel.hidden));
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || panel.hidden || document.querySelector("#editor").open) return;
    show(false);
    toggle.focus({preventScroll: true});
  });

  sync(player.getStageSettings());
  toggle.disabled = false;
  if (new URLSearchParams(location.search).get("lights") === "1") show(true);
}
