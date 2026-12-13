# Notes Pad

A LUNA Add On that keeps session notes in two places at once: inside your session, and in Apple Notes. Type notes in the panel, and they are saved to a note named after the current session, inside a folder in Apple Notes. Rename or reopen the session and the right note follows. Your notes are then on every device signed in to the same iCloud account.

By EventField Audio.

## How it works

A LUNA Add On runs in a sandboxed webview that cannot reach Apple Notes on its own. So Notes Pad ships with a tiny helper that runs in the background on your Mac and does the Notes work on the Add On's behalf. The Add On talks to the helper over `127.0.0.1` (local only, nothing leaves your machine); the helper runs AppleScript against the Notes app.

Each session's note is identified by the session's `sessionPackageUid`, not its name, so two sessions with the same name never collide and renaming a session just retitles its existing note. The uid is kept as a small `[luna:...]` marker at the bottom of the note. Notes live in a folder you choose (default: `LUNA Sessions`).

## Session snapshot

Below your own text, under a `----------` line, Notes Pad writes a snapshot of the session's top-level state: tempo, time signature, key, track count, and per-track level, pan and mute/solo/record flags, plus the aux buses. It is rewritten every time the note saves (and on demand with the **Session info** button), so it always reflects the session as of the last save. Everything above the `----------` line is yours; everything below it is regenerated, so don't type below the line.

## Install

1. Install the Add On in LUNA (drag `Notes Pad.lunaaddon` onto LUNA, or use the Add Ons manager).
2. Double-click `Install Notes Pad Helper.command`.
   - If it asks for Xcode Command Line Tools, click Install, let it finish, then run the installer again. (This is only needed to compile the helper the first time.)
3. Open Notes Pad in LUNA. The top-right dot turns green when the helper is connected.
4. The first time Notes Pad saves, macOS asks to allow controlling Notes. Click OK. (System Settings > Privacy & Security > Automation if you ever need to change it.)

## Using it

- Open a session and start typing. Notes auto-save a moment after you stop.
- **Notes folder** sets which Apple Notes folder your session notes live in.
- **Open in Notes** jumps to this session's note in the Notes app.
- **Reload** re-reads the note from Apple Notes (handy if you edited it on another device).

## Uninstall

Double-click `Uninstall Notes Pad Helper.command`. Your notes in Apple Notes are left untouched.

## Requirements

- macOS (the helper uses Apple Notes and AppleScript; Windows is not supported).
- Apple Notes signed in. iCloud sync optional but that is what gets the notes onto your other devices.
