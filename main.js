import { validate } from "./runtime/Web/appearance.js";
import { createStudioOptions } from "./studio-options.js";
import { json } from "./runtime/Web/packets.js";
import { createExpressionPicker } from "./expression-picker.js";
import { waitForOpeningWriting, takeOpeningTime, revealLiveStage } from "./opening-greeting.js";

const $ = selector => document.querySelector(selector);
const section = $("#characters");
const studio = $("#studio");
const scene = $(".studio-scene");
const portrait = $("#studio-portrait");
const host = $("#live-stage");
const status = $("#studio-status");
const retry = $("#retry-studio");
const playButton = $("#play");
const performances = $("#live-action");
const expressionPicker = createExpressionPicker(performances);
const dialog = $("#option-dialog");
const panel = $("#field-panel");
const tablist = $("#group-tabs");
const presets = [...studio.querySelectorAll("[data-pick]")];

let looks, options, configRequest, player, playerRequest;
let preset = "remi";
let recipe, liveTarget, liveUpdate, unavailable = false, appearanceRevision = 0;
let visible = false, custom = false, groupId = "face", expanded = false;
let performanceId, performanceRevision = 0, returnToStill;
const motionFiles = new Map();
let previewURL;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function message(text = "", canRetry = false) {
  status.textContent = text;
  retry.hidden = !canRetry;
}

function stopPreview() {
  clearTimeout(returnToStill);
  scene.removeAttribute("data-starter-playing");
  if (previewURL) {
    if (portrait.src === previewURL && looks) portrait.src = "media/studio/" + preset + ".webp";
    URL.revokeObjectURL(previewURL);
    previewURL = null;
  }
}

function updateName() {
  const name = custom ? "Your character" : looks[preset].name;
  $("#look-name").textContent = name;
  portrait.hidden = custom;
  if (custom) portrait.removeAttribute("src");
  portrait.alt = name;
  studio.dataset.selected = custom ? "custom" : preset;
  for (const b of presets) b.setAttribute("aria-pressed", String(!custom && b.dataset.pick === preset));
}

function syncPerformance() {
  const label = performances.selectedOptions[0]?.textContent || "expression";
  $("#gesture-name").textContent = label;
  expressionPicker.sync(label);
  playButton.setAttribute("aria-label", "Play " + label);
  playButton.title = "Play " + label;
}

function setPerformanceOptions() {
  const look = looks[preset];
  const actions = player?.actions ?? [{id:look.action, name:look.label}];
  const labels = Object.fromEntries(Object.values(looks).map(item => [item.action, item.label]));
  performances.replaceChildren(...actions.map(action => new Option(labels[action.id] ?? action.name, action.id)));
  performances.value = actions.some(a => a.id === performanceId) ? performanceId : look.action;
  performanceId = performances.value;
  syncPerformance();
}

function resetLook(id) {
  ++performanceRevision;
  stopPreview();
  // Show this starter's matching portrait while its meshes arrive.
  scene.removeAttribute("data-live");
  $("#rotate-hint").hidden = true;
  $("#reset-camera").hidden = true;
  preset = id;
  custom = false;
  recipe = looks[id].recipe;
  performanceId = looks[id].action;
  portrait.src = "media/studio/" + id + ".webp";
  updateName();
  setPerformanceOptions();
  renderFields();
  player?.resetCamera();
}

const localPreview = document.documentElement.hasAttribute("data-local-preview");
const bundledFace = document.getElementById("default-face");
const storageKey = "softspot.clayfaces.site.default." + bundledFace.dataset.revision;
function cleanRecipe(value, fields, palette) {
  if (!value || !Object.hasOwn(value,"skin") || !Object.hasOwn(value,"shade") || !Object.hasOwn(value,"values")) throw Error("Invalid Clayfaces recipe");
  return validate(value,new Map(fields.map(f=>[f.id,f])),palette.skin.length);
}
function useRecipe(value) {
  const match = Object.keys(looks).find(key => options.groups.every(group =>
    group.fields.every(f => options.read(value,f.id) === options.read(looks[key].recipe,f.id))));
  if (match) { resetLook(match); return; }
  ++performanceRevision; stopPreview(); recipe=value; custom=true; updateName(); renderFields();
}
function loadConfig() {
  configRequest ??= Promise.all([
    json("./media/looks.json"),
    json("./runtime/WebAssets/LumaControls.json"), json("./runtime/WebAssets/LumaPalette.json"),
  ]).then(([catalog, fields, palette]) => {
    looks = catalog;
    options = createStudioOptions(fields, palette);
    buildTabs();
    let initial = cleanRecipe(JSON.parse(bundledFace.textContent),fields,palette);
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) initial = cleanRecipe(JSON.parse(saved),fields,palette);
    } catch {}
    useRecipe(initial);
    if (custom) setPerformanceOptions();
    return {fields, palette};
  }).catch(error => {
    configRequest = null;
    message("The studio controls couldn’t load.", true);
    throw error;
  });
  return configRequest;
}

