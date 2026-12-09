#!/bin/bash
# Configure the local display for this OS flavor. Idempotent.
#  - Desktop (labwc session present): ~/.config/labwc/autostart → desktop_kiosk.sh
#    (Tkinter on <=600 MB RAM, else Chromium); ~/.config/labwc/rc.xml hides the mouse pointer
#  - Lite: console autologin on tty1 → launch_kiosk.sh (Tkinter on <=600 MB RAM, else Chromium)
# Run as pi (uses sudo), or as root with TILTPI_USER=<user> (the image build: sudo as a normal
# user doesn't work under the armhf emulator there, so root does it all and chowns the user's files).
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
MARK="# tiltpi-kiosk"

if [ "$(id -u)" = 0 ]; then
  TARGET_USER="${TILTPI_USER:-${SUDO_USER:-pi}}"
  as_root() { SUDO_USER="$TARGET_USER" "$@"; } # raspi-config uses SUDO_USER for the autologin user
else
  TARGET_USER="$(id -un)"
  as_root() { sudo "$@"; }
fi
USER_HOME="$(getent passwd "$TARGET_USER" | cut -d: -f6)"

if [ -f /usr/share/wayland-sessions/rpd-labwc.desktop ]; then
  as_root apt-get install -y --no-install-recommends python3-tk || echo "WARN: could not install python3-tk"
  # Raspberry Pi OS trixie ships no browser (browser-choice offers one at first login, and
  # rpi-chromium-mods no longer pulls in chromium), so install it for the kiosk. Bookworm-era
  # archives may only have the older package name.
  as_root apt-get install -y chromium || as_root apt-get install -y chromium-browser ||
    echo "WARN: could not install Chromium"
  AUTOSTART="$USER_HOME/.config/labwc/autostart"
  mkdir -p "$(dirname "$AUTOSTART")"
  touch "$AUTOSTART"
  sed -i "/$MARK/d" "$AUTOSTART"
  echo "$DIR/desktop_kiosk.sh & $MARK" >> "$AUTOSTART"
  # Mouse pointer: unclutter is X-only, so have labwc move it to the bottom-right corner and hide
  # it when the dashboard window opens; it comes back only if a mouse is moved. The session runs
  # labwc -m (merge), so this file adds to /etc/xdg/labwc/rc.xml. The Control Centre may write
  # its own settings here too, so only our marked block is replaced.
  RC="$USER_HOME/.config/labwc/rc.xml"
  [ -f "$RC" ] || printf '%s\n' '<?xml version="1.0" encoding="UTF-8"?>' \
    '<openbox_config xmlns="http://openbox.org/3.4/rc">' '</openbox_config>' > "$RC"
  sed -i '/<!-- tiltpi-kiosk start -->/,/<!-- tiltpi-kiosk end -->/d' "$RC"
  BLOCK=$(mktemp)
  cat > "$BLOCK" <<'EOF'
  <!-- tiltpi-kiosk start -->
  <windowRules>
    <windowRule identifier="chromium*">
      <action name="WarpCursor" to="output" x="-1" y="-1" />
      <action name="HideCursor" />
    </windowRule>
    <windowRule identifier="tiltpi_dashboard*">
      <action name="WarpCursor" to="output" x="-1" y="-1" />
      <action name="HideCursor" />
    </windowRule>
  </windowRules>
  <!-- tiltpi-kiosk end -->
