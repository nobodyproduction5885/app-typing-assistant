using System.Runtime.InteropServices;
using System.Text;
namespace Typing.Windows;

internal static class NativeMethods
{
    [StructLayout(LayoutKind.Sequential)] internal struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] internal struct GuiInfo { public int Size; public int Flags; public nint Active, Focus, Capture, MenuOwner, MoveSize, Caret; public Rect CaretRect; }
    [StructLayout(LayoutKind.Sequential)] internal struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] internal struct HookData { public uint Key, Scan, Flags, Time; public nint Extra; }
    internal delegate void WinEventDelegate(nint hook, uint evt, nint hwnd, int obj, int child, uint thread, uint time);
    internal delegate nint HookDelegate(int code, nint message, nint data);
    [DllImport("user32.dll")] internal static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] internal static extern bool SetForegroundWindow(nint hwnd);
    [DllImport("user32.dll")] internal static extern bool IsWindow(nint hwnd);
    [DllImport("user32.dll")] internal static extern bool GetWindowRect(nint hwnd, out Rect rect);
    [DllImport("user32.dll")] internal static extern uint GetWindowThreadProcessId(nint hwnd, out uint process);
    [DllImport("user32.dll")] internal static extern bool GetGUIThreadInfo(uint thread, ref GuiInfo info);
    [DllImport("user32.dll")] internal static extern bool ClientToScreen(nint hwnd, ref Point point);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] internal static extern int GetClassName(nint hwnd, StringBuilder name, int maximum);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] internal static extern nint GetWindowLongPtr(nint hwnd, int index);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] internal static extern nint SetWindowLongPtr(nint hwnd, int index, nint value);
    [DllImport("user32.dll")] internal static extern bool SetWindowPos(nint hwnd, nint after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] internal static extern nint SendMessageTimeout(nint hwnd, uint msg, nint wp, nint lp, uint flags, uint timeout, out nint result);
    [DllImport("user32.dll")] internal static extern nint SetWinEventHook(uint min, uint max, nint module, WinEventDelegate callback, uint process, uint thread, uint flags);
    [DllImport("user32.dll")] internal static extern bool UnhookWinEvent(nint hook);
    [DllImport("user32.dll")] internal static extern nint SetWindowsHookEx(int id, HookDelegate callback, nint module, uint thread);
    [DllImport("user32.dll")] internal static extern bool UnhookWindowsHookEx(nint hook);
    [DllImport("user32.dll")] internal static extern nint CallNextHookEx(nint hook, int code, nint wp, nint lp);
    [DllImport("user32.dll")] internal static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] internal static extern bool RegisterHotKey(nint hwnd, int id, uint modifiers, uint key);
    [DllImport("user32.dll")] internal static extern bool UnregisterHotKey(nint hwnd, int id);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] internal static extern nint GetModuleHandle(string? name);
    [DllImport("imm32.dll")] private static extern nint ImmGetContext(nint hwnd);
    [DllImport("imm32.dll")] private static extern bool ImmReleaseContext(nint hwnd, nint context);
    [DllImport("imm32.dll")] private static extern bool ImmGetOpenStatus(nint context);
    internal static bool ImeOpen(nint hwnd)
    {
        nint context = ImmGetContext(hwnd); if (context == 0) return false;
        try { return ImmGetOpenStatus(context); } finally { ImmReleaseContext(hwnd, context); }
    }
    internal static string ProcessName(nint hwnd)
    {
        GetWindowThreadProcessId(hwnd, out uint pid); if (pid == 0) return "";
        try { using var p = Process.GetProcessById((int)pid); return p.ProcessName; } catch (Exception ex) when (ex is ArgumentException or InvalidOperationException or System.ComponentModel.Win32Exception) { return ""; }
    }
    internal static nint FocusedControl()
    {
        var top = GetForegroundWindow(); uint thread = GetWindowThreadProcessId(top, out _);
        var info = new GuiInfo { Size = Marshal.SizeOf<GuiInfo>() };
        return GetGUIThreadInfo(thread, ref info) ? info.Focus : 0;
    }
    internal static bool Send(nint hwnd, uint msg, nint wp, nint lp, out nint result) => SendMessageTimeout(hwnd, msg, wp, lp, 0x0002 | 0x0020, 50, out result) != 0;
    internal static bool IsRichEdit(nint hwnd)
    { var name = new StringBuilder(100); GetClassName(hwnd, name, 100); return name.ToString().StartsWith("RichEdit", StringComparison.OrdinalIgnoreCase); }
    internal static bool IsSafeEdit(nint hwnd)
    {
        var text = new StringBuilder(100); GetClassName(hwnd, text, 100); string cls = text.ToString();
        if (cls != "Edit" && !cls.Equals("RichEdit20W", StringComparison.OrdinalIgnoreCase) && !cls.Equals("RICHEDIT50W", StringComparison.OrdinalIgnoreCase)) return false;
        long style = GetWindowLongPtr(hwnd, -16).ToInt64(); return (style & 0x0020) == 0 && (style & 0x0800) == 0 && Send(hwnd, 0x00D2, 0, 0, out var password) && password == 0;
    }
    internal static (string Text, int Start, int End)? ReadEdit(nint hwnd)
    {
        if (!IsWindow(hwnd) || !IsSafeEdit(hwnd) || !Send(hwnd, 14, 0, 0, out var length)) return null;
        int size = checked((int)length); if (size < 0 || size > 65536) return null;
        nint buffer = Marshal.AllocHGlobal((size + 1) * 2), a = Marshal.AllocHGlobal(4), b = Marshal.AllocHGlobal(4);
        try
        {
            Marshal.WriteInt32(a, 0); Marshal.WriteInt32(b, 0);
            if (!Send(hwnd, 13, size + 1, buffer, out var read) || !Send(hwnd, 0x00B0, a, b, out _)) return null;
            string text = Marshal.PtrToStringUni(buffer, (int)read) ?? "";
            // RichEdit paragraph/object indices can differ from WM_GETTEXT offsets. Until a
            // native text-model adapter is accepted, do not infer those offsets or mutate them.
            if (text.Contains("\r\r\n", StringComparison.Ordinal) || (IsRichEdit(hwnd) && text.IndexOfAny(['\r', '\n', '\uFFFC', '\uFDD0', '\uFDEE', '\uFDDF']) >= 0)) return null;
            int start = Marshal.ReadInt32(a), end = Marshal.ReadInt32(b);
            return start >= 0 && end >= start && end <= text.Length ? (text, start, end) : null;
        }
        finally { Marshal.FreeHGlobal(buffer); Marshal.FreeHGlobal(a); Marshal.FreeHGlobal(b); }
    }
    internal static bool Replace(nint hwnd, int start, int end, string value)
    {
        nint buffer = Marshal.StringToHGlobalUni(value);
        try { return Send(hwnd, 0x00B1, start, end, out _) && Send(hwnd, 0x00C2, 1, buffer, out _); }
        finally { Marshal.FreeHGlobal(buffer); }
    }
}
