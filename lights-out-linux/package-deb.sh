#!/bin/sh
# Builds dist/lights-out_<version>_amd64.deb from dist/linux-unpacked. Run on Linux (Mint, Ubuntu, Debian).
# Needs: gcc libx11-dev libxss-dev dpkg-dev
set -eu
umask 022
cd "$(dirname "$0")"
VER=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' package.json)
ROOT=$(mktemp -d); trap 'rm -rf "$ROOT"' EXIT
chmod 755 "$ROOT"
APP="$ROOT/opt/lights-out"
mkdir -p "$ROOT/DEBIAN" "$ROOT/opt" "$ROOT/usr/bin" "$ROOT/usr/share/applications" "$ROOT/etc/xdg/autostart" \
  "$ROOT/usr/share/icons/hicolor/512x512/apps" "$ROOT/usr/share/doc/lights-out"
cp -r dist/linux-unpacked "$APP"
gcc -O2 -Wall -Wextra -s -o "$APP/lights-out-idle" lights-out-idle.c -lX11 -lXss
cp desktop-icon.sh "$APP/desktop-icon.sh"
find "$ROOT" -type d -exec chmod 755 {} +
find "$APP" -type f -exec chmod 644 {} +
chmod 755 "$APP/lights-out" "$APP/lights-out-idle" "$APP/desktop-icon.sh" "$APP/chrome_crashpad_handler" "$APP"/*.so*
chmod 4755 "$APP/chrome-sandbox"
ln -s /opt/lights-out/lights-out "$ROOT/usr/bin/lights-out"
cp build-res/icon.png "$ROOT/usr/share/icons/hicolor/512x512/apps/lights-out.png"
cp ../LICENSE "$ROOT/usr/share/doc/lights-out/copyright"

cat > "$ROOT/usr/share/applications/lights-out-screensaver.desktop" <<'D'
[Desktop Entry]
Type=Application
Name=Lights Out Screensaver
Comment=Choose a retro screensaver and when it starts
Exec=/opt/lights-out/lights-out
Icon=lights-out
Categories=Settings;DesktopSettings;
Keywords=screensaver;screen saver;retro;idle;
StartupWMClass=Lights Out
Actions=saver;

[Desktop Action saver]
Name=Start the screensaver now
Exec=/opt/lights-out/lights-out --saver
D
cat > "$ROOT/etc/xdg/autostart/lights-out-idle.desktop" <<'D'
[Desktop Entry]
Type=Application
Name=Lights Out Screensaver
Comment=Starts the screensaver when the computer is not in use
Exec=/opt/lights-out/lights-out-idle
Icon=lights-out
D
echo /etc/xdg/autostart/lights-out-idle.desktop > "$ROOT/DEBIAN/conffiles"
cat > "$ROOT/DEBIAN/control" <<D
Package: lights-out
Version: $VER
Architecture: amd64
Maintainer: Lights Out <noreply@users.noreply.github.com>
Section: x11
Priority: optional
Installed-Size: $(du -sk "$ROOT" | cut -f1)
Depends: libc6 (>= 2.34), libgtk-3-0t64 | libgtk-3-0, libnss3, libasound2t64 | libasound2, libgbm1, libx11-6, libxss1, libxtst6, libatspi2.0-0t64 | libatspi2.0-0, libglib2.0-bin, xdg-utils, xdg-user-dirs
Homepage: https://github.com/devliquid/lights-out
Description: 83 retro screensavers with a 90s-style control panel
 Starts by itself when the computer is not in use, covers every monitor,
 and leaves videos and full-screen programs alone.
D
cat > "$ROOT/DEBIAN/prerm" <<'D'
#!/bin/sh
# Stop the running copies so an update or removal takes effect straight away.
pkill -x lights-out-idle || true
pkill -x lights-out && sleep 1
pkill -KILL -x lights-out || true
exit 0
D
cat > "$ROOT/DEBIAN/postinst" <<'D'
#!/bin/sh
# Give everyone who is logged in their desktop icon now; others get it at their next login.
[ "$1" = configure ] || exit 0
for run in /run/user/*; do
  uid=${run##*/}
  user=$(getent passwd "$uid" | cut -d: -f1)
  home=$(getent passwd "$uid" | cut -d: -f6)
  [ "$uid" -ge 1000 ] 2>/dev/null && [ -d "$home" ] || continue
  runuser -u "$user" -- env HOME="$home" XDG_RUNTIME_DIR="$run" DBUS_SESSION_BUS_ADDRESS="unix:path=$run/bus" \
    /opt/lights-out/desktop-icon.sh || true
done
exit 0
D
chmod 755 "$ROOT/DEBIAN/prerm" "$ROOT/DEBIAN/postinst"
chmod 644 "$ROOT"/usr/share/applications/* "$ROOT"/etc/xdg/autostart/*
OUT="dist/lights-out_${VER}_amd64.deb"
dpkg-deb --root-owner-group -Zxz --build "$ROOT" "$OUT"
