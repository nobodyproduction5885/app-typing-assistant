using System.Text.Json;
using System.Windows.Interop;
using System.Windows.Threading;
using Typing.Providers;
using Forms = System.Windows.Forms;
namespace Typing.Windows;

internal sealed record Observation(EditorSnapshot Snapshot);
internal sealed record PickerRequest(EditorSnapshot Snapshot, string Scope);
internal sealed record CycleRequest(int Direction);
internal sealed record CaptureRequest(string Text);
internal sealed record Bookmark(Peer? Peer, string Channel, EditorSnapshot Snapshot, nint Window, NativeTarget? Native);
internal sealed class AppHost : IDisposable
{
    public CatalogStore Store { get; }
    public MachineSettings Settings { get; private set; }
    public string Profile { get; }
    public ObservableCollection<string> Diagnostics { get; } = [];
    public bool PickerOpen => picker is not null;
    public bool Exiting { get; private set; }
    private Matcher matcher;
    private readonly PipeServer server;
    private readonly SuggestionWindow popup = new();
    private NativeEditor? native;
    private Forms.NotifyIcon? tray;
    private SettingsWindow? settingsWindow;
    private PickerWindow? picker;
    private Bookmark? bookmark;
    private bool pickerTransfer;
    private CompletionSession? session;
    private Peer? peer;
    private string channel = "";
    private nint targetWindow;
    private NativeTarget? nativeTarget;
    private long nativeSequence;
    private string lastApplication = "";
    private VaultClient? provider;
    private readonly SemaphoreSlim providerLock = new(1, 1);
    private readonly CancellationTokenSource lifetime = new();
    public AppHost(string profile)
    {
        Profile = profile;
        Store = new CatalogStore(LocalIdentity.DataRoot(profile));
        var path = Path.Combine(Store.Root, "machine-settings.json");
        Settings = File.Exists(path) ? JsonSerializer.Deserialize<MachineSettings>(File.ReadAllText(path), Codec.Json) ?? throw new InvalidDataException("Settings are empty.") : new();
        Guard.Settings(Settings); matcher = new(Store.Snapshot);
        Store.Changed += () => { matcher = new(Store.Snapshot); Cancel("catalog-changed"); };
        server = new PipeServer(LocalIdentity.PipeName(profile), (p, m) => Application.Current.Dispatcher.InvokeAsync(() => Receive(p, m)).Task.Unwrap(), p =>
        {
            if (!Exiting) Application.Current.Dispatcher.BeginInvoke(() => { if (peer == p || bookmark?.Peer == p) Cancel("disconnected"); });
        });
    }
    public void Start(bool showSettings)
    {
        native = new NativeEditor(this); server.Start();
        tray = new Forms.NotifyIcon { Text = "Typing Assistant", Icon = System.Drawing.SystemIcons.Application, Visible = true };
        tray.DoubleClick += (_, _) => ShowSettings(); UpdateTray();
        Microsoft.Win32.SystemEvents.SessionSwitch += OnSessionSwitch;
        Microsoft.Win32.SystemEvents.PowerModeChanged += OnPower;
        if (showSettings) ShowSettings();
        Record("STARTED");
    }
    private void OnSessionSwitch(object? sender, Microsoft.Win32.SessionSwitchEventArgs e) => Application.Current.Dispatcher.BeginInvoke(() => Cancel("session-switch"));
    private void OnPower(object? sender, Microsoft.Win32.PowerModeChangedEventArgs e) => Application.Current.Dispatcher.BeginInvoke(() => Cancel("power-change"));
    public void Record(string code)
    {
        if (code.Any(c => !char.IsAsciiLetterOrDigit(c) && c != '_')) code = "OPERATION_STATUS";
        string line = DateTimeOffset.Now.ToString("HH:mm:ss") + "  " + code;
        Diagnostics.Insert(0, line); while (Diagnostics.Count > 100) Diagnostics.RemoveAt(Diagnostics.Count - 1);
        // Content-free in-memory diagnostics. No automatic transcript or prompt persistence.
    }
    private void UpdateTray()
    {
        if (tray is null) return;
        var menu = new Forms.ContextMenuStrip();
        menu.Items.Add("Repository / prompt lookup", null, (_, _) => OpenLookup("repos"));
        menu.Items.Add("Settings", null, (_, _) => ShowSettings());
        menu.Items.Add(new Forms.ToolStripSeparator());
        menu.Items.Add(Settings.Paused ? "Resume completion" : "Pause completion", null, (_, _) => Ui.Safe(() => UpdateSettings(Settings with { Paused = !Settings.Paused })));
        menu.Items.Add("Pause / resume last application", null, (_, _) => Ui.Safe(() =>
        {
            if (lastApplication.Length == 0) return;
            var list = Settings.DisabledApplications.ToList();
            if (list.RemoveAll(x => x.Equals(lastApplication, StringComparison.OrdinalIgnoreCase)) == 0) list.Add(lastApplication);
            UpdateSettings(Settings with { DisabledApplications = list });
        }));
        menu.Items.Add("Exit", null, (_, _) => { Exiting = true; Cancel("exit"); Application.Current.Shutdown(); });
        var old = tray.ContextMenuStrip; tray.ContextMenuStrip = menu; old?.Dispose();
    }
    public void UpdateSettings(MachineSettings value)
    {
        Guard.Settings(value); CatalogStore.SaveFile(Path.Combine(Store.Root, "machine-settings.json"), value, true);
        Settings = value; Cancel("settings-changed"); native?.Configure(); UpdateTray();
        foreach (var p in server.Snapshot()) _ = Send(p, new Message { Type = "ready", Payload = Codec.Element(new { enabled = !Settings.Paused, keys = Settings.Keys }) });
    }
    public void ShowSettings()
    {
        if (settingsWindow is null) { settingsWindow = new SettingsWindow(this); settingsWindow.Closed += (_, _) => settingsWindow = null; }
        settingsWindow.Show(); if (settingsWindow.WindowState == WindowState.Minimized) settingsWindow.WindowState = WindowState.Normal; settingsWindow.Activate();
    }
    public IReadOnlyList<Candidate> Search(string q, IReadOnlyList<string>? groups = null) => matcher.Search(q, groups ?? Store.Snapshot.ActiveGroupIds, true, Settings.MinimumPrefix);
    private static bool IsEdge(nint hwnd) => NativeMethods.ProcessName(hwnd).Equals("msedge", StringComparison.OrdinalIgnoreCase);
    private async Task Send(Peer p, Message message)
    {
        try { await p.SendAsync(message); } catch (Exception e) when (e is IOException or OperationCanceledException or ObjectDisposedException) { Record("BRIDGE_DISCONNECTED"); }
    }
    private Task SendCancel(Peer p, string targetChannel, EditorSnapshot snapshot) => Send(p, new Message
    {
        Type = "cancel", Channel = targetChannel, Payload = Codec.Element(new { targetId = snapshot.TargetId, version = snapshot.Version })
    });
    private bool Owns(Peer p, Message m) => peer == p && channel == m.Channel && session is not null && session.Id == m.Session;
    private async Task Receive(Peer p, Message m)
    {
        if (Exiting) return;
        switch (m.Type)
        {
            case "showSettings": ShowSettings(); return;
            case "hello": await Send(p, new Message { Type = "ready", Payload = Codec.Element(new { enabled = !Settings.Paused, keys = Settings.Keys }) }); return;
            case "cancelAll": Cancel("browser-context-change"); return;
            // The browser already invalidated this observation. Echoing its cancel can race
            // a replacement observe queued on the same channel.
            case "cancel": if ((peer == p && channel == m.Channel) || (bookmark?.Peer == p && bookmark.Channel == m.Channel)) Cancel("editor-changed", false); return;
            case "editResult":
                if (Owns(p, m) && session!.Finish(m.Read<EditResult>())) { Record(session.State); Reset(false); }
                return;
            case "capture":
                if (!Settings.Paused) { var text = m.Read<CaptureRequest>().Text; Guard.Text(text, Guard.MaxTextBytes, "captured text"); QuickAdd(text); }
                return;
        }
        if (Settings.Paused) return;
        if (m.Type is "observe" or "picker")
        {
            nint foreground = NativeMethods.GetForegroundWindow(); if (!IsEdge(foreground)) return;
            var snapshot = m.Type == "observe" ? m.Read<Observation>().Snapshot : m.Read<PickerRequest>().Snapshot;
            snapshot.Validate(); var rule = Rules.Decide(Store.Snapshot, Settings, snapshot.Site, "msedge", snapshot.GroupIds);
            if (!rule.Allowed || (m.Type == "observe" && !rule.Automatic)) { await SendCancel(p, m.Channel, snapshot); return; }
            if (m.Type == "picker")
            {
                bool sameSource = peer == p && channel == m.Channel;
                Reset(!sameSource);
                if (picker is not null) { bookmark = null; picker.Close(); }
                bookmark = new(p, m.Channel, snapshot, foreground, null);
                await Send(p, new Message { Type = "pickerOpen", Channel = m.Channel }); ShowPicker(m.Read<PickerRequest>().Scope); return;
            }
            var candidates = matcher.Search(snapshot.Expected, rule.Groups, false, Settings.MinimumPrefix);
            bool different = peer != p || channel != m.Channel;
            Reset(different);
            if (candidates.Count == 0) { await SendCancel(p, m.Channel, snapshot); return; }
            session = new(snapshot, candidates, m.Seq); peer = p; channel = m.Channel; targetWindow = foreground; nativeTarget = null;
            await Present(); return;
        }
        if (!Owns(p, m) || NativeMethods.GetForegroundWindow() != targetWindow) return;
        if (m.Type == "cycle")
        {
            if (session!.Cycle(m.Read<CycleRequest>().Direction, m.Seq, m.Revision)) await Present();
            else Cancel("stale-presentation");
        }
        else if (m.Type == "accept")
        {
            var edit = session!.Accept(m.Seq, m.Revision); if (edit is null) { Cancel("stale-accept"); return; }
            popup.Hide(); await Send(p, new Message { Type = "apply", Channel = channel, Session = session.Id, Revision = session.PresentationRevision, Payload = Codec.Element(edit) });
            Expire(session);
        }
    }
    private async Task Present()
    {
        if (session is null) return;
        popup.Present(session, Settings.Keys, targetWindow);
        if (peer is not null) await Send(peer, new Message { Type = "present", Channel = channel, Session = session.Id, Revision = session.PresentationRevision, Payload = Codec.Element(new { version = session.Snapshot.Version }) });
        else if (native is not null) native.Gate = true;
    }
    private async void Expire(CompletionSession pending)
    {
        try { await Task.Delay(2500, lifetime.Token); } catch (OperationCanceledException) { return; }
        if (session == pending && pending.State == "applying") { Cancel("confirmation-timeout"); }
    }
    private void Reset(bool notify)
    {
        if (notify && peer is not null && session is not null) _ = SendCancel(peer, channel, session.Snapshot);
        if (session?.State == "applying") Record("INSERT_OUTCOME_UNKNOWN");
        session?.Cancel(); session = null; peer = null; channel = ""; targetWindow = 0; nativeTarget = null;
        popup.Hide(); if (native is not null) native.Gate = false;
    }
    public void Cancel(string reason, bool notify = true)
    {
        Reset(notify);
        if (!pickerTransfer && bookmark is not null)
        {
            if (notify && bookmark.Peer is not null) _ = SendCancel(bookmark.Peer, bookmark.Channel, bookmark.Snapshot);
            bookmark = null; picker?.InvalidateDestination();
        }
    }
    public void ForegroundChanged(nint foreground)
    {
        string process = NativeMethods.ProcessName(foreground);
        if (process.Length > 0 && process != Process.GetCurrentProcess().ProcessName) lastApplication = process;
        if (pickerTransfer) return;
        if (picker is not null)
        {
            var handle = new WindowInteropHelper(picker).Handle;
            if (foreground == handle) return;
            if (bookmark is not null) Cancel("picker-focus-changed");
        }
        if (session is not null && foreground != targetWindow) Reset(true);
    }
    public void NativeObserved(NativeTarget target)
    {
        if (PickerOpen) return;
        var rule = Rules.Decide(Store.Snapshot, Settings, "", target.Process);
        if (!rule.Allowed || !rule.Automatic) { NativeCleared(); return; }
        var candidates = matcher.Search(target.Snapshot.Expected, rule.Groups, false, Settings.MinimumPrefix);
        Reset(true); if (candidates.Count == 0) return;
        nativeTarget = target; targetWindow = target.Window; session = new(target.Snapshot, candidates, ++nativeSequence);
        _ = Present();
    }
    public void NativeCleared() { if (peer is null && !PickerOpen) Reset(false); }
    public void NativeKey(string action)
    {
        if (session is null || nativeTarget is null || peer is not null || NativeMethods.GetForegroundWindow() != targetWindow) return;
        if (action == "dismiss") { native?.Dismiss(); Reset(false); return; }
        if (action is "next" or "previous") { session.Cycle(action == "next" ? 1 : -1, ++nativeSequence, session.PresentationRevision); _ = Present(); return; }
        var edit = session.Accept(++nativeSequence, session.PresentationRevision);
        if (edit is null || native is null) return;
        var result = native.Apply(nativeTarget, edit); session.Finish(result); Record(result.Status); Reset(false);
    }
    public void OpenLookup(string scope, NativeTarget? target = null)
    {
        Cancel("lookup"); if (picker is not null) picker.Close(); bookmark = target is null ? null : new(null, "", target.Snapshot, target.Window, target);
        ShowPicker(scope);
    }
    private void ShowPicker(string scope)
    {
        if (picker is not null) { picker.Activate(); return; }
        picker = new PickerWindow(this, scope == "prompts", bookmark is not null, bookmark?.Snapshot.Expected ?? "");
        picker.Closed += (_, _) =>
        {
            picker = null;
            if (!pickerTransfer && bookmark is not null)
            {
                if (bookmark.Peer is not null) _ = SendCancel(bookmark.Peer, bookmark.Channel, bookmark.Snapshot);
                bookmark = null;
            }
        };
        picker.Show(); picker.Activate();
    }
    public async Task InsertFromPicker(string text)
    {
        Guard.Text(text, Guard.MaxTextBytes, "insertion");
        var saved = bookmark; var window = picker;
        if (saved is null || window is null || NativeMethods.GetForegroundWindow() != new WindowInteropHelper(window).Handle || !NativeMethods.IsWindow(saved.Window)) throw new InvalidOperationException("The destination is no longer valid. Use explicit Copy or reopen lookup from your editor.");
        pickerTransfer = true;
        try
        {
            window.Hide();
            if (!NativeMethods.SetForegroundWindow(saved.Window)) { window.Show(); throw new InvalidOperationException("Windows did not restore the destination. Nothing was inserted."); }
            await Task.Delay(80, lifetime.Token);
            if (NativeMethods.GetForegroundWindow() != saved.Window) throw new InvalidOperationException("Focus changed. Nothing was inserted.");
            var chosen = new Candidate("picker", "Selected text", text, "Lookup", "Explicit approval", 1);
            session = new(saved.Snapshot, [chosen], 0); targetWindow = saved.Window; peer = saved.Peer; channel = saved.Channel; nativeTarget = saved.Native;
            var edit = session.Accept(1, 1, true)!;
            if (saved.Peer is not null) { await Send(saved.Peer, new Message { Type = "apply", Channel = channel, Session = session.Id, Revision = 1, Payload = Codec.Element(edit) }); Expire(session); }
            else if (saved.Native is not null && native is not null) { var result = native.Apply(saved.Native, edit); Record(result.Status); Reset(false); }
            bookmark = null; window.Close();
        }
        catch
        {
            bookmark = null; Reset(true); window.InvalidateDestination();
            if (window.IsLoaded) { window.Show(); window.Activate(); }
            throw;
        }
        finally { pickerTransfer = false; }
    }
    public void QuickAdd(string text)
    {
        var initial = new Entry { Label = text.Length <= 80 ? text : "New snippet", InsertText = text, Kind = text.Any(char.IsWhiteSpace) ? "snippet" : "repository" };
        var captured = Store.Snapshot;
        var dialog = new EntryWindow(captured, initial, true);
        if (dialog.ShowDialog() == true && dialog.Result is not null)
        {
            var c = Codec.Clone(captured); c.Entries.Add(dialog.Result);
            var group = c.Groups.FirstOrDefault(g => g.Id == dialog.GroupId); group?.IncludeEntryIds.Add(dialog.Result.Id);
            Store.Save(c, c.Revision);
        }
    }
    public async Task<VaultClient> GetProvider(CancellationToken ct)
    {
        await providerLock.WaitAsync(ct);
        try
        {
            if (provider is not null) return provider;
            if (Settings.VaultIdentity.Length == 0) throw new InvalidOperationException("Pair an existing vault in Connections first. Repository lookup still works offline.");
            var created = new VaultClient();
            try { await created.ConnectAsync(Settings.NodeExecutable, ProviderScript(), Settings.VaultPath, Settings.VaultIdentity, ct); provider = created; return created; }
            catch { await created.DisposeAsync(); throw; }
        }
        finally { providerLock.Release(); }
    }
    public string ProviderScript() => Path.Combine(AppContext.BaseDirectory, "providers", "prompt-vault-readonly", "server.mjs");
    public async Task PairProvider(string node, string vault)
    {
        var candidate = new VaultClient();
        try
        {
            var identity = await candidate.ConnectAsync(node, ProviderScript(), vault, "", lifetime.Token);
            if (!Ui.Confirm($"Pair this read-only vault?\n\n{vault}\n\nIdentity: {identity.VaultId}\nFormat: {identity.Format}\n\nNo prompt editing tools are exposed.")) return;
            UpdateSettings(Settings with { NodeExecutable = node, VaultPath = vault, VaultIdentity = identity.VaultId });
            var old = provider; provider = candidate; candidate = null!; if (old is not null) await old.DisposeAsync();
            Record("VAULT_PAIRED");
        }
        finally { if (candidate is not null) await candidate.DisposeAsync(); }
    }
    public void Dispose()
    {
        if (lifetime.IsCancellationRequested) return;
        Exiting = true; lifetime.Cancel();
        Microsoft.Win32.SystemEvents.SessionSwitch -= OnSessionSwitch; Microsoft.Win32.SystemEvents.PowerModeChanged -= OnPower;
        server.Dispose(); native?.Dispose(); tray?.Dispose(); popup.Close(); Store.Dispose();
        if (provider is not null) _ = provider.DisposeAsync();
    }
}