EOF
  awk 'FNR == NR { b = b $0 "\n"; next } /<\/(openbox|labwc)_config>/ { printf "%s", b } { print }' \
    "$BLOCK" "$RC" > "$RC.tmp" && cat "$RC.tmp" > "$RC"
  rm -f "$BLOCK" "$RC.tmp"
  # Desktop background, seen when the dashboard is closed (Alt+F4): the Tilt Pi logo centred on the
  # dashboard toolbar's grey. "fit" scales the 16:9 picture to the screen; any border left is the
  # same grey. pcmanfm reads desktop-items-<monitor>.conf; start from the system defaults.
  PCMANFM="$USER_HOME/.config/pcmanfm/default"
  mkdir -p "$PCMANFM"
  for SRC in /etc/xdg/pcmanfm/default/desktop-items-*.conf; do
    [ -f "$SRC" ] || continue
    CONF="$PCMANFM/$(basename "$SRC")"
    [ -f "$CONF" ] || cp "$SRC" "$CONF"
    for KV in "wallpaper=$DIR/tiltpi-wallpaper.png" wallpaper_mode=fit wallpaper_common=1 \
      'desktop_bg=#666666666666' 'desktop_shadow=#666666666666' 'desktop_fg=#ffffffffffff'; do
      KEY="${KV%%=*}"
      if grep -q "^$KEY=" "$CONF"; then sed -i "s|^$KEY=.*|$KV|" "$CONF"; else echo "$KV" >> "$CONF"; fi
    done
  done
  # "Active desktop" off (Control Centre → Desktop): swaybg draws only the background above instead
  # of pcmanfm drawing a desktop with icons, which on 1 GB Pis brought a taskbar warning that
  # "Drawing the desktop is using large amounts of memory". common_bg: one background
  # (desktop-items-0.conf) on every monitor. Both live in [ui], as in the system default file.
  CONF="$PCMANFM/pcmanfm.conf"
  [ -f "$CONF" ] || cp /etc/xdg/pcmanfm/default/pcmanfm.conf "$CONF" 2>/dev/null || touch "$CONF"
  grep -q '^\[ui\]' "$CONF" || printf '\n[ui]\n' >> "$CONF"
  for KV in use_swaybg=1 common_bg=1; do
    KEY="${KV%%=*}"
    if grep -q "^$KEY=" "$CONF"; then sed -i "s|^$KEY=.*|$KV|" "$CONF"; else sed -i "/^\[ui\]/a $KV" "$CONF"; fi
  done
  OWNED=("$USER_HOME/.config/labwc" "$USER_HOME/.config/pcmanfm")
  as_root raspi-config nonint do_boot_behaviour B4 || echo "WARN: could not set desktop autologin"
  MSG="Desktop kiosk configured."
else
  as_root apt-get install -y --no-install-recommends xserver-xorg xinit openbox unclutter x11-xserver-utils python3-tk
  # gldriver-test (part of the full Raspberry Pi OS images, not Lite): its glamor-test.service turns
  # X's glamor acceleration off on boards before the Pi 4 (Zero W, Zero 2 W, 3). With glamor on, X
  # drew the dashboard but HDMI stayed blank on a Zero 2 W, and X failed on a Zero W.
  as_root apt-get install -y --no-install-recommends gldriver-test || echo "WARN: could not install gldriver-test"
  # As on the legacy Tilt Pi image: X drives the vc4 display device (matters on a Pi 5).
  as_root mkdir -p /etc/X11/xorg.conf.d
  printf '%s\n' 'Section "OutputClass"' '  Identifier "vc4"' '  MatchDriver "vc4"' '  Driver "modesetting"' \
    '  Option "PrimaryGPU" "true"' 'EndSection' | as_root tee /etc/X11/xorg.conf.d/99-v3d.conf >/dev/null
  TOTAL_RAM=$(free -m | awk '/^Mem:/{print $2}')
  if [ "$TOTAL_RAM" -gt 600 ]; then
    # Bookworm-era Raspbian archives may only have the older package name.
    as_root apt-get install -y --no-install-recommends chromium ||
      as_root apt-get install -y --no-install-recommends chromium-browser
  fi
  PROFILE="$USER_HOME/.bash_profile"
  touch "$PROFILE"
  sed -i "/$MARK/d" "$PROFILE"
  echo "[ -z \"\$DISPLAY\" ] && [ \"\$(tty)\" = /dev/tty1 ] && exec $DIR/launch_kiosk.sh $MARK" >> "$PROFILE"
  OWNED=("$PROFILE")
  as_root raspi-config nonint do_boot_behaviour B2 || echo "WARN: could not set console autologin"
  MSG="Console kiosk configured."
fi
if [ "$(id -u)" = 0 ] && [ "$TARGET_USER" != root ]; then
  [ -d "$USER_HOME/.config" ] && chown "$TARGET_USER:$TARGET_USER" "$USER_HOME/.config"
  chown -R "$TARGET_USER:$TARGET_USER" "${OWNED[@]}"
fi
echo "$MSG"
