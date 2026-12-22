// Test runs only: end the app even if Electron hangs while shutting down.
// Seen 2026-12-14: after a live run with the Flow Chrome window + agy open, app.exit() AND a
// later process.exit() both left electron.exe running, so a timer inside the app cannot help.
// A small detached PowerShell ends it from outside after `seconds` if it is still running.
import { spawn } from 'node:child_process';

export function hardExitSoon(seconds = 8) {
  if (process.platform !== 'win32') { setTimeout(() => process.kill(process.pid, 'SIGKILL'), seconds * 1000).unref(); return; }
  try {
    const w = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
      `Start-Sleep ${seconds}; Stop-Process -Id ${process.pid} -Force -ErrorAction SilentlyContinue`],
    // NOT detached: a detached powershell.exe gets no console and quits at once without running the command
    // (found 12-15: the watchdog never fired). On Windows a normal child is not ended with its parent.
    { detached: false, stdio: 'ignore', windowsHide: true });
    w.unref();
  } catch {}
}
