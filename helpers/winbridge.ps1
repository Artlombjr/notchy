# Notchy winbridge - media / notifications / fullscreen / volume / brightness bridge (Windows PowerShell 5.1)
# stdout: one compact JSON object per line.
# stdin:  play-pause | next | previous | set-volume N | toggle-mute | set-brightness N | power battery|ac | eco 0|1 <pids> | trim <pids> | quit
# Optional argument: the process id of Notchy itself (its own window is never counted as the foreground app).
param([int]$ParentPid = 0)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)

function Emit($obj) {
    try {
        $line = $obj | ConvertTo-Json -Compress -Depth 5
        [Console]::Out.WriteLine($line)
        [Console]::Out.Flush()
    } catch { [Console]::Error.WriteLine("emit failed: $_") }
}

$script:errTimes = @{}
function EmitError($source, $message) {
    $key = "$source|$message"
    $now = [DateTime]::UtcNow
    if ($script:errTimes.ContainsKey($key) -and ($now - $script:errTimes[$key]).TotalSeconds -lt 60) { return }
    $script:errTimes[$key] = $now
    Emit @{ type = 'error'; source = $source; message = "$message" }
}

# ---------- WinRT setup ----------
$script:winrtOk = $true
try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $script:asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
    $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime]
    $null = [Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType=WindowsRuntime]
    $null = [Windows.UI.Notifications.Management.UserNotificationListener, Windows.UI.Notifications, ContentType=WindowsRuntime]
    $null = [Windows.UI.Notifications.NotificationKinds, Windows.UI.Notifications, ContentType=WindowsRuntime]
    $null = [Windows.UI.Notifications.KnownNotificationBindings, Windows.UI.Notifications, ContentType=WindowsRuntime]
} catch {
    $script:winrtOk = $false
    $script:winrtErr = "$_"
}

function Await($op, [Type]$resultType, [int]$timeoutMs = 10000) {
    $task = $script:asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($op))
    if (-not $task.Wait($timeoutMs)) { throw "WinRT operation timed out" }
    return $task.Result
}

