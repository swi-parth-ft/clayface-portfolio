// Recipes use the kit's numeric IDs. Only the editor's labels and group ordering live here.
const groups = [
  { id: "face", label: "Face", sections: ["Skin", "Head shape", "Skin details"],
    primary: ["skin", "Head shape/Family", "Skin details/Freckles"] },
  { id: "hair", label: "Hair", sections: ["Hairstyle"],
    primary: ["Hairstyle/Style", "Hairstyle/Base color"] },
  { id: "eyes", label: "Eyes", sections: ["Eyes", "Eyebrows", "Eyelashes", "Eye makeup"],
    primary: ["Eyes/Primary iris", "Eyes/Shape", "Eyebrows/Shape"] },
  { id: "features", label: "Features", sections: ["Nose", "Mouth", "Facial hair", "Ears", "Teeth", "Forehead marks"],
    primary: ["Nose/Shape", "Mouth/Shape", "Facial hair/Style"] },
  { id: "accessories", label: "Accessories", sections: ["Eyewear", "Headwear", "Earrings", "Brow piercings", "Nose piercings", "Mouth piercings", "Tongue piercings", "Audio accessories", "Oxygen tube"],
    primary: ["Eyewear/Style", "Headwear/Style", "Earrings/Left style"] },
];

const labels = {
  "Head shape/Family": "Head shape", "Head shape/Size": "Head size", "Head shape/Age": "Age",
  "Hairstyle/Style": "Hairstyle", "Hairstyle/Base color": "Hair color",
  "Eyes/Shape": "Eye shape", "Eyes/Primary iris": "Eye color", "Eyes/Secondary iris": "Second eye color",
  "Eyebrows/Shape": "Brow shape", "Eyelashes/Style": "Eyelashes", "Ears/Shape": "Ear shape",
  "Nose/Shape": "Nose shape", "Mouth/Shape": "Lip shape", "Mouth/Color": "Lip color",
  "Facial hair/Style": "Facial hair", "Eyewear/Style": "Glasses", "Headwear/Style": "Headwear",
  "Earrings/Left style": "Earrings", "Earrings/Right style": "Right earring",
  "Audio accessories/Left style": "Ear accessory", "Audio accessories/Right style": "Right ear accessory",
};

const toneNames = ["Deep umber", "Deep brown", "Walnut", "Warm brown", "Tan", "Honey beige", "Light beige", "Peach", "Porcelain"];

function cssColor(rgb) {
  return "#" + rgb.map(c => Math.round(255 * c).toString(16).padStart(2, "0")).join("");
}

function describe(field, palette) {
  const swatches = palette.swatches[field.id];
  const type = field.kind === "Float" ? "range" : field.kind === "Bool" ? "toggle" : swatches ? "color" : "select";
  const options = field.options.map(({ name, value }, i) => {
    const option = { value, label: name };
    if (swatches) option.color = cssColor(swatches[i]);
    if (Number.isInteger(field.tileStart)) option.tile = field.tileStart + i;
    return option;
  });
  return {
    id: field.id, label: labels[field.id] ?? (field.name === "Style" ? field.section : field.name),
    section: field.section, type, initial: field.initial, options,
    ...(type === "range" && { min: -1, max: 1, step: .01 }),
  };
}

