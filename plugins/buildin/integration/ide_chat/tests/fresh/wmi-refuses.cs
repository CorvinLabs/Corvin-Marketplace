// A stand-in powershell.exe / pwsh.exe for tests/fresh/windows-scenarios.mjs (scenario wmi-denied): a call that creates a process
// through WMI (Win32_Process.Create) is answered the way managed machines answer it - ReturnValue 2, access denied (measured on a
// user's machine) - and every other call is passed, arguments untouched, to the real PowerShell. Compiled on the runner with the
// .NET Framework's csc.exe; never shipped.
using System;
using System.Diagnostics;
using System.IO;

class WmiRefuses {
    static int Main() {
        string line = Environment.CommandLine;
        string self = Path.GetFileName(Process.GetCurrentProcess().MainModule.FileName).ToLowerInvariant();
        if (line.Contains("Win32_Process") && line.Contains("Create")) {
            // the host's own script prints 'rv=' and exits 3 when ReturnValue is not 0
            Console.Out.Write("rv=2");
            return 3;
        }
        string real = self.StartsWith("pwsh")
            ? Environment.GetEnvironmentVariable("CORVIN_REAL_PWSH")
            : Environment.GetEnvironmentVariable("CORVIN_REAL_POWERSHELL");
        // the arguments exactly as they came: the command line without its first token
        string rest;
        if (line.StartsWith("\"")) { int end = line.IndexOf('"', 1); rest = end < 0 ? "" : line.Substring(end + 1); }
        else { int sp = line.IndexOf(' '); rest = sp < 0 ? "" : line.Substring(sp); }
        var psi = new ProcessStartInfo(real, rest.TrimStart()) { UseShellExecute = false };
        using (var p = Process.Start(psi)) { p.WaitForExit(); return p.ExitCode; }
    }
}
