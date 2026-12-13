// Notes Pad helper, by EventField Audio.
//
// A tiny local bridge so the Notes Pad LUNA Add On (a sandboxed webview, which cannot
// touch Apple Notes itself) can read and write notes. It listens on 127.0.0.1:47900 and
// runs AppleScript against the Notes app. Runs at login as a launchd user agent.
//
//   GET  /health                         { ok, version }
//   GET  /note?folder=F&title=T          the note's HTML body (empty if none)
//   POST /note?folder=F&title=T  (body)  create or update that note; body is the HTML
//   POST /open?folder=F&title=T          bring Notes forward showing that note
//
// First time it controls Notes, macOS asks the user to allow Automation; they must say yes.
//
// Build: clang -O2 -arch arm64 -arch x86_64 -o notes-pad-helper notes-pad-helper.c
//
// Settings (environment): NOTES_PAD_PORT (47900), NOTES_PAD_DIR (script/support dir).

#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <signal.h>
#include <spawn.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

extern char **environ;

#ifndef NP_VERSION
#define NP_VERSION "0.1.0"
#endif

#define BODY_MAX (1024 * 1024)
#define OUT_MAX (1024 * 1024)
#define RUN_TIMEOUT_MS 20000

static int port = 47900;
static char support_dir[1024];
static char save_script[1100], read_script[1100], open_script[1100];
static volatile sig_atomic_t stopping = 0;

static void logf_(const char *fmt, ...) {
  char ts[32]; time_t now = time(NULL); struct tm tm; gmtime_r(&now, &tm);
  strftime(ts, sizeof ts, "%Y-%m-%dT%H:%M:%SZ", &tm);
  printf("%s ", ts);
  va_list ap; va_start(ap, fmt); vprintf(fmt, ap); va_end(ap);
  printf("\n"); fflush(stdout);
}

// ---------- url decode ----------
static void url_decode(const char *in, char *out, size_t cap) {
  size_t o = 0;
  for (size_t i = 0; in[i] && o + 1 < cap; i++) {
    if (in[i] == '%' && in[i + 1] && in[i + 2]) {
      int hi = in[i + 1], lo = in[i + 2];
      hi = (hi <= '9') ? hi - '0' : (hi | 0x20) - 'a' + 10;
      lo = (lo <= '9') ? lo - '0' : (lo | 0x20) - 'a' + 10;
      out[o++] = (char)((hi << 4) | lo); i += 2;
    } else if (in[i] == '+') out[o++] = ' ';
    else out[o++] = in[i];
  }
  out[o] = 0;
}

// pull a query param (raw, undecoded) from "a=1&b=2"
static bool query_param(const char *query, const char *key, char *out, size_t cap) {
  size_t kl = strlen(key);
  const char *p = query;
  while (p && *p) {
    if (!strncmp(p, key, kl) && p[kl] == '=') {
      const char *v = p + kl + 1; const char *e = strchr(v, '&');
      size_t n = e ? (size_t)(e - v) : strlen(v);
      if (n >= cap) n = cap - 1;
      memcpy(out, v, n); out[n] = 0; return true;
    }
    p = strchr(p, '&'); if (p) p++;
  }
  out[0] = 0; return false;
}

