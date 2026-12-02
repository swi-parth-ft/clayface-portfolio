// The studio's select owns the catalog and current value for both live and preview playback.
export function createExpressionPicker(select) {
  const trigger = document.querySelector("#gesture-trigger");
  const popover = document.querySelector("#expression-picker");
  const search = document.querySelector("#expression-search");
  const list = document.querySelector("#expression-list");
  const empty = document.querySelector("#expression-empty");
  const toolbar = trigger.closest(".gesture-control");
  const stage = document.querySelector(".scene-frame");
  const header = document.querySelector(".masthead");
  const viewport = window.visualViewport;
  let active = null;

  function activate(row, reveal = false) {
    active?.removeAttribute("data-active");
    active = row;
    for (const owner of [list, search]) {
      if (row) owner.setAttribute("aria-activedescendant", row.id);
      else owner.removeAttribute("aria-activedescendant");
    }
    if (!row) return;
    row.setAttribute("data-active", "");
    if (reveal) {
      const bounds = list.getBoundingClientRect(), item = row.getBoundingClientRect();
      if (item.top < bounds.top) list.scrollTop += item.top - bounds.top;
      else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
    }
  }

  function draw() {
    const single = select.length === 1;
    search.parentElement.hidden = single;
    if (single) search.value = "";
    const words = search.value.toLocaleLowerCase().trim().split(/\s+/);
    const rows = [];
    let selected;
    for (const option of select.options) {
      if (!words.every(word => option.label.toLocaleLowerCase().includes(word))) continue;
      const row = document.createElement("div");
      row.id = "expression-option-" + option.index;
      row.className = "expression-option";
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(option.selected));
      row.dataset.value = option.value;
      row.textContent = option.label;
      if (option.selected) selected = row;
      rows.push(row);
    }
    list.replaceChildren(...rows);
    empty.hidden = rows.length > 0;
    list.scrollTop = 0;
    place();
    activate(selected ?? rows[0], true);
  }

  function place() {
    if (popover.hidden) return;
    const anchor = toolbar.getBoundingClientRect();
    const x = viewport?.offsetLeft ?? 0, y = viewport?.offsetTop ?? 0;
    const width = viewport?.width ?? innerWidth, height = viewport?.height ?? innerHeight;
    const edge = 8, gap = 6;
    const top = Math.max(y + edge, (header?.getBoundingClientRect().bottom ?? 0) + gap);
    const bottom = y + height - edge;
    if (anchor.bottom <= top || anchor.top >= bottom) {
      close(false);
      return;
    }
    const above = anchor.top - gap - top, below = bottom - anchor.bottom - gap;
    const belowFirst = width <= 700 && below >= Math.min(165, above);
    const down = belowFirst || (above < 200 && below > above);
    const room = Math.max(0, down ? below : above);
    popover.style.setProperty("--menu-height", Math.min(room, height * .51, 270) + "px");
    // When the menu opens over the stage, keep it beside the skull on short screens.
    let rightEdge = x + width - edge;
    popover.style.maxWidth = "";
    if (!down) {
      const frame = stage.getBoundingClientRect();
      const skullLeft = frame.left + frame.width / 2 - Math.min(frame.width, frame.height) * .23;
      const available = skullLeft - edge - (x + edge);
      if (available >= 176) {
        rightEdge = Math.min(rightEdge, skullLeft - edge);
        popover.style.maxWidth = Math.max(176, rightEdge - anchor.left) + "px";
      }
    }
    const panel = popover.getBoundingClientRect();
    popover.style.left = Math.max(x + edge, Math.min(anchor.left, rightEdge - panel.width)) + "px";
    popover.style.top = (down ? anchor.bottom + gap : anchor.top - gap - panel.height) + "px";
  }

  function open(fromKeyboard) {
    if (!popover.hidden) return;
    search.value = "";
    popover.hidden = false;
    popover.showPopover?.();
    trigger.setAttribute("aria-expanded", "true");
    search.setAttribute("aria-expanded", "true");
    draw();
    if (!popover.hidden) {
      const useSearch = select.length > 1 && (fromKeyboard || !matchMedia("(pointer: coarse)").matches);
      (useSearch ? search : list).focus({preventScroll:true});
    }
  }

  function close(returnFocus) {
    if (popover.hidden) return;
    if (typeof popover.hidePopover === "function") popover.hidePopover();
    popover.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    search.setAttribute("aria-expanded", "false");
    if (returnFocus) trigger.focus({preventScroll:true});
  }

  function choose(row) {
    if (!row) return;
    select.value = row.dataset.value;
    close(true);
    select.dispatchEvent(new Event("change", {bubbles:true}));
  }

  trigger.addEventListener("click", e => {
    if (popover.hidden) open(e.detail === 0);
    else close(true);
  });
  trigger.addEventListener("keydown", e => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      open(true);
    }
  });
  search.addEventListener("input", draw);
  list.addEventListener("click", e => choose(e.target.closest('[role="option"]')));
  popover.addEventListener("keydown", e => {
    if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === "Enter" || (e.key === " " && e.target === list)) {
      e.preventDefault();
      choose(active);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = e.key === "ArrowDown" ? active?.nextElementSibling : active?.previousElementSibling;
      activate(next ?? active, true);
    } else if (e.target === list && (e.key === "Home" || e.key === "End")) {
      e.preventDefault();
      activate(e.key === "Home" ? list.firstElementChild : list.lastElementChild, true);
    }
  });
  document.addEventListener("pointerdown", e => {
    if (!popover.hidden && !popover.contains(e.target) && !trigger.contains(e.target)) close(false);
  }, true);
  document.addEventListener("focusin", e => {
    if (!popover.hidden && !popover.contains(e.target) && !trigger.contains(e.target)) close(false);
  });
  document.addEventListener("scroll", e => {
    if (!popover.hidden && !popover.contains(e.target)) place();
  }, true);
  window.addEventListener("resize", place);
  viewport?.addEventListener("resize", place);
  viewport?.addEventListener("scroll", place);

  return {
    sync(label) {
      trigger.setAttribute("aria-label", "Choose expression, " + label);
      if (!popover.hidden) draw();
    },
  };
}
