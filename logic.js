/*
 * Notes Pad - logic.js
 * Pure conversions between the editor's plain text and the Apple Notes HTML body.
 *
 * The note body has three parts:
 *   1. a title line (bold) = the session name, so the Notes title matches the session
 *   2. the user's own notes
 *   3. a machine block: a "----------" separator, an auto session snapshot, and a
 *      hidden [luna:<sessionPackageUid>] marker the helper matches on.
 * The editor only ever shows part 2.
 */
(function () {
  'use strict';
  var SEP = '----------'; // exactly ten hyphens, on its own line, divides user text from machine block

  function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function lineDiv(line) {
    return line === '' ? '<div><br></div>' : '<div>' + escapeHtml(line) + '</div>';
  }

  // Build the full Apple Notes body.
  //   sessionName : the session name (becomes the bold title line)
  //   userText    : the user's notes (plain text, may be empty)
  //   machineText : the auto block (snapshot + marker) as plain text, or '' for none
  function textToHtml(sessionName, userText, machineText) {
    var html = '<div><b>' + escapeHtml(sessionName) + '</b></div>';
    var lines = String(userText == null ? '' : userText).split('\n');
    for (var i = 0; i < lines.length; i++) html += lineDiv(lines[i]);
    if (machineText && machineText.length) {
      html += lineDiv(SEP);
      var m = String(machineText).split('\n');
      for (var j = 0; j < m.length; j++) html += lineDiv(m[j]);
    }
    return html;
  }

  // Render a Notes HTML body to text the way a browser lays it out. Apple Notes
  // rewrites our HTML when it stores it (extra wrappers, blank paragraphs), so we
  // use innerText rather than counting tags, which avoids miscounting blank lines.
  function bodyToText(html) {
    if (typeof document !== 'undefined' && document.body) {
      var el = document.createElement('div');
      el.style.cssText = 'position:absolute;left:-99999px;top:0;white-space:pre-wrap;';
      el.innerHTML = String(html);
      document.body.appendChild(el);
      var t = el.innerText;
      document.body.removeChild(el);
      if (t != null) return t;
    }
    return String(html)
      .replace(/<\s*br\s*\/?>/gi, '\n')
      .replace(/<\/\s*(div|p|h[1-6]|li|tr)\s*>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
  }

  // Apple Notes HTML -> the user's notes only: drop the title line and everything
  // from the SEP onward, then normalise blank lines so reloading is stable
  // (strip leading/trailing blanks, collapse any run of blank lines to a single one).
  function htmlToText(html) {
    if (!html) return '';
    var lines = bodyToText(html).replace(/\r\n?/g, '\n').split('\n');
    // strip leading blanks, drop the title line, strip leading blanks again
    while (lines.length && lines[0].trim() === '') lines.shift();
    if (lines.length) lines.shift();
    while (lines.length && lines[0].trim() === '') lines.shift();
    // cut at the machine-block separator
    var cut = lines.length;
    for (var i = 0; i < lines.length; i++) { if (lines[i].trim() === SEP) { cut = i; break; } }
    lines = lines.slice(0, cut);
    // collapse runs of blank lines to one, drop trailing blanks
    var out = [], prevBlank = false;
    for (var j = 0; j < lines.length; j++) {
      if (lines[j].trim() === '') { if (!out.length || prevBlank) continue; out.push(''); prevBlank = true; }
      else { out.push(lines[j]); prevBlank = false; }
    }
    while (out.length && out[out.length - 1].trim() === '') out.pop();
    return out.join('\n');
  }

  function safeTitle(name) {
    return String(name || 'Untitled session').replace(/\s*\n\s*/g, ' ').trim() || 'Untitled session';
  }

  globalThis.NotesPad = {
    SEP: SEP,
    escapeHtml: escapeHtml,
    textToHtml: textToHtml,
    htmlToText: htmlToText,
    safeTitle: safeTitle
  };
})();