// ---------- run osascript, capture stdout ----------
static int run_osascript(const char *script, const char *a1, const char *a2, const char *a3, const char *a4, char *out, size_t outcap) {
  int po[2];
  if (pipe(po)) return -1;
  const char *argv[9]; int n = 0;
  argv[n++] = "/usr/bin/osascript";
  argv[n++] = script;
  if (a1) argv[n++] = a1;
  if (a2) argv[n++] = a2;
  if (a3) argv[n++] = a3;
  if (a4) argv[n++] = a4;
  argv[n] = NULL;

  posix_spawn_file_actions_t fa;
  posix_spawn_file_actions_init(&fa);
  posix_spawn_file_actions_addopen(&fa, 0, "/dev/null", O_RDONLY, 0);
  posix_spawn_file_actions_adddup2(&fa, po[1], 1);
  posix_spawn_file_actions_adddup2(&fa, po[1], 2);
  posix_spawn_file_actions_addclose(&fa, po[0]);
  pid_t pid;
  int rc = posix_spawn(&pid, argv[0], &fa, NULL, (char *const *)argv, environ);
  posix_spawn_file_actions_destroy(&fa);
  close(po[1]);
  if (rc) { close(po[0]); return -1; }

  size_t got = 0;
  struct pollfd pf = { po[0], POLLIN, 0 };
  long long deadline = (long long)time(NULL) * 1000 + RUN_TIMEOUT_MS;
  for (;;) {
    long ms = (long)(deadline - (long long)time(NULL) * 1000);
    if (ms <= 0) break;
    int pr = poll(&pf, 1, ms > 1000 ? 1000 : (int)ms);
    if (pr > 0) {
      ssize_t r = read(po[0], out + got, (outcap - 1) - got);
      if (r > 0) { got += (size_t)r; if (got >= outcap - 1) break; }
      else if (r == 0) break;
    }
    int st; if (waitpid(pid, &st, WNOHANG) == pid) {
      ssize_t r; while ((r = read(po[0], out + got, (outcap - 1) - got)) > 0) { got += (size_t)r; if (got >= outcap - 1) break; }
      out[got] = 0; close(po[0]);
      return WIFEXITED(st) ? WEXITSTATUS(st) : -1;
    }
  }
  out[got] = 0; close(po[0]);
  int st; waitpid(pid, &st, WNOHANG);
  return 0;
}

// ---------- http replies ----------
static void send_all(int c, const char *s, size_t n) {
  size_t o = 0; while (o < n) { ssize_t w = write(c, s + o, n - o); if (w <= 0) break; o += (size_t)w; }
}
static void reply(int c, const char *origin, int code, const char *status, const char *ctype, const char *body, size_t blen) {
  char head[1024];
  int hn = snprintf(head, sizeof head,
    "HTTP/1.1 %d %s\r\n"
    "Content-Type: %s\r\n"
    "Content-Length: %zu\r\n"
    "Access-Control-Allow-Origin: %s\r\n"
    "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
    "Access-Control-Allow-Headers: Content-Type\r\n"
    "Cache-Control: no-store\r\n"
    "Connection: close\r\n\r\n",
    code, status, ctype, blen, origin && origin[0] ? origin : "*");
  send_all(c, head, (size_t)hn);
  if (body && blen) send_all(c, body, blen);
}

