// Lights Out — Windows host for the screensaver gallery.
// One file works as a normal program (no arguments: opens the control panel)
// and as a Windows screensaver when renamed to .scr (/s run, /c settings, /p preview).
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Threading.Tasks;
using System.Windows.Forms;

static class Program
{
    public static readonly string Root = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "LightsOut");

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
        Directory.CreateDirectory(Path.Combine(Root, "app"));
        Assembly me = Assembly.GetExecutingAssembly();
        foreach (string name in Payload)
        {
            string dest = Path.Combine(Root, name == "index.html" ? "app" : "bin", name);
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
    readonly Timer guard = new Timer();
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
            cw.SetVirtualHostNameToFolderMapping("lightsout.local", Path.Combine(Program.Root, "app"),
                Microsoft.Web.WebView2.Core.CoreWebView2HostResourceAccessKind.Allow);
            cw.Settings.AreDefaultContextMenusEnabled = false;
            cw.Settings.AreDevToolsEnabled = false;
            cw.Settings.IsStatusBarEnabled = false;
            cw.Settings.IsZoomControlEnabled = false;
            cw.WebMessageReceived += delegate(object s, Microsoft.Web.WebView2.Core.CoreWebView2WebMessageReceivedEventArgs e)
            {
                if (e.TryGetWebMessageAsString() == "exit" && !preview) Application.Exit();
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
            };
            string q = saver ? "?mode=saver" + (mute ? "&mute=1" : "") + (preview ? "&preview=1" : "") : "";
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
