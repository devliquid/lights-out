# Lights Out

83 original retro screensavers in one page, with a 90s-style control panel, chunky pixel dithering, CRT scanlines and sound effects. It runs in a browser, as a Windows screensaver (`.scr`), and as an installable screensaver for Linux Mint, Ubuntu and Debian.

| Path | What it is |
| --- | --- |
| `lights-out-gallery.html` | The whole thing: every screensaver, the control panel and the sound effects |
| `lights-out-win/` | Windows host (C# + WebView2): one exe that works as an app and as a `.scr` |
| `lights-out-linux/` | Linux host (Electron), the idle watcher, and the `.deb` package |

Prebuilt files are on the [Releases](../../releases) page.

## Linux

For Linux Mint, Ubuntu and Debian (64-bit). Download `lights-out_<version>_amd64.deb`, double-click it and choose **Install**, or:

```sh
sudo apt install ./lights-out_1.2.0_amd64.deb
```

Then open **Lights Out Screensaver** from the desktop icon or the menu, pick a saver, and choose the time under **Start when idle** (5 minutes at first). From then on it starts by itself, also after a restart. It covers every monitor and holds off while a video plays or a program fills the screen.

| Command | What it does |
| --- | --- |
| `lights-out` | Opens the control panel |
| `lights-out --saver` | Starts the screensaver now; any key or mouse movement ends it |
| `lights-out --set-wait N` | Starts it after N idle minutes (0 = never) |
| `sudo apt remove lights-out` | Removes it |

Version 1.0 was an AppImage. The first run of 1.1 removes its leftovers from your home folder (`~/.local/bin/LightsOut.AppImage`, its menu entry and its login entry).

If the picture flickers, tick **Safe graphics** in the control panel. To be asked for your password when you come back, tick **Ask for my password afterwards**.

How it works: `lights-out-idle`, a small C program using about 3 MB, starts at login and watches for idle time. It opens the screensaver itself (Electron) only when it is time.

### Building

```sh
cd lights-out-linux
npm ci
npm run dist    # dist/linux-unpacked (works on Linux, macOS and Windows)
npm run deb     # dist/lights-out_<version>_amd64.deb (Linux; needs gcc libx11-dev libxss-dev)
```

## Windows

Right-click `LightsOut.scr` → **Install**, or copy it anywhere and choose it in Screen Saver Settings. Run `LightsOut.exe` (or click **Settings…** in Screen Saver Settings) to open the control panel. The control panel offers new versions when there are any. It needs the WebView2 runtime, which is built into Windows 11 and current Windows 10.

Build it with `powershell -File lights-out-win/build.ps1`. It needs only the .NET Framework C# compiler that ships with Windows; the script downloads the WebView2 SDK from NuGet.

## License

The code is MIT. The bundled Silkscreen pixel font is under the SIL Open Font License.
