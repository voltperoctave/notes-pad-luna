# Changelog

## 0.2.0 - 2026-12-13

First beta.

- Session notes stored in Apple Notes, one note per session, written and recalled from inside LUNA.
- Notes are identified by the session's `sessionPackageUid`, so two sessions with the same name never collide and renaming a session retitles its existing note rather than making a new one. The uid shows in the panel and as a `[luna:...]` marker in the note.
- Session snapshot written below your text (under a `----------` line) and shown read-only in the panel: tempo, time signature, key, track count, per-track level/pan and mute/solo/record flags, and the aux buses. Rewritten on save and on demand with the Session info button.
- Stereo tracks show both pan sides.
- Native helper bridges the sandboxed add-on to Apple Notes over 127.0.0.1 using AppleScript.
- Opening the add-on is read-only; it writes only on edit, rename, or Session info. Reloads are stable (no blank-line drift).
