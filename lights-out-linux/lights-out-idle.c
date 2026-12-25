/* Lights Out idle watcher: started at login, waits until nobody has touched the computer
 * for the chosen time, then runs `lights-out --saver`. Uses a couple of MB while waiting.
 *
 * Settings: ~/.config/lights-out/settings.conf   (wait=<minutes, 0 = never>)
 * Build:    gcc -O2 -o lights-out-idle lights-out-idle.c -lX11 -lXss
 */
#include <X11/Xlib.h>
#include <X11/Xatom.h>
#include <X11/extensions/scrnsaver.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/wait.h>
#include <unistd.h>

#define DEFAULT_WAIT 5
#define SAVER "/opt/lights-out/lights-out"

static int quiet_x_error(Display *d, XErrorEvent *e) { (void)d; (void)e; return 0; }

static void config_dir(char *out, size_t n) {
  const char *x = getenv("XDG_CONFIG_HOME"), *h = getenv("HOME");
  if (x && *x) snprintf(out, n, "%s", x);
  else snprintf(out, n, "%s/.config", h ? h : "");
}

static int wait_minutes(void) {
  char dir[1000], path[1100], line[200];
  int wait = DEFAULT_WAIT;
  config_dir(dir, sizeof dir);
  snprintf(path, sizeof path, "%s/lights-out/settings.conf", dir);
  FILE *f = fopen(path, "r");
  if (!f) return wait;
  while (fgets(line, sizeof line, f))
    if (!strncmp(line, "wait=", 5)) wait = (int)atof(line + 5);
  fclose(f);
  return wait < 0 ? 0 : wait;
}

/* Runs a fixed command and returns its first line. */
static void first_line(const char *cmd, char *out, size_t n) {
  out[0] = 0;
  FILE *p = popen(cmd, "r");
  if (!p) return;
  if (!fgets(out, (int)n, p)) out[0] = 0;
  pclose(p);
}

static int says_yes(const char *bus, const char *path, const char *method, const char *arg) {
  char cmd[600], out[200];
  /* Ask only services that are already running, so that nothing gets started by the question. */
  snprintf(cmd, sizeof cmd, "timeout 3 gdbus call --session -d org.freedesktop.DBus -o /org/freedesktop/DBus "
           "-m org.freedesktop.DBus.NameHasOwner %s 2>/dev/null", bus);
  first_line(cmd, out, sizeof out);
  if (!strstr(out, "true")) return 0;
  snprintf(cmd, sizeof cmd, "timeout 3 gdbus call --session -d %s -o %s -m %s %s 2>/dev/null", bus, path, method, arg);
  first_line(cmd, out, sizeof out);
  return strstr(out, "true") != NULL;
}

/* A video, a call or a presentation has asked for the screen to stay on, or the screen is locked. */
static int desktop_busy(void) {
  char out[400];
  if (says_yes("org.gnome.SessionManager", "/org/gnome/SessionManager", "org.gnome.SessionManager.IsInhibited", "8")) return 1;
  if (says_yes("org.freedesktop.PowerManagement", "/org/freedesktop/PowerManagement/Inhibit",
               "org.freedesktop.PowerManagement.Inhibit.HasInhibit", "")) return 1;
  if (says_yes("org.cinnamon.ScreenSaver", "/org/cinnamon/ScreenSaver", "org.cinnamon.ScreenSaver.GetActive", "")) return 1;
  if (says_yes("org.mate.ScreenSaver", "/org/mate/ScreenSaver", "org.mate.ScreenSaver.GetActive", "")) return 1;
  if (says_yes("org.xfce.ScreenSaver", "/org/xfce/ScreenSaver", "org.xfce.ScreenSaver.GetActive", "")) return 1;
  first_line("timeout 3 busctl get-property org.freedesktop.login1 /org/freedesktop/login1 "
             "org.freedesktop.login1.Manager BlockInhibited 2>/dev/null", out, sizeof out);
  if (strstr(out, "idle")) return 1;
  const char *sid = getenv("XDG_SESSION_ID");
  if (!sid || !*sid) return 0;
  first_line("timeout 3 loginctl show-session \"$XDG_SESSION_ID\" -p LockedHint --value 2>/dev/null", out, sizeof out);
  if (!strncmp(out, "yes", 3)) return 1;
  first_line("timeout 3 loginctl show-session \"$XDG_SESSION_ID\" -p Active --value 2>/dev/null", out, sizeof out);
  return !strncmp(out, "no", 2);
}

