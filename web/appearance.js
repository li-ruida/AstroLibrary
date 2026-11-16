// Resolve the palette before the gallery paints. In the app, WebKit inherits the native window appearance.
(() => {
  const key = "astrolibrary.appearance";
  const desktop = new URLSearchParams(location.search).get("desktop") === "1";
  const system = matchMedia("(prefers-color-scheme: dark)");
  const normalize = value => value === "light" || value === "dark" ? value : "system";
  let preference = "system";

  if (!desktop) {
    try { preference = normalize(localStorage.getItem(key)); } catch { /* Storage can be disabled. */ }
  }
  function apply() {
    document.documentElement.dataset.theme = preference === "system" ? (system.matches ? "dark" : "light") : preference;
    const picker = document.getElementById("appearance");
    if (picker) picker.value = preference;
  }
  apply();
  system.addEventListener("change", apply);
  if (desktop) return;

  document.addEventListener("DOMContentLoaded", () => {
    const picker = document.getElementById("appearance");
    picker.value = preference;
    picker.addEventListener("change", () => {
      preference = normalize(picker.value);
      try { localStorage.setItem(key, preference); } catch { /* Keep the choice for this tab. */ }
      apply();
    });
  });
  window.addEventListener("storage", event => {
    if (event.key === key || event.key === null) {
      preference = normalize(event.newValue);
      apply();
    }
  });
})();