static void handle(int c) {
  static char buf[BODY_MAX + 8192];
  size_t total = 0; ssize_t r;
  // read until we have headers
  size_t header_end = 0;
  while (total < sizeof buf - 1) {
    r = read(c, buf + total, sizeof buf - 1 - total);
    if (r <= 0) break;
    total += (size_t)r; buf[total] = 0;
    char *he = strstr(buf, "\r\n\r\n");
    if (he) { header_end = (size_t)(he - buf) + 4; break; }
  }
  if (!header_end) { close(c); return; }

  // request line
  char method[8] = {0}, rawpath[2048] = {0};
  sscanf(buf, "%7s %2047s", method, rawpath);

  // Origin header (reflect for CORS)
  char origin[512] = {0};
  { char *o = strcasestr(buf, "\norigin:"); if (o) { o += 8; while (*o == ' ') o++; char *e = strpbrk(o, "\r\n"); size_t n = e ? (size_t)(e - o) : 0; if (n >= sizeof origin) n = sizeof origin - 1; memcpy(origin, o, n); origin[n] = 0; } }

  // Content-Length + the rest of the body
  size_t clen = 0;
  { char *cl = strcasestr(buf, "\ncontent-length:"); if (cl) clen = (size_t)strtoul(cl + 16, NULL, 10); }
  if (clen > BODY_MAX) clen = BODY_MAX;
  size_t have_body = total - header_end;
  while (have_body < clen && total < sizeof buf - 1) {
    r = read(c, buf + total, sizeof buf - 1 - total);
    if (r <= 0) break; total += (size_t)r; have_body = total - header_end;
  }
  char *body = buf + header_end;
  size_t body_len = have_body < clen ? have_body : clen;

  // split path / query
  char path[1024] = {0}, query[1536] = {0};
  { char *q = strchr(rawpath, '?'); if (q) { size_t pn = (size_t)(q - rawpath); if (pn >= sizeof path) pn = sizeof path - 1; memcpy(path, rawpath, pn); path[pn] = 0; snprintf(query, sizeof query, "%s", q + 1); } else snprintf(path, sizeof path, "%s", rawpath); }

  if (!strcmp(method, "OPTIONS")) { reply(c, origin, 204, "No Content", "text/plain", "", 0); close(c); return; }

  if (!strcmp(path, "/health")) {
    char b[128]; int n = snprintf(b, sizeof b, "{\"ok\":true,\"version\":\"%s\"}", NP_VERSION);
    reply(c, origin, 200, "OK", "application/json", b, (size_t)n); close(c); return;
  }

  // decode folder, title, uid -> marker
  char fraw[1024] = {0}, traw[1024] = {0}, uraw[1024] = {0}, folder[1024] = {0}, title[1024] = {0}, uid[1024] = {0};
  query_param(query, "folder", fraw, sizeof fraw); url_decode(fraw, folder, sizeof folder);
  query_param(query, "title", traw, sizeof traw); url_decode(traw, title, sizeof title);
  query_param(query, "uid", uraw, sizeof uraw); url_decode(uraw, uid, sizeof uid);
  if (!folder[0]) snprintf(folder, sizeof folder, "LUNA Sessions");
  // marker the note body carries; empty when no uid (scripts then fall back to matching by title)
  char marker[1100] = {0};
  if (uid[0]) snprintf(marker, sizeof marker, "[luna:%s]", uid);

  static char out[OUT_MAX];

  if (!strcmp(path, "/note") && !strcmp(method, "GET")) {
    if (!title[0] && !marker[0]) { reply(c, origin, 400, "Bad Request", "text/plain", "no key", 6); close(c); return; }
    int rc = run_osascript(read_script, folder, title, marker, NULL, out, sizeof out);
    if (rc != 0) { reply(c, origin, 500, "Error", "text/plain", out, strlen(out)); close(c); return; }
    // osascript appends a trailing newline to the returned value; trim one
    size_t n = strlen(out); if (n && out[n - 1] == '\n') out[--n] = 0;
    reply(c, origin, 200, "OK", "text/html; charset=utf-8", out, n); close(c); return;
  }

  if (!strcmp(path, "/note") && !strcmp(method, "POST")) {
    if (!title[0] && !marker[0]) { reply(c, origin, 400, "Bad Request", "text/plain", "no key", 6); close(c); return; }
    // write body to a temp file, hand its path to AppleScript
    char tmp[1200]; snprintf(tmp, sizeof tmp, "%s/.body.tmp", support_dir);
    int fd = open(tmp, O_WRONLY | O_CREAT | O_TRUNC, 0600);
    if (fd < 0) { reply(c, origin, 500, "Error", "text/plain", "tmp", 3); close(c); return; }
    send_all(fd, body, body_len); close(fd);
    int rc = run_osascript(save_script, folder, title, tmp, marker, out, sizeof out);
    unlink(tmp);
    if (rc != 0) { reply(c, origin, 500, "Error", "text/plain", out, strlen(out)); close(c); return; }
    reply(c, origin, 200, "OK", "application/json", "{\"ok\":true}", 11); close(c); return;
  }

  if (!strcmp(path, "/open") && !strcmp(method, "POST")) {
    if (!title[0] && !marker[0]) { reply(c, origin, 400, "Bad Request", "text/plain", "no key", 6); close(c); return; }
    run_osascript(open_script, folder, title, marker, NULL, out, sizeof out);
    reply(c, origin, 200, "OK", "application/json", "{\"ok\":true}", 11); close(c); return;
  }

  reply(c, origin, 404, "Not Found", "text/plain", "not found", 9); close(c);
}