/* The window in use fills the screen: a movie or a game. */
static int fullscreen_app(Display *d) {
  Atom type; int fmt, full = 0; unsigned long n, left; unsigned char *p = NULL;
  Window w = 0;
  if (XGetWindowProperty(d, DefaultRootWindow(d), XInternAtom(d, "_NET_ACTIVE_WINDOW", False), 0, 1, False,
                         XA_WINDOW, &type, &fmt, &n, &left, &p) == Success && p) {
    if (n) w = *(Window *)p;
    XFree(p);
  }
  if (!w) return 0;
  p = NULL;
  if (XGetWindowProperty(d, w, XInternAtom(d, "_NET_WM_STATE", False), 0, 32, False,
                         XA_ATOM, &type, &fmt, &n, &left, &p) == Success && p) {
    Atom want = XInternAtom(d, "_NET_WM_STATE_FULLSCREEN", False);
    for (unsigned long i = 0; i < n; i++) if (((Atom *)p)[i] == want) full = 1;
    XFree(p);
  }
  return full;
}

static double idle_seconds(Display *d, XScreenSaverInfo *info, int wayland) {
  if (wayland) { /* X only sees part of the input there; ask the desktop */
    static const char *who[] = { "org.cinnamon.Muffin", "org.gnome.Mutter" };
    static const char *obj[] = { "/org/cinnamon/Muffin", "/org/gnome/Mutter" };
    for (int i = 0; i < 2; i++) {
      char cmd[400], out[200]; unsigned long long ms = 0;
      snprintf(cmd, sizeof cmd, "timeout 3 gdbus call --session -d %s.IdleMonitor -o %s/IdleMonitor/Core "
               "-m %s.IdleMonitor.GetIdletime 2>/dev/null", who[i], obj[i], who[i]);
      first_line(cmd, out, sizeof out);
      char *q = strstr(out, "uint64 ");
      if (q) { for (q += 7; *q >= '0' && *q <= '9'; q++) ms = ms * 10 + (unsigned)(*q - '0'); return ms / 1000.0; }
    }
  }
  if (!XScreenSaverQueryInfo(d, DefaultRootWindow(d), info)) return 0;
  return info->idle / 1000.0;
}

/* Version 1.0 put its own copies in the home folder; they would start the old program. */
static void remove_old_version(void) {
  const char *h = getenv("HOME"); char p[1100], dir[1000];
  if (!h) return;
  config_dir(dir, sizeof dir);
  snprintf(p, sizeof p, "%s/autostart/lights-out-daemon.desktop", dir); unlink(p);
  snprintf(p, sizeof p, "%s/.local/share/applications/lights-out.desktop", h); unlink(p);
  snprintf(p, sizeof p, "%s/.local/bin/LightsOut.AppImage", h); unlink(p);
}

int main(void) {
  char lock[1100]; const char *run = getenv("XDG_RUNTIME_DIR"), *disp = getenv("DISPLAY");
  if (!disp) disp = "";
  const char *colon = strrchr(disp, ':'); /* ":0" and ":0.0" are the same screen */
  int len = (int)(colon ? (size_t)(colon - disp) + strcspn(colon, ".") : strlen(disp));
  snprintf(lock, sizeof lock, "%s/lights-out-idle%.*s.lock", run ? run : "/tmp", len, disp);
  int fd = open(lock, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0600);
  if (fd < 0 || flock(fd, LOCK_EX | LOCK_NB)) return 0; /* one is enough */

  Display *d = XOpenDisplay(NULL);
  int ev, err;
  if (!d || !XScreenSaverQueryExtension(d, &ev, &err)) { fprintf(stderr, "lights-out-idle: no X idle time here\n"); return 1; }
  fcntl(ConnectionNumber(d), F_SETFD, FD_CLOEXEC);
  XSetErrorHandler(quiet_x_error);
  XScreenSaverInfo *info = XScreenSaverAllocInfo();
  const char *wl = getenv("WAYLAND_DISPLAY");
  int wayland = wl && *wl, armed = 1;
  remove_old_version();
  if (system("/opt/lights-out/desktop-icon.sh >/dev/null 2>&1")) { /* only an icon */ }

  for (;;) {
    int wait = wait_minutes();
    double idle = idle_seconds(d, info, wayland), need = wait * 60.0;
    if (idle < 5) armed = 1; /* somebody was here since the last run */
    if (wait && armed && idle >= need && !fullscreen_app(d) && !desktop_busy()) {
      armed = 0;
      pid_t pid = fork();
      if (!pid) { execl(SAVER, "lights-out", "--saver", "--from-idle", (char *)NULL); _exit(127); }
      if (pid > 0) waitpid(pid, NULL, 0);
      continue;
    }
    /* sleep until it could be time, but look often enough to notice activity and new settings */
    sleep(3);
  }
}
