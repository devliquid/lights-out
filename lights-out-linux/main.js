// Lights Out — Linux host for the screensaver gallery (Electron).
//
//   lights-out                 control panel (pick a saver, tweak options, preview)
//   lights-out --saver         run the screensaver now, on every monitor, until input
//   lights-out --daemon        stay in the tray and start the saver after the idle wait
//   lights-out --install       add to the app menu and start the daemon at login
//   lights-out --uninstall     undo --install
//   lights-out --set-wait N    idle wait in minutes for the daemon (0 = off)
//
// Wayland desktops that don't report idle time to X apps can call `lights-out --saver`
// from swayidle / hypridle / xss-lock instead of using --daemon (see README).
const { app, BrowserWindow, ipcMain, screen, Tray, Menu, powerMonitor, nativeImage, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const argv = process.argv.slice(1).map(a => a.toLowerCase());
const has = (...names) => names.some(n => argv.includes(n));
const mode = has('--install') ? 'install'
  : has('--uninstall') ? 'uninstall'
  : has('--set-wait') ? 'set-wait'
  : has('--daemon') ? 'daemon'
  : has('--saver', '-s', '/s', '--root') ? 'saver'
  : 'panel';

const PAGE = path.join(__dirname, 'app', 'index.html');
const ICON = path.join(__dirname, 'build-res', 'icon.png');
const HOME = os.homedir();
const XDG_DATA = process.env.XDG_DATA_HOME || path.join(HOME, '.local', 'share');
const XDG_CONFIG = process.env.XDG_CONFIG_HOME || path.join(HOME, '.config');

// ---------- settings ----------
const cfgFile = () => path.join(app.getPath('userData'), 'daemon.json');
function loadCfg() {
  try { return Object.assign({ waitMinutes: 10 }, JSON.parse(fs.readFileSync(cfgFile(), 'utf8'))); }
  catch (e) { return { waitMinutes: 10 }; }
}
function saveCfg(cfg) {
  fs.mkdirSync(path.dirname(cfgFile()), { recursive: true });
  fs.writeFileSync(cfgFile(), JSON.stringify(cfg, null, 2));
}

// ---------- screensaver windows ----------
let saverWins = [];
let saverEndedAt = 0;
let onSaverEnd = null;

function startSaver() {
  if (saverWins.length) return;
  const primary = screen.getPrimaryDisplay();
  for (const d of screen.getAllDisplays()) {
    const win = new BrowserWindow({
      x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
      frame: false, fullscreen: true, alwaysOnTop: true, skipTaskbar: true,
      backgroundColor: '#000000', show: false, icon: ICON,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true }
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setMenu(null);
    const query = { mode: 'saver' };
    if (d.id !== primary.id) query.mute = '1';
    win.loadFile(PAGE, { query });
    win.once('ready-to-show', () => { win.show(); win.focus(); });
    win.webContents.on('did-fail-load', () => endSaver());
    win.on('closed', () => {
      saverWins = saverWins.filter(w => w !== win);
      if (!saverWins.length) endSaver();
    });
    saverWins.push(win);
  }
  // Safety net: end on mouse movement even if the page never loads.
  const opened = Date.now();
  let start = null;
  const guard = setInterval(() => {
    if (!saverWins.length) return clearInterval(guard);
    if (Date.now() - opened < 1000) return;
    const p = screen.getCursorScreenPoint();
    if (!start) { start = p; return; }
    const dx = p.x - start.x, dy = p.y - start.y;
    if (dx * dx + dy * dy > 144) endSaver();
  }, 100);
}

function endSaver() {
  const wins = saverWins;
  saverWins = [];
  for (const w of wins) if (!w.isDestroyed()) w.destroy();
  saverEndedAt = Date.now();
  if (onSaverEnd) onSaverEnd();
}

ipcMain.on('host-message', (e, msg) => { if (msg === 'exit') endSaver(); });

// ---------- control panel ----------
let panel = null;
function openPanel() {
  if (panel && !panel.isDestroyed()) { panel.show(); panel.focus(); return; }
  panel = new BrowserWindow({
    width: 1060, height: 900, minWidth: 480, minHeight: 400,
    title: 'Lights Out Control Panel', backgroundColor: '#0e6b6b', icon: ICON,
    webPreferences: { contextIsolation: true, sandbox: true }
  });
  panel.setMenu(null);
  panel.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  panel.loadFile(PAGE);
  panel.on('closed', () => { panel = null; });
}

// ---------- daemon ----------
let tray = null;
function runDaemon() {
  let cfg = loadCfg();
  let armed = true; // re-armed once the user has been active again after a saver run
  onSaverEnd = () => { armed = false; };

  const tick = () => {
    if (saverWins.length || !cfg.waitMinutes) return;
    const idle = powerMonitor.getSystemIdleTime(); // seconds
    if (!armed) { if (idle < 5 && Date.now() - saverEndedAt > 2000) armed = true; return; }
    if (idle >= cfg.waitMinutes * 60) startSaver();
  };
  setInterval(tick, 5000);
  powerMonitor.on('lock-screen', () => endSaver());

  const buildMenu = () => Menu.buildFromTemplate([
    { label: 'Start screensaver now', click: () => setTimeout(startSaver, 600) },
    { label: 'Control panel…', click: openPanel },
    { type: 'separator' },
    { label: 'Start after', submenu: [0, 1, 2, 5, 10, 15, 30, 60].map(m => ({
      label: m ? `${m} minute${m > 1 ? 's' : ''}` : 'Never (off)', type: 'radio', checked: cfg.waitMinutes === m,
      click: () => { cfg.waitMinutes = m; saveCfg(cfg); tray.setContextMenu(buildMenu()); }
    })) },
    { type: 'separator' },
    { label: 'Quit Lights Out', click: () => app.exit(0) }
  ]);
  try {
    tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 22, height: 22 }));
    tray.setToolTip('Lights Out');
    tray.setContextMenu(buildMenu());
  } catch (e) { /* no tray on this desktop: the daemon still works */ }
}