async function ensurePlayer() {
  if (player) return player;
  if (!playerRequest) {
    playerRequest = Promise.all([
      loadConfig(),
      import("./studio-player.js"),
      localPreview ? import("./stage-controls.js") : null,
    ]).then(async ([catalog, {createStudioPlayer}, stageControls]) => {
      const starting = recipe;
      const stageSettings = stageControls?.readStageOverrides();
      const value = await createStudioPlayer(host, starting, {active: false, stageSettings, catalog, tapToEdit: localPreview, takeOpeningTime});
      stageControls?.bindStageControls(value, stageSettings);
      host.setAttribute("data-opening-ready", "");
      await waitForOpeningWriting();
      host.removeAttribute("data-opening-ready");
      player = value;
      liveTarget = starting;
      liveUpdate = Promise.resolve();
      unavailable = false;
      updateAvailability();
      player.setActive(visible && !document.hidden);
      setPerformanceOptions();
      return player;
    }).catch(error => {
      playerRequest = null;
      unavailable = true;
      updateAvailability();
      message("The 3D preview couldn’t load.", true);
      throw error;
    });
  }
  return playerRequest;
}

async function showRecipe() {
  if (unavailable) return;
  const revision = ++appearanceRevision;
  scene.setAttribute("aria-busy", "true");
  const progress = setTimeout(() => {
    if (revision === appearanceRevision) message(custom ? "Updating look…" : "Preparing 3D…");
  }, 450);
  try {
    const live = await ensurePlayer();
    if (revision !== appearanceRevision) return;
    const target = recipe;
    if (liveTarget !== target) {
      liveTarget = target;
      liveUpdate = live.setAppearance(target);
    }
    await liveUpdate;
    if (revision !== appearanceRevision) return;
    scene.setAttribute("data-live", "");
    revealLiveStage();
    $("#rotate-hint").hidden = false;
    $("#reset-camera").hidden = false;
    message();
  } catch {
    if (revision !== appearanceRevision || !player) return;
    liveTarget = null;
    message("This look couldn’t load. Try again.", true);
  } finally {
    clearTimeout(progress);
    if (revision === appearanceRevision) scene.setAttribute("aria-busy", "false");
  }
}

function updateAvailability() {
  $("#random-look").disabled = unavailable;
  panel.inert = unavailable;
}

function fieldKey(id) { return "edit-" + id.toLowerCase().replace(/[^a-z0-9]+/g, "-"); }
function selectedOption(field) {
  const value = options.read(recipe, field.id);
  return field.options.find(option => option.value === value);
}

function pickButton(field, choice, inDialog = false) {
  const color = field.type === "color";
  const b = element("button", color ? "color-choice" : "visual-choice");
  b.type = "button";
  b.title = choice.label;
  b.setAttribute("aria-label", field.label + " · " + choice.label);
  b.setAttribute("aria-pressed", String(choice.value === options.read(recipe, field.id)));
  b.dataset.field = field.id;
  b.dataset.value = choice.value;
  if (inDialog) b.dataset.dialogPick = "";
  if (color) {
    b.style.setProperty("--paint", choice.color);
  } else {
    const tile = element("span","option-tile");
    tile.style.backgroundImage = "url(media/studio-options/sheet-" + Math.floor(choice.tile/64) + ".webp)";
    tile.style.backgroundPosition = ((choice.tile % 8)*100/7) + "% " + (Math.floor(choice.tile%64/8)*100/7) + "%";
    b.append(tile);
  }
  return b;
}

