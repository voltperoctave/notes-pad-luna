/*
 * Notes Pad - main.js
 * Follows the focused LUNA session, keyed by its sessionPackageUid (stable per session
 * on disk, so two identically named sessions never collide and a rename just retitles
 * the same note). Reads/writes that session's note in Apple Notes through the local
 * helper (http://127.0.0.1:47900). On save it also writes a snapshot of the session's
 * top-level state (tempo, time, key, per-track level/pan) below the user's text.
 */
(function () {
  'use strict';
  var NP = globalThis.NotesPad;
  var $ = function (id) { return document.getElementById(id); };
  var HELPER = 'http://127.0.0.1:47900';
  var FOLDER_KEY = 'notespad.folder';

  var luna = null, session = null;
  var state = {
    folder: loadFolder(),
    uid: null,         // sessionPackageUid - the note's identity
    name: null,        // session name - the note's display title
    helperOk: false, dirty: false, saving: false, loading: false
  };
  var saveTimer = null, subs = [];

  function loadFolder() { try { return localStorage.getItem(FOLDER_KEY) || 'LUNA Sessions'; } catch (e) { return 'LUNA Sessions'; } }
  function saveFolder() { try { localStorage.setItem(FOLDER_KEY, state.folder); } catch (e) { } }

  // ---------- helper HTTP ----------
  function q() {
    return 'folder=' + encodeURIComponent(state.folder) +
      '&uid=' + encodeURIComponent(state.uid || '') +
      '&title=' + encodeURIComponent(state.name || 'Untitled session');
  }
  async function pingHelper() {
    try { var r = await fetch(HELPER + '/health', { cache: 'no-store' }); state.helperOk = r.ok; }
    catch (e) { state.helperOk = false; }
    paintHelper(); return state.helperOk;
  }

  async function loadNote() {
    if (!state.uid) return;
    if (!(await pingHelper())) { status('Helper not running. Run Install Notes Pad Helper.'); return; }
    state.loading = true; status('Loading...');
    try {
      var r = await fetch(HELPER + '/note?' + q(), { cache: 'no-store' });
      if (!r.ok) throw new Error('helper ' + r.status);
      var html = await r.text();
      $('editor').value = NP.htmlToText(html);
      state.dirty = false;
      status(html ? 'Loaded from Apple Notes.' : 'New note for this session.');
    } catch (e) { status('Could not load: ' + msg(e)); }
    finally { state.loading = false; }
  }

  async function saveNote(reason) {
    if (!state.uid || state.loading) return;
    if (!(await pingHelper())) { status('Helper not running. Not saved yet.'); return; }
    state.saving = true; paintHelper();
    var machine = await buildSnapshot();
    displayMachine(machine);
    var body = NP.textToHtml(state.name || 'Untitled session', $('editor').value, machine);
    try {
      var r = await fetch(HELPER + '/note?' + q(), {
        method: 'POST', headers: { 'Content-Type': 'text/html; charset=utf-8' }, body: body
      });
      if (!r.ok) throw new Error('helper ' + r.status);
      state.dirty = false;
      status('Saved to Apple Notes' + (reason ? ' (' + reason + ')' : '') + '.');
    } catch (e) { status('Save failed: ' + msg(e)); }
    finally { state.saving = false; paintHelper(); }
  }

  function scheduleSave() {
    state.dirty = true; status('Editing...');
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { saveNote(); }, 900);
  }

  async function openInNotes() {
    if (!state.uid) return;
    if (!(await pingHelper())) { status('Helper not running.'); return; }
    if (state.dirty) await saveNote();
    try { await fetch(HELPER + '/open?' + q(), { method: 'POST' }); status('Opened in Apple Notes.'); }
    catch (e) { status('Could not open Notes: ' + msg(e)); }
  }

  // ---------- session snapshot ----------
  function pad(s, n) { s = String(s == null ? '' : s); return s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length); }
  function padL(s, n) { s = String(s == null ? '' : s); return s.length >= n ? s : ' '.repeat(n - s.length) + s; }
  function ctl(c) { try { return (c && c.display && c.display.value) || ''; } catch (e) { return ''; } }
  function on(c) { try { return !!(c && c.on); } catch (e) { return false; } }
  // Pan can be one control (mono) or two (stereo: pan_left + pan_right).
  function panText(t) {
    try {
      var ps = t.main && t.main.pans ? t.main.pans : null;
      if (ps && ps.length > 1) return 'L ' + (ctl(ps[0]) || '-') + '  R ' + (ctl(ps[1]) || '-');
      if (ps && ps.length === 1) return ctl(ps[0]) || '-';
    } catch (e) { }
    return ctl(t.pan) || '-';
  }

  // Roots by number of sharps (index 0..7) and flats (index 1..7), major and minor.
  var MAJ_SHARP = ['C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'];
  var MAJ_FLAT = ['C', 'F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb', 'Cb'];
  var MIN_SHARP = ['A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'A#'];
  var MIN_FLAT = ['A', 'D', 'G', 'C', 'F', 'Bb', 'Eb', 'Ab'];
  function keyName(sf, minor) {
    var i = Math.abs(sf);
    var arr = minor ? (sf < 0 ? MIN_FLAT : MIN_SHARP) : (sf < 0 ? MAJ_FLAT : MAJ_SHARP);
    var root = arr[i];
    return root ? root + (minor ? ' minor' : ' major') : null;
  }
  function stamp() {
    var d = new Date(), p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  // Show the snapshot in the read-only pane (minus the hidden [luna:] marker line).
  function displayMachine(machine) {
    var pre = $('snapshot'); if (!pre) return;
    var txt = String(machine || '').split('\n').filter(function (l) { return l.indexOf('[luna:') !== 0; }).join('\n').replace(/\n+$/, '');
    pre.textContent = txt || 'No session info.';
  }
  async function renderSnapshot() {
    if (!session || !state.uid) { var pre = $('snapshot'); if (pre) pre.textContent = 'No session open.'; return; }
    try { displayMachine(await buildSnapshot()); } catch (e) { }
  }

  async function buildSnapshot() {
    var L = [];
    L.push('SESSION INFO  (updated ' + stamp() + ')');
    if (!session) { L.push(''); L.push('[luna:' + (state.uid || '') + ']'); return L.join('\n'); }
    // musical state
    try {
      await session.musical.ready();
      var tempo = session.musical.tempoAt(0);
      if (isFinite(tempo)) L.push('Tempo: ' + (Math.round(tempo * 100) / 100) + ' BPM');
      var sig = session.musical.timeSignatures.items[0];
      if (sig) L.push('Time: ' + sig.numerator.value + '/' + sig.denominator.value);
      var k = session.musical.keySignatureAt(0);
      if (k) { var kn = keyName(k.sharpsAndFlats.value, k.isMinor.value); if (kn) L.push('Key: ' + kn); }
    } catch (e) { }

    var tracks = [];
    try { tracks = session.visibleTracks || []; } catch (e) { }
    L.push('Tracks: ' + tracks.length);
    L.push('');
    if (tracks.length) {
      L.push(pad('TRACK', 20) + pad('LEVEL', 10) + pad('FLAGS', 6) + 'PAN');
      try { await Promise.all(tracks.map(function (t) { return t.load ? t.load().catch(function () { }) : null; })); } catch (e) { }
      for (var i = 0; i < tracks.length; i++) {
        var t = tracks[i];
        var nm = pad((t.name && t.name.value) || ('Track ' + (i + 1)), 20);
        var lvl = pad(ctl(t.gain) || '-', 10);
        var fl = pad((on(t.mute) ? 'M' : '') + (on(t.solo) ? 'S' : '') + (t.recordEnabled && t.recordEnabled.value ? 'R' : ''), 6);
        L.push(nm + lvl + fl + panText(t));
      }
    }
    // aux buses (skip master)
    try {
      var buses = (session.buses.items || []).filter(function (b) { return !b.isMaster; });
      if (buses.length) {
        L.push('');
        L.push('Buses: ' + buses.map(function (b) { return (b.name && b.name.value) || '?'; }).join(', '));
      }
    } catch (e) { }

    L.push('');
    L.push('[luna:' + (state.uid || '') + ']');
    return L.join('\n');
  }

  // ---------- LUNA ----------
  async function connect() {
    try {
      luna = await Luna.connect();
      if (Luna.bindShortcuts) Luna.bindShortcuts(luna);
      if (luna.sessions && luna.sessions.ready) await luna.sessions.ready();
      try { if (luna.sessions && luna.sessions.focused && luna.sessions.focused.onChange) luna.sessions.focused.onChange(bindSession); } catch (e) { }
      await bindSession();
      await pingHelper();
    } catch (e) { status('Could not connect to LUNA: ' + msg(e)); }
  }

  function currentSession() {
    try {
      if (luna.sessions && luna.sessions.current) return luna.sessions.current();
      if (luna.session) return luna.session();
    } catch (e) { }
    return null;
  }

  async function bindSession() {
    var next = currentSession();
    if (next === session) { await applyIdentity(); return; }
    for (var i = 0; i < subs.length; i++) { try { subs[i](); } catch (e) { } }
    subs = [];
    session = next;
    if (session) { try { if (session.ready) await session.ready(); } catch (e) { } }
    // Load first (sets state.name/uid), THEN subscribe, so the initial onChange
    // fire that some props emit on subscribe doesn't look like a rename and resave.
    await applyIdentity();
    if (session) {
      try { if (session.name && session.name.onChange) subs.push(session.name.onChange(onNameChange)); } catch (e) { }
      try { if (session.focusedTrack && session.focusedTrack.onChange) subs.push(session.focusedTrack.onChange(function () { renderSnapshot(); })); } catch (e) { }
    }
  }

  function readUid() { try { return session && session.sessionPackageUid ? session.sessionPackageUid.value : null; } catch (e) { return null; } }
  function readName() { try { return session && session.name ? NP.safeTitle(session.name.value) : null; } catch (e) { return null; } }

  async function applyIdentity() {
    var uid = readUid(), name = readName();
    $('session').textContent = name || 'No session open';
    $('uid').textContent = uid ? '[luna:' + uid + ']' : '';
    document.body.classList.toggle('nosession', !uid);
    state.name = name;
    if (uid === state.uid) return;         // same session (maybe just a rename handled below)
    if (state.uid && state.dirty) { try { await saveNote('switching'); } catch (e) { } }
    state.uid = uid;
    $('editor').value = '';
    if (uid) { await loadNote(); await renderSnapshot(); }
    else { status('Open a session to start taking notes.'); displayMachine(''); $('snapshot').textContent = 'No session open.'; }
  }

  async function onNameChange() {
    // rename of the SAME session: keep the uid, update the title, resave so the note retitles.
    // Ignore a fire that isn't actually a new name (some props emit on subscribe).
    var nm = readName();
    if (nm === state.name) return;
    state.name = nm;
    $('session').textContent = nm || 'No session open';
    $('uid').textContent = state.uid ? '[luna:' + state.uid + ']' : '';
    if (state.uid) await saveNote('renamed');
  }

  // ---------- UI ----------
  function msg(e) { return e && e.message ? e.message : String(e); }
  function status(m) { $('status').textContent = m; }
  function paintHelper() {
    var dot = $('helper-dot');
    dot.className = 'dot ' + (state.saving ? 'busy' : state.helperOk ? 'ok' : 'off');
    $('helper-label').textContent = state.saving ? 'Saving' : state.helperOk ? 'Notes connected' : 'No helper';
  }

  function wire() {
    var splash = $('splash');
    if (splash) splash.onclick = function () { splash.style.display = 'none'; };
    var brand = document.querySelector('header .brand');
    if (brand && splash) { brand.style.cursor = 'pointer'; brand.onclick = function () { splash.style.display = 'flex'; }; }

    $('editor').addEventListener('input', scheduleSave);
    $('editor').addEventListener('blur', function () { if (state.dirty) saveNote(); });

    var fin = $('folder'); fin.value = state.folder;
    fin.addEventListener('change', async function () {
      var v = this.value.trim() || 'LUNA Sessions'; this.value = v; state.folder = v; saveFolder();
      await loadNote();
    });

    $('open').onclick = openInNotes;
    $('reload').onclick = loadNote;
    $('refresh-info').onclick = function () { renderSnapshot(); saveNote('session info'); };
    var help = $('help-btn'); if (help) help.onclick = function () { $('splash').style.display = 'flex'; };
  }

  function boot() {
    wire(); paintHelper(); status('Connecting to LUNA...');
    connect();
    setInterval(function () { if (!state.saving) pingHelper(); }, 4000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
