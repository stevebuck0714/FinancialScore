// Proportional layout: every page is designed at REFERENCE_WIDTH CSS px and the whole
// document is zoomed to the window width so layouts keep the same proportions on any screen.
export const APP_SCALE_REFERENCE_WIDTH = 1550;
export const APP_SCALE_MIN = 0.65;
export const APP_SCALE_MIN_TOUCH = 0.55;
export const APP_SCALE_MAX = 1.75;
export const APP_SCALE_DISABLED_KEY = 'fs_appScale';

// Runs inline in <head> so the first paint is already scaled. `?scale=off` / `?scale=on`
// toggles it per browser for side-by-side comparison.
export const APP_SCALE_SCRIPT = `(function () {
  var REF = ${APP_SCALE_REFERENCE_WIDTH}, MIN = ${APP_SCALE_MIN}, MIN_TOUCH = ${APP_SCALE_MIN_TOUCH}, MAX = ${APP_SCALE_MAX};
  var KEY = '${APP_SCALE_DISABLED_KEY}';
  var root = document.documentElement;
  var disabled = false;
  try {
    var flag = new URLSearchParams(window.location.search).get('scale');
    if (flag === 'off') localStorage.setItem(KEY, 'off');
    if (flag === 'on') localStorage.removeItem(KEY);
    disabled = localStorage.getItem(KEY) === 'off';
  } catch (e) {}
  function apply() {
    if (disabled) {
      root.style.zoom = '';
      root.style.setProperty('--app-scale', '1');
      return;
    }
    var touch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    var scale = window.innerWidth / REF;
    scale = Math.max(touch ? MIN_TOUCH : MIN, Math.min(MAX, scale));
    scale = Math.round(scale * 1000) / 1000;
    root.style.zoom = String(scale);
    root.style.setProperty('--app-scale', String(scale));
  }
  apply();
  window.addEventListener('resize', apply);
})();`;

export const APP_SCALE_PRINT_CSS = `@media print { html { zoom: 1 !important; --app-scale: 1 !important; } }`;
