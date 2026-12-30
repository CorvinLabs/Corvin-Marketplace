# Runs a command the way VS Code runs its extension host on Windows: inside a job object that kills every process in it when the
# job's last handle closes. "The IDE was closed" is then exactly what happens to the IDE's processes: the job is closed, and whatever
# the host started without leaving the job dies with it. Used by tests/fresh/windows-scenarios.mjs (scenario ide-closed).
#   powershell -NoProfile -ExecutionPolicy Bypass -File win-job.ps1 -Marker <file> -Want starting -Node <node.exe> -Script <host.mjs> [-HostArgs "--minutes 10"]
param(
    [Parameter(Mandatory = $true)][string]$Marker,
    [Parameter(Mandatory = $true)][string]$Want,
    [Parameter(Mandatory = $true)][string]$Node,
    [Parameter(Mandatory = $true)][string]$Script,
    [int]$AfterSeconds = 1,
    [int]$TimeoutSeconds = 600,
    # the host's own arguments, one string ("--minutes 10"): a string[] parameter of -File binds only its first word
    [string]$HostArgs = ""
)
$Arguments = @($HostArgs -split '\s+' | Where-Object { $_ })
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class IdeJob {
  [StructLayout(LayoutKind.Sequential)] public struct BASIC { public long a; public long b; public uint LimitFlags; public UIntPtr c; public UIntPtr d; public uint e; public UIntPtr f; public uint g; public uint h; }
  [StructLayout(LayoutKind.Sequential)] public struct IOC { public ulong a; public ulong b; public ulong c; public ulong d; public ulong e; public ulong f; }
  [StructLayout(LayoutKind.Sequential)] public struct EXT { public BASIC Basic; public IOC Io; public UIntPtr p; public UIntPtr j; public UIntPtr pp; public UIntPtr jp; }
  [DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr CreateJobObject(IntPtr a, string n);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool SetInformationJobObject(IntPtr j, int c, ref EXT i, int l);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool AssignProcessToJobObject(IntPtr j, IntPtr p);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool CloseHandle(IntPtr h);
  public static IntPtr KillOnClose() {
    IntPtr j = CreateJobObject(IntPtr.Zero, null);
    EXT e = new EXT(); e.Basic.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if (!SetInformationJobObject(j, 9, ref e, Marshal.SizeOf(typeof(EXT)))) throw new Exception("SetInformationJobObject " + Marshal.GetLastWin32Error());
    return j;
  }
}
"@
Remove-Item -LiteralPath $Marker -ErrorAction SilentlyContinue
$job = [IdeJob]::KillOnClose()
$argList = @("`"$Script`"") + @($Arguments | ForEach-Object { "`"$_`"" }) + @("--marker", "`"$Marker`"")
$p = Start-Process -FilePath $Node -ArgumentList $argList -PassThru -NoNewWindow
if (-not [IdeJob]::AssignProcessToJobObject($job, $p.Handle)) { throw "AssignProcessToJobObject failed" }
Write-Host "ide-job: host PID $($p.Id) runs in a kill-on-close job; waiting for '$Want' in $Marker"
$until = (Get-Date).AddSeconds($TimeoutSeconds)
while ((Get-Date) -lt $until -and -not $p.HasExited) {
    if ((Test-Path -LiteralPath $Marker) -and ((Get-Content -LiteralPath $Marker -Raw) -match $Want)) { break }
    Start-Sleep -Milliseconds 200
}
if ($p.HasExited) { Write-Host "ide-job: the host ended by itself (exit $($p.ExitCode)) before '$Want'"; exit 2 }
if ((Get-Date) -ge $until) { Write-Host "ide-job: '$Want' never came"; [IdeJob]::CloseHandle($job) | Out-Null; exit 3 }
Start-Sleep -Seconds $AfterSeconds
Write-Host "ide-job: '$Want' reached - closing the IDE (the job and every process still in it)"
[IdeJob]::CloseHandle($job) | Out-Null
Start-Sleep -Seconds 2
Write-Host "ide-job: host alive after close: $(-not $p.HasExited)"
exit 0