function openPicker(field) {
  $("#option-title").textContent = field.label;
  $("#all-options").replaceChildren(...field.options.map(choice => {
    const entry = element("div", "option-entry");
    entry.append(pickButton(field, choice, true), element("small", "", choice.label));
    return entry;
  }));
  dialog.showModal();
  const current = dialog.querySelector('[aria-pressed="true"]');
  current?.focus({preventScroll:true});
  current?.scrollIntoView({block:"nearest"});
}

function editField(field) {
  const outer = element("div","edit-field");
  const heading = element("div","field-heading");
  const id = fieldKey(field.id);
  heading.id = id + "-heading";
  const visual = field.type === "color" || field.options.some(o => Number.isInteger(o.tile));
  const name = element(visual ? "span" : "label", "field-name", field.label);
  if (!visual) name.htmlFor = id;
  heading.append(name);
  const value = options.read(recipe,field.id);
  const choice = selectedOption(field);
  outer.append(heading);
  if (visual) {
    const choices = element("div",field.type === "color" ? "swatch-list" : "visual-options");
    choices.setAttribute("role","group"); choices.setAttribute("aria-labelledby",heading.id);
    let items = field.options;
    if (field.type !== "color" && items.length > 5) {
      const all = element("button","field-link","View all " + items.length);
      all.type = "button"; all.setAttribute("aria-label","View all " + field.label.toLowerCase() + " options");
      all.addEventListener("click",() => openPicker(field));
      heading.append(all);
      const sample = Array.from({length:5}, (_, i) => items[Math.round(i*(items.length-1)/4)]);
      if (choice && !sample.includes(choice)) sample[0] = choice;
      items = sample;
    } else if (choice) heading.append(element("span","field-value",choice.label));
    choices.append(...items.map(o => pickButton(field,o)));
    outer.append(choices);
  } else if (field.type === "range" || field.type === "toggle") {
    const input = element("input", field.type === "range" ? "field-range" : "field-toggle");
    input.id = id; input.dataset.field = field.id;
    if (field.type === "toggle") {
      input.type="checkbox"; input.checked=Boolean(value); heading.append(input);
    } else {
      input.type="range"; input.min=field.min; input.max=field.max; input.step=field.step; input.value=value;
      const output = element("output","field-value",String(value)); output.htmlFor=id; heading.append(output);
      outer.append(input);
    }
  } else {
    const wrap = element("div","choice-select"), select = element("select");
    select.id=id; select.dataset.field=field.id;
    select.append(...field.options.map(o=>new Option(o.label, o.value, false, o.value===value)));
    wrap.append(select); outer.append(wrap);
  }
  return outer;
}

function buildTabs() {
  for (const g of options.groups) {
    const b = element("button","",g.label);
    b.type="button"; b.id="group-"+g.id; b.dataset.group=g.id;
    b.setAttribute("role","tab"); b.setAttribute("aria-controls",panel.id);
    tablist.append(b);
  }
}

function renderFields() {
  if (!options || !recipe) return;
  const group = options.groups.find(g=>g.id===groupId);
  for (const b of tablist.children) {
    const active = b.dataset.group===groupId;
    b.setAttribute("aria-selected",String(active)); b.tabIndex=active ? 0 : -1;
  }
  panel.setAttribute("aria-labelledby","group-"+group.id);
  const fields = group.fields.filter(f=>options.visible(recipe,f.id));
  const children = fields.filter(f=>f.primary || expanded).map(editField);
  if (groupId === "hair") {
    const headwear = options.groups.find(g=>g.id==="accessories").fields.find(f=>f.id==="Headwear/Style");
    if (options.read(recipe,headwear.id) !== headwear.initial) {
      const note = element("div","headwear-note");
      const remove = element("button","field-link","Remove headwear");
      remove.type="button";
      remove.addEventListener("click",()=>editRecipe(headwear.id,headwear.initial));
      note.append(element("span","",selectedOption(headwear).label),remove);
      children.unshift(note);
    }
  }
  if (fields.some(f=>!f.primary)) {
    const more = element("button","more-options",expanded ? "Fewer options" : "More " + group.label.toLowerCase() + " options");
    more.type="button"; more.dataset.more=""; more.setAttribute("aria-expanded",String(expanded));
    children.push(more);
  }
  panel.replaceChildren(...children);
}

function chooseGroup(id) {
  groupId=id; expanded=false; renderFields();
  $("#field-scroll").scrollTop=0;
}

