// Lights Out — Linux host for the screensaver gallery (Electron).
//
//   lights-out                 control panel (pick a saver, tweak options, preview)
//   lights-out --saver         run the screensaver now, on every monitor, until input
//   lights-out --set-wait N    start after N idle minutes (0 = never)
//
// The waiting is done by lights-out-idle, a tiny program the package starts at login.
const { app, BrowserWindow, ipcMain, screen, powerMonitor, powerSaveBlocker, shell } = require('electron');
const { spawn } = require('child_process');
const { createHash } = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PAGE = path.join(__dirname, 'app', 'index.html');
const ICON = path.join(__dirname, 'build-res', 'icon.png');
const IDLE = path.join(path.dirname(process.execPath), 'lights-out-idle');
const PRELOAD = path.join(__dirname, 'preload.js');

// ---------- settings shared with lights-out-idle ----------
const cfgFile = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'lights-out', 'settings.conf');
function loadCfg() {
  const cfg = { wait: 5, lock: 0, safe: 0 };
  try {
    for (const line of fs.readFileSync(cfgFile, 'utf8').split('\n')) {
      const m = /^(\w+)=(\d+)/.exec(line);
      if (m && m[1] in cfg) cfg[m[1]] = Number(m[2]);
    }
  } catch (e) { /* first run */ }
  return cfg;
}
function saveCfg(cfg) {
  fs.mkdirSync(path.dirname(cfgFile), { recursive: true });
  fs.writeFileSync(cfgFile + '.new', Object.entries(cfg).map(([k, v]) => `${k}=${v}\n`).join(''));
  fs.renameSync(cfgFile + '.new', cfgFile);
}

app.setName('Lights Out');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
if (loadCfg().safe || process.argv.includes('--safe-graphics')) app.disableHardwareAcceleration();

// ---------- screensaver windows ----------
let saverWins = [];
let watch = 0, blocker = -1, startedAt = 0;

function cover(win) {
  win.setSkipTaskbar(true);
  win.setFullScreen(true);
  // Going full screen loses "above", and Electron skips the request if it thinks it is already set.
  win.setAlwaysOnTop(false);
  win.setAlwaysOnTop(true, 'screen-saver');
  win.moveTop();
}

function startSaver() {
  if (saverWins.length) return;
  startedAt = Date.now();
  const primary = screen.getPrimaryDisplay();
  for (const d of screen.getAllDisplays()) {
    // Start small in the middle of its own monitor: Cinnamon moves a screen-sized window that does not
    // fit above the panel to another monitor, and full screen fills whichever monitor it is on.
    const b = d.bounds, small = {
      x: b.x + Math.round(b.width / 4), y: b.y + Math.round(b.height / 4),
      width: Math.round(b.width / 2), height: Math.round(b.height / 2)
    };
    const win = new BrowserWindow({
      ...small, frame: false, skipTaskbar: true, alwaysOnTop: true, enableLargerThanScreen: true,
      title: 'Lights Out Screensaver', backgroundColor: '#000000', show: false, icon: ICON,
      webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, backgroundThrottling: false }
    });
    win.setMenu(null);
    win.on('page-title-updated', e => e.preventDefault());
    const query = { mode: 'saver' };
    if (d.id !== primary.id) query.mute = '1';
    win.loadFile(PAGE, { query });
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      win.show();
      // Window managers drop requests while a window is hidden, so ask once it is on screen.
      const settle = tries => {
        if (win.isDestroyed()) return;
        const c = win.getBounds(), x = c.x + c.width / 2, y = c.y + c.height / 2;
        if (x < b.x || x >= b.x + b.width || y < b.y || y >= b.y + b.height) { // on the wrong monitor
          win.setFullScreen(false);
          win.setBounds(small);
        } else {
          cover(win);
          if (d.id === primary.id) win.focus();
        }
        if (tries) setTimeout(settle, 400, tries - 1);
      };
      setTimeout(settle, 100, 4);
    });
    win.webContents.on('did-fail-load', endSaver);
    win.webContents.on('render-process-gone', endSaver);
    win.on('closed', () => { if (saverWins.includes(win)) endSaver(); });
    saverWins.push(win);
  }
  blocker = powerSaveBlocker.start('prevent-display-sleep');

  // The page ends the saver on input. This also notices input that went to another window.
  let from = null, rested = false, n = 0;
  watch = setInterval(() => {
    if (Date.now() - startedAt < 1500) return;
    const p = screen.getCursorScreenPoint();
    if (!from) { from = p; return; }
    const moved = Math.hypot(p.x - from.x, p.y - from.y);
    if (moved > 12) return endSaver();
    const idle = powerMonitor.getSystemIdleTime();
    if (idle >= 2) rested = true;
    else if (rested) { if (moved === 0) return endSaver(); rested = false; }
    // Stay above panels and "always on top" windows that raise themselves.
    if (++n % 10 === 0) for (const w of saverWins) if (!w.isDestroyed()) w.moveTop();
  }, 100);
}

function endSaver() {
  if (!saverWins.length) return;
  const wins = saverWins;
  saverWins = [];
  clearInterval(watch);
  if (blocker >= 0) powerSaveBlocker.stop(blocker);
  blocker = -1;
  if (loadCfg().lock && Date.now() - startedAt > 5000) lockScreen();
  for (const w of wins) if (!w.isDestroyed()) w.destroy();
}

