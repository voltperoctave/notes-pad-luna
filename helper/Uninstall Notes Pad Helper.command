#!/bin/bash
# Notes Pad helper uninstaller, by EventField Audio.
set -euo pipefail
LABEL="com.eventfieldaudio.notespad"
APPSUP="$HOME/Library/Application Support/EventField Audio/Notes Pad"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
UID_NUM="$(id -u)"

echo "Removing Notes Pad helper..."
launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || true
rm -f "$PLIST"
rm -rf "$APPSUP"
echo "Done. Your notes in Apple Notes are untouched."