# ---------- Fullscreen P/Invoke ----------
$script:fsOk = $true
try {
    Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Threading;
using System.Runtime.InteropServices;
public static class NotchyStdin {
    public static readonly System.Collections.Concurrent.ConcurrentQueue<string> Lines = new System.Collections.Concurrent.ConcurrentQueue<string>();
    public static volatile bool Eof = false;
    public static readonly System.Threading.AutoResetEvent Signal = new System.Threading.AutoResetEvent(false);
    public static void Start() {
        var t = new System.Threading.Thread(() => {
            try { string l; while ((l = Console.In.ReadLine()) != null) { Lines.Enqueue(l); Signal.Set(); } } catch (Exception) { }
            Eof = true;
            Signal.Set();
        });
        t.IsBackground = true;
        t.Start();
    }
}
public static class NotchyEco {
    static readonly int selfPid = System.Diagnostics.Process.GetCurrentProcess().Id;
    [StructLayout(LayoutKind.Sequential)] struct PPTS { public uint Version; public uint ControlMask; public uint StateMask; }
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetProcessInformation(IntPtr h, int cls, ref PPTS s, int size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetProcessInformation(IntPtr h, int cls, ref PPTS s, int size);
    [DllImport("kernel32.dll")] static extern bool SetPriorityClass(IntPtr h, uint cls);
    [DllImport("psapi.dll")] static extern bool EmptyWorkingSet(IntPtr h);
    // Efficiency mode (EcoQoS) on or explicitly off for one process. Returns "ok" or an error text.
    public static string Set(int pid, bool on) {
        IntPtr h = IntPtr.Zero;
        try {
            h = pid == selfPid ? GetCurrentProcess() : OpenProcess(0x0200 | 0x1000, false, pid);
            if (h == IntPtr.Zero) return "open failed " + Marshal.GetLastWin32Error();
            PPTS s = new PPTS(); s.Version = 1; s.ControlMask = 1; s.StateMask = on ? 1u : 0u;
            if (!SetProcessInformation(h, 4, ref s, Marshal.SizeOf(typeof(PPTS)))) return "set failed " + Marshal.GetLastWin32Error();
            return "ok";
        } catch (Exception e) { return e.Message; }
        finally { if (h != IntPtr.Zero && pid != selfPid) CloseHandle(h); }
    }
    // 1 = efficiency mode on, 0 = off/not set, -1 = unknown
    public static int Query(int pid) {
        IntPtr h = IntPtr.Zero;
        try {
            h = OpenProcess(0x1000, false, pid);
            if (h == IntPtr.Zero) return -1;
            PPTS s = new PPTS(); s.Version = 1;
            if (!GetProcessInformation(h, 4, ref s, Marshal.SizeOf(typeof(PPTS)))) return -1;
            return (s.StateMask & 1) != 0 ? 1 : 0;
        } catch (Exception) { return -1; }
        finally { if (h != IntPtr.Zero) CloseHandle(h); }
    }
    public static void LowPriority() { try { SetPriorityClass(GetCurrentProcess(), 0x4000); } catch (Exception) { } } // BELOW_NORMAL
    public static void Trim(int pid) {
        IntPtr h = IntPtr.Zero;
        try {
            h = OpenProcess(0x0400 | 0x0100, false, pid);
            if (h != IntPtr.Zero) EmptyWorkingSet(h);
        } catch (Exception) { }
        finally { if (h != IntPtr.Zero) CloseHandle(h); }
    }
}

public static class NotchyShell {
    [DllImport("shell32.dll")]
    public static extern int SHQueryUserNotificationState(out int state);
    [DllImport("psapi.dll")]
    public static extern bool EmptyWorkingSet(IntPtr process);
    // Hands unused memory pages back to Windows (they are re-loaded on demand).
    public static void Trim() {
        try { GC.Collect(); EmptyWorkingSet(System.Diagnostics.Process.GetCurrentProcess().Handle); } catch (Exception) { }
    }
}
"@
} catch { $script:fsOk = $false; $script:fsErr = "$_" }
$script:evOk = $script:fsOk   # efficiency mode and memory trim live in the same compiled helper

# ---------- Foreground window (thin-line mode + app time tracking) ----------
$script:fgOk = $true
try {
    Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class NotchyFg {
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public int dwFlags; }
    [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, int flags);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO mi);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO li);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] static extern int GetWindowLong(IntPtr h, int index);
    [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr d);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
    static uint lastPid;
    static string lastName = "";
    static NotchyFg() { try { SetProcessDPIAware(); } catch (Exception) { } } // all coordinates in real pixels
    static string NameOf(uint pid) {
        if (pid == lastPid && lastName.Length > 0) return lastName;
        string n = "";
        try { n = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; } catch (Exception) { }
        lastPid = pid; lastName = n;
        return n;
    }
    // "covering|maximized|idleSeconds|locked|fullscreen|processName"
    public static string Query(int parentPid) {
        bool locked = false;
        IntPtr d = OpenInputDesktop(0, false, 0x0100);
        if (d == IntPtr.Zero) locked = true; else CloseDesktop(d);
        uint idle = 0;
        LASTINPUTINFO li = new LASTINPUTINFO();
        li.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
        if (GetLastInputInfo(ref li)) idle = unchecked((uint)Environment.TickCount - li.dwTime) / 1000;
        bool cov = false, max = false, full = false;
        string name = "";
        IntPtr h = GetForegroundWindow();
        if (h != IntPtr.Zero && !locked) {
            uint pid; GetWindowThreadProcessId(h, out pid);
            name = NameOf(pid);
            max = IsZoomed(h);
            StringBuilder sb = new StringBuilder(64);
            GetClassName(h, sb, 64);
            string cls = sb.ToString();
            bool skip = (int)pid == parentPid || cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd" ||
                cls == "XamlExplorerHostIslandWindow" || cls == "MultitaskingViewFrame" || cls == "ForegroundStaging" || cls == "Windows.UI.Core.CoreWindow" || IsIconic(h); // Alt+Tab, Task View, Start/Search: shell overlays, not full-screen apps
            if (!skip) {
                RECT r;
                bool ok = DwmGetWindowAttribute(h, 9, out r, 16) == 0 || GetWindowRect(h, out r);
                MONITORINFO mi = new MONITORINFO();
                mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
                IntPtr mon = MonitorFromWindow(h, 2);
                if (ok && mon != IntPtr.Zero && GetMonitorInfo(mon, ref mi) && (mi.dwFlags & 1) != 0) {
                    int w = mi.rcMonitor.Right - mi.rcMonitor.Left;
                    int mid = mi.rcMonitor.Left + w / 2;
                    int margin = (int)(w * 0.12); // about the width of the pill on either side of the middle
                    bool top = r.Top <= mi.rcMonitor.Top + 8 && r.Top >= mi.rcMonitor.Top - 16 && r.Bottom > mi.rcMonitor.Top + 40;
                    bool span = r.Left <= mid - margin && r.Right >= mid + margin;
                    cov = top && span;
                    // Full-screen (a browser video, a game): the window is exactly as big as the monitor, is not "maximized"
                    // and has no title bar. Catches browsers that Windows does not report as full-screen.
                    bool sameRect = Math.Abs(r.Left - mi.rcMonitor.Left) <= 2 && Math.Abs(r.Top - mi.rcMonitor.Top) <= 2 &&
                                    Math.Abs(r.Right - mi.rcMonitor.Right) <= 2 && Math.Abs(r.Bottom - mi.rcMonitor.Bottom) <= 2;
                    bool caption = (GetWindowLong(h, -16) & 0x00C00000) == 0x00C00000; // WS_CAPTION
                    full = sameRect && !caption && !max;
                }
            }
        }
        return (cov ? "1" : "0") + "|" + (max ? "1" : "0") + "|" + idle.ToString() + "|" + (locked ? "1" : "0") + "|" + (full ? "1" : "0") + "|" + name;
    }
}
"@
} catch { $script:fgOk = $false; $script:fgErr = "$_" }

