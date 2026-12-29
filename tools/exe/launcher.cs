// language: C#, file: tools/exe/launcher.cs - KaliCode portable launcher (win-x64, .NET Framework 4.x)
// Built by tools/exe/build.ps1 with:
//   csc /target:winexe /resource:payload.zip,KaliCode.payload.zip ...
// The exe carries the whole runtime as an embedded zip (node.exe + engine/ + app/ui/ + bin/).
// First run extracts it to %LOCALAPPDATA%\KaliCode\runtime, then starts `node engine/kalicode.mjs up`
// through cmd (logs to %LOCALAPPDATA%\KaliCode\logs\engine-stdout.log), waits for /api/state on
// http://127.0.0.1:47800 and opens the UI in an Edge app window. Env overrides: KALICODE_URL
// (engine URL), KALICODE_NO_BROWSER=1 (test hook: skip the window).
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("KaliCode")]
[assembly: AssemblyProduct("KaliCode")]
[assembly: AssemblyDescription("KaliCode portable launcher - modded OpenCode shell, limit bypass, Auto JB, RE kit")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

static class KaliCodeLauncher
{
    const string DefaultUrl = "http://127.0.0.1:47800";
    const string ResourceName = "KaliCode.payload.zip";

    [STAThread]
    static int Main(string[] args)
    {
        try
        {
            string url = (Environment.GetEnvironmentVariable("KALICODE_URL") ?? "").Trim().TrimEnd('/');
            if (url.Length == 0) url = DefaultUrl;

            string baseDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "KaliCode");
            Directory.CreateDirectory(baseDir);
            string stamp = Assembly.GetExecutingAssembly().ManifestModule.ModuleVersionId.ToString("N");
            // Installed layout (Inno Setup copy): node.exe + engine\ sit beside the exe, use them as-is.
            // Portable layout (embedded resource): extract the carried zip into %LOCALAPPDATA%\KaliCode\runtime.
            string runtime = LocalRuntime();
            if (runtime == null) runtime = EnsureRuntime(baseDir, stamp);

            bool headless = Environment.GetEnvironmentVariable("KALICODE_NO_BROWSER") == "1";
            // Desktop app first: if Electron ships with the runtime, start the native window
            // (app\main.cjs ensures the engine itself); browser/Edge is only the fallback.
            string appDir = Path.Combine(runtime, "app");
            string electron = Path.Combine(appDir, "node_modules", "electron", "dist", "electron.exe");
            if (!headless && File.Exists(electron) && File.Exists(Path.Combine(appDir, "main.cjs")))
            {
                var ep = new ProcessStartInfo(electron, "\"" + appDir + "\"");
                ep.WorkingDirectory = runtime;
                ep.UseShellExecute = false;
                Process.Start(ep);
                return 0;
            }

            bool up = EngineUp(url);
            if (!up)
            {
                string logDir = Path.Combine(baseDir, "logs");
                Directory.CreateDirectory(logDir);
                string node = Path.Combine(runtime, "node.exe");
                string entry = Path.Combine(runtime, "engine", "kalicode.mjs");
                // Per-port log files: cmd >> opens without write sharing, so a second engine (test port)
                // must not reuse the log handles the live instance's cmd holds.
                int port = 47800;
                try { port = new Uri(url).Port; } catch { }
                string outLog = Path.Combine(logDir, "engine-" + port + "-stdout.log");
                string errLog = Path.Combine(logDir, "engine-" + port + "-stderr.log");
                // cmd gives the hidden node child valid file handles for stdout/stderr (no console, no pipe).
                string cmdArgs = "/c \"\"" + node + "\" \"" + entry + "\" up >> \"" + outLog + "\" 2>> \"" + errLog + "\"\"";
                var psi = new ProcessStartInfo("cmd.exe", cmdArgs);
                psi.WorkingDirectory = runtime;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                Process.Start(psi);
                for (int i = 0; i < 240 && !up; i++) { Thread.Sleep(250); up = EngineUp(url); }
            }
            if (!up)
            {
                Fail("KaliCode engine did not answer at " + url + " within 60 seconds.\r\nCheck " + Path.Combine(baseDir, "logs", "engine.log") + " and engine-" + new Uri(url).Port + "-stderr.log, then run the engine by hand:\r\nnode \"" + Path.Combine(runtime, "engine", "kalicode.mjs") + "\" up");
                return 1;
            }
            if (headless) return 0;
            OpenUi(url);
            return 0;
        }
        catch (Exception ex)
        {
            Fail("KaliCode failed to start:\r\n" + ex.Message);
            return 1;
        }
    }

    // GUI app has no console: show a dialog for humans, write to stderr + exit for headless runs.
    static void Fail(string message)
    {
        if (Environment.GetEnvironmentVariable("KALICODE_NO_BROWSER") == "1")
        {
            try { Console.Error.WriteLine(message); } catch { }
            return;
        }
        MessageBox.Show(message, "KaliCode", MessageBoxButtons.OK, MessageBoxIcon.Error);
    }

    static string LocalRuntime()
    {
        try
        {
            string dir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
            if (File.Exists(Path.Combine(dir, "node.exe")) && File.Exists(Path.Combine(dir, "engine", "kalicode.mjs"))) return dir;
        }
        catch { }
        return null;
    }

    static string EnsureRuntime(string baseDir, string stamp)
    {
        string runtime = Path.Combine(baseDir, "runtime");
        if (IsRuntimeReady(runtime, stamp)) return runtime;
        if (TryExtract(runtime, stamp)) return runtime;
        // runtime is locked by a still-running engine from an older build: fall back to a stamp-named dir
        string alt = Path.Combine(baseDir, "runtime-" + stamp.Substring(0, 8));
        if (IsRuntimeReady(alt, stamp)) return alt;
        if (!TryExtract(alt, stamp)) throw new Exception("could not extract runtime to " + alt);
        return alt;
    }

    static bool IsRuntimeReady(string dir, string stamp)
    {
        try
        {
            return File.Exists(Path.Combine(dir, "node.exe")) && File.Exists(Path.Combine(dir, ".stamp")) && File.ReadAllText(Path.Combine(dir, ".stamp")).Trim() == stamp;
        }
        catch { return false; }
    }

    static bool TryExtract(string dir, string stamp)
    {
        try { if (Directory.Exists(dir)) Directory.Delete(dir, true); } catch { return false; }
        Directory.CreateDirectory(dir);
        using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream(ResourceName))
        {
            if (s == null) throw new Exception("embedded payload resource missing");
            using (var zip = new ZipArchive(s, ZipArchiveMode.Read))
            {
                foreach (var e in zip.Entries)
                {
                    string name = e.FullName.Replace('\\', '/');
                    if (name.EndsWith("/")) { Directory.CreateDirectory(Path.Combine(dir, name.TrimEnd('/').Replace('/', Path.DirectorySeparatorChar))); continue; }
                    string dest = Path.Combine(dir, name.Replace('/', Path.DirectorySeparatorChar));
                    Directory.CreateDirectory(Path.GetDirectoryName(dest));
                    using (Stream src = e.Open()) using (FileStream dst = File.Create(dest)) src.CopyTo(dst);
                }
            }
        }
        File.WriteAllText(Path.Combine(dir, ".stamp"), stamp);
        return true;
    }

    static bool EngineUp(string url)
    {
        try
        {
            var req = (HttpWebRequest)WebRequest.Create(url + "/api/state");
            req.Proxy = null;
            req.Timeout = 800;
            req.ReadWriteTimeout = 800;
            using (var resp = (HttpWebResponse)req.GetResponse()) return (int)resp.StatusCode == 200;
        }
        catch { return false; }
    }

    static void OpenUi(string url)
    {
        string target = url + "/";
        string[] candidates = {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Microsoft", "Edge", "Application", "msedge.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Microsoft", "Edge", "Application", "msedge.exe"),
        };
        foreach (var exe in candidates)
        {
            if (!File.Exists(exe)) continue;
            try { Process.Start(exe, "--app=" + target + " --window-size=1480,940"); return; } catch { }
        }
        try { Process.Start(target); } catch { } // default browser
    }
}
