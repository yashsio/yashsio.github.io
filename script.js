'use strict';

/* ─────────────────────────────────────────────────────────────────────────────
   Sharp Niri-style scrolling layout + spring animations.
   Layout docs checked against niri-wm.github.io/niri:
   - scrollable tiling; columns preserve width; horizontal strip
   - gaps; center-focused-column; always-center-single-column
   - preset-column-widths; default-column-width
   - workspace-switch / window-open /
     horizontal-view-movement / window-movement / window-resize
   No rounding anywhere.
   ──────────────────────────────────────────────────────────────────────────── */

const yearEl = document.getElementById('year');
if (yearEl) yearEl.textContent = String(new Date().getFullYear());

const Niri = {
  // Niri Layout defaults / compatible knobs
  centerFocusedColumn: 'never',       // "never" | "always" | "on-overflow"
  alwaysCenterSingleColumn: false,
  presetColumnWidths: [1 / 3, 1 / 2, 2 / 3],
  defaultColumnWidth: 1 / 2,
  gaps: null,                         // optional logical-pixel `gaps`; CSS --gap wins when null

  // Niri Animations defaults, verified from Niri docs.
  animations: {
    workspaceSwitch: {
      type: 'spring',
      dampingRatio: 1.0,
      stiffness: 1000,
      epsilon: 0.0001,
    },
    windowOpen: {
      type: 'easing',
      durationMs: 150,
      curve: 'ease-out-expo',
      // CSS approximation for browser web portfolio:
      easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
    },
    horizontalViewMovement: {
      type: 'spring',
      dampingRatio: 1.0,
      stiffness: 800,
      epsilon: 0.0001,
    },
    windowMovement: {
      type: 'spring',
      dampingRatio: 1.0,
      stiffness: 800,
      epsilon: 0.0001,
    },
    windowResize: {
      type: 'spring',
      dampingRatio: 1.0,
      stiffness: 800,
      epsilon: 0.0001,
    },
  },
};

const workspaces = Array.from(document.querySelectorAll('.shell.workspace'));
let scroller = workspaces[0] || document.querySelector('.shell');
const navLinks = Array.from(document.querySelectorAll('.workspaces a[href^="#"]'));
const workspaceNavs = Array.from(document.querySelectorAll('.workspaces[data-workspace-nav]'));
const tabSlideButtons = Array.from(document.querySelectorAll('.tab-slide'));
const tabWindow = document.querySelector('.tab-window');
const workspaceIndicator = document.getElementById('workspace-indicator');
const workspaceStage = document.getElementById('main');
// The strip is transformed; #main only clips. Never transform the clip box.
const workspaceTrack = document.getElementById('workspace-track') || workspaceStage;

let currentColumn = 0;
let currentWorkspace = 0;
let scrollFrame = 0;
let scrollVelocity = 0;               // available for gesture velocity callers
let widthPresetIndexByPane = new WeakMap();

const workspaceState = workspaces.map(() => ({ scrollLeft: 0, currentColumn: 0 }));