// ---------- scripts on disk ----------
static void write_file(const char *path, const char *content) {
  int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
  if (fd < 0) return; send_all(fd, content, strlen(content)); close(fd);
}
static void write_scripts(void) {
  // The note is identified by the [luna:<uid>] marker in its body. noteName is a
  // fallback (and the title new notes get from their body's first line anyway).
  write_file(save_script,
    "on run argv\n"
    "  set folderName to item 1 of argv\n"
    "  set noteName to item 2 of argv\n"
    "  set bodyFile to item 3 of argv\n"
    "  set marker to item 4 of argv\n"
    "  set theBody to (do shell script \"cat \" & quoted form of bodyFile)\n"
    "  tell application \"Notes\"\n"
    "    if not (exists folder folderName) then make new folder with properties {name:folderName}\n"
    "    set f to folder folderName\n"
    "    if marker is not \"\" then\n"
    "      set matches to (notes of f whose body contains marker)\n"
    "    else\n"
    "      set matches to (notes of f whose name is noteName)\n"
    "    end if\n"
    "    if (count of matches) > 0 then\n"
    "      set body of (item 1 of matches) to theBody\n"
    "    else\n"
    "      make new note at f with properties {body:theBody}\n"
    "    end if\n"
    "  end tell\n"
    "  return \"ok\"\n"
    "end run\n");
  write_file(read_script,
    "on run argv\n"
    "  set folderName to item 1 of argv\n"
    "  set noteName to item 2 of argv\n"
    "  set marker to item 3 of argv\n"
    "  tell application \"Notes\"\n"
    "    if not (exists folder folderName) then return \"\"\n"
    "    set f to folder folderName\n"
    "    if marker is not \"\" then\n"
    "      set matches to (notes of f whose body contains marker)\n"
    "    else\n"
    "      set matches to (notes of f whose name is noteName)\n"
    "    end if\n"
    "    if (count of matches) > 0 then return (body of (item 1 of matches))\n"
    "    return \"\"\n"
    "  end tell\n"
    "end run\n");
  write_file(open_script,
    "on run argv\n"
    "  set folderName to item 1 of argv\n"
    "  set noteName to item 2 of argv\n"
    "  set marker to item 3 of argv\n"
    "  tell application \"Notes\"\n"
    "    activate\n"
    "    if (exists folder folderName) then\n"
    "      set f to folder folderName\n"
    "      if marker is not \"\" then\n"
    "        set matches to (notes of f whose body contains marker)\n"
    "      else\n"
    "        set matches to (notes of f whose name is noteName)\n"
    "      end if\n"
    "      if (count of matches) > 0 then show (item 1 of matches)\n"
    "    end if\n"
    "  end tell\n"
    "end run\n");
}

static void on_signal(int s) { (void)s; stopping = 1; }

int main(void) {
  signal(SIGPIPE, SIG_IGN);
  struct sigaction sa; memset(&sa, 0, sizeof sa); sa.sa_handler = on_signal;
  sigaction(SIGTERM, &sa, NULL); sigaction(SIGINT, &sa, NULL);

  const char *p = getenv("NOTES_PAD_PORT"); if (p && *p) port = atoi(p);
  const char *d = getenv("NOTES_PAD_DIR");
  if (d && *d) snprintf(support_dir, sizeof support_dir, "%s", d);
  else { const char *home = getenv("HOME"); snprintf(support_dir, sizeof support_dir, "%s/Library/Application Support/EventField Audio/Notes Pad", home ? home : "/tmp"); }
  mkdir(support_dir, 0755); // parent may already exist; best effort
  { char parent[1024]; const char *home = getenv("HOME"); snprintf(parent, sizeof parent, "%s/Library/Application Support/EventField Audio", home ? home : "/tmp"); mkdir(parent, 0755); mkdir(support_dir, 0755); }
  snprintf(save_script, sizeof save_script, "%s/save.applescript", support_dir);
  snprintf(read_script, sizeof read_script, "%s/read.applescript", support_dir);
  snprintf(open_script, sizeof open_script, "%s/open.applescript", support_dir);
  write_scripts();

  int ls = socket(AF_INET, SOCK_STREAM, 0);
  int one = 1; setsockopt(ls, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
  struct sockaddr_in a; memset(&a, 0, sizeof a);
  a.sin_family = AF_INET; a.sin_port = htons((uint16_t)port);
  a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  if (bind(ls, (struct sockaddr *)&a, sizeof a) || listen(ls, 16)) {
    logf_("Notes Pad helper: cannot bind 127.0.0.1:%d (%s)", port, strerror(errno));
    return 1;
  }
  logf_("Notes Pad helper %s on http://127.0.0.1:%d", NP_VERSION, port);
  while (!stopping) {
    int c = accept(ls, NULL, NULL);
    if (c < 0) { if (errno == EINTR) continue; break; }
    handle(c);
  }
  logf_("Notes Pad helper stopping");
  return 0;
}
