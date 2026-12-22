// node test/lifecycle.test.mjs — one Ensemble at a time, and closing the window really ends it (12-17). No Electron needed.
import { singleInstance, quitWhenAllClosed } from '../src/lifecycle.mjs';

let pass = 0, fail = 0;
const ok = (name, c) => { if (c) pass++; else { fail++; console.log('FAIL -', name); } };
const fakeApp = (gotLock) => {
  const on = {}, calls = [];
  return { on: (ev, fn) => { on[ev] = fn; }, fire: (ev) => on[ev]?.(), requestSingleInstanceLock: () => gotLock, quit: () => calls.push('quit'), calls, on_: on };
};
const fakeWin = () => {
  const w = { min: true, destroyed: false, calls: [], isDestroyed: () => w.destroyed, isMinimized: () => w.min, restore: () => { w.min = false; w.calls.push('restore'); }, show: () => w.calls.push('show'), focus: () => w.calls.push('focus') };
  return w;
};

{ // first copy: keeps running, and a second start brings its window back
  const app = fakeApp(true), w = fakeWin();
  ok('first copy: goes on starting', singleInstance(app, () => w) === true);
  app.fire('second-instance');
  ok('a second start restores and focuses the open window', w.calls.join() === 'restore,show,focus');
  w.destroyed = true; w.calls.length = 0;
  app.fire('second-instance');
  ok('…and does nothing to a window that is gone', w.calls.length === 0);
}
{ // second copy: told to stop at once, nothing registered
  const app = fakeApp(false);
  ok('second copy: must quit', singleInstance(app, () => null) === false && !app.on_['second-instance']);
}
{ // closing the last window: save, stop everything, quit, and the watchdog
  const app = fakeApp(true), seen = [];
  quitWhenAllClosed(app, { save: () => seen.push('save'), stopAll: () => seen.push('stop'), hardExit: (s) => seen.push('watchdog ' + s) });
  app.fire('window-all-closed');
  ok('last window closed: saves, stops engines + phone page, quits, watchdog after 10 s', seen.join() === 'save,stop,watchdog 10' && app.calls.join() === 'quit');
}
{ // a failing save or stop never keeps the app alive
  const app = fakeApp(true), seen = [];
  quitWhenAllClosed(app, { save: () => { throw new Error('disk'); }, stopAll: () => { throw new Error('engine'); }, hardExit: (s) => seen.push(s) });
  app.fire('window-all-closed');
  ok('errors while closing still quit and arm the watchdog', app.calls.join() === 'quit' && seen.join() === '10');
}
{ // test runs: no watchdog
  const app = fakeApp(true);
  quitWhenAllClosed(app, { save: () => {}, stopAll: () => {}, hardExit: null });
  app.fire('window-all-closed');
  ok('without a watchdog (tests) it still quits', app.calls.join() === 'quit');
}
console.log(`${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