const reducedMotion = () =>
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function isMonocle() {
  return document.body?.dataset.layout === 'monocle';
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function getAllPanes() {
  if (!scroller) return [];
  return Array.from(scroller.querySelectorAll(':scope > .pane'));
}

function getPanes() {
  return getAllPanes();               // core portfolio panes are always rendered
}

function currentPane() {
  return getPanes()[currentColumn] || null;
}

function focusCurrentPane() {
  currentPane()?.focus({ preventScroll: true });
}

function workspaceName(index) {
  return workspaces[index]?.dataset.workspaceName || `workspace-${index + 1}`;
}

function syncWorkspaceNav() {
  const name = workspaceName(currentWorkspace);
  if (document.body) document.body.dataset.workspace = name;
  for (const nav of workspaceNavs) {
    nav.hidden = nav.dataset.workspaceNav !== name;
  }
  syncTabSlideButtons();
}

function activeWorkspaceNav() {
  return workspaceNavs.find((nav) => !nav.hidden) || null;
}

// Show/enable the `‹ ›` window controls only when the active strip overflows.
function syncTabSlideButtons() {
  const nav = activeWorkspaceNav();
  if (!nav || !tabWindow) return;

  // Compare against the width the strip would have without the in-flow arrows,
  // so a nav that inherited the previous workspace's arrow state can still
  // collapse back to full width when its tabs fit.
  const arrowsShown = tabWindow.dataset.arrows === 'true';
  const arrowSpace = arrowsShown
    ? tabSlideButtons.reduce((sum, button) => sum + button.getBoundingClientRect().width, 0)
    : 0;
  const needArrows = nav.scrollWidth > nav.clientWidth + arrowSpace + 1;
  tabWindow.dataset.arrows = needArrows ? 'true' : 'false';

  const max = Math.max(0, nav.scrollWidth - nav.clientWidth);
  const atStart = nav.scrollLeft <= 1;
  const atEnd = nav.scrollLeft >= max - 1;
  for (const button of tabSlideButtons) {
    const direction = Number(button.dataset.tabDir) || 0;
    button.disabled = !needArrows || (direction < 0 ? atStart : atEnd);
  }
}

function workspaceIndicatorLabel(index) {
  const total = workspaces.length;
  return `[${index + 1}/${total}] ${workspaceName(index) || 'empty'}`;
}

function updateWorkspaceIndicator() {
  if (!workspaceIndicator) return;
  const total = workspaces.length;
  const position = total === 0 ? 0 : currentWorkspace + 1;
  const name = workspaceName(currentWorkspace) || 'empty';

  if (workspaceIndicator instanceof HTMLSelectElement) {
    // Rebuild each time so names/order can never go stale, then reflect state.
    workspaceIndicator.replaceChildren(
      ...workspaces.map((_, index) => {
        const option = document.createElement('option');
        option.value = String(index);
        option.textContent = workspaceIndicatorLabel(index);
        return option;
      })
    );
    workspaceIndicator.value = String(currentWorkspace);
    workspaceIndicator.title = `Switch workspace · ${position}/${total} ${name}`;
  } else {
    workspaceIndicator.textContent = `[${position}/${total}] ${name}`;
    workspaceIndicator.setAttribute('aria-label', `Workspace ${position} of ${total}: ${name}`);
    workspaceIndicator.title = `Workspace ${position} of ${total}: ${name}`;
  }

  syncWorkspaceNav();
  scrollActiveNavIntoView();
}

function announce(message) {
  const liveRegion = document.getElementById('app-status');
  if (!liveRegion || !message) return;
  liveRegion.textContent = String(message);
}

function scrollActiveNavIntoView() {
  const link = document.querySelector('.workspaces a[aria-current="true"]');
  const nav = link?.closest('.workspaces[data-workspace-nav]');
  if (!link || !nav || nav.hidden) return;
  // Settle the arrow state first: arrows are in flow, so they change the
  // strip's visible width and therefore the centering math.
  syncTabSlideButtons();
  if (nav.scrollWidth <= nav.clientWidth + 1) { nav.scrollLeft = 0; syncTabSlideButtons(); return; }

  // Slide the window so the active tab is centered. Scroll only the tab strip;
  // `scrollIntoView` could also scroll ancestors and break the clipped stage.
  const navRect = nav.getBoundingClientRect();
  const linkRect = link.getBoundingClientRect();
  const linkCenter = linkRect.left + linkRect.width / 2;
  const navCenter = navRect.left + navRect.width / 2;
  nav.scrollLeft += linkCenter - navCenter;
  syncTabSlideButtons();
}

function setCurrent(index) {
  const panes = getPanes();
  currentColumn = panes.length === 0 ? 0 : clamp(Math.trunc(index), 0, panes.length - 1);

  const currentId = panes[currentColumn]?.id || '';
  for (const pane of getAllPanes()) pane.classList.toggle('is-focused', pane === panes[currentColumn]);

  for (const link of navLinks) {
    const href = link.getAttribute('href') || '';
    const id = href.startsWith('#') ? href.slice(1) : '';
    if (id === currentId) link.setAttribute('aria-current', 'true');
    else link.removeAttribute('aria-current');
  }

  scrollActiveNavIntoView();
}

function targetIdOf(link) {
  const href = link.getAttribute('href') || '';
  return href.startsWith('#') ? href.slice(1) : '';
}

function focusColumn(index, options = {}) {
  const panes = getPanes();
  if (panes.length === 0) return;

  const clamped = clamp(Math.trunc(index), 0, panes.length - 1);
  const pane = panes[clamped];
  currentColumn = clamped;
  setCurrent(clamped);
  pane.focus({ preventScroll: true });

  const heading = pane.querySelector('h1, h2, h3')?.textContent?.trim() || pane.id;
  announce(`Pane ${clamped + 1} of ${panes.length}: ${heading}`);

  if (!isMonocle() && options.scroll !== false) {
    const target = targetScrollLeft(pane, options.mode || Niri.centerFocusedColumn);
    springScrollLeft(target, options.velocity || 0);
  }
}

function saveWorkspaceState() {
  if (!workspaceState[currentWorkspace]) return;
  workspaceState[currentWorkspace].scrollLeft = scroller?.scrollLeft || 0;
  workspaceState[currentWorkspace].currentColumn = currentColumn;
}

function switchWorkspace(index, options = {}) {
  if (workspaces.length === 0) return;

  const requested = Math.trunc(index);
  if (requested < 0 || requested >= workspaces.length) return; // Shift+4/5 no-op until workspace exists
  const target = requested;
  if (target === currentWorkspace) { updateWorkspaceIndicator(); return; }

  // Capture the strip's visual position before anything reflows: switching
  // workspaces swaps the contextual header tabs, which can change the header
  // height (and therefore the strip distance).
  const fromOffset = renderedWorkspaceOffset();
  saveWorkspaceState();
  cancelSpringScroll();

  // Reset any pane transforms on the outgoing strip; incoming strip gets its own.
  for (const pane of getAllPanes()) {
    for (const animation of pane.getAnimations()) animation.cancel();
  }

  currentWorkspace = target;
  scroller = workspaces[currentWorkspace];

  syncWorkspaceVisibility();

  const saved = workspaceState[currentWorkspace] || { scrollLeft: 0, currentColumn: 0 };
  currentColumn = clamp(saved.currentColumn || 0, 0, Math.max(0, getPanes().length - 1));

  // Swap the header tabs *before* measuring strip geometry: the tab count
  // determines the header height, so the stage box must be final first.
  updateWorkspaceIndicator();
  setCurrent(currentColumn);

  const restoreScrollLeft = saved.scrollLeft || 0;
  if (scroller) scroller.scrollLeft = restoreScrollLeft;
  requestAnimationFrame(() => { if (scroller) scroller.scrollLeft = restoreScrollLeft; });

  if (options.updateHash !== false) {
    try { history.replaceState(null, '', `#workspace=${currentWorkspace + 1}`); } catch (_) { /* history may be disabled */ }
  }

  playWorkspaceSwitchAnimation(fromOffset, currentWorkspace);
  announce(`Workspace ${currentWorkspace + 1} of ${workspaces.length}: ${workspaceName(currentWorkspace)}`);
  if (options.focus !== false) focusCurrentPane();
}

function restoreWorkspaceFromHash() {
  if (workspaces.length === 0) return;
  let raw = '';
  try { raw = decodeURIComponent((location.hash || '').replace(/^#/, '')); } catch (_) { raw = (location.hash || '').replace(/^#/, ''); }
  if (!raw) { updateWorkspaceIndicator(); return; }

  let target = -1;

  // `#workspace=1`, `#workspace-1`, `#workspace=about`, `#workspace=blogs`, `#workspace=docs`
  const namedMatch = /^workspace=(.+)$/.exec(raw) || /^workspace-(.+)$/.exec(raw);
  if (namedMatch) {
    const value = namedMatch[1].trim();
    if (/^\d+$/.test(value)) target = Number(value) - 1;
    else target = workspaces.findIndex((workspace) => workspace.dataset.workspaceName === value || workspace.id === value);
  }

  // `#workspace-1`, `#workspace-2`, `#workspace-3`
  if (target < 0) {
    const indexMatch = /^workspace-(\d+)$/.exec(raw);
    if (indexMatch) target = Number(indexMatch[1]) - 1;
  }

  // Pane ids (`#about`, `#blogs`, `#docs`, …) and workspace ids.
  if (target < 0) {
    const el = document.getElementById(raw);
    if (el instanceof HTMLElement) {
      const paneWorkspace = el.classList.contains('shell')
        ? el
        : el.classList.contains('pane')
          ? el.closest('.shell.workspace')
          : null;
      target = paneWorkspace ? workspaces.indexOf(paneWorkspace) : -1;
      if (el.classList.contains('pane')) {
        revealPane(raw);
        return;
      }
    }
  }

  if (target < 0 || target >= workspaces.length) return;
  if (target === currentWorkspace) { updateWorkspaceIndicator(); return; }
  switchWorkspace(target, { focus: false });
}

function revealPane(id) {
  if (!id) return;
  const el = document.getElementById(id);
  if (!(el instanceof HTMLElement) || !el.classList.contains('pane')) return;

  const paneWorkspace = el.closest('.shell.workspace');
  const workspaceIndex = paneWorkspace ? workspaces.indexOf(paneWorkspace) : -1;
  if (workspaceIndex >= 0 && workspaceIndex !== currentWorkspace) switchWorkspace(workspaceIndex, { focus: false });

  const panes = getPanes();
  const idx = panes.indexOf(el);
  if (idx >= 0) focusColumn(idx);
}

/* ── Niri horizontal-view-movement · critical-damped spring (stiffness=800) ── */
function cancelSpringScroll() {
  if (scrollFrame) cancelAnimationFrame(scrollFrame);
  scrollFrame = 0;
  scrollVelocity = 0;
}

function maxScrollLeft() {
  if (!scroller) return 0;
  return Math.max(0, scroller.scrollWidth - scroller.clientWidth);
}

function clampScroll(value) {
  return clamp(value, 0, maxScrollLeft());
}

function springScrollLeft(destination, initialVelocity = 0) {
  if (!scroller) return;

  const target = clampScroll(destination);
  cancelSpringScroll();

  if (reducedMotion() || Math.abs(scroller.scrollLeft - target) < 0.01) {
    scroller.scrollLeft = target;
    return;
  }

  const spring = Niri.animations.horizontalViewMovement;
  const k = spring.stiffness;
  const dampingRatio = spring.dampingRatio;
  const damping = 2 * dampingRatio * Math.sqrt(k);
  const epsilon = spring.epsilon;

  let x = scroller.scrollLeft;
  let v = Number.isFinite(initialVelocity) ? initialVelocity : 0;
  let lastTime = performance.now();

  scrollVelocity = v;

  function frame(now) {
    let dt = (now - lastTime) / 1000;
    lastTime = now;
    if (dt > 0.05) dt = 0.05;
    if (dt < 0) dt = 0;

    const steps = Math.max(1, Math.ceil(dt / (1 / 240)));
    const h = dt / steps;

    for (let i = 0; i < steps; i += 1) {
      const acceleration = -k * (x - target) - damping * v;
      v += acceleration * h;
      x += v * h;
      x = clampScroll(x);
      scrollVelocity = v;
    }

    if (scroller) scroller.scrollLeft = x;

    const remaining = Math.abs(x - target);
    const speed = Math.abs(v);
    const settlingDistance = Math.max(epsilon, 0.05);
    const settlingSpeed = Math.max(epsilon * 100, 0.5);

    if (remaining < settlingDistance && speed < settlingSpeed) {
      if (scroller) scroller.scrollLeft = target;
      scrollVelocity = 0;
      scrollFrame = 0;
      return;
    }

    scrollFrame = requestAnimationFrame(frame);
  }

  scrollFrame = requestAnimationFrame(frame);
}

function scrollerContentLeft(el) {
  if (!scroller) return 0;
  const scrollerRect = scroller.getBoundingClientRect();
  const rect = el.getBoundingClientRect();
  return scroller.scrollLeft + rect.left - scrollerRect.left;
}

function targetScrollLeft(el, mode = 'never') {
  if (!scroller) return 0;

  const current = scroller.scrollLeft;
  const rect = el.getBoundingClientRect();
  const left = scrollerContentLeft(el);
  const right = left + rect.width;
  const viewportWidth = scroller.clientWidth;
  const currentRight = current + viewportWidth;

  const styles = getComputedStyle(scroller);
  const padLeft = parseFloat(styles.paddingLeft) || 0;
  const padRight = parseFloat(styles.paddingRight) || 0;
  const padX = padLeft + padRight;

  const panes = getPanes();
  const centerMode =
    mode === 'always' ||
    (Niri.alwaysCenterSingleColumn && panes.length === 1);

  if (centerMode) {
    return clampScroll(left + rect.width / 2 - viewportWidth / 2);
  }

  if (mode === 'on-overflow') {
    if (rect.width + padX > viewportWidth) return clampScroll(left - padLeft);
    if (left < current + padLeft && right <= currentRight - padRight) return current;
    if (right > currentRight - padRight && left >= current + padLeft) {
      return clampScroll(right - viewportWidth + padRight);
    }
    if (left < current + padLeft) return clampScroll(left - padLeft);
    if (right > currentRight - padRight) return clampScroll(right - viewportWidth + padRight);
    return current;
  }

  // Niri center-focused-column="never":
  // off-screen columns scroll just enough to the left/right edge.
  if (left < current + padLeft) return clampScroll(left - padLeft);
  if (right > currentRight - padRight) return clampScroll(right - viewportWidth + padRight);
  return current;
}

/* ── FLIP + critical-damped spring samples · Niri window movement/resize ───── */
function springFlipKeyframes({
  dx = 0,
  dy = 0,
  sx = 1,
  sy = 1,
  stiffness = 800,
  samples = 36,
  durationMs = 450,
} = {}) {
  const keyframes = [];
  const omega = Math.sqrt(stiffness);
  const seconds = durationMs / 1000;

  for (let i = 0; i <= samples; i += 1) {
    const offset = i / samples;
    const t = offset * seconds;
    const scalar = (1 + omega * t) * Math.exp(-omega * t); // critical-damped
    const tx = dx * scalar;
    const ty = dy * scalar;
    const scaleX = 1 + (sx - 1) * scalar;
    const scaleY = 1 + (sy - 1) * scalar;

    keyframes.push({
      offset,
      transformOrigin: 'top left',
      transform:
        `translate(${tx.toFixed(3)}px, ${ty.toFixed(3)}px) ` +
        `scale(${scaleX.toFixed(5)}, ${scaleY.toFixed(5)})`,
    });
  }

  return keyframes;
}

function playSpringFlip(el, before, after, options = {}) {
  if (reducedMotion() || !el.animate) return;

  const dx = before.left - after.left;
  const dy = before.top - after.top;
  const sx = options.scale && after.width > 0 ? before.width / after.width : 1;
  const sy = options.scale && after.height > 0 ? before.height / after.height : 1;

  if (Math.abs(dx) < 0.25 && Math.abs(dy) < 0.25 &&
      Math.abs(sx - 1) < 0.001 && Math.abs(sy - 1) < 0.001) return;

  const spring = options.spring || Niri.animations.windowMovement;
  const keyframes = springFlipKeyframes({
    dx,
    dy,
    sx,
    sy,
    stiffness: spring.stiffness,
    durationMs: options.durationMs || 450,
  });

  for (const animation of el.getAnimations()) animation.cancel();
  el.animate(keyframes, { duration: options.durationMs || 450, easing: 'linear' });
}

function flipColumns(mutate, options = {}) {
  if (!scroller) return mutate();

  if (isMonocle()) {
    mutate();
    return getPanes();
  }

  const panes = getPanes();
  const before = new Map(panes.map((pane) => [pane, pane.getBoundingClientRect()]));

  mutate();

  const afterPanes = getPanes();
  for (const pane of afterPanes) {
    const oldRect = before.get(pane);
    if (!oldRect) continue;                         // newly opened pane uses window-open
    const newRect = pane.getBoundingClientRect();
    playSpringFlip(pane, oldRect, newRect, options);
  }

  return afterPanes;
}

function switchPresetColumnWidth() {
  const pane = currentPane();
  if (!pane || pane.classList.contains('is-maximized')) return;
  if (isMonocle()) return;             // scrolling-layout column sizing only

  const currentProportion = Number(pane.style.getPropertyValue('--column-proportion')) ||
    Number(getComputedStyle(pane).getPropertyValue('--column-proportion')) ||
    Niri.defaultColumnWidth;
  const presets = Niri.presetColumnWidths;

  let nextIndex = (widthPresetIndexByPane.get(pane) || 0) + 1;
  // If user previously set a custom proportion, find nearest current preset first.
  if (!widthPresetIndexByPane.has(pane)) {
    let nearest = 0;
    for (let i = 1; i < presets.length; i += 1) {
      if (Math.abs(presets[i] - currentProportion) < Math.abs(presets[nearest] - currentProportion)) {
        nearest = i;
      }
    }
    nextIndex = nearest + 1;
  }

  const nextProportion = presets[nextIndex % presets.length];
  widthPresetIndexByPane.set(pane, nextIndex % presets.length);

  flipColumns(() => {
    pane.style.setProperty('--column-proportion', String(nextProportion));
    pane.dataset.columnWidth =
      nextProportion === 1 / 3 ? '1/3' :
      nextProportion === 1 / 2 ? '1/2' : '2/3';
  }, { scale: true, spring: Niri.animations.windowResize });

  springScrollLeft(targetScrollLeft(pane, Niri.centerFocusedColumn));
}

function toggleMaximizeColumn() {
  const pane = currentPane();
  if (!pane) return;
  if (isMonocle()) return;             // monocle is already full-pane

  flipColumns(() => pane.classList.toggle('is-maximized'),
    { scale: true, spring: Niri.animations.windowResize });

  springScrollLeft(targetScrollLeft(pane, 'always'));
}

function moveColumn(direction) {
  if (!scroller) return;
  const pane = currentPane();
  if (!pane) return;

  const panes = getAllPanes();
  const index = panes.indexOf(pane);
  const targetIndex = index + direction;
  if (index < 0 || targetIndex < 0 || targetIndex >= panes.length) return;

  const reorder = () => {
    if (direction < 0) scroller.insertBefore(pane, pane.previousElementSibling);
    else scroller.insertBefore(pane.nextElementSibling, pane);
  };

  if (isMonocle()) {
    reorder();
    const visible = getPanes();
    const newIndex = visible.indexOf(pane);
    if (newIndex >= 0) currentColumn = newIndex;
    setCurrent(currentColumn);
    return;
  }

  flipColumns(reorder, { spring: Niri.animations.windowMovement });

  const visible = getPanes();
  const newIndex = visible.indexOf(pane);
  if (newIndex >= 0) currentColumn = newIndex;
  setCurrent(currentColumn);
  springScrollLeft(targetScrollLeft(pane, Niri.centerFocusedColumn));
}

function playWindowOpen(el) {
  if (reducedMotion() || !el.animate) return;
  for (const animation of el.getAnimations()) animation.cancel();
  el.animate([
    { opacity: 0, transform: 'translateX(18px)' },
    { opacity: 1, transform: 'translateX(0)' },
  ], {
    duration: Niri.animations.windowOpen.durationMs,
    easing: Niri.animations.windowOpen.easing,
  });
}

function scrollFocusedPane(delta) {
  const body = currentPane()?.querySelector('.pane-body');
  if (!body) return;
  body.scrollBy({ top: delta });                  // no smooth override; reduced-motion safe
}

function syncCurrentColumnFromScroll() {
  if (!scroller || isMonocle()) return;
  const panes = getPanes();
  if (panes.length === 0) return;

  const scrollerRect = scroller.getBoundingClientRect();
  const viewportCenter = scrollerRect.left + scrollerRect.width / 2;

  let bestIndex = currentColumn;
  let bestDistance = Infinity;
  for (let i = 0; i < panes.length; i += 1) {
    const rect = panes[i].getBoundingClientRect();
    const paneCenter = rect.left + rect.width / 2;
    const distance = Math.abs(paneCenter - viewportCenter);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = i;
    }
  }

  // Don't fight explicit keyboard/nav focus while a spring is running.
  if (!scrollFrame) setCurrent(bestIndex);
}

/* ── Discoverability · `?` keyboard sheet + `Ctrl+K` sharp command palette ──── */
const keybindsDialog = document.getElementById('keybinds-dialog');
const keybindsToggle = document.getElementById('keybinds-toggle');
const keybindsClose = document.getElementById('keybinds-close');
const commandPalette = document.getElementById('command-palette');
const commandToggle = document.getElementById('command-toggle');
const commandClose = document.getElementById('command-close');
const commandInput = document.getElementById('command-input');
const commandResults = document.getElementById('command-results');

let keybindsReturnFocus = null;
let commandReturnFocus = null;
let commandMatches = [];
let commandSelected = 0;

function restoreDialogFocus(returnFocus) {
  if (returnFocus instanceof HTMLElement && returnFocus.isConnected) returnFocus.focus({ preventScroll: true });
  else focusCurrentPane();
}

function openKeybinds() {
  if (!keybindsDialog?.showModal) return;
  keybindsReturnFocus = document.activeElement;
  if (commandPalette?.open) commandPalette.close();
  keybindsDialog.showModal();
  keybindsToggle?.setAttribute('aria-expanded', 'true');
  keybindsClose?.focus({ preventScroll: true });
  announce('Keyboard shortcuts');
}

function closeKeybinds() {
  if (keybindsDialog?.open) keybindsDialog.close();
}

function toggleKeybinds() {
  if (keybindsDialog?.open) closeKeybinds(); else openKeybinds();
}

keybindsToggle?.addEventListener('click', toggleKeybinds);
keybindsClose?.addEventListener('click', closeKeybinds);
keybindsDialog?.addEventListener('close', () => {
  keybindsToggle?.setAttribute('aria-expanded', 'false');
  restoreDialogFocus(keybindsReturnFocus);
});

// Column commands are generated from the active workspace so the palette
// matches the contextual header instead of always saying "about/projects/…".
function columnCommandLabel(pane) {
  const link = document.querySelector(`.workspaces a[href="#${pane.id}"]`);
  const text = link?.textContent?.trim();
  if (text) return text.replace(/^\d+\s+/, '');
  return pane.querySelector('h1, h2, h3')?.textContent?.trim() || pane.id;
}

function workspaceColumnCommands() {
  return getPanes().map((pane, index) => ({
    id: `focus-${pane.id}`,
    label: `focus ${columnCommandLabel(pane)}`,
    hint: String(index + 1),
    keywords: `column focus ${pane.id} ${workspaceName(currentWorkspace)}`,
    run: () => focusColumn(index),
  }));
}

const paletteCommands = [
  { id: 'first',    label: 'first column',   hint: 'g', run: () => focusColumn(0) },
  { id: 'last',     label: 'last column',    hint: 'G', run: () => focusColumn(getPanes().length - 1) },
  { id: 'workspace-1', label: 'workspace 1 · about', hint: 'Shift+1', keywords: 'workspace about', run: () => switchWorkspace(0) },
  { id: 'workspace-2', label: 'workspace 2 · blogs', hint: 'Shift+2', keywords: 'workspace blogs', run: () => switchWorkspace(1) },
  { id: 'workspace-3', label: 'workspace 3 · docs',  hint: 'Shift+3', keywords: 'workspace documentation docs', run: () => switchWorkspace(2) },
  { id: 'scrolling',label: 'layout scrolling',hint: 'scrolling', keywords: 'niri columns', run: () => setLayout('scrolling') },
  { id: 'monocle',  label: 'layout monocle', hint: 'monocle', keywords: 'full pane', run: () => setLayout('monocle') },
  { id: 'm',        label: 'maximize column',hint: 'm', keywords: 'maximize restore', run: toggleMaximizeColumn },
  { id: 'r',        label: 'cycle column width', hint: 'r', keywords: '1/3 1/2 2/3 resize', run: switchPresetColumnWidth },
  { id: 'w',        label: 'workspace switch animation', hint: 'w', run: replayWorkspaceSwitchAnimation },
  { id: 'gruvbox',  label: 'theme Gruvbox Material', hint: 'gruvbox-material-dark', keywords: 'dark', run: () => applyTheme('gruvbox-material-dark') },
  { id: 'solarized-dark',  label: 'theme Solarized Dark',  hint: 'solarized-dark', run: () => applyTheme('solarized-dark') },
  { id: 'solarized-light', label: 'theme Solarized Light', hint: 'solarized-light', run: () => applyTheme('solarized-light') },
  { id: 'monochrome', label: 'theme Monochrome', hint: 'monochrome', keywords: 'black white grayscale mono', run: () => applyTheme('monochrome') },
  { id: 'keybinds', label: 'keyboard shortcuts', hint: '?', keywords: 'help keys', run: openKeybinds },
  { id: 'print-cv', label: 'print resume / CV', hint: 'resume.html', keywords: 'pdf print', run: () => { window.location.href = 'resume.html'; } },
  { id: 'print',    label: 'print current page', hint: 'browser print', run: () => window.print() },
];

function commandHaystack(command) {
  return [command.id, command.label, command.hint, command.keywords].filter(Boolean).join(' ').toLowerCase();
}

function matchingCommands() {
  const query = (commandInput?.value || '').trim().toLowerCase();
  const commands = [...workspaceColumnCommands(), ...paletteCommands];
  if (!query) return commands;
  return commands.filter((command) => commandHaystack(command).includes(query));
}

function updateCommandSelection() {
  if (!commandResults || !commandInput) return;
  const rows = Array.from(commandResults.querySelectorAll('.command-row'));
  for (let i = 0; i < rows.length; i += 1) {
    rows[i].setAttribute('aria-selected', i === commandSelected ? 'true' : 'false');
  }
  commandInput.setAttribute('aria-activedescendant', rows[commandSelected]?.id || '');
}

function renderCommands() {
  if (!commandResults || !commandInput) return;
  commandMatches = matchingCommands();
  commandSelected = clamp(commandSelected, 0, Math.max(0, commandMatches.length - 1));
  commandResults.replaceChildren();

  if (commandMatches.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'command-empty';
    empty.textContent = 'no matching command';
    commandResults.append(empty);
    commandInput.setAttribute('aria-activedescendant', '');
    return;
  }

  for (let i = 0; i < commandMatches.length; i += 1) {
    const command = commandMatches[i];
    const row = document.createElement('li');
    row.id = `command-result-${i}`;
    row.className = 'command-row';
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', i === commandSelected ? 'true' : 'false');

    const label = document.createElement('span');
    label.className = 'command-row-label';
    label.textContent = command.label;

    const hint = document.createElement('span');
    hint.className = 'command-hint';
    hint.textContent = command.hint || '';

    row.append(label, hint);
    row.addEventListener('click', () => runCommand(i));
    row.addEventListener('mouseenter', () => { commandSelected = i; updateCommandSelection(); });
    commandResults.append(row);
  }

  updateCommandSelection();
}

function runCommand(index) {
  const command = commandMatches[index];
  if (!command) return;
  if (commandPalette?.open) commandPalette.close();
  command.run();
  announce(`Ran command: ${command.label}`);
}

function openCommandPalette() {
  if (!commandPalette?.showModal) return;
  commandReturnFocus = document.activeElement;
  if (keybindsDialog?.open) keybindsDialog.close();
  commandPalette.showModal();
  commandToggle?.setAttribute('aria-expanded', 'true');
  if (commandInput) commandInput.value = '';
  commandSelected = 0;
  renderCommands();
  commandInput?.focus({ preventScroll: true });
  announce('Command palette');
}

function closeCommandPalette() {
  if (commandPalette?.open) commandPalette.close();
}

commandToggle?.addEventListener('click', openCommandPalette);
commandClose?.addEventListener('click', closeCommandPalette);
commandInput?.addEventListener('input', () => { commandSelected = 0; renderCommands(); });
commandPalette?.addEventListener('close', () => {
  commandToggle?.setAttribute('aria-expanded', 'false');
  restoreDialogFocus(commandReturnFocus);
});

function handleCommandPaletteKeys(event) {
  const key = event.key;

  if (key === 'Escape') { event.preventDefault(); closeCommandPalette(); return; }
  if (key === 'ArrowDown') { event.preventDefault(); if (commandMatches.length) { commandSelected = (commandSelected + 1) % commandMatches.length; updateCommandSelection(); } return; }
  if (key === 'ArrowUp') { event.preventDefault(); if (commandMatches.length) { commandSelected = (commandSelected - 1 + commandMatches.length) % commandMatches.length; updateCommandSelection(); } return; }
  if (key === 'Home') { event.preventDefault(); commandSelected = 0; updateCommandSelection(); return; }
  if (key === 'End') { event.preventDefault(); commandSelected = Math.max(0, commandMatches.length - 1); updateCommandSelection(); return; }
  if (key === 'Enter') { event.preventDefault(); runCommand(commandSelected); }
}

function workspaceHeightWithGap() {
  const shellHeight =
    workspaces[0]?.clientHeight ||
    workspaceStage?.clientHeight ||
    window.innerHeight ||
    1;

  let gap = 0;
  if (workspaceTrack) {
    try { gap = parseFloat(getComputedStyle(workspaceTrack).rowGap) || 0; } catch (_) { gap = 0; }
  }

  return shellHeight + gap;
}

function syncWorkspaceSpacing() {
  if (!workspaceStage || !workspaceTrack) return;
  const shellHeight = workspaces[0]?.clientHeight || workspaceStage.clientHeight || window.innerHeight || 1;
  workspaceTrack.style.rowGap = `${shellHeight * 0.1}px`; // Niri `workspace_gap`: height * 0.1
}

function workspaceTransform(renderIdx) {
  const offset = -renderIdx * workspaceHeightWithGap();
  return `translateY(${offset.toFixed(3)}px)`;
}

function syncWorkspaceVisibility() {
  for (let i = 0; i < workspaces.length; i += 1) {
    workspaces[i].hidden = false;          // Niri desktop; CSS responsive filters
    workspaces[i].classList.toggle('is-current-workspace', i === currentWorkspace);
  }
}

function renderWorkspaceIndex(renderIdx) {
  if (!workspaceTrack) return;
  syncWorkspaceSpacing();
  workspaceTrack.style.transform = workspaceTransform(renderIdx);
  // Focus/scrollIntoView must not shift the clipped stage and desync the strip.
  if (workspaceStage && workspaceStage.scrollTop) workspaceStage.scrollTop = 0;
}

function renderedWorkspaceOffset() {
  if (!workspaceTrack) return 0;
  const transform = getComputedStyle(workspaceTrack).transform;
  if (!transform || transform === 'none') return 0;
  try { return new DOMMatrix(transform).m42; } catch (_) { return 0; }
}

function niriWorkspaceSwitchKeyframes(fromOffset, toOffset, stiffness, epsilon, samples = 60) {
  const keyframes = [];
  const beta = Math.sqrt(Math.max(stiffness, 0)); // mass=1; damping-ratio=1 critical spring
  const safeEpsilon = Math.max(epsilon, Number.EPSILON);
  const durationMs = Math.max(1, -Math.log(safeEpsilon) / Math.max(beta, Number.EPSILON) * 1000);
  const seconds = durationMs / 1000;
  const initialDisplacement = fromOffset - toOffset;

  for (let i = 0; i <= samples; i += 1) {
    const offset = i / samples;
    const t = offset * seconds;
    // Niri critically damped spring, initial velocity = 0:
    // scalar = (1 + beta*t) * exp(-beta*t)
    const scalar = (1 + beta * t) * Math.exp(-beta * t);
    const offsetPx = toOffset + initialDisplacement * scalar;
    keyframes.push({ offset, transform: `translateY(${offsetPx.toFixed(3)}px)` });
  }

  // Niri `Animation::value_at` returns `to` once `duration` has elapsed.
  keyframes[0].transform = `translateY(${fromOffset.toFixed(3)}px)`;
  keyframes[keyframes.length - 1].transform = `translateY(${toOffset.toFixed(3)}px)`;
  return { keyframes, durationMs };
}

// `fromOffset` is a pixel translateY (the strip's current visual position), not
// an index: switching workspaces can change the header height, which changes
// the strip distance. Animating pixels keeps the motion continuous.
function playWorkspaceSwitchAnimation(fromOffset, toRenderIdx = currentWorkspace) {
  if (!workspaceTrack) return;

  const spring = Niri.animations.workspaceSwitch;
  syncWorkspaceSpacing();
  const distance = workspaceHeightWithGap();
  const toOffset = -toRenderIdx * distance;
  const start = Number.isFinite(fromOffset) ? fromOffset : renderedWorkspaceOffset();

  // Inline resting value; outgoing + incoming + other workspaces remain in strip.
  renderWorkspaceIndex(toRenderIdx);

  if (reducedMotion() || !workspaceTrack.animate || !distance) return;

  for (const animation of workspaceTrack.getAnimations()) animation.cancel();

  const { keyframes, durationMs } = niriWorkspaceSwitchKeyframes(
    start,
    toOffset,
    spring.stiffness,
    spring.epsilon,
  );

  workspaceTrack.animate(keyframes, { duration: durationMs, easing: 'linear' });
}

function replayWorkspaceSwitchAnimation() {
  const distance = workspaceHeightWithGap();
  playWorkspaceSwitchAnimation(-(currentWorkspace - 1) * distance, currentWorkspace);
}

/* ── Nav + keyboard · Niri-style h/l j/k, focus, move, resize ─────────────── */
function shiftedWorkspaceNumber(event) {
  if (!event.shiftKey) return 0;

  const code = event.code || '';
  const key = event.key || '';

  let match = /^Digit([1-9])$/.exec(code);
  if (match) return Number(match[1]);

  match = /^Numpad([1-9])$/.exec(code);
  if (match) return Number(match[1]);

  // Browser / keyboard-layout variants. US shifted symbols: ! @ # $ % ^ & * (
  const shiftedSymbols = ['!', '@', '#', '$', '%', '^', '&', '*', '('];
  const shiftedSymbolIndex = shiftedSymbols.indexOf(key);
  if (shiftedSymbolIndex >= 0) return shiftedSymbolIndex + 1;

  if (/^[1-9]$/.test(key)) return Number(key);
  return 0;
}

function isEditable(target) {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT'
  );
}

for (const link of navLinks) {
  link.addEventListener('click', (event) => {
    event.preventDefault();
    revealPane(targetIdOf(link));
  });
}

// Workspace switcher: jump workspaces by mouse (or native select keyboard)
// without going through Shift+1…5 or Ctrl+K. Keep focus on the select so
// repeated jumps are easy.
if (workspaceIndicator instanceof HTMLSelectElement) {
  workspaceIndicator.addEventListener('change', () => {
    const index = Number(workspaceIndicator.value);
    if (!Number.isInteger(index) || index < 0 || index >= workspaces.length) {
      workspaceIndicator.value = String(currentWorkspace);
      return;
    }
    switchWorkspace(index, { focus: false });
  });
}

// Sliding tab window: vertical wheel over an overflowing strip scrolls it
// horizontally (shift not required). Leave page scroll alone when it fits.
for (const nav of workspaceNavs) {
  nav.addEventListener('wheel', (event) => {
    if (nav.hidden || nav.scrollWidth <= nav.clientWidth + 1) return;
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    event.preventDefault();
    nav.scrollLeft += event.deltaY;
  }, { passive: false });
  nav.addEventListener('scroll', syncTabSlideButtons, { passive: true });
}

for (const button of tabSlideButtons) {
  button.addEventListener('click', () => {
    const nav = activeWorkspaceNav();
    if (!nav) return;
    const direction = Number(button.dataset.tabDir) || 1;
    const step = Math.max(96, Math.round(nav.clientWidth * 0.7));
    nav.scrollBy({ left: direction * step, behavior: reducedMotion() ? 'auto' : 'smooth' });
    syncTabSlideButtons();
  });
}

document.addEventListener('keydown', (event) => {
  const key = event.key;

  // `Ctrl+K` · command palette (before all other key handling + editable checks)
  if (event.ctrlKey && !event.altKey && !event.metaKey && key.toLowerCase() === 'k') {
    event.preventDefault();
    if (commandPalette?.open) closeCommandPalette(); else openCommandPalette();
    return;
  }

  if (commandPalette?.open) { handleCommandPaletteKeys(event); return; }

  if (keybindsDialog?.open) {
    if (key === 'Escape') { event.preventDefault(); closeKeybinds(); return; }
    if (key === '?') { event.preventDefault(); closeKeybinds(); return; }
    return;                              // dialog owns keyboard while open
  }

  if (key === 'Escape') { event.preventDefault(); focusCurrentPane(); return; }

  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (isEditable(event.target)) return;

  // `?` · sharp keyboard cheat sheet
  if (key === '?') { event.preventDefault(); toggleKeybinds(); return; }

  // `Shift+1`…`Shift+5` · switch workspace by index
  const workspaceNumber = shiftedWorkspaceNumber(event);
  if (event.shiftKey && workspaceNumber > 0) {
    event.preventDefault();
    switchWorkspace(workspaceNumber - 1);
    return;
  }

  if (!scroller || getAllPanes().length === 0) return;

  // Niri-style move column left/right: Shift+h/l or Shift+Left/Right.
  if (event.shiftKey && (key === 'H' || key === 'ArrowLeft')) {
    event.preventDefault();
    moveColumn(-1);
    return;
  }
  if (event.shiftKey && (key === 'L' || key === 'ArrowRight')) {
    event.preventDefault();
    moveColumn(1);
    return;
  }

  // Focus column left/right.
  if (key === 'h' || key === 'ArrowLeft') {
    event.preventDefault();
    focusColumn(currentColumn - 1);
    return;
  }
  if (key === 'l' || key === 'ArrowRight') {
    event.preventDefault();
    focusColumn(currentColumn + 1);
    return;
  }

  // Scroll within focused window; Niri separates view scrolling from pane scrolling.
  if (key === 'j' || key === 'ArrowDown') { event.preventDefault(); scrollFocusedPane(64); return; }
  if (key === 'k' || key === 'ArrowUp') { event.preventDefault(); scrollFocusedPane(-64); return; }

  // Jump by currently existing column index (Niri focus-workspace analogue on web).
  if (key.length === 1 && key >= '1' && key <= '9') {
    const idx = Number(key) - 1;
    if (idx < getPanes().length) {
      event.preventDefault();
      focusColumn(idx);
    }
    return;
  }

  if (key === 'g') { event.preventDefault(); focusColumn(0); return; }
  if (key === 'G') { event.preventDefault(); focusColumn(getPanes().length - 1); return; }

  // Niri switch-preset-column-width (`r`) / maximize-column (`m`).
  if (key === 'r') { event.preventDefault(); switchPresetColumnWidth(); return; }
  if (key === 'm') { event.preventDefault(); toggleMaximizeColumn(); return; }

  // Web-only convenience matching Niri's workspace-switch animation type.
  if (key === 'w') { event.preventDefault(); replayWorkspaceSwitchAnimation(); }
});

for (const workspace of workspaces) {
  workspace.addEventListener('scroll', syncCurrentColumnFromScroll, { passive: true });
  workspace.addEventListener('wheel', cancelSpringScroll, { passive: true });
  workspace.addEventListener('touchstart', cancelSpringScroll, { passive: true });
}

// Keep the clip box pinned; only the inner track may be translated.
if (workspaceStage && workspaceTrack) {
  workspaceStage.addEventListener('scroll', () => {
    if (workspaceStage.scrollTop) workspaceStage.scrollTop = 0;
  }, { passive: true });
}

if (scroller) scroller.style.setProperty('--column-proportion', String(Niri.defaultColumnWidth));
for (const pane of document.querySelectorAll('.shell.workspace > .pane')) {
  pane.style.setProperty('--column-proportion', String(Niri.defaultColumnWidth));
}
if (scroller && Number.isFinite(Niri.gaps)) scroller.style.setProperty('--gap', `${Niri.gaps}px`);

if (workspaces.length > 0) {
  // Niri window-open + initial focus. `always-center-single-column` is honored.
  currentWorkspace = 0;
  scroller = workspaces[0];
  syncWorkspaceVisibility();
  setCurrent(0);
  renderWorkspaceIndex(0);
  currentPane()?.focus({ preventScroll: true });
}
updateWorkspaceIndicator();

/* ── Layout · scrolling | monocle ───────────────────────────────────────────── */
const layoutToggle = document.getElementById('layout-toggle');
const layoutStorageKey = 'portfolio-layout';

function setLayout(layout, options = {}) {
  if (!document.body) return;

  const next = layout === 'monocle' ? 'monocle' : 'scrolling';
  document.body.dataset.layout = next;

  if (layoutToggle) {
    layoutToggle.textContent = next;
    layoutToggle.setAttribute('aria-pressed', next === 'monocle' ? 'true' : 'false');
  }

  if (options.persist !== false) {
    try { localStorage.setItem(layoutStorageKey, next); } catch (_) { /* storage may be disabled */ }
  }

  setCurrent(currentColumn);

  if (next === 'monocle') {
    cancelSpringScroll();
    if (scroller) scroller.scrollLeft = 0;
    const pane = currentPane();
    if (pane) playWindowOpen(pane);
  } else if (scroller && getPanes().length > 0) {
    const pane = currentPane();
    if (pane) springScrollLeft(targetScrollLeft(pane, Niri.centerFocusedColumn));
  }

  announce(`Layout ${next}`);

  // Don't strand keyboard focus on header buttons/selects after layout changes.
  if (options.focus !== false) focusCurrentPane();
}

if (layoutToggle) {
  layoutToggle.addEventListener('click', () => setLayout(isMonocle() ? 'scrolling' : 'monocle'));
}

let savedLayout = null;
try { savedLayout = localStorage.getItem(layoutStorageKey); } catch (_) { /* storage may be disabled */ }
setLayout(savedLayout === 'monocle' ? 'monocle' : 'scrolling', { persist: false });

/* ── Themes · Gruvbox Material Dark + Solarized Dark/Light ─────────────────── */
const THEMES = [
  'gruvbox-material-dark',
  'solarized-dark',
  'solarized-light',
  'monochrome',
];
const DEFAULT_THEME = 'gruvbox-material-dark';
const themeStorageKey = 'portfolio-theme';
const themeSwitch = document.getElementById('theme-switch');

function applyTheme(theme) {
  const next = THEMES.includes(theme) ? theme : DEFAULT_THEME;
  document.documentElement.dataset.theme = next;
  document.documentElement.style.colorScheme = next === 'solarized-light' ? 'light' : 'dark';

  if (themeSwitch) themeSwitch.value = next;

  const themeColor = document.querySelector('meta[name="theme-color"]');
  if (themeColor) {
    const background = getComputedStyle(document.documentElement).getPropertyValue('--bg0').trim();
    if (background) themeColor.setAttribute('content', background);
  }

  try { localStorage.setItem(themeStorageKey, next); } catch (_) { /* storage may be disabled */ }

  announce(`Theme ${next}`);

  // Theme controls also shouldn't strand keyboard shortcuts.
  focusCurrentPane();
}

if (themeSwitch) {
  themeSwitch.addEventListener('change', (event) => {
    applyTheme(event.target.value);
  });
}

let savedTheme = document.documentElement.dataset.theme || DEFAULT_THEME;
try { savedTheme = localStorage.getItem(themeStorageKey) || savedTheme; } catch (_) { /* storage may be disabled */ }
applyTheme(savedTheme);
restoreWorkspaceFromHash();
window.addEventListener('hashchange', restoreWorkspaceFromHash);

window.addEventListener('resize', () => {
  // Recompute the strip geometry: both the pane height and the Niri
  // workspace gap are derived from the viewport.
  renderWorkspaceIndex(currentWorkspace);
  syncTabSlideButtons();
  if (scroller && !isMonocle() && getPanes().length > 0) {
    springScrollLeft(targetScrollLeft(getPanes()[currentColumn], Niri.centerFocusedColumn));
  }
});

// Fonts change tab widths, and therefore whether the strip overflows.
if (document.fonts?.ready) document.fonts.ready.then(syncTabSlideButtons);