function editRecipe(fieldId, value, rebuild=true) {
  const next = options.edit(recipe, fieldId, value);
  recipe=next; custom=true; ++performanceRevision; stopPreview();
  updateName();
  if (rebuild) {
    const focused = document.activeElement;
    const sourceField = focused?.dataset.field;
    renderFields();
    if (sourceField && !dialog.open) {
      const controls = [...panel.querySelectorAll("[data-field]")].filter(el=>el.dataset.field===sourceField);
      (controls.find(el=>Number(el.dataset.value)===Number(value)) ?? controls[0])?.focus({preventScroll:true});
    }
  }
  void showRecipe();
}

section.addEventListener("click", event => {
  const b=event.target.closest("button");
  if (!b || !section.contains(b)) return;
  if (b.dataset.pick) {
    void loadConfig().then(()=>{resetLook(b.dataset.pick);void showRecipe();}).catch(()=>{});
  } else if (b.dataset.group) {
    chooseGroup(b.dataset.group);
  } else if (b.hasAttribute("data-more")) {
    expanded=!expanded; renderFields(); panel.querySelector("[data-more]")?.focus({preventScroll:true});
  } else if (b.hasAttribute("data-value")) {
    const wasDialog = b.hasAttribute("data-dialog-pick");
    const field = b.dataset.field;
    if (wasDialog) dialog.close();
    editRecipe(field,Number(b.dataset.value));
    if (wasDialog) panel.querySelector("#"+fieldKey(field)+"-heading button")?.focus({preventScroll:true});
  }
});
tablist.addEventListener("keydown",event=>{
  const buttons=[...tablist.children],i=buttons.indexOf(event.target);
  const targets={ArrowLeft:(i+buttons.length-1)%buttons.length,ArrowRight:(i+1)%buttons.length,Home:0,End:buttons.length-1};
  if (i<0 || !Object.hasOwn(targets,event.key)) return;
  event.preventDefault(); const target=buttons[targets[event.key]];
  chooseGroup(target.dataset.group); target.focus();
});
panel.addEventListener("input",event=>{
  const input=event.target;
  if (input.type!=="range" || !input.dataset.field) return;
  const v=Number(input.value); input.closest(".edit-field").querySelector("output").textContent=String(v);
  editRecipe(input.dataset.field,v,false);
});
panel.addEventListener("change",event=>{
  const input=event.target;
  if (input.type==="range" || !input.dataset.field) return;
  editRecipe(input.dataset.field,input.type==="checkbox" ? Number(input.checked) : Number(input.value));
});
$("#close-options").addEventListener("click",()=>dialog.close());
dialog.addEventListener("click",e=>{if(e.target===dialog && !e.target.closest(".option-entry")) {
  const rect=dialog.getBoundingClientRect();
  if (e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom) dialog.close();
}});
$("#random-look").addEventListener("click",()=>{
  void loadConfig().then(()=>{
    ++performanceRevision; stopPreview(); recipe=options.randomize(recipe); custom=true; updateName();
    renderFields(); player?.resetCamera(); void showRecipe();
  }).catch(()=>{});
});
$("#reset-camera").addEventListener("click",()=>player?.resetCamera());
retry.addEventListener("click",()=>{unavailable=false; void showRecipe();});

async function playPreview(id, revision) {
  const url = new URL("media/studio/"+id+"-motion.webp",document.baseURI);
  let file = motionFiles.get(id);
  if (!file) {
    file = fetch(url).then(r=>{if(!r.ok) throw Error("Unavailable performance");return r.blob();})
      .catch(e=>{motionFiles.delete(id);throw e;});
    motionFiles.set(id,file);
  }
  const data=await file;
  if (revision!==performanceRevision || custom) return;
  if (scene.hasAttribute("data-live")) {
    await player.play(performanceId);
    return;
  }
  stopPreview();
  scene.setAttribute("data-starter-playing","");
  previewURL=URL.createObjectURL(data);
  portrait.src=previewURL;
  await portrait.decode();
  if (revision!==performanceRevision) return;
  returnToStill=setTimeout(()=>{portrait.src="media/studio/"+id+".webp";stopPreview();},3400);
}

