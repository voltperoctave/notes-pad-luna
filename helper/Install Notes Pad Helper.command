#!/bin/bash
# Notes Pad helper installer, by EventField Audio.
# Double-click this file to install the helper that lets Notes Pad talk to Apple Notes.
set -euo pipefail

LABEL="com.eventfieldaudio.notespad"
PORT="${NOTES_PAD_PORT:-47900}"
APPSUP="$HOME/Library/Application Support/EventField Audio/Notes Pad"
BIN="$APPSUP/notes-pad-helper"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
HERE="$(cd "$(dirname "$0")" && pwd)"

echo "Notes Pad helper installer"
echo "=========================="
mkdir -p "$APPSUP" "$HOME/Library/LaunchAgents"

# 1) Get a binary: prefer a prebuilt one shipped alongside, else compile from source.
if [ -f "$HERE/notes-pad-helper" ]; then
  echo "Using bundled helper binary."
  cp "$HERE/notes-pad-helper" "$BIN"
elif [ -f "$HERE/notes-pad-helper.c" ]; then
  echo "Compiling helper from source..."
  if ! xcode-select -p >/dev/null 2>&1; then
    echo
    echo "  Xcode Command Line Tools are needed to compile the helper."
    echo "  A dialog will ask you to install them. Click Install, let it finish,"
    echo "  then double-click this installer again."
    echo
    xcode-select --install || true
    exit 1
  fi
  cc -O2 -Wall -o "$BIN" "$HERE/notes-pad-helper.c"
else
  echo "ERROR: no notes-pad-helper binary or notes-pad-helper.c found next to this installer."
  exit 1
fi
chmod +x "$BIN"
xattr -c "$BIN" 2>/dev/null || true

# 2) launchd user agent.
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$BIN</string></array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>NOTES_PAD_PORT</key><string>$PORT</string>
    <key>NOTES_PAD_DIR</key><string>$APPSUP</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$APPSUP/helper.log</string>
  <key>StandardErrorPath</key><string>$APPSUP/helper.log</string>
</dict>
</plist>
PLIST

# 3) (Re)load it.
UID_NUM="$(id -u)"
launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$UID_NUM" "$PLIST"
launchctl enable "gui/$UID_NUM/$LABEL" 2>/dev/null || true
launchctl kickstart -k "gui/$UID_NUM/$LABEL" 2>/dev/null || true

# 4) Wait for it to answer.
echo -n "Starting helper"
for i in $(seq 1 20); do
  if curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
    echo " - up."
    echo
    echo "Done. Notes Pad can now read and write Apple Notes."
    echo "The first time it saves, macOS will ask to allow controlling Notes - click OK."
    exit 0
  fi
  echo -n "."
  sleep 0.5
done
echo
echo "Helper did not answer on port $PORT. Check $APPSUP/helper.log"
exit 1
