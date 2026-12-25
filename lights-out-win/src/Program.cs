// Lights Out — Windows host for the screensaver gallery.
// One file works as a normal program (no arguments: opens the control panel)
// and as a Windows screensaver when renamed to .scr (/s run, /c settings, /p preview).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

static class Program
{
    public static readonly string Root = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "LightsOut");

    // Each version has its own page folder, so an older copy that is still open cannot hold on to the page of a newer one.
    public static readonly string PageDir = Path.Combine(Root, "app-" + Updater.Mine.ToString(3));

    static readonly string[] Payload = {
        "index.html",
        "Microsoft.Web.WebView2.Core.dll",
        "Microsoft.Web.WebView2.WinForms.dll",
        "WebView2Loader.dll"
    };

    [STAThread]
    static void Main(string[] args)
    {
        string mode = "config";
        IntPtr previewParent = IntPtr.Zero;
        if (args.Length > 0)
        {
            string a = args[0].Trim().ToLowerInvariant();
            if (a.StartsWith("/s") || a.StartsWith("-s")) mode = "saver";
            else if (a.StartsWith("/p") || a.StartsWith("-p"))
            {
                // Windows passes the preview pane's window handle as "/p 1234" or "/p:1234".
                string num = a.Length > 2 ? a.Substring(2).Trim(':', ' ') : (args.Length > 1 ? args[1] : "");
                long h;
                if (!long.TryParse(num, out h) || h == 0) return;
                previewParent = new IntPtr(h);
                mode = "preview";
            }
        }

        if (mode == "config") Updater.CleanUp();

        try { Extract(); }
        catch (Exception ex)
        {
            if (mode != "saver") MessageBox.Show("Lights Out could not unpack its files:\n" + ex.Message, "Lights Out");
            return;
        }

        AppDomain.CurrentDomain.AssemblyResolve += delegate(object s, ResolveEventArgs e)
        {
            string p = Path.Combine(Root, "bin", new AssemblyName(e.Name).Name + ".dll");
            return File.Exists(p) ? Assembly.LoadFrom(p) : null;
        };

        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        if (mode == "preview") LaunchPreview(previewParent);
        else Launch(mode == "saver");
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    static void LaunchPreview(IntPtr parent)
    {
        Application.Run(new HostForm(parent));
    }

    // Unpack the page and the WebView2 libraries embedded in this exe.
    static void Extract()
    {
        Directory.CreateDirectory(Path.Combine(Root, "bin"));
        Directory.CreateDirectory(PageDir);
        Assembly me = Assembly.GetExecutingAssembly();
        foreach (string name in Payload)
        {
            string dest = Path.Combine(name == "index.html" ? PageDir : Path.Combine(Root, "bin"), name);
            using (Stream src = me.GetManifestResourceStream(name))
            {
                if (src == null) throw new Exception("missing resource " + name);
                if (File.Exists(dest) && new FileInfo(dest).Length == src.Length && name != "index.html") continue;
                try
                {
                    using (FileStream fs = File.Create(dest)) src.CopyTo(fs);
                }
                catch (IOException)
                {
                    if (!File.Exists(dest)) throw; // locked by another running copy: keep the existing file
                }
            }
        }
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    static void Launch(bool saver)
    {
        if (!saver)
        {
            Application.Run(new HostForm(false, Rectangle.Empty, false));
            return;
        }
        // One window per monitor; only the primary one plays sound.
        HostForm main = null;
        List<HostForm> others = new List<HostForm>();
        foreach (Screen sc in Screen.AllScreens)
        {
            HostForm f = new HostForm(true, sc.Bounds, !sc.Primary);
            if (sc.Primary) main = f; else others.Add(f);
        }
        if (main == null) { main = others[0]; others.RemoveAt(0); }
        foreach (HostForm f in others) f.Show();
        Application.Run(main);
    }
}

// Looks for a newer release on GitHub and swaps the new file in. A running program cannot be
// overwritten but it can be renamed, so the old file steps aside until the next start.
static class Updater
{
    const string Latest = "https://api.github.com/repos/devliquid/lights-out/releases/latest";
    static string url, sha, version;

    static WebClient Client()
    {
        ServicePointManager.SecurityProtocol |= (SecurityProtocolType)3072; // TLS 1.2
        WebClient c = new WebClient();
        c.Headers[HttpRequestHeader.UserAgent] = "LightsOut";
        return c;
    }

    static string Self { get { return Application.ExecutablePath; } }

    public static Version Mine { get { return Assembly.GetExecutingAssembly().GetName().Version; } }

    // Returns the newer version, "" when this is the latest, or null when the check did not work (offline, for example).
    public static string Check()
    {
        try
        {
            string json;
            using (WebClient c = Client()) json = Encoding.UTF8.GetString(c.DownloadData(Latest));
            var rel = (Dictionary<string, object>)new JavaScriptSerializer().DeserializeObject(json);
            string v = ((string)rel["tag_name"]).TrimStart('v');
            if (!Regex.IsMatch(v, @"^\d+\.\d+\.\d+$")) return null;
            if (new Version(v + ".0") <= Mine) return "";
            foreach (Dictionary<string, object> a in (object[])rel["assets"])
            {
                string digest = a.ContainsKey("digest") ? a["digest"] as string : null;
                if ((string)a["name"] != "LightsOut.exe" || digest == null || !Regex.IsMatch(digest, "^sha256:[0-9a-f]{64}$")) continue;
                url = (string)a["browser_download_url"];
                sha = digest.Substring(7);
                version = v;
                return v;
            }
        }
        catch { }
        return null;
    }

    // Returns null when the new version has been started, or the reason it did not work.
    public static string Install()
    {
        if (url == null) return "No update found.";
        try
        {
            byte[] data;
            using (WebClient c = Client()) data = c.DownloadData(url);
            using (SHA256 h = SHA256.Create())
                if (BitConverter.ToString(h.ComputeHash(data)).Replace("-", "").ToLowerInvariant() != sha)
                    return "The download was damaged. Please try again.";

            // LightsOut.exe and LightsOut.scr are the same program: also update the one Windows uses as screensaver.
            Swap(Self, data);
            string scr = InstalledSaver();
            if (scr != null) try { Swap(scr, data); } catch { }

            ProcessStartInfo p = new ProcessStartInfo(Self);
            p.UseShellExecute = false; // a .scr opened through the shell would start the screensaver
            Process.Start(p);
            return null;
        }
        catch (UnauthorizedAccessException) { return "Windows does not allow changes in this folder."; }
        catch (Exception ex) { return "The update did not work: " + ex.Message; }
    }

    static void Swap(string file, byte[] data)
    {
        string fresh = file + ".new", old = file + ".old";
        File.WriteAllBytes(fresh, data);
        try
        {
            if (File.Exists(old)) File.Delete(old);
            File.Move(file, old);
            try { File.Move(fresh, file); }
            catch { File.Move(old, file); throw; }
        }
        catch { try { File.Delete(fresh); } catch { } throw; }
    }

    static string InstalledSaver()
    {
        try
        {
            string p = Registry.GetValue(@"HKEY_CURRENT_USER\Control Panel\Desktop", "SCRNSAVE.EXE", null) as string;
            if (string.IsNullOrEmpty(p) || !File.Exists(p)) return null;
            string full = Path.GetFullPath(p); // also turns an 8.3 name into the long one
            if (string.Equals(full, Self, StringComparison.OrdinalIgnoreCase)) return null;
            return FileVersionInfo.GetVersionInfo(full).ProductName == "Lights Out" // versions before 1.2 had no product name
                || Path.GetFileName(full).Equals("LightsOut.scr", StringComparison.OrdinalIgnoreCase) ? full : null;
        }
        catch { return null; }
    }

    // The previous version may still be closing, so failing to delete it is fine: next time then.
    public static void CleanUp()
    {
        foreach (string f in new string[] { Self, InstalledSaver() })
            if (f != null) try { File.Delete(f + ".old"); } catch { }
    }
}

class HostForm : Form
{
    static Task<Microsoft.Web.WebView2.Core.CoreWebView2Environment> envTask;

    readonly bool saver, mute, preview;
    readonly IntPtr previewParent;

    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern IntPtr SetParent(IntPtr child, IntPtr parent);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern int SetWindowLong(IntPtr h, int idx, int val);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int idx);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT r);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr h);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool MoveWindow(IntPtr h, int x, int y, int w, int hh, bool repaint);
    struct RECT { public int L, T, R, B; }

    // Preview mode: a borderless child window living inside the Screen Saver Settings preview box.
    public HostForm(IntPtr parent) : this(true, Rectangle.Empty, true, true, parent) { }

    public HostForm(bool saver, Rectangle bounds, bool mute) : this(saver, bounds, mute, false, IntPtr.Zero) { }
    readonly Microsoft.Web.WebView2.WinForms.WebView2 wv;
    readonly System.Windows.Forms.Timer guard = new System.Windows.Forms.Timer();
    readonly DateTime opened = DateTime.Now;
    Point? mouseStart;
    Rectangle restore;
    FormBorderStyle restoreStyle;

    HostForm(bool saver, Rectangle bounds, bool mute, bool preview, IntPtr parent)
    {
        this.saver = saver;
        this.mute = mute;
        this.preview = preview;
        this.previewParent = parent;
        Text = "Lights Out Control Panel";
        try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

        Color bg = saver ? Color.Black : Color.FromArgb(14, 107, 107);
        BackColor = bg;
        if (saver)
        {
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            Bounds = bounds;
            TopMost = true;
            ShowInTaskbar = false;
        }
        else
        {
            StartPosition = FormStartPosition.CenterScreen;
            Size = new Size(1060, 900);
            MinimumSize = new Size(480, 400);
        }

        wv = new Microsoft.Web.WebView2.WinForms.WebView2();
        wv.Dock = DockStyle.Fill;
        wv.DefaultBackgroundColor = bg;
        Controls.Add(wv);

        Load += async delegate { await Init(); };

        if (preview)
        {
            ShowInTaskbar = false;
            TopMost = false;
            StartPosition = FormStartPosition.Manual;
            Location = new Point(-32000, -32000); // stay off-screen until docked into the preview box
            Load += delegate
            {
                const int GWL_STYLE = -16, WS_CHILD = 0x40000000, WS_POPUP = unchecked((int)0x80000000);
                SetParent(Handle, previewParent);
                SetWindowLong(Handle, GWL_STYLE, (GetWindowLong(Handle, GWL_STYLE) | WS_CHILD) & ~WS_POPUP);
                RECT pr; GetClientRect(previewParent, out pr);
                MoveWindow(Handle, 0, 0, Math.Max(1, pr.R - pr.L), Math.Max(1, pr.B - pr.T), true);
            };
            // Close when the Settings dialog closes or switches to another screensaver.
            guard.Interval = 500;
            guard.Tick += delegate
            {
                if (!IsWindow(previewParent) || !IsWindowVisible(previewParent) || (IsHandleCreated && GetParent(Handle) != previewParent))
                    Environment.Exit(0);
            };
            // Destroying the preview box destroys this child window too; that is the normal signal to quit.
            HandleDestroyed += delegate { Environment.Exit(0); };
            guard.Start();
        }
        else if (saver)
        {
            Cursor.Hide();
            // Safety net: exit on mouse movement even if the page never loads.
            guard.Interval = 100;
            guard.Tick += delegate
            {
                if ((DateTime.Now - opened).TotalMilliseconds < 1000) return;
                Point p = Cursor.Position;
                if (mouseStart == null) { mouseStart = p; return; }
                int dx = p.X - mouseStart.Value.X, dy = p.Y - mouseStart.Value.Y;
                if (dx * dx + dy * dy > 144) Application.Exit();
            };
            guard.Start();
        }
    }

    async Task Init()
    {
        try
        {
            Microsoft.Web.WebView2.Core.CoreWebView2Environment.SetLoaderDllFolderPath(Path.Combine(Program.Root, "bin"));
            if (envTask == null)
            {
                var opts = new Microsoft.Web.WebView2.Core.CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required");
                envTask = Microsoft.Web.WebView2.Core.CoreWebView2Environment.CreateAsync(null, Path.Combine(Program.Root, "data"), opts);
            }
            await wv.EnsureCoreWebView2Async(await envTask);
            var cw = wv.CoreWebView2;
            cw.SetVirtualHostNameToFolderMapping("lightsout.local", Program.PageDir,
                Microsoft.Web.WebView2.Core.CoreWebView2HostResourceAccessKind.Allow);
            cw.Settings.AreDefaultContextMenusEnabled = false;
            cw.Settings.AreDevToolsEnabled = false;
            cw.Settings.IsStatusBarEnabled = false;
            cw.Settings.IsZoomControlEnabled = false;
            cw.WebMessageReceived += delegate(object s, Microsoft.Web.WebView2.Core.CoreWebView2WebMessageReceivedEventArgs e)
            {
                string msg = e.TryGetWebMessageAsString();
                if (msg == "exit" && !preview) Application.Exit();
                else if (msg == "update" && !saver) InstallUpdate();
                else if (msg == "check" && !saver) CheckForUpdate();
            };
            cw.ContainsFullScreenElementChanged += delegate { SetFull(cw.ContainsFullScreenElement); };
            cw.NewWindowRequested += delegate(object s, Microsoft.Web.WebView2.Core.CoreWebView2NewWindowRequestedEventArgs e)
            {
                e.Handled = true;
                try { System.Diagnostics.Process.Start(e.Uri); } catch { }
            };
            cw.NavigationCompleted += delegate(object s, Microsoft.Web.WebView2.Core.CoreWebView2NavigationCompletedEventArgs e)
            {
                if (!e.IsSuccess && saver) { Log("navigation failed: " + e.WebErrorStatus); Application.Exit(); }
                else if (e.IsSuccess && !saver)
                {
                    cw.PostWebMessageAsString("version:" + Updater.Mine.ToString(3));
                    CheckForUpdate();
                }
            };
            string q = "?v=" + Updater.Mine.ToString(3) + (saver ? "&mode=saver" + (mute ? "&mute=1" : "") + (preview ? "&preview=1" : "") : ""); // v: no stale cached page after an update
            cw.Navigate("https://lightsout.local/index.html" + q);
            if (!preview) wv.Focus();
        }
        catch (Exception ex)
        {
            Log("init failed: " + ex);
            if (saver) { Application.Exit(); return; }
            MessageBox.Show("Lights Out needs the Microsoft Edge WebView2 Runtime, which is built into Windows 11.\n\n" + ex.Message, "Lights Out");
            Close();
        }
    }

    async void CheckForUpdate()
    {
        string v = await Task.Run(() => Updater.Check());
        if (!IsDisposed) wv.CoreWebView2.PostWebMessageAsString(v == null ? "offline:" : v == "" ? "latest:" : "update:" + v);
    }

    async void InstallUpdate()
    {
        string why = await Task.Run(() => Updater.Install());
        if (why == null) { Application.Exit(); return; }
        Log("update failed: " + why);
        if (!IsDisposed) wv.CoreWebView2.PostWebMessageAsString("update-failed:" + why);
    }

    // In the control panel, the page's Start button asks for fullscreen; mirror that on the window.
    void SetFull(bool full)
    {
        if (saver) return;
        if (full)
        {
            restore = Bounds;
            restoreStyle = FormBorderStyle;
            FormBorderStyle = FormBorderStyle.None;
            WindowState = FormWindowState.Normal;
            Bounds = Screen.FromControl(this).Bounds;
            TopMost = true;
            Cursor.Hide();
        }
        else
        {
            TopMost = false;
            FormBorderStyle = restoreStyle;
            Bounds = restore;
            Cursor.Show();
        }
    }

    static void Log(string msg)
    {
        try { File.AppendAllText(Path.Combine(Program.Root, "error.log"), DateTime.Now.ToString("s") + "  " + msg + Environment.NewLine); } catch { }
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        guard.Stop();
        if (saver && !preview) Cursor.Show();
        base.OnFormClosed(e);
    }
}