# ---------- Volume (Core Audio) and brightness (WMI) ----------
$script:audioOk = $true
try {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface INtDevEnum {
    [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
    [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out INtDev device);
}
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface INtDev {
    [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
    [PreserveSig] int OpenPropertyStore(int access, out IntPtr props);
    [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
}
[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface INtEpVol {
    [PreserveSig] int RegisterControlChangeNotify(INtVolCb notify);
    [PreserveSig] int UnregisterControlChangeNotify(INtVolCb notify);
    [PreserveSig] int GetChannelCount(out uint count);
    [PreserveSig] int SetMasterVolumeLevel(float level, ref Guid ctx);
    [PreserveSig] int SetMasterVolumeLevelScalar(float level, ref Guid ctx);
    [PreserveSig] int GetMasterVolumeLevel(out float level);
    [PreserveSig] int GetMasterVolumeLevelScalar(out float level);
    [PreserveSig] int SetChannelVolumeLevel(uint channel, float level, ref Guid ctx);
    [PreserveSig] int SetChannelVolumeLevelScalar(uint channel, float level, ref Guid ctx);
    [PreserveSig] int GetChannelVolumeLevel(uint channel, out float level);
    [PreserveSig] int GetChannelVolumeLevelScalar(uint channel, out float level);
    [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid ctx);
    [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
}
[ComImport, Guid("657804FA-D6AD-4496-8A60-352752AF4F89"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface INtVolCb {
    [PreserveSig] int OnNotify(IntPtr data);
}
// Windows calls this (on one of its own threads) whenever the volume or mute changes: it only wakes the main loop.
public class NotchyVolCb : INtVolCb {
    public static volatile int Dirty;
    public static System.Threading.AutoResetEvent Sig;
    public int OnNotify(IntPtr data) { Dirty = 1; System.Threading.AutoResetEvent s = Sig; if (s != null) s.Set(); return 0; }
}
public static class NotchyAudio {
    static INtEpVol vol;
    static NotchyVolCb cb = new NotchyVolCb();
    public static volatile bool Registered;
    static string devId = "";
    static int acquiredAt;
    static int lastTry;
    static Guid ctx = Guid.Empty;
    static void Chk(int hr) { if (hr != 0) throw new COMException("Core Audio error 0x" + hr.ToString("X8"), hr); }
    static void Release() {
        if (vol != null) {
            try { if (Registered) vol.UnregisterControlChangeNotify(cb); } catch (Exception) { }
            Registered = false;
            try { Marshal.ReleaseComObject(vol); } catch (Exception) { } vol = null;
        }
    }
    // Looks up the current default speakers/headphones. The old one is only replaced if this succeeds.
    static void Acquire() {
        object enumObj = null;
        INtDev dev = null;
        try {
            enumObj = Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")));
            INtDevEnum en = (INtDevEnum)enumObj;
            Chk(en.GetDefaultAudioEndpoint(0, 1, out dev)); // eRender, eMultimedia
            string id;
            Chk(dev.GetId(out id));
            Guid iid = new Guid("5CDF2C82-841E-4546-9722-0CF74078229A");
            object o;
            Chk(dev.Activate(ref iid, 23, IntPtr.Zero, out o)); // CLSCTX_ALL
            Release();
            vol = (INtEpVol)o;
            devId = id;
            acquiredAt = Environment.TickCount;
            try { Registered = NotchyVolCb.Sig != null && vol.RegisterControlChangeNotify(cb) == 0; } catch (Exception) { Registered = false; }
        } finally {
            if (dev != null) Marshal.ReleaseComObject(dev);
            if (enumObj != null) Marshal.ReleaseComObject(enumObj);
        }
    }
    // Is the default output device still the one we hold? (cheap: no new volume object unless it changed)
    static bool SameDevice() {
        object enumObj = null;
        INtDev dev = null;
        try {
            enumObj = Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")));
            INtDevEnum en = (INtDevEnum)enumObj;
            if (en.GetDefaultAudioEndpoint(0, 1, out dev) != 0) return false;
            string id;
            if (dev.GetId(out id) != 0) return false;
            return id == devId;
        } catch (Exception) { return false; }
        finally {
            if (dev != null) Marshal.ReleaseComObject(dev);
            if (enumObj != null) Marshal.ReleaseComObject(enumObj);
        }
    }
    static bool Ensure() {
        int now = Environment.TickCount;
        if (vol != null && unchecked(now - acquiredAt) < 3000) return true;
        if (unchecked(now - lastTry) < 1000 && vol == null) return false;
        lastTry = now;
        try {
            if (vol != null && SameDevice()) { acquiredAt = now; return true; }
            Acquire();
            return true;
        } catch (Exception) { return vol != null; }
    }
    // "level|muted|deviceId", or null when there is no audio device right now.
    public static string Read() {
        if (!Ensure()) return null;
        try {
            float s; bool m;
            Chk(vol.GetMasterVolumeLevelScalar(out s));
            Chk(vol.GetMute(out m));
            return ((int)Math.Round(s * 100.0)).ToString() + "|" + (m ? "1" : "0") + "|" + devId;
        } catch (Exception) { Release(); return null; }
    }
    public static void SetVolume(int level) {
        if (!Ensure()) throw new InvalidOperationException("no audio device");
        if (level < 0) level = 0;
        if (level > 100) level = 100;
        try {
            bool m;
            float cur;
            Chk(vol.GetMute(out m));
            Chk(vol.GetMasterVolumeLevelScalar(out cur));
            // Moving the slider to a NEW level un-mutes (like the volume keys). Setting the same level changes nothing.
            if (level > 0 && m && (int)Math.Round(cur * 100.0) != level) Chk(vol.SetMute(false, ref ctx));
            Chk(vol.SetMasterVolumeLevelScalar(level / 100.0f, ref ctx));
        } catch (Exception) { Release(); throw; }
    }
    public static void ToggleMute() {
        if (!Ensure()) throw new InvalidOperationException("no audio device");
        try {
            bool m;
            Chk(vol.GetMute(out m));
            Chk(vol.SetMute(!m, ref ctx));
        } catch (Exception) { Release(); throw; }
    }
}
"@
} catch { $script:audioOk = $false; $script:audioErr = "$_" }

$script:briOk = $true
try {
    Add-Type -ReferencedAssemblies 'System.Management' -TypeDefinition @"
using System;
using System.Management;
public static class NotchyBright {
    static ManagementObjectSearcher getter;
    static ManagementObject inst; // the display's brightness object; refreshing it is much cheaper than a new WQL query
    // Current brightness 0-100 of the built-in display, or -1 if there is none.
    public static int Get() {
        if (inst != null) {
            try { inst.Get(); return Convert.ToInt32(inst["CurrentBrightness"]); } catch (Exception) { inst.Dispose(); inst = null; }
        }
        if (getter == null) getter = new ManagementObjectSearcher("root\\wmi", "SELECT * FROM WmiMonitorBrightness WHERE Active=TRUE");
        foreach (ManagementObject mo in getter.Get()) {
            inst = mo;
            return Convert.ToInt32(mo["CurrentBrightness"]);
        }
        return -1;
    }
    public static void Set(int level) {
        if (level < 0) level = 0;
        if (level > 100) level = 100;
        using (ManagementObjectSearcher s = new ManagementObjectSearcher("root\\wmi", "SELECT * FROM WmiMonitorBrightnessMethods WHERE Active=TRUE")) {
            foreach (ManagementObject mo in s.Get()) {
                try { mo.InvokeMethod("WmiSetBrightness", new object[] { (uint)1, (byte)level }); } finally { mo.Dispose(); }
            }
        }
    }
}
"@
} catch { $script:briOk = $false; $script:briErr = "$_" }

# ---------- State ----------
$script:mgr = $null
$script:lastMediaKey = $null
$script:lastTrackKey = $null
$script:thumb = $null
$script:thumbTries = 0
$script:seen = New-Object 'System.Collections.Generic.HashSet[uint32]'
$script:notifPrimed = $false
$script:listener = $null
$script:notifAllowed = $false
$script:lastAccess = $null
$script:lastFs = $null
$script:lastFg = $null
$script:mediaPlaying = $false
$script:notifStamp = $null
$script:idleSec = 0

# Windows keeps its notification list in a small database. Reading the whole list is slow (100+ ms), so it is only
# read when that file changed (or every 30 s to be safe). Returns -1 when the file cannot be read.
function Get-NotifStamp {
    try {
        $p = Join-Path $env:LOCALAPPDATA 'Microsoft\Windows\Notifications\wpndatabase.db-wal'
        if (-not [System.IO.File]::Exists($p)) { return [long]-1 }
        $fs = New-Object System.IO.FileStream($p, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]'ReadWrite,Delete')
        try { $len = $fs.Length } finally { $fs.Dispose() }   # (opening the file gives the true size; the directory entry can lag)
        return ($len * 31 + (New-Object System.IO.FileInfo($p)).LastWriteTimeUtc.Ticks) % 9223372036854775
    } catch { return [long]-1 }
}

function Get-Thumbnail($props) {
    try {
        $ref = $props.Thumbnail
        if ($null -eq $ref) { return $null }
        $stream = Await ($ref.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
        # PowerShell 5.1 shows this stream as a bare __ComObject (no .Size, no casts), so its members are
        # reached through .NET reflection, which does the interface lookup that PowerShell refuses to do.
        try {
            $size = [uint64][Windows.Storage.Streams.IRandomAccessStream].GetProperty('Size').GetValue($stream)
            if ($size -eq 0 -or $size -gt 8MB) { return $null }
            $ctor = [Windows.Storage.Streams.DataReader].GetConstructor([Type[]]@([Windows.Storage.Streams.IInputStream]))
            $reader = $ctor.Invoke(@($stream))
            try {
                $n = Await ($reader.LoadAsync([uint32]$size)) ([uint32])
                if ($n -eq 0) { return $null }
                $bytes = New-Object byte[] $n
                $reader.ReadBytes($bytes)
            } finally { $reader.Dispose() }
            $ct = "$([Windows.Storage.Streams.IContentTypeProvider].GetProperty('ContentType').GetValue($stream))"
            if ($ct -notlike 'image/*') {
                $ct = if ($bytes[0] -eq 0xFF -and $bytes[1] -eq 0xD8) { 'image/jpeg' } elseif ($bytes[0] -eq 0x47) { 'image/gif' } elseif ($bytes[0] -eq 0x52) { 'image/webp' } else { 'image/png' }
            }
            return "data:$ct;base64," + [Convert]::ToBase64String($bytes)
        } finally { try { [System.IDisposable].GetMethod('Dispose').Invoke($stream, $null) } catch { } }
    } catch {
        [Console]::Error.WriteLine("thumbnail failed: $_")
        return $null
    }
}

function Check-Media {
    try {
        if (-not $script:winrtOk) { throw "WinRT unavailable: $($script:winrtErr)" }
        if ($null -eq $script:mgr) {
            $script:mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
        }
        $s = $script:mgr.GetCurrentSession()
        if ($null -eq $s) {
            $script:mediaPlaying = $false
            if ($script:lastMediaKey -ne 'none') {
                $script:lastMediaKey = 'none'; $script:lastTrackKey = $null; $script:thumb = $null
                Emit @{ type = 'media'; status = 'none' }
            }
            return
        }
        $props = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
        $pb = $s.GetPlaybackInfo()
        $st = switch ([int]$pb.PlaybackStatus) { 4 { 'playing' } 5 { 'paused' } default { 'stopped' } }
        $title = "$($props.Title)"; $artist = "$($props.Artist)"; $album = "$($props.AlbumTitle)"
        $app = "$($s.SourceAppUserModelId)"
        $trackKey = "$app|$title|$artist"
        # Browsers often publish the title first and the picture a moment later, so a track with no picture
        # yet is asked again on the next few checks.
        if ($trackKey -ne $script:lastTrackKey) { $script:lastTrackKey = $trackKey; $script:thumb = $null; $script:thumbTries = 0 }
        if (-not $script:thumb -and $script:thumbTries -lt 5) {
            $script:thumbTries++
            $script:thumb = @(Get-Thumbnail $props) | Where-Object { $_ -is [string] } | Select-Object -First 1   # a failed lookup used to give [null,null] here
        }
        $script:mediaPlaying = ($st -eq 'playing')
        $key = "$st|$title|$artist|$album|$app|" + $(if ($script:thumb) { $script:thumb.Length } else { 0 })
        if ($key -ne $script:lastMediaKey) {
            $script:lastMediaKey = $key
            Emit ([ordered]@{ type = 'media'; status = $st; title = $title; artist = $artist; album = $album; app = $app; thumbnail = $script:thumb })
        }
    } catch {
        $script:mgr = $null
        EmitError 'media' "$_"
    }
}

function Access-Name($a) { ("$a").ToLowerInvariant() }

function Init-Notifications {
    try {
        if (-not $script:winrtOk) { throw "WinRT unavailable: $($script:winrtErr)" }
        $script:listener = [Windows.UI.Notifications.Management.UserNotificationListener]::Current
        $statusType = [Windows.UI.Notifications.Management.UserNotificationListenerAccessStatus, Windows.UI.Notifications, ContentType=WindowsRuntime]
        $msg = 'RequestAccessAsync'
        try {
            $a = Await ($script:listener.RequestAccessAsync()) $statusType 15000
        } catch {
            $msg = "RequestAccessAsync failed ($($_.Exception.Message)); used GetAccessStatus"
            $a = $script:listener.GetAccessStatus()
        }
        Set-Access $a $msg
    } catch {
        $script:lastAccess = 'error'
        Emit @{ type = 'notif-access'; status = 'error'; message = "$_" }
    }
}

function Set-Access($a, $msg) {
    $name = Access-Name $a
    $script:notifAllowed = ($name -eq 'allowed')
    if ($name -ne $script:lastAccess) {
        $script:lastAccess = $name
        if ($name -notin @('allowed', 'denied', 'unspecified')) { $name = 'error' }
        Emit @{ type = 'notif-access'; status = $name; message = "$msg -> $a" }
    }
}

function Get-Toasts {
    $kind = [Windows.UI.Notifications.NotificationKinds]::Toast
    $listType = [System.Collections.Generic.IReadOnlyList[Windows.UI.Notifications.UserNotification]]
    return (Await ($script:listener.GetNotificationsAsync($kind)) $listType)
}

function Check-Notifications {
    try {
        if ($null -eq $script:listener) { Init-Notifications; if (-not $script:notifAllowed) { return } }
        if (-not $script:notifAllowed) { return }
        $list = Get-Toasts
        $binding = [Windows.UI.Notifications.KnownNotificationBindings]::ToastGeneric
        foreach ($n in $list) {
            $id = [uint32]$n.Id
            if ($script:seen.Contains($id)) { continue }
            $null = $script:seen.Add($id)
            if (-not $script:notifPrimed) { continue }
            try {
                $app = ''
                try { $app = "$($n.AppInfo.DisplayInfo.DisplayName)" } catch {}
                $texts = @()
                $b = $n.Notification.Visual.GetBinding($binding)
                if ($null -ne $b) { foreach ($t in $b.GetTextElements()) { $texts += "$($t.Text)" } }
                $title = if ($texts.Count -gt 0) { $texts[0] } else { '' }
                $body = if ($texts.Count -gt 1) { ($texts[1..($texts.Count - 1)] -join "`n") } else { '' }
                Emit ([ordered]@{ type = 'notification'; id = $id; app = $app; title = $title; body = $body; time = $n.CreationTime.ToString('o') })
            } catch { EmitError 'notifications' "$_" }
        }
        $script:notifPrimed = $true
    } catch { EmitError 'notifications' "$_" }
}

function Recheck-Access {
    try {
        if ($null -eq $script:listener) { Init-Notifications; return }
        $a = $script:listener.GetAccessStatus()
        Set-Access $a 'GetAccessStatus recheck'
    } catch { EmitError 'notifications' "$_" }
}

function Check-Fullscreen {
    try {
        if (-not $script:fsOk) { throw "P/Invoke unavailable: $($script:fsErr)" }
        $st = 0
        $hr = [NotchyShell]::SHQueryUserNotificationState([ref]$st)
        if ($hr -ne 0) { throw "SHQueryUserNotificationState hr=$hr" }
        $v = ($st -eq 2 -or $st -eq 3 -or $st -eq 4)
        if ($script:lastFs -ne $v) { $script:lastFs = $v; Emit @{ type = 'fullscreen'; value = $v } }
    } catch { EmitError 'fullscreen' "$_" }
}

function Check-Foreground {
    try {
        if (-not $script:fgOk) { return }
        $r = [NotchyFg]::Query($ParentPid)
        $p = $r.Split([char[]]'|', 6)
        $script:idleSec = [int]$p[2]
        $idle = ($script:idleSec -ge 120)   # no keyboard/mouse for 2 minutes
        $key = "$($p[0])|$($p[1])|$idle|$($p[3])|$($p[4])|$($p[5])"
        if ($key -eq $script:lastFg) { return }
        $script:lastFg = $key
        Emit ([ordered]@{ type = 'foreground'; covering = ($p[0] -eq '1'); maximized = ($p[1] -eq '1'); idle = $idle; locked = ($p[3] -eq '1'); fullscreen = ($p[4] -eq '1'); process = $p[5] })
    } catch { EmitError 'foreground' "$_" }
}

function Run-Command($cmd) {
    try {
        if ($null -eq $script:mgr) { Check-Media }
        if ($null -eq $script:mgr) { return }
        $s = $script:mgr.GetCurrentSession()
        if ($null -eq $s) { return }
        switch ($cmd) {
            'play-pause' { $null = Await ($s.TryTogglePlayPauseAsync()) ([bool]) }
            'next'       { $null = Await ($s.TrySkipNextAsync()) ([bool]) }
            'previous'   { $null = Await ($s.TrySkipPreviousAsync()) ([bool]) }
        }
    } catch { EmitError 'media' "command $cmd failed: $_" }
    Start-Sleep -Milliseconds 150
    Check-Media
}

# ---------- Volume ----------
$script:volKey = $null
$script:volPrimed = $false
$script:volFails = 0

function Check-Volume([string]$source = '') {
    try {
        if (-not $script:audioOk) { return }
        $r = [NotchyAudio]::Read()
        if ($null -eq $r) {
            $script:volFails++
            if ($script:volFails -eq 30) { EmitError 'volume' 'no audio output device found' }
            return
        }
        $script:volFails = 0
        $p = $r.Split('|')
        $level = [int]$p[0]
        $muted = ($p[1] -eq '1')
        $key = "$level|$muted"
        if ($key -eq $script:volKey -and -not $source) { return }
        $script:volKey = $key
        $o = [ordered]@{ type = 'volume'; level = $level; muted = $muted; device = $null }
        if (-not $script:volPrimed) { $o['initial'] = $true; $script:volPrimed = $true }
        elseif ($source) { $o['source'] = $source }
        Emit $o
    } catch { EmitError 'volume' "$_" }
}

function Set-VolumeLevel([int]$level) {
    try { [NotchyAudio]::SetVolume($level) } catch { EmitError 'volume' "set-volume failed: $_" }
    Check-Volume 'notchy'
}

function Toggle-Mute {
    try { [NotchyAudio]::ToggleMute() } catch { EmitError 'volume' "toggle-mute failed: $_" }
    Check-Volume 'notchy'
}

# ---------- Brightness ----------
$script:briKey = $null
$script:briPrimed = $false
$script:briState = 'probing'   # probing | ok | unsupported
$script:briFails = 0

function Check-Brightness([string]$source = '') {
    if ($script:briState -eq 'unsupported') { return }
    try {
        if (-not $script:briOk) { throw "WMI helper unavailable: $($script:briErr)" }
        $v = [NotchyBright]::Get()
        if ($v -lt 0) { throw 'no built-in display with brightness control' }
        $script:briFails = 0
        $script:briState = 'ok'
        if ($v -eq $script:briKey -and -not $source) { return }
        $script:briKey = $v
        $o = [ordered]@{ type = 'brightness'; level = [int]$v }
        if (-not $script:briPrimed) { $o['initial'] = $true; $script:briPrimed = $true }
        elseif ($source) { $o['source'] = $source }
        Emit $o
    } catch {
        if ($script:briState -ne 'ok') {
            $script:briFails++
            if ($script:briFails -ge 3 -or -not $script:briOk) {
                $script:briState = 'unsupported'
                Emit ([ordered]@{ type = 'brightness'; supported = $false })
            }
        } else { EmitError 'brightness' "$_" }
    }
}

function Set-BrightnessLevel([int]$level) {
    if ($script:briState -ne 'ok') { return }
    try { [NotchyBright]::Set($level) } catch { EmitError 'brightness' "set-brightness failed: $_" }
    Start-Sleep -Milliseconds 100
    Check-Brightness 'notchy'
}

# ---------- Main ----------
Emit ([ordered]@{ type = 'ready'; version = 1 })

$sig = [NotchyStdin]::Signal
$script:onBat = $false
$script:ecoLog = ''
if ($script:evOk) {
    # This helper itself runs in efficiency mode at a slightly lower priority: it only ever does short bursts of work.
    [NotchyEco]::LowPriority()
    $script:ecoLog = [NotchyEco]::Set($PID, $true)
}
if ($script:audioOk) { [NotchyVolCb]::Sig = $sig }

Init-Notifications
Check-Fullscreen
Check-Foreground
Check-Media
Check-Volume
Check-Brightness
if ($script:notifAllowed) { Check-Notifications }

$sw = [System.Diagnostics.Stopwatch]::StartNew()
$lastMedia = $sw.ElapsedMilliseconds
$lastNotifFull = $sw.ElapsedMilliseconds
$lastNotifPoll = $sw.ElapsedMilliseconds
$lastFgT = $sw.ElapsedMilliseconds
$lastAcc = $sw.ElapsedMilliseconds
$lastVolT = $sw.ElapsedMilliseconds
$lastBriT = $sw.ElapsedMilliseconds
$notifDue = 0L
$notifFollowAt = 0L
$notifFollow = $false
$script:notifStamp = Get-NotifStamp
$running = $true
$lastTrim = $sw.ElapsedMilliseconds
[NotchyStdin]::Start()
if ($script:evOk) {
}
if ($script:fsOk) { [NotchyShell]::Trim() }

# Where the waiting time goes (the loop sleeps until the next job is due or a command / event wakes it):
#  - volume:        Windows tells us when it changes (callback); a safety check every 6 s also notices a new default device
#  - brightness:    every 2 s while somebody used the keyboard/mouse in the last 30 s, every 10 s otherwise
#  - foreground:    every 2 s (front window, maximized, full-screen, idle, locked) in one single check
#  - notifications: a quick look at Windows' notification database log file; the list is only read after a change
#  - music:         every 2 s while playing, 6 s otherwise
# In battery mode ("power battery") every interval gets longer.
while ($running) {
    $line = $null
    $pendVol = $null
    $pendBri = $null
    $doMute = $false
    while ([NotchyStdin]::Lines.TryDequeue([ref]$line)) {
        $cmd = $line.Trim([char]0xFEFF, ' ', "`t", "`r", "`n").ToLowerInvariant()
        if ($cmd -eq 'quit') { $running = $false; break }
        elseif ($cmd -in @('play-pause', 'next', 'previous')) { Run-Command $cmd; $lastMedia = $sw.ElapsedMilliseconds }
        elseif ($cmd -match '^set-volume\s+(\d{1,3})$') { $pendVol = [int]$Matches[1] }
        elseif ($cmd -match '^set-brightness\s+(\d{1,3})$') { $pendBri = [int]$Matches[1] }
        elseif ($cmd -eq 'toggle-mute') { $doMute = $true }
        elseif ($cmd -match '^power (battery|ac)$') { $script:onBat = ($Matches[1] -eq 'battery') }
        elseif ($cmd -match '^eco ([01]) ([\d,]+)$') {
            $on = ($Matches[1] -eq '1')
            foreach ($id in $Matches[2].Split(',')) { if ($script:evOk -and $id -match '^\d+$') { [void][NotchyEco]::Set([int]$id, $on) } }
        }
        elseif ($cmd -match '^trim ([\d,]+)$') {
            foreach ($id in $Matches[1].Split(',')) { if ($script:evOk -and $id -match '^\d+$') { [NotchyEco]::Trim([int]$id) } }
        }
    }
    if (-not $running) { break }
    # Slider drags send many commands: only the newest value of each kind is applied.
    if ($doMute) { Toggle-Mute }
    if ($null -ne $pendVol) { Set-VolumeLevel $pendVol }
    if ($null -ne $pendBri) { Set-BrightnessLevel $pendBri }
    if ([NotchyStdin]::Eof -and [NotchyStdin]::Lines.IsEmpty) { break }

    # All periodic jobs run on one shared grid (g = 2 s, 4 s in battery mode) so that a single wake-up does all of them.
    $bat = $script:onBat
    $g = if ($bat) { 4000 } else { 2000 }
    $slk = 300   # a job that is due within 300 ms is done in the same wake-up
    $volEvery = if ($script:audioOk -and [NotchyAudio]::Registered) { 3 * $g } else { if ($bat) { 800 } else { 400 } }
    # brightness only changes when somebody is at the keyboard: check often while there was input in the last 30 s, rarely otherwise
    $active = ($script:idleSec -lt 30)
    $briEvery = if ($active) { $g } else { 5 * $g }
    $mediaEvery = if ($script:mediaPlaying) { $g } else { if ($bat) { 2 * $g } else { 3 * $g } }
    $fgEvery = $g
    $now = $sw.ElapsedMilliseconds

    # volume
    $volDirty = $script:audioOk -and ([NotchyVolCb]::Dirty -eq 1)
    if ($volDirty -or ($now - $lastVolT -ge $volEvery - $slk)) { if ($script:audioOk) { [NotchyVolCb]::Dirty = 0 }; $lastVolT = $now; Check-Volume }
    # brightness
    if ($now - $lastBriT -ge $briEvery - $slk) { $lastBriT = $now; Check-Brightness }
    # music
    if ($now - $lastMedia -ge $mediaEvery - $slk) { $lastMedia = $now; Check-Media }
    # foreground window / full screen / idle / locked
    if ($now - $lastFgT -ge $fgEvery - $slk) {
        $lastFgT = $now
        Check-Foreground
        Check-Fullscreen
    }
    # notifications: a cheap look at the size/time of the notification database's log file; the list is only read when it changed
    if ($script:notifAllowed) {
        if ($now - $lastNotifPoll -ge $g - $slk) {
            $lastNotifPoll = $now
            $st = Get-NotifStamp
            $changed = ($st -ne $script:notifStamp)
            if ($changed -or $notifFollow -or ($st -lt 0 -and ($now - $lastNotifFull) -ge 3000) -or ($now - $lastNotifFull) -ge 60000) {
                $notifFollow = $changed   # look once more on the next round: the list can lag behind the file
                $script:notifStamp = $st
                $lastNotifFull = $now
                Check-Notifications
            }
        }
    } elseif ($now - $lastAcc -ge 60000) { $lastAcc = $now; Recheck-Access }
    if ($script:fsOk -and ($now - $lastTrim) -ge 60000) { $lastTrim = $now; [NotchyShell]::Trim() }

    # Sleep until the next job is due, or wake up at once when a command or an event arrives.
    $now = $sw.ElapsedMilliseconds
    $next = [Math]::Min([Math]::Min($lastVolT + $volEvery, $lastBriT + $briEvery), [Math]::Min($lastMedia + $mediaEvery, $lastFgT + $fgEvery))
    $next = [Math]::Min($next, $lastTrim + 60000)
    if ($script:notifAllowed) { $next = [Math]::Min($next, $lastNotifPoll + $g) } else { $next = [Math]::Min($next, $lastAcc + 60000) }
    $wait = [int][Math]::Max(10, [Math]::Min(10000, $next - $now))
    [void]$sig.WaitOne($wait)
}
exit 0
