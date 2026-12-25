#!/bin/sh
# Puts the Lights Out icon on this user's desktop, once: if they delete it, it stays deleted.
set -eu
CONF="${XDG_CONFIG_HOME:-$HOME/.config}/lights-out"
[ -e "$CONF/desktop-icon-added" ] && exit 0
DESK=$(xdg-user-dir DESKTOP 2>/dev/null || true)
[ -n "$DESK" ] || DESK="$HOME/Desktop"
[ -d "$DESK" ] && [ "$DESK" != "$HOME" ] || exit 0
ICON="$DESK/lights-out-screensaver.desktop"
cp /usr/share/applications/lights-out-screensaver.desktop "$ICON"
chmod 755 "$ICON"
# Xfce asks before opening a launcher unless it carries its own checksum.
gio set "$ICON" metadata::xfce-exe-checksum "$(sha256sum "$ICON" | cut -d' ' -f1)" 2>/dev/null || true
mkdir -p "$CONF"
: > "$CONF/desktop-icon-added"
