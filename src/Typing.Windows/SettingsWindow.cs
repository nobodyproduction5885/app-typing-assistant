using System.Text.Json;
using System.Windows.Automation;
using Microsoft.Win32;
namespace Typing.Windows;

internal sealed class SettingsWindow : Window
{
    private readonly AppHost host;
    private readonly TabControl tabs = new();
    private Catalog view = new();
    private DataGrid entries = new();
    private TextBox filter = new();
    private ComboBox filterGroup = new();
    private ListBox groups = new();
    private DataGrid rules = new();
    private TextBlock summary = new();
    private bool refreshing;
    public SettingsWindow(AppHost host)
    {
        this.host = host; Title = "Typing Assistant — settings"; Width = 1060; Height = 810; MinWidth = 720; MinHeight = 500;
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        var root = new DockPanel { Margin = new Thickness(24) }; Content = root;
        var header = new StackPanel(); DockPanel.SetDock(header, Dock.Top); root.Children.Add(header);
        header.Children.Add(Ui.Text("Typing Assistant", 28, true));
        summary = Ui.Text("Exact text. Your groups. Nothing sent until you accept.", 13); header.Children.Add(summary);
        root.Children.Add(tabs);
        tabs.Items.Add(new TabItem { Header = "Library", Content = Library() });
        tabs.Items.Add(new TabItem { Header = "Rules and keys", Content = RulesAndKeys() });
        tabs.Items.Add(new TabItem { Header = "Connections", Content = Connections() });
        tabs.Items.Add(new TabItem { Header = "Diagnostics", Content = DiagnosticsPanel() });
        host.Store.Changed += Refresh;
        Closed += (_, _) => host.Store.Changed -= Refresh;
        Refresh();
    }
    private FrameworkElement Library()
    {
        var subtabs = new TabControl();
        var catalogPanel = Ui.Stack();
        catalogPanel.Children.Add(Ui.Text("Your completion catalog", 20, true));
        var filterBar = new DockPanel(); filterGroup = new ComboBox { DisplayMemberPath = "Name", SelectedValuePath = "Id", Width = 230, Margin = new Thickness(0, 0, 12, 8) }; AutomationProperties.SetName(filterGroup, "Filter group"); DockPanel.SetDock(filterGroup, Dock.Left); filterBar.Children.Add(filterGroup);
        filter = new TextBox { Margin = new Thickness(0, 0, 0, 8) }; AutomationProperties.SetName(filter, "Filter catalog"); filterBar.Children.Add(filter); catalogPanel.Children.Add(filterBar);
        filter.TextChanged += (_, _) => FilterEntries(); filterGroup.SelectionChanged += (_, _) => FilterEntries();
        entries = new DataGrid { AutoGenerateColumns = false, IsReadOnly = true, CanUserAddRows = false, Height = 315, SelectionMode = DataGridSelectionMode.Single }; AutomationProperties.SetName(entries, "Catalog entries");
        entries.Columns.Add(Ui.Column("Label", "Label", 2)); entries.Columns.Add(Ui.Column("Exact text", "InsertText", 3)); entries.Columns.Add(Ui.Column("Type", "Kind")); entries.Columns.Add(Ui.Column("Enabled", "Enabled")); catalogPanel.Children.Add(entries);
        var actions = new WrapPanel();
        actions.Children.Add(Ui.Button("Add entry", () => EditEntry(null)));
        actions.Children.Add(Ui.Button("Edit selected", () => { if (entries.SelectedItem is Entry e) EditEntry(e); }));
        actions.Children.Add(Ui.Button("Delete selected", () =>
        {
            if (entries.SelectedItem is Entry e && Ui.Confirm($"Delete '{e.Label}' from this catalog and its groups? Prompt Vault content is not affected.")) host.Store.Save(CatalogOperations.Delete(view, e.Id), view.Revision);
        }));
        actions.Children.Add(Ui.Button("Bulk paste", () => BulkDialog("")));
        actions.Children.Add(Ui.Button("Discover folder", () =>
        {
            var dialog = new OpenFolderDialog { Title = "Choose one repository root — immediate children only" };
            if (dialog.ShowDialog(this) == true) BulkDialog(string.Join(Environment.NewLine, CatalogOperations.Discover(dialog.FolderName)));
        }));
        catalogPanel.Children.Add(actions);
        var data = new WrapPanel(); data.Children.Add(Ui.Button("Export backup", Export)); data.Children.Add(Ui.Button("Preview catalog restore", Restore)); catalogPanel.Children.Add(data);
        catalogPanel.Children.Add(Ui.Text("Backups contain the portable catalog, not local paths or provider configuration. Existing export files are not overwritten.", 12));
        subtabs.Items.Add(new TabItem { Header = "Entries", Content = Ui.Scroll(catalogPanel) });
        var gp = Ui.Stack(); gp.Children.Add(Ui.Text("Groups and priority", 20, true));
        gp.Children.Add(Ui.Text("Selected groups are the default profile. Top-to-bottom order sets priority. Prefix rules only include entries already approved in this catalog.", 12));
        groups = new ListBox { Height = 280, SelectionMode = SelectionMode.Multiple, DisplayMemberPath = "Name" }; AutomationProperties.SetName(groups, "Groups and default membership"); gp.Children.Add(groups);
        var ga = new WrapPanel();
        ga.Children.Add(Ui.Button("Add group", () => EditGroup(null)));
        ga.Children.Add(Ui.Button("Edit selected", () => { if (groups.SelectedItem is Group g) EditGroup(g); }));
        ga.Children.Add(Ui.Button("Move up", () => MoveGroup(-1))); ga.Children.Add(Ui.Button("Move down", () => MoveGroup(1)));
        ga.Children.Add(Ui.Button("Delete group", () =>
        {
            if (groups.SelectedItem is not Group g || !Ui.Confirm("Delete this group? Its entries remain in the catalog. Rules referencing it will no longer select it.")) return;
            var c = Codec.Clone(view); c.Groups.RemoveAll(x => x.Id == g.Id); c.ActiveGroupIds.RemoveAll(x => x == g.Id);
            foreach (var r in c.Rules) r.GroupIds.RemoveAll(x => x == g.Id); host.Store.Save(c, view.Revision);
        }));
        gp.Children.Add(ga); gp.Children.Add(Ui.Button("Use selected groups as defaults", () =>
        {
            var selected = groups.SelectedItems.Cast<Group>().Select(g => g.Id).ToHashSet();
            var c = view with { ActiveGroupIds = view.Groups.Where(g => selected.Contains(g.Id)).Select(g => g.Id).ToList() }; host.Store.Save(c, view.Revision);
        }));
        subtabs.Items.Add(new TabItem { Header = "Groups", Content = Ui.Scroll(gp) });
        var test = Ui.Stack(); test.Children.Add(Ui.Text("Test matching without touching another app", 20, true));
        var q = Ui.Field(test, "Query"); var automatic = new CheckBox { Content = "Apply automatic-completion threshold", IsChecked = false }; test.Children.Add(automatic);
        var result = new DataGrid { IsReadOnly = true, CanUserAddRows = false, AutoGenerateColumns = false, Height = 260 }; result.Columns.Add(Ui.Column("Text", "Text", 3)); result.Columns.Add(Ui.Column("Group", "Group")); result.Columns.Add(Ui.Column("Reason", "Reason", 2)); test.Children.Add(result);
        void Search() => Ui.Safe(() => result.ItemsSource = new Matcher(host.Store.Snapshot).Search(q.Text, host.Store.Snapshot.ActiveGroupIds, automatic.IsChecked != true, host.Settings.MinimumPrefix));
        q.TextChanged += (_, _) => Search(); automatic.Click += (_, _) => Search();
        var site = Ui.Field(test, "Rule-test origin", "https://example.com"); var app = Ui.Field(test, "Rule-test process", "msedge"); var reason = Ui.Text("", 12); reason.TextWrapping = TextWrapping.Wrap;
        test.Children.Add(Ui.Button("Explain effective rule", () => { var r = Rules.Decide(host.Store.Snapshot, host.Settings, site.Text, app.Text); reason.Text = $"Allowed: {r.Allowed} · Automatic: {r.Automatic}\n{r.Reason}\nGroups: {string.Join(", ", r.Groups)}"; })); test.Children.Add(reason);
        subtabs.Items.Add(new TabItem { Header = "Test field", Content = Ui.Scroll(test) }); return subtabs;
    }
    private FrameworkElement RulesAndKeys()
    {
        var body = Ui.Stack(); body.Children.Add(Ui.Text("Contextual keys", 20, true));
        body.Children.Add(Ui.Text("Keys are intercepted only during a valid suggestion session. The separate lookup shortcut is explicit. Enter is never an acceptance shortcut.", 12));
        var next = Ui.Field(body, "Next candidate", host.Settings.Keys.Next); var previous = Ui.Field(body, "Previous candidate", host.Settings.Keys.Previous); var accept = Ui.Field(body, "Accept", host.Settings.Keys.Accept); var lookup = Ui.Field(body, "Private lookup", host.Settings.Keys.Lookup);
        foreach (var field in new[] { next, previous, accept, lookup })
        {
            field.ToolTip = "Type a chord or press the desired key combination with Ctrl or Alt to record it.";
            field.PreviewKeyDown += (_, e) =>
            {
                var mods = Keyboard.Modifiers; if ((mods & (ModifierKeys.Control | ModifierKeys.Alt)) == 0) return;
                Key key = e.Key == Key.System ? e.SystemKey : e.Key;
                string? name = key switch { Key.Space => "Space", Key.Tab => "Tab", Key.Oem3 => "Tilde", _ => (int)key >= (int)Key.A && (int)key <= (int)Key.Z ? key.ToString() : null };
                if (name is null) return;
                var parts = new List<string>(); if (mods.HasFlag(ModifierKeys.Control)) parts.Add("Ctrl"); if (mods.HasFlag(ModifierKeys.Shift)) parts.Add("Shift"); if (mods.HasFlag(ModifierKeys.Alt)) parts.Add("Alt"); parts.Add(name);
                field.Text = string.Join("+", parts); e.Handled = true;
            };
        }
        var threshold = Ui.Field(body, "Minimum automatic prefix length (1–64)", host.Settings.MinimumPrefix.ToString());
        var native = Ui.Field(body, "Native application allowlist — process names without .exe, one per line", string.Join(Environment.NewLine, host.Settings.NativeApplications), true);
        body.Children.Add(Ui.Text("Only supported standard Edit/RichEdit controls can be modified. Adding a process does not make unsupported editors compatible. Edge, spreadsheets, terminals, and credential managers are excluded from the generic native adapter.", 12));
        var pausedApps = Ui.Field(body, "Paused applications — one process name per line", string.Join(Environment.NewLine, host.Settings.DisabledApplications), true);
        body.Children.Add(Ui.Button("Save keys and native settings", () =>
        {
            if (!int.TryParse(threshold.Text, out int min)) throw new InvalidDataException("Prefix length must be a whole number.");
            static List<string> Names(string value) => value.Split(['\r', '\n'], StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            host.UpdateSettings(host.Settings with { Keys = new Keys { Next = next.Text, Previous = previous.Text, Accept = accept.Text, Lookup = lookup.Text }, MinimumPrefix = min, NativeApplications = Names(native.Text), DisabledApplications = Names(pausedApps.Text) }); summary.Text = "Settings saved. Existing insertion sessions were canceled safely.";
        }));
        body.Children.Add(Ui.Text("Site and application rules", 20, true));
        rules = new DataGrid { IsReadOnly = true, AutoGenerateColumns = false, CanUserAddRows = false, Height = 200, SelectionMode = DataGridSelectionMode.Single };
        rules.Columns.Add(Ui.Column("Scope", "Scope")); rules.Columns.Add(Ui.Column("Target", "Value", 3)); rules.Columns.Add(Ui.Column("Mode", "Mode")); body.Children.Add(rules);
        var actions = new WrapPanel(); actions.Children.Add(Ui.Button("Add rule", () => EditRule(null))); actions.Children.Add(Ui.Button("Edit rule", () => { if (rules.SelectedItem is ScopeRule r) EditRule(r); })); actions.Children.Add(Ui.Button("Delete rule", () =>
        { if (rules.SelectedItem is ScopeRule r && Ui.Confirm("Remove this rule? Default behavior will apply where no other rule matches.")) { var c = Codec.Clone(view); c.Rules.RemoveAt(view.Rules.IndexOf(r)); host.Store.Save(c, view.Revision); } })); body.Children.Add(actions);
        body.Children.Add(Ui.Text("Disabled wins. Otherwise, the last matching site rule overrides an application rule. Tab group overrides are set in the Edge extension popup. Startup is changed only by the explicit startup script, not by saving these rules.", 12));
        return Ui.Scroll(body);
    }
    private FrameworkElement Connections()
    {
        var body = Ui.Stack(); body.Children.Add(Ui.Text("Microsoft Edge", 20, true));
        body.Children.Add(Ui.Text("Load the included edge-extension folder as an unpacked extension. Register its exact ID with Setup-Edge.ps1. Then grant access separately on each site from the extension popup.", 14));
        body.Children.Add(Ui.Text("The bridge never starts this app automatically. Start the companion first. Normal completion needs neither Node nor an API key.", 12));
        body.Children.Add(Ui.Text("Private Prompt Vault", 20, true));
        body.Children.Add(Ui.Text("The packaged lookup process opens an existing database read-only, or a supported explicit JSON snapshot. It exposes search and read tools only. It never launches Prompt Vault's write-capable server.", 14));
        var node = Ui.Field(body, "Existing Node executable (22.16 or newer)", host.Settings.NodeExecutable);
        body.Children.Add(Ui.Button("Choose Node executable", () => { var d = new OpenFileDialog { Title = "Choose the installed Node executable", Filter = "Node executable|node.exe|Executables|*.exe", CheckFileExists = true }; if (d.ShowDialog(this) == true) node.Text = d.FileName; }));
        var vault = Ui.Field(body, "Existing Prompt Vault database or approved snapshot", host.Settings.VaultPath);
        body.Children.Add(Ui.Button("Choose vault file", () => { var d = new OpenFileDialog { Title = "Select an existing vault — never creates or migrates it", Filter = "Vault or snapshot|*.db;*.sqlite;*.sqlite3;*.json|All files|*.*", CheckFileExists = true }; if (d.ShowDialog(this) == true) vault.Text = d.FileName; }));
        var status = Ui.Text(host.Settings.VaultIdentity.Length > 0 ? "Paired identity: " + host.Settings.VaultIdentity : "No vault paired. Repository completion remains available.", 12); status.TextWrapping = TextWrapping.Wrap;
        body.Children.Add(Ui.AsyncButton("Test identity and pair read-only", async () => { await host.PairProvider(node.Text, vault.Text); status.Text = "Paired identity: " + host.Settings.VaultIdentity; })); body.Children.Add(status);
        body.Children.Add(Ui.AsyncButton("Test current connection", async () => { var provider = await host.GetProvider(CancellationToken.None); status.Text = "Connected · " + provider.Identity?.Mode + " · " + provider.Identity?.Format; }));
        body.Children.Add(Ui.Text("Prompt search queries and unaccepted previews stay in the native picker. Accepted text enters your chosen application. Explicit Copy also exposes it to the system clipboard. No prompt bodies are cached to disk by this utility.", 12));
        return Ui.Scroll(body);
    }
    private FrameworkElement DiagnosticsPanel()
    {
        var body = Ui.Stack(); body.Children.Add(Ui.Text("Local status", 20, true));
        body.Children.Add(Ui.Text("Profile: " + host.Profile + "\nData: " + host.Store.Root + "\nProtocol: 1 · No typing history, network telemetry, or persistent draft logs.", 12));
        var list = new ListBox { ItemsSource = host.Diagnostics, Height = 290 }; AutomationProperties.SetName(list, "Content-free diagnostic codes"); body.Children.Add(list);
        var actions = new WrapPanel(); actions.Children.Add(Ui.Button("Pause / resume", () => { host.UpdateSettings(host.Settings with { Paused = !host.Settings.Paused }); summary.Text = host.Settings.Paused ? "Completion paused." : "Completion resumed."; })); actions.Children.Add(Ui.Button("Open lookup", () => host.OpenLookup("repos"))); actions.Children.Add(Ui.Button("Export diagnostic codes", () =>
        {
            var d = new SaveFileDialog { Title = "Export only content-free diagnostic codes", Filter = "JSON|*.json", FileName = "typing-diagnostics.json", OverwritePrompt = true };
            if (d.ShowDialog(this) == true) { if (File.Exists(d.FileName)) throw new IOException("Choose a new filename to preserve existing files."); CatalogStore.SaveFile(d.FileName, new { schemaVersion = 1, application = "typing-assistant", codes = host.Diagnostics.ToArray(), nativeAcceptance = "Not established by this diagnostic export" }, false); }
        })); body.Children.Add(actions);
        body.Children.Add(Ui.Text("Unsupported editors are left unchanged. A lost insertion acknowledgement is recorded as uncertain, never retried. No diagnostic export establishes a passed Windows acceptance test.", 12));
        return Ui.Scroll(body);
    }
    private void Refresh()
    {
        refreshing = true; view = host.Store.Snapshot;
        string? old = filterGroup.SelectedValue as string;
        filterGroup.ItemsSource = new[] { new Group { Id = "", Name = "All entries" } }.Concat(view.Groups).ToArray(); filterGroup.SelectedValue = old is not null && view.Groups.Any(g => g.Id == old) ? old : "";
        groups.ItemsSource = view.Groups; foreach (var group in view.Groups.Where(g => view.ActiveGroupIds.Contains(g.Id))) groups.SelectedItems.Add(group);
        rules.ItemsSource = view.Rules;
        summary.Text = $"{view.Entries.Count} entries · {view.Groups.Count} groups · catalog revision {view.Revision} · " + (host.Settings.Paused ? "paused" : "local-first");
        refreshing = false; FilterEntries();
    }
    private void FilterEntries()
    {
        if (refreshing) return;
        string q = filter.Text; var g = view.Groups.FirstOrDefault(x => x.Id == filterGroup.SelectedValue as string);
        entries.ItemsSource = view.Entries.Where(e => (g is null || (!g.ExcludeEntryIds.Contains(e.Id) && (g.IncludeEntryIds.Contains(e.Id) || g.Prefix.Length > 0 && e.InsertText.StartsWith(g.Prefix, StringComparison.OrdinalIgnoreCase)))) && (e.Label.Contains(q, StringComparison.OrdinalIgnoreCase) || e.InsertText.Contains(q, StringComparison.OrdinalIgnoreCase) || e.Aliases.Any(a => a.Contains(q, StringComparison.OrdinalIgnoreCase)))).ToArray();
    }
    private void EditEntry(Entry? original)
    {
        var captured = host.Store.Snapshot;
        var dialog = new EntryWindow(captured, original ?? new(), original is null) { Owner = this };
        if (dialog.ShowDialog() != true || dialog.Result is null) return;
        var c = Codec.Clone(captured); c.Entries.RemoveAll(x => x.Id == dialog.Result.Id); c.Entries.Add(dialog.Result);
        var g = c.Groups.FirstOrDefault(x => x.Id == dialog.GroupId); if (g is not null && !g.IncludeEntryIds.Contains(dialog.Result.Id)) g.IncludeEntryIds.Add(dialog.Result.Id);
        host.Store.Save(c, captured.Revision);
    }
    private void EditGroup(Group? original)
    {
        var captured = host.Store.Snapshot;
        var dialog = new GroupWindow(captured, original ?? new()) { Owner = this }; if (dialog.ShowDialog() != true || dialog.Result is null) return;
        var c = Codec.Clone(captured); int index = original is null ? -1 : c.Groups.FindIndex(x => x.Id == original.Id);
        if (index < 0) c.Groups.Add(dialog.Result); else c.Groups[index] = dialog.Result;
        host.Store.Save(c, captured.Revision);
    }
    private void MoveGroup(int direction)
    {
        if (groups.SelectedItem is not Group selected) return;
        var c = Codec.Clone(view); int from = c.Groups.FindIndex(g => g.Id == selected.Id), to = from + direction;
        if (from < 0 || to < 0 || to >= c.Groups.Count) return;
        (c.Groups[from], c.Groups[to]) = (c.Groups[to], c.Groups[from]); c = c with { ActiveGroupIds = c.Groups.Where(g => c.ActiveGroupIds.Contains(g.Id)).Select(g => g.Id).ToList() }; host.Store.Save(c, view.Revision);
    }
    private void EditRule(ScopeRule? original)
    {
        var captured = host.Store.Snapshot;
        var dialog = new RuleWindow(captured, original ?? new()) { Owner = this }; if (dialog.ShowDialog() != true || dialog.Result is null) return;
        var c = Codec.Clone(captured); if (original is null) c.Rules.Add(dialog.Result); else c.Rules[captured.Rules.IndexOf(original)] = dialog.Result; host.Store.Save(c, captured.Revision);
    }
    private void BulkDialog(string initial)
    {
        var captured = host.Store.Snapshot;
        if (captured.Groups.Count == 0) throw new InvalidOperationException("Add a group first.");
        var dialog = new Window { Owner = this, Title = "Preview bulk repository import", Width = 650, Height = 610, MinWidth = 440, MinHeight = 400, WindowStartupLocation = WindowStartupLocation.CenterOwner };
        var body = Ui.Stack(); dialog.Content = Ui.Scroll(body); body.Children.Add(Ui.Text("Paste one exact repository name per line", 20, true));
        var field = Ui.Field(body, "Repository names", initial, true); field.Height = 260;
        var group = new ComboBox { ItemsSource = captured.Groups, DisplayMemberPath = "Name", SelectedValuePath = "Id", SelectedIndex = 0 }; AutomationProperties.SetName(group, "Import group"); body.Children.Add(group);
        body.Children.Add(Ui.Button("Preview and import", () =>
        {
            var proposed = CatalogOperations.Bulk(captured, field.Text, group.SelectedValue as string ?? "");
            if (!Ui.Confirm($"Add {proposed.Added} entries and associate {proposed.Existing} existing lines with the selected group?\n\nNames are preserved exactly after trimming surrounding whitespace. No repository files are changed.")) return;
            host.Store.Save(proposed.Catalog, captured.Revision); dialog.Close();
        })); body.Children.Add(Ui.Button("Cancel", dialog.Close)); dialog.ShowDialog();
    }
    private void Export()
    {
        var d = new SaveFileDialog { Title = "Export portable catalog", Filter = "JSON catalog|*.json", FileName = "typing-catalog-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".json" };
        if (d.ShowDialog(this) == true) { host.Store.Export(d.FileName); summary.Text = "Catalog exported. Credentials and machine settings were excluded."; }
    }
    private void Restore()
    {
        var d = new OpenFileDialog { Title = "Preview a portable catalog", Filter = "JSON catalog|*.json", CheckFileExists = true }; if (d.ShowDialog(this) != true) return;
        var imported = CatalogStore.Read(d.FileName); var current = host.Store.Snapshot;
        int removed = current.Entries.Count(e => !imported.Entries.Any(i => i.Id == e.Id));
        if (!Ui.Confirm($"Replace the portable catalog with this file?\n\nCurrent: {current.Entries.Count} entries, {current.Groups.Count} groups.\nIncoming: {imported.Entries.Count} entries, {imported.Groups.Count} groups.\nCurrent entries absent from incoming: {removed}.\n\nThe prior catalog is retained as catalog.json.last-good. Local settings and Prompt Vault are untouched.")) return;
        host.Store.Save(imported, current.Revision);
    }
}