// ---------- desktop integration ----------
function selfPath() {
  // Inside an AppImage, APPIMAGE is the .AppImage file; otherwise the binary itself.
  return process.env.APPIMAGE || process.execPath;
}

function install() {
  const src = selfPath();
  let exe = src;
  if (process.env.APPIMAGE) {
    const binDir = path.join(HOME, '.local', 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    exe = path.join(binDir, 'LightsOut.AppImage');
    if (path.resolve(src) !== path.resolve(exe)) fs.copyFileSync(src, exe);
    fs.chmodSync(exe, 0o755);
  }
  const iconDir = path.join(XDG_DATA, 'icons', 'hicolor', '512x512', 'apps');
  fs.mkdirSync(iconDir, { recursive: true });
  fs.copyFileSync(ICON, path.join(iconDir, 'lights-out.png'));

  const q = s => `"${s.replace(/(["`$\\])/g, '\\$1')}"`;
  const exec = `${q(exe)} --no-sandbox`;
  const appsDir = path.join(XDG_DATA, 'applications');
  fs.mkdirSync(appsDir, { recursive: true });
  fs.writeFileSync(path.join(appsDir, 'lights-out.desktop'), [
    '[Desktop Entry]', 'Type=Application', 'Name=Lights Out',
    'Comment=Retro screensavers and control panel', `Exec=${exec} %U`, 'Icon=lights-out',
    'Categories=Utility;', 'Keywords=screensaver;screen saver;retro;', 'StartupWMClass=Lights Out',
    'Actions=saver;daemon;', '',
    '[Desktop Action saver]', 'Name=Start screensaver now', `Exec=${exec} --saver`, '',
    '[Desktop Action daemon]', 'Name=Run in background (idle timer)', `Exec=${exec} --daemon`, ''
  ].join('\n'));

  const autoDir = path.join(XDG_CONFIG, 'autostart');
  fs.mkdirSync(autoDir, { recursive: true });
  fs.writeFileSync(path.join(autoDir, 'lights-out-daemon.desktop'), [
    '[Desktop Entry]', 'Type=Application', 'Name=Lights Out (idle timer)',
    'Comment=Starts the Lights Out screensaver when the computer is idle',
    `Exec=${exec} --daemon`, 'Icon=lights-out', 'X-GNOME-Autostart-enabled=true', 'NoDisplay=true', ''
  ].join('\n'));

  console.log(`Installed.\n  program:   ${exe}\n  menu:      ${path.join(appsDir, 'lights-out.desktop')}\n  autostart: ${path.join(autoDir, 'lights-out-daemon.desktop')}\n` +
    `The idle timer starts at your next login (or now: ${exe} --daemon &).\n` +
    `Wait time: ${loadCfg().waitMinutes} min (change with --set-wait N or from the tray icon).`);
}

function uninstall() {
  const files = [
    path.join(XDG_DATA, 'applications', 'lights-out.desktop'),
    path.join(XDG_CONFIG, 'autostart', 'lights-out-daemon.desktop'),
    path.join(XDG_DATA, 'icons', 'hicolor', '512x512', 'apps', 'lights-out.png'),
    path.join(HOME, '.local', 'bin', 'LightsOut.AppImage')
  ];
  for (const f of files) { try { fs.unlinkSync(f); console.log('removed', f); } catch (e) { } }
  console.log('Uninstalled. Your settings stay in', app.getPath('userData'));
}

// ---------- start ----------
app.setName('Lights Out');

if (mode === 'install' || mode === 'uninstall' || mode === 'set-wait') {
  app.whenReady().then(() => {
    try {
      if (mode === 'install') install();
      else if (mode === 'uninstall') uninstall();
      else {
        const n = Number(process.argv[process.argv.findIndex(a => a.toLowerCase() === '--set-wait') + 1]);
        if (!Number.isFinite(n) || n < 0) throw new Error('usage: --set-wait MINUTES (0 = off)');
        const cfg = loadCfg(); cfg.waitMinutes = Math.round(n); saveCfg(cfg);
        console.log(`Idle wait set to ${cfg.waitMinutes} min. A running daemon picks this up after restart.`);
      }
      app.exit(0);
    } catch (e) { console.error(e.message); app.exit(1); }
  });
} else if (mode === 'daemon') {
  if (!app.requestSingleInstanceLock({ daemon: true })) app.exit(0);
  app.on('window-all-closed', () => { /* keep running in the tray */ });
  app.whenReady().then(runDaemon);
} else if (mode === 'saver') {
  onSaverEnd = () => app.exit(0);
  app.on('window-all-closed', () => app.exit(0));
  app.whenReady().then(startSaver);
} else {
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(openPanel);
}
