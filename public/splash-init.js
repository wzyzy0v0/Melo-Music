(function () {
  if (
    window.__MELO_VIEW__ === 'tray-menu' ||
    (window.location && window.location.search.indexOf('view=tray-menu') !== -1)
  ) {
    var traySplash = document.getElementById('melo-splash');
    if (traySplash && traySplash.parentNode) traySplash.parentNode.removeChild(traySplash);
    window.__hideMeloSplash = function () {};
    return;
  }
  try {
    var el = document.getElementById('melo-splash');
    var raw = localStorage.getItem('melo_persisted_v1');
    var prefs = raw ? JSON.parse(raw) : null;
    var dark = prefs && typeof prefs.darkMode === 'boolean' ? prefs.darkMode : true;
    if (!dark && el) el.classList.add('light');
    var acc = localStorage.getItem('melo_accent_cache');
    if (acc && el) el.style.setProperty('--splash-accent', acc);
  } catch (e) {}
  window.__hideMeloSplash = function () {
    var el = document.getElementById('melo-splash');
    if (!el || el.classList.contains('hide')) return;
    el.classList.add('hide');
    setTimeout(function () {
      if (el && el.parentNode) el.parentNode.removeChild(el);
    }, 180);
  };
})();