performances.addEventListener("change",()=>{performanceId=performances.value; syncPerformance(); playButton.click();});
playButton.addEventListener("click",async()=>{
  const revision=++performanceRevision;
  try {
    await loadConfig();
    if (revision!==performanceRevision) return;
    if (!scene.hasAttribute("data-live") && !custom && performanceId === looks[preset].action) {
      await playPreview(preset,revision);
    } else {
      stopPreview();
      const live=await ensurePlayer();
      await liveUpdate;
      if (revision===performanceRevision) await live.play(performanceId);
    }
  } catch { if (revision===performanceRevision) message("This expression couldn’t play.",true); }
});

function visibilityChanged() {
  player?.setActive(visible && !document.hidden);
  if (visible && !document.hidden && !scene.hasAttribute("data-live")) void showRecipe();
}
new IntersectionObserver(([entry])=>{visible=entry.isIntersecting; visibilityChanged();}).observe(scene);
document.addEventListener("visibilitychange",visibilityChanged);

const editorDialog = $("#editor");
function openEditor() {
  if (editorDialog.open) return;
  editorDialog.append(section);
  editorDialog.showModal();
}
$("#close-editor").onclick = () => editorDialog.close();
editorDialog.addEventListener("close",() => {
  $("#page").append(section);
  host.querySelector("canvas")?.focus({preventScroll:true});
});
if (new URLSearchParams(location.search).get("edit") === "1") openEditor();

let tap, blockedLink, frontLink;
host.addEventListener("pointerdown", e => {
  blockedLink = frontLink = null;
  const link = e.target.closest(".wall-sticker-links a");
  const canEdit = localPreview && !editorDialog.open && e.target.matches("canvas");
  tap = (link || canEdit) && e.isPrimary && e.button === 0 ? {id:e.pointerId, x:e.clientX, y:e.clientY, link} : null;
});
host.addEventListener("pointermove", e => {
  if (tap?.id === e.pointerId && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 6) {
    blockedLink = tap.link;
    tap = null;
  }
});
host.addEventListener("pointercancel",()=>tap=null);
host.addEventListener("pointerup",e=>{
  if (tap?.id === e.pointerId && Math.hypot(e.clientX-tap.x,e.clientY-tap.y) <= 6) {
    const link = e.target.closest(".wall-sticker-links a");
    if (link) {
      frontLink = player?.stickerLinkAt(e.clientX, e.clientY);
      if (frontLink !== link) blockedLink = link;
    } else if (!tap.link && e.target.matches("canvas") && !editorDialog.open && player?.hitsHead(e.clientX, e.clientY)) {
      openEditor();
    }
  }
  tap=null;
});
host.addEventListener("click", e => {
  const link = e.target.closest(".wall-sticker-links a");
  if (link && e.detail !== 0 && link === blockedLink) {
    e.preventDefault();
    frontLink?.click();
  }
  blockedLink = frontLink = null;
});
host.addEventListener("keydown", e => {
  if (e.target.closest(".wall-sticker-links a")) return;
  if ((e.key.toLowerCase() === "e" || (localPreview && e.key === "Enter" && e.target.matches("canvas"))) && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    openEditor();
  }
});
const recipeStatus = $("#recipe-status");
async function currentRecipe() {
  await showRecipe();
  if (!player || liveTarget !== recipe) throw Error("Wait for the preview and try again.");
  return player.getAppearance();
}
$("#export").onclick = async () => {
  try {
    const look = await currentRecipe();
    const url = URL.createObjectURL(new Blob([JSON.stringify(look,null,2)+"\n"],{type:"application/json"}));
    const link = document.createElement("a");
    link.href=url; link.download="default-face.json"; link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  } catch (error) { recipeStatus.textContent=error.message; }
};
$("#save-default").onclick = async () => {
  try {
    localStorage.setItem(storageKey,JSON.stringify(await currentRecipe()));
    recipeStatus.textContent="Default saved in this browser.";
  } catch {recipeStatus.textContent="Could not save the default. Export JSON to keep this look.";}
};
$("#import").onclick=()=>$("#file").click();
$("#file").onchange=async e=>{
  if(!e.target.files.length) return;
  try {
    const live = await ensurePlayer();
    useRecipe(cleanRecipe(JSON.parse(await e.target.files[0].text()),live.fields,live.palette));
    await showRecipe();
    recipeStatus.textContent="Recipe imported.";
  } catch { recipeStatus.textContent="Choose a valid Clayfaces recipe."; }
  e.target.value="";
};
