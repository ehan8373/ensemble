// One Ensemble at a time (12-17). Seen 12-17: a copy whose window had closed kept running without a window
// (it still held the phone port and an engine, and a tune round), and a second copy started beside it.
// Now: a second start only brings the open window to the front, and closing the last window always ends the app,
// with a watchdog in case Electron hangs while shutting down (as it did once on 12-14).
// Pure functions over an injected `app` so test/lifecycle.test.mjs can check them without Electron.

/** true = this is the only copy (go on starting); false = another copy runs (it was told; quit now). */
export function singleInstance(app, getWin) {
  if (!app.requestSingleInstanceLock()) return false;
  app.on('second-instance', () => {
    const w = getWin();
    if (!w || w.isDestroyed()) return;
    if (w.isMinimized()) w.restore();
    w.show(); w.focus();
  });
  return true;
}

/** Closing the last window ends the app for real: save, stop engines and the phone page, quit, and a watchdog. */
export function quitWhenAllClosed(app, { save, stopAll, hardExit, watchdogSeconds = 10 }) {
  app.on('window-all-closed', () => {
    try { save?.(); } catch {}
    try { stopAll?.(); } catch {}
    app.quit();
    try { hardExit?.(watchdogSeconds); } catch {}
  });
}
