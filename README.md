# Lights Out

83 original retro screensavers in one page, with a 90s-style control panel, chunky pixel dithering, CRT scanlines and chiptune sound. It runs in a browser, as a Windows screensaver (`.scr`), and on Linux as an AppImage.

| Path | What it is |
| --- | --- |
| `lights-out-gallery.html` | The whole thing: every screensaver, the control panel and the sound engine |
| `lights-out-win/` | Windows host (C# + WebView2): one exe that works as an app and as a `.scr` |
| `lights-out-linux/` | Linux host (Electron): AppImage and tarball, idle-timer daemon, desktop integration |

Prebuilt files are on the [Releases](../../releases) page.

## Linux

```sh
chmod +x LightsOut-1.0.0-x86_64.AppImage
./LightsOut-1.0.0-x86_64.AppImage              # control panel: pick a saver and set options
./LightsOut-1.0.0-x86_64.AppImage --install    # add to the app menu and start the idle timer at login
```

`--install` copies the AppImage to `~/.local/bin/LightsOut.AppImage`. It also adds a menu entry and icon under `~/.local/share`, and an autostart entry in `~/.config/autostart` that runs the idle timer. `--uninstall` removes all of it. Your settings stay put.

| Option | What it does |
| --- | --- |
| *(none)* | Opens the control panel |
| `--saver` | Starts the screensaver now, on every monitor; any key or mouse movement ends it |
| `--daemon` | Puts an icon in the tray and starts the screensaver after the idle wait |
| `--set-wait N` | Sets the idle wait to N minutes (0 = off); the tray menu can change it too |
| `--install` / `--uninstall` | Adds or removes the desktop integration |

**Wayland.** The built-in idle timer reads idle time through X11, which works on X11 sessions and on XWayland in most desktops. If yours doesn't report idle time to apps, skip `--daemon` and let your idle manager start the saver instead:

```sh
# swayidle (Sway, river, …)
swayidle -w timeout 600 '~/.local/bin/LightsOut.AppImage --saver'
# hypridle (Hyprland), in ~/.config/hypr/hypridle.conf
listener { timeout = 600; on-timeout = ~/.local/bin/LightsOut.AppImage --saver }
# xss-lock / xautolock (X11)
xautolock -time 10 -locker '~/.local/bin/LightsOut.AppImage --saver'
```

The screensaver doesn't lock your session. Keep your desktop's own lock screen for that.

**Requirements.** x86-64 Linux with glibc 2.28 or newer (Ubuntu 20.04+, Debian 10+, Fedora 30+, and the like). Desktops that can't mount AppImages through FUSE can run it with `--appimage-extract-and-run`, or use the tarball. The app runs with Chromium's sandbox off (`--no-sandbox`), as most Electron AppImages do. It only ever loads its own bundled page.

### Building on Linux, macOS or Windows

```sh
cd lights-out-linux
npm ci
npm run dist    # -> dist/LightsOut-<version>-x86_64.AppImage and dist/LightsOut-<version>-x64.tar.gz
npm start       # run the control panel from source
```

`package-linux.js` writes the AppImage itself: the official type-2 runtime followed by a SquashFS image of the app. It needs no Linux tools, so the same build works from Windows.

## Windows

Right-click `LightsOut.scr` → **Install**, or copy it anywhere and choose it in Screen Saver Settings. Run `LightsOut.exe` (or click **Settings…** in Screen Saver Settings) to open the control panel. It needs the WebView2 runtime, which is built into Windows 11 and current Windows 10.

Build it with `powershell -File lights-out-win/build.ps1`. It needs only the .NET Framework C# compiler that ships with Windows; the script downloads the WebView2 SDK from NuGet.

## License

The code is MIT. The bundled Silkscreen pixel font is under the SIL Open Font License.
