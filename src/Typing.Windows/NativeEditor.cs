using System.Runtime.InteropServices;
using System.Windows.Interop;
using System.Windows.Threading;
namespace Typing.Windows;

internal sealed record NativeTarget(nint Window, nint Control, string Process, string FullText, EditorSnapshot Snapshot);
internal sealed class NativeEditor : IDisposable
{
    private readonly AppHost host;
    private readonly NativeMethods.WinEventDelegate events;
    private readonly NativeMethods.HookDelegate keys;
    private readonly List<nint> subscriptions = [];
    private readonly HwndSource messages;
    private nint hook;
    private bool disposed, editing, pollQueued, acceptHeld;
    private readonly HashSet<uint> swallowed = [];
    private long version;
    private nint lastControl;
    private string lastFingerprint = "";
    private bool registered;
    private int? suppressedStart;
    private KeyChord next = KeyChord.Parse("Shift+Space"), previous = KeyChord.Parse("Ctrl+Shift+Space"), accept = KeyChord.Parse("Tab");
    public bool Gate { get; set; }
    public NativeTarget? Current { get; private set; }
    public NativeEditor(AppHost host)
    {
        this.host = host; events = OnEvent; keys = OnKey;
        messages = new HwndSource(new HwndSourceParameters("Typing Assistant control") { Width = 0, Height = 0, WindowStyle = 0, ParentWindow = new nint(-3) });
        messages.AddHook(OnWindowMessage);
        foreach (uint evt in new uint[] { 3, 0x8005, 0x800E, 0x8014 }) subscriptions.Add(NativeMethods.SetWinEventHook(evt, evt, 0, events, 0, 0, 0));
        hook = NativeMethods.SetWindowsHookEx(13, keys, NativeMethods.GetModuleHandle(null), 0);
        if (hook == 0 || subscriptions.Any(h => h == 0)) host.Record("NATIVE_HOOK_UNAVAILABLE");
        Configure();
    }
    public void Configure()
    {
        next = KeyChord.Parse(host.Settings.Keys.Next); previous = KeyChord.Parse(host.Settings.Keys.Previous); accept = KeyChord.Parse(host.Settings.Keys.Accept);
        Gate = false; RefreshHotkey();
    }
    public void RefreshHotkey()
    {
        if (registered) { NativeMethods.UnregisterHotKey(messages.Handle, 1); registered = false; }
        string app = NativeMethods.ProcessName(NativeMethods.GetForegroundWindow());
        if (host.Settings.Paused || app.Equals("msedge", StringComparison.OrdinalIgnoreCase) || app == Process.GetCurrentProcess().ProcessName) return;
        var chord = KeyChord.Parse(host.Settings.Keys.Lookup);
        uint mods = 0x4000u | (chord.Control ? 2u : 0) | (chord.Shift ? 4u : 0) | (chord.Alt ? 1u : 0);
        registered = NativeMethods.RegisterHotKey(messages.Handle, 1, mods, (uint)chord.VirtualKey);
        if (!registered) host.Record("LOOKUP_SHORTCUT_COLLISION");
    }
    private nint OnWindowMessage(nint hwnd, int msg, nint wp, nint lp, ref bool handled)
    {
        if (msg == 0x0312 && wp == 1)
        {
            handled = true;
            var target = Capture(true);
            host.OpenLookup("repos", target);
        }
        return 0;
    }
    private void OnEvent(nint h, uint evt, nint hwnd, int obj, int child, uint thread, uint time)
    {
        if (disposed || editing) return;
        Application.Current.Dispatcher.BeginInvoke(() =>
        {
            if (disposed) return;
            if (evt == 3) { Gate = false; host.ForegroundChanged(NativeMethods.GetForegroundWindow()); RefreshHotkey(); }
            if (pollQueued) return; pollQueued = true;
            Application.Current.Dispatcher.BeginInvoke(DispatcherPriority.Background, new Action(() => { pollQueued = false; Poll(); }));
        });
    }
    private bool Allowed(string app) => !host.Settings.Paused && host.Settings.NativeApplications.Contains(app, StringComparer.OrdinalIgnoreCase) && !host.Settings.DisabledApplications.Contains(app, StringComparer.OrdinalIgnoreCase)
        && !new[] { "msedge", "WindowsTerminal", "cmd", "powershell", "pwsh", "EXCEL", "CredentialUIBroker", "LogonUI" }.Contains(app, StringComparer.OrdinalIgnoreCase);
    public NativeTarget? Capture(bool manual)
    {
        nint top = NativeMethods.GetForegroundWindow(); string app = NativeMethods.ProcessName(top);
        if (!Allowed(app)) return null;
        nint control = NativeMethods.FocusedControl(); if (NativeMethods.ImeOpen(control)) return null; var state = NativeMethods.ReadEdit(control); if (state is null) return null;
        var (text, selectionStart, selectionEnd) = state.Value;
        if (control != lastControl) { lastControl = control; suppressedStart = null; lastFingerprint = ""; }
        string fingerprint = $"{selectionStart}:{selectionEnd}:" + text;
        if (fingerprint != lastFingerprint) { lastFingerprint = fingerprint; version++; }
        int start = selectionStart, end = selectionEnd; string kind = manual ? "repos" : "token";
        if (!manual)
        {
            if (start == end && start >= 3 && (start == 3 || char.IsWhiteSpace(text[start - 4])) && text.Substring(start - 3, 3) is "~r " or "~p ") { kind = text[start - 2] == 'p' ? "prompts" : "repos"; start -= 3; }
            else { var token = Tokens.AtEnd(text, start, end); if (token is null) return null; start = token.Start; end = token.End; }
        }
        NativeMethods.GetWindowThreadProcessId(control, out uint pid);
        var info = new NativeMethods.GuiInfo { Size = Marshal.SizeOf<NativeMethods.GuiInfo>() };
        var thread = NativeMethods.GetWindowThreadProcessId(top, out _); NativeMethods.GetGUIThreadInfo(thread, ref info);
        var point = new NativeMethods.Point { X = info.CaretRect.Left, Y = info.CaretRect.Bottom };
        if (info.Caret != 0) NativeMethods.ClientToScreen(info.Caret, ref point);
        else { NativeMethods.GetWindowRect(control, out var r); point.X = r.Left; point.Y = r.Top + 28; }
        var snapshot = new EditorSnapshot { TargetId = $"native:{pid}:{control}", Version = version, Start = start, End = end, SelectionStart = selectionStart, SelectionEnd = selectionEnd, Expected = text[start..end], Before = Tokens.Before(text, start), After = Tokens.After(text, end), Kind = kind, X = point.X, Y = point.Y, Scale = 1 };
        return new(top, control, app, text, snapshot);
    }
    private void Poll()
    {
        if (disposed || editing || host.PickerOpen) return;
        var target = Capture(false);
        if (target is null) { suppressedStart = null; Current = null; Gate = false; host.NativeCleared(); return; }
        if (Current?.Snapshot == target.Snapshot) return;
        Current = target;
        if (suppressedStart == target.Snapshot.Start) return;
        suppressedStart = null;
        if (target.Snapshot.Kind != "token") host.OpenLookup(target.Snapshot.Kind, target);
        else host.NativeObserved(target);
    }
    public void Dismiss() { suppressedStart = Current?.Snapshot.Start; Gate = false; }
    public EditResult Apply(NativeTarget target, ApplyEdit edit)
    {
        if (NativeMethods.GetForegroundWindow() != target.Window || NativeMethods.FocusedControl() != target.Control || !Allowed(target.Process) || NativeMethods.ImeOpen(target.Control)) return new(edit.OperationId, "RejectedBeforeEdit");
        if (NativeMethods.IsRichEdit(target.Control) && edit.Text.IndexOfAny(['\r', '\n']) >= 0) return new(edit.OperationId, "RejectedBeforeEdit");
        if (target.FullText.Length - target.Snapshot.Expected.Length + edit.Text.Length > 65536) return new(edit.OperationId, "RejectedBeforeEdit");
        var now = NativeMethods.ReadEdit(target.Control);
        if (now is null || now.Value.Text != target.FullText || now.Value.Start != target.Snapshot.SelectionStart || now.Value.End != target.Snapshot.SelectionEnd) return new(edit.OperationId, "RejectedBeforeEdit");
        editing = true; Gate = false;
        try
        {
            bool sent = NativeMethods.Replace(target.Control, target.Snapshot.Start, target.Snapshot.End, edit.Text);
            var after = NativeMethods.ReadEdit(target.Control);
            string wanted = target.FullText[..target.Snapshot.Start] + edit.Text + target.FullText[target.Snapshot.End..];
            bool confirmed = sent && after is not null && after.Value.Text == wanted && after.Value.Start == target.Snapshot.Start + edit.Text.Length && after.Value.End == after.Value.Start;
            return new(edit.OperationId, confirmed ? "AppliedConfirmed" : "OutcomeUnknown");
        }
        finally { editing = false; Current = null; lastFingerprint = ""; }
    }
    private static bool Down(int vk) => (NativeMethods.GetAsyncKeyState(vk) & 0x8000) != 0;
    private static bool Matches(uint vk, KeyChord c) => vk == c.VirtualKey && c.Control == Down(17) && c.Shift == Down(16) && c.Alt == Down(18) && !Down(91) && !Down(92) && !Down(165);
    private nint OnKey(int code, nint message, nint data)
    {
        if (code >= 0)
        {
            var key = Marshal.PtrToStructure<NativeMethods.HookData>(data);
            bool up = message == 0x0101 || message == 0x0105;
            if (up && swallowed.Remove(key.Key)) { if (key.Key == accept.VirtualKey) acceptHeld = false; return 1; }
            if (!up && Gate && Current is not null && NativeMethods.GetForegroundWindow() == Current.Window && (key.Flags & 0x10) == 0)
            {
                string? action = key.Key == 27 ? "dismiss" : Matches(key.Key, next) ? "next" : Matches(key.Key, previous) ? "previous" : Matches(key.Key, accept) ? "accept" : null;
                if (action is not null)
                {
                    swallowed.Add(key.Key);
                    if (action != "accept" || !acceptHeld) { if (action == "accept") acceptHeld = true; Application.Current.Dispatcher.BeginInvoke(() => host.NativeKey(action)); }
                    return 1;
                }
            }
        }
        return NativeMethods.CallNextHookEx(hook, code, message, data);
    }
    public void Dispose()
    {
        disposed = true; Gate = false;
        foreach (var subscription in subscriptions) if (subscription != 0) NativeMethods.UnhookWinEvent(subscription);
        if (hook != 0) NativeMethods.UnhookWindowsHookEx(hook);
        if (registered) NativeMethods.UnregisterHotKey(messages.Handle, 1);
        messages.Dispose();
    }
}