function makeEditor(controls, palette) {
  const fields = [
    { id: "skin", section: "Skin", label: "Skin tone", initial: 12, type: "color",
      options: palette.skin.map((samples, value) => ({
        value, label: toneNames[value] ?? palette.skinNames[value],
        color: cssColor(samples[Math.floor(samples.length / 2)]),
      })) },
    { id: "shade", section: "Skin", label: "Skin shade", initial: 0, type: "range", min: -1, max: 1, step: .01, options: [] },
    ...controls.map(field => describe(field, palette)),
  ];
  const byId = new Map(fields.map(field => [field.id, field]));
  function read(recipe, id) {
    const value = id === "skin" || id === "shade" ? recipe?.[id] : recipe?.values?.[id];
    return value ?? byId.get(id).initial;
  }
  function edit(recipe, id, input) {
    const field = byId.get(id);
    if (!field || input === "" || input == null) throw Error("Unknown studio option");
    const value = Number(input);
    const valid = field.type === "range" ? Number.isFinite(value) && value >= field.min && value <= field.max
      : field.type === "toggle" ? value === 0 || value === 1 : field.options.some(option => option.value === value);
    if (!valid) throw Error("Invalid studio value for " + id);
    if (id === "skin" || id === "shade") return { ...recipe, [id]: value };
    const values = { ...recipe.values };
    if (value === field.initial) delete values[id];
    else values[id] = value;
    return { ...recipe, values };
  }

  function visible(recipe, id) {
    const [section, name = ""] = id.split("/");
    const get = key => read(recipe, key);
    const active = key => get(key) !== byId.get(key).initial;
    if (name.startsWith("Right ") && get(section + "/Match ears")) return false;
    if (/^(Highlight |Secondary |Second |Third |Lens )/.test(name) && get(section + "/Color mode") !== 3) return false;
    if (section === "Hairstyle") return name === "Style" || active("Hairstyle/Style");
    if (section === "Facial hair") return name === "Style" || name === "Sideburns" || active("Facial hair/Style") || active("Facial hair/Sideburns");
    if (section === "Headwear" || section === "Eyewear") {
      const independent = section === "Headwear" ? "Facewear" : "Patch";
      if (name === independent || name === "Style") return true;
      return active(section + "/" + (name.startsWith(independent + " ") ? independent : "Style"));
    }
    if (section === "Earrings" || section === "Audio accessories") {
      const side = name.split(" ")[0];
      return name === "Match ears" || name.endsWith(" style") || active(section + "/" + side + " style");
    }
    if (section.endsWith(" piercings") || section === "Forehead marks") return name === "Style" || active(section + "/Style");
    if (section === "Eye makeup" && !name.endsWith(" style")) return active(section + "/" + name.split(" ")[0] + " style");
    if (section === "Skin details" && name.startsWith("Cheek ")) return active("Skin details/Cheeks");
    return true;
  }

  function randomize(previous = {}) {
    const pick = array => array[Math.floor(Math.random() * array.length)];
    const valuesFor = id => byId.get(id).options.map(option => option.value);
    const pickDifferent = (array, id) => pick(array.filter(value => value !== read(previous, id)));
    const recipe = { skin: pickDifferent(valuesFor("skin").slice(0, 9), "skin"), shade: pick([-.32, -.16, 0, .16, .32]), values: {} };
    const set = (id, value) => {
      if (value !== byId.get(id).initial) recipe.values[id] = value;
    };
    // Vary face and hair on every refresh. Use one accent color for the accessories.
    set("Hairstyle/Style", pickDifferent(valuesFor("Hairstyle/Style"), "Hairstyle/Style"));
    const hair = pick(Math.random() < .78 ? [2, 3, 4, 5, 6, 7, 8, 9] : [10, 11, 13, 14, 15, 16]);
    const accent = pick([2, 3, 4, 5, 9, 10, 12, 13]);
    set("Hairstyle/Base color", hair);
    set("Hairstyle/Base shade", pick([-.35, -.15, 0, .22]));
    set("Eyebrows/Color", hair <= 7 ? hair : pick([3, 4, 5]));
    for (const id of ["Head shape/Family", "Eyes/Shape", "Eyebrows/Shape", "Nose/Shape", "Mouth/Shape"])
      set(id, pick(valuesFor(id)));
    set("Head shape/Age", pick([5, 6, 6, 7, 7, 8, 9]));
    set("Eyes/Primary iris", pick([2, 3, 3, 4, 5, 7, 15]));
    if (Math.random() < .42) set("Skin details/Freckles", pick([3, 4, 5]));
    if (Math.random() < .32) {
      set("Facial hair/Style", pick([3, 6, 8, 14, 16, 18, 22, 38, 46, 68, 86, 103]));
      set("Facial hair/Base color", hair);
    }
    if (Math.random() < .50) {
      set("Eyewear/Style", pick([5, 6, 8, 9, 11, 12, 17, 18, 26, 27, 29, 30, 39]));
      set("Eyewear/Frame color", accent);
    }
    if (Math.random() < .56) {
      set("Earrings/Left style", pick(valuesFor("Earrings/Left style").slice(1)));
      set("Earrings/Left finish", pick([2, 3, 4]));
    }
    if (Math.random() < .24) {
      set("Headwear/Style", pick([3, 8, 11, 15, 30, 37, 47, 49, 50]));
      set("Headwear/Main color", accent);
    }
    return recipe;
  }

  const sections = groups.map(({ id, label, sections, primary }) => {
    const included = sections.flatMap(section => fields.filter(field => field.section === section));
    const ordered = [...primary.map(key => byId.get(key)), ...included.filter(field => !primary.includes(field.id))];
    return { id, label, fields: ordered.map(field => ({ ...field, primary: primary.includes(field.id) })) };
  });
  return { groups: sections, read, edit, visible, randomize };
}

let catalog;
export function loadStudioOptions() {
  async function json(name) {
    const response = await fetch(new URL("./runtime/WebAssets/" + name + ".json", import.meta.url));
    if (!response.ok) throw Error("Could not load studio options");
    return response.json();
  }
  catalog ??= Promise.all([json("LumaControls"), json("LumaPalette")])
    .then(([controls, palette]) => makeEditor(controls, palette))
    .catch(error => { catalog = undefined; throw error; });
  return catalog;
}