function lockScreen() {
  const desktop = (process.env.XDG_CURRENT_DESKTOP || '').toLowerCase();
  const [cmd, ...args] = desktop.includes('cinnamon') ? ['cinnamon-screensaver-command', '--lock']
    : desktop.includes('mate') ? ['mate-screensaver-command', '--lock']
    : desktop.includes('xfce') ? ['xflock4']
    : ['loginctl', 'lock-session'];
  spawn(cmd, args, { detached: true, stdio: 'ignore' }).on('error', () => { }).unref();
}

// ---------- control panel ----------
let panel = null;
function openPanel() {
  if (panel && !panel.isDestroyed()) { if (panel.isMinimized()) panel.restore(); panel.show(); panel.focus(); return; }
  const area = screen.getPrimaryDisplay().workAreaSize;
  panel = new BrowserWindow({
    width: Math.min(1060, area.width), height: Math.min(900, area.height), minWidth: 480, minHeight: 400,
    title: 'Lights Out Control Panel', backgroundColor: '#0e6b6b', icon: ICON,
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true }
  });
  panel.setMenu(null);
  panel.on('page-title-updated', e => e.preventDefault());
  panel.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  panel.loadFile(PAGE);
  panel.on('closed', () => { panel = null; });
}

function startIdleWatcher() { // does nothing when one is already running
  if (fs.existsSync(IDLE)) spawn(IDLE, [], { detached: true, stdio: 'ignore' }).on('error', () => { }).unref();
}

ipcMain.on('host-message', (e, msg) => {
  if (msg === 'exit') endSaver();
  else if (msg === 'start') startSaver();
});
ipcMain.on('get-settings', e => { e.returnValue = { ...loadCfg(), version: app.getVersion() }; });
ipcMain.on('set-setting', (e, key, value) => {
  const cfg = loadCfg();
  if (!(key in cfg) || !Number.isInteger(value) || value < 0 || value > 1440) return;
  cfg[key] = value;
  saveCfg(cfg);
});

// ---------- updates ----------
const REPO = 'devliquid/lights-out';
const newer = (a, b) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};
let latest = null;
// Answers with the newer version, '' when this is the latest, or null when the check did not work.
ipcMain.handle('check-update', async () => {
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    const rel = await res.json();
    const version = String(rel.tag_name || '').replace(/^v/, '');
    const file = (rel.assets || []).find(a => /^lights-out_[\d.]+_amd64\.deb$/.test(a.name));
    if (!/^\d+\.\d+\.\d+$/.test(version)) return null;
    if (!newer(version, app.getVersion())) return '';
    if (!file || !/^sha256:[0-9a-f]{64}$/.test(file.digest || '')) return null;
    latest = { url: file.browser_download_url, sha: file.digest.slice(7), version };
    return version;
  } catch (e) { return null; } // offline: try again next time
});
ipcMain.handle('update', async () => {
  if (!latest) return 'No update found.';
  try {
    const res = await fetch(latest.url);
    if (!res.ok) throw new Error('download failed');
    const data = Buffer.from(await res.arrayBuffer());
    if (createHash('sha256').update(data).digest('hex') !== latest.sha) throw new Error('the download was damaged');
    const dir = fs.mkdtempSync(path.join(app.getPath('temp'), 'lights-out-'));
    const deb = path.join(dir, `lights-out_${latest.version}_amd64.deb`);
    fs.writeFileSync(deb, data);
    // Asks for the password. The package closes this program, so the shell opens the new one.
    const code = await new Promise(done => {
      spawn('/bin/sh', ['-c', 'pkexec apt-get install -y "$1"; r=$?; rm -rf "$2"; [ $r = 0 ] && exec /opt/lights-out/lights-out; exit $r', 'sh', deb, dir],
        { detached: true, stdio: 'ignore' }).on('error', () => done(1)).on('exit', done);
    });
    return code ? 'The update was not installed.' : '';
  } catch (e) { return `The update did not work: ${e.message}.`; }
});

// ---------- start ----------
const open = argv => (argv.includes('--saver') ? startSaver() : openPanel());

const waitArg = process.argv.indexOf('--set-wait');
if (waitArg > 0) {
  const n = Number(process.argv[waitArg + 1]);
  if (!process.argv[waitArg + 1] || !Number.isInteger(n) || n < 0 || n > 1440) {
    console.error('usage: lights-out --set-wait MINUTES (0 = never)');
    app.exit(1);
  } else {
    saveCfg({ ...loadCfg(), wait: n });
    console.log(n ? `Lights Out starts after ${n} idle minute${n > 1 ? 's' : ''}.` : 'Lights Out no longer starts by itself.');
    app.exit(0);
  }
} else if (!app.requestSingleInstanceLock()) {
  app.exit(0); // the running one was told what to open; two at once can't share the settings
} else {
  app.on('second-instance', (e, argv) => { app.whenReady().then(() => open(argv)); });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(() => {
    if (!process.argv.includes('--from-idle')) startIdleWatcher();
    open(process.argv);
  });
}
