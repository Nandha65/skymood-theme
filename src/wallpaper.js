'use strict';
/**
 * Desktop wallpaper sync for Skymood Studio's sky wallpapers.
 * Files are named skymood-<phase>-<atmosphere>[-light]-<size>.jpg (4k or 5k). Setting the wallpaper runs a
 * local OS command only (osascript on macOS, PowerShell on Windows, gsettings on GNOME); nothing touches the network.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const STUDIO_URL = 'https://techrefiner.gumroad.com/l/skymood-studio';
const SIZES = ['4k', '5k'];
const PATTERN = /^skymood-(night|dawn|day|dusk)-[a-z]+(-light)?-(4k|5k)\.jpe?g$/i;

/** Expands ~ and trims; returns '' for an empty value. */
function resolveDir(raw, home = os.homedir()) {
  const v = String(raw || '').trim();
  if (!v) return '';
  if (v === '~') return home;
  if (v.startsWith('~/') || v.startsWith('~\\')) return path.join(home, v.slice(2));
  return path.resolve(v);
}

/** The Skymood wallpaper files in a folder (empty if the folder is missing or has none). */
function listWallpapers(dir) {
  try { return fs.readdirSync(dir).filter(f => PATTERN.test(f)); } catch { return []; }
}

/**
 * Best file for a phase: the exact atmosphere, appearance and size first, then the other size,
 * then the dark version, then the Clear atmosphere. Returns a full path or null.
 */
function pickWallpaper(files, dir, { phase, atmosphere = 'clear', variant = 'dark', size = '4k' }) {
  const have = new Set(files.map(f => f.toLowerCase()));
  const sizes = [size, ...SIZES.filter(s => s !== size)];
  const looks = [...new Set([atmosphere, 'clear'])];
  const lights = variant === 'light' ? ['-light', ''] : [''];
  for (const a of looks) for (const l of lights) for (const s of sizes) {
    for (const ext of ['jpg', 'jpeg']) {
      const name = `skymood-${phase}-${a}${l}-${s}.${ext}`;
      if (have.has(name)) return path.join(dir, files.find(f => f.toLowerCase() === name));
    }
  }
  return null;
}

/** The command that sets the desktop picture on this platform, or null where unsupported. */
function commandFor(file, platform = process.platform) {
  if (platform === 'darwin') {
    const quoted = file.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return ['osascript', ['-e', `tell application "System Events" to tell every desktop to set picture to POSIX file "${quoted}"`]];
  }
  if (platform === 'win32') {
    const quoted = file.replace(/'/g, "''");
    const script = "Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public class SkyWall { " +
      '[DllImport("user32.dll", CharSet=CharSet.Auto)] public static extern int SystemParametersInfo(int a, int b, string c, int d); }\'; ' +
      `[void][SkyWall]::SystemParametersInfo(20, 0, '${quoted}', 3)`;
    return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-Command', script]];
  }
  if (platform === 'linux') {
    const uri = 'file://' + encodeURI(file);
    return ['sh', ['-c', 'gsettings set org.gnome.desktop.background picture-uri "$1" && ' +
      'gsettings set org.gnome.desktop.background picture-uri-dark "$1"', 'skymood', uri]];
  }
  return null;
}

/** Sets the desktop wallpaper. Resolves on success, rejects with a short message otherwise. */
function setWallpaper(file, platform = process.platform, run = execFile) {
  const cmd = commandFor(file, platform);
  if (!cmd) return Promise.reject(new Error(`Desktop wallpaper sync isn't supported on ${platform}.`));
  return new Promise((resolve, reject) => {
    run(cmd[0], cmd[1], { timeout: 15000, windowsHide: true }, err => {
      if (!err) return resolve(file);
      const detail = String(err.stderr || err.message || err).trim().split('\n')[0];
      reject(new Error(/not allowed|-1743|not authori[sz]ed/i.test(detail)
        ? 'macOS blocked VS Code from controlling System Events. Allow it in System Settings → Privacy & Security → Automation.'
        : detail || 'The wallpaper command failed.'));
    });
  });
}

/**
 * Keeps one wallpaper change in flight at a time and skips repeats, so the main loop and the
 * preview can call it as often as they like.
 */
class WallpaperSync {
  constructor({ set = setWallpaper } = {}) { this.set = set; this.last = null; this.chain = Promise.resolve(); }
  apply(file, { force = false } = {}) {
    if (!file || (!force && file === this.last)) return this.chain;
    this.last = file;
    this.chain = this.chain.then(() => this.set(file)).catch(e => { this.last = null; throw e; });
    const result = this.chain;
    this.chain = this.chain.catch(() => {}); // one failure must not block the next change
    return result;
  }
  reset() { this.last = null; }
}

module.exports = { STUDIO_URL, SIZES, PATTERN, resolveDir, listWallpapers, pickWallpaper, commandFor, setWallpaper, WallpaperSync };
