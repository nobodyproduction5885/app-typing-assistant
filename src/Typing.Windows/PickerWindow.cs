using System.Windows.Automation;
using Typing.Providers;
namespace Typing.Windows;

internal sealed record PickerRow(string Id, string Label, string Detail, string? LocalText);
internal sealed class PickerWindow : Window
{
    private readonly AppHost host;
    private readonly TextBox search;
    private readonly ListBox results;
    private readonly TextBox preview;
    private readonly TextBlock status;
    private readonly TextBlock destination;
    private readonly Button insert;
    private readonly Button copy;
    private readonly Button more;
    private readonly ComboBox scope;
    private readonly ObservableCollection<PickerRow> rows = [];
    private CancellationTokenSource queryCancellation = new();
    private CancellationTokenSource selectionCancellation = new();
    private readonly CancellationTokenSource lifetime = new();
    private string? frozenText;
    private string? nextCursor;
    private bool validDestination;
    public PickerWindow(AppHost host, bool prompts, bool hasDestination, string replacedText)
    {
        this.host = host; validDestination = hasDestination;
        Title = "Typing Assistant — private lookup"; Width = 850; Height = 720; MinWidth = 550; MinHeight = 490; WindowStartupLocation = WindowStartupLocation.CenterScreen;
        var body = new Grid { Margin = new Thickness(20) };
        body.RowDefinitions.Add(new() { Height = GridLength.Auto }); body.RowDefinitions.Add(new() { Height = GridLength.Auto }); body.RowDefinitions.Add(new() { Height = new GridLength(1, GridUnitType.Star) }); body.RowDefinitions.Add(new() { Height = GridLength.Auto });
        Content = body;
        var header = new StackPanel(); header.Children.Add(Ui.Text("Private lookup", 26, true));
        destination = Ui.Text(hasDestination ? "Destination bookmarked. Acceptance replaces only the selected trigger or verified fragment." : "No verified destination. Copy is available; reopen lookup from an eligible editor to insert.", 12); destination.TextWrapping = TextWrapping.Wrap; header.Children.Add(destination);
        if (replacedText.Length > 0) header.Children.Add(Ui.Text("Replacing: " + (replacedText.Length <= 100 ? replacedText : replacedText[..100] + "…"), 12));
        body.Children.Add(header);
        var filters = new DockPanel(); Grid.SetRow(filters, 1); body.Children.Add(filters);
        scope = new ComboBox { ItemsSource = new[] { "Repositories and snippets", "Prompt Vault" }, SelectedIndex = prompts ? 1 : 0, Width = 210, Margin = new Thickness(0, 0, 12, 8) }; AutomationProperties.SetName(scope, "Lookup source"); DockPanel.SetDock(scope, Dock.Left); filters.Children.Add(scope);
        search = new TextBox { Margin = new Thickness(0, 0, 0, 8) }; AutomationProperties.SetName(search, "Private search query"); filters.Children.Add(search);
        var center = new Grid(); center.ColumnDefinitions.Add(new() { Width = new GridLength(2, GridUnitType.Star) }); center.ColumnDefinitions.Add(new() { Width = new GridLength(3, GridUnitType.Star) }); Grid.SetRow(center, 2); body.Children.Add(center);
        results = new ListBox { ItemsSource = rows, DisplayMemberPath = "Label", Margin = new Thickness(0, 0, 12, 0) }; AutomationProperties.SetName(results, "Lookup results"); center.Children.Add(results);
        preview = new TextBox { IsReadOnly = true, TextWrapping = TextWrapping.Wrap, AcceptsReturn = true, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled, Margin = new Thickness(0) }; AutomationProperties.SetName(preview, "Exact insertion preview"); Grid.SetColumn(preview, 1); center.Children.Add(preview);
        var footer = new StackPanel { Margin = new Thickness(0, 12, 0, 0) }; Grid.SetRow(footer, 3); body.Children.Add(footer);
        status = Ui.Text("", 12); status.TextWrapping = TextWrapping.Wrap; footer.Children.Add(status);
        var buttons = new WrapPanel(); footer.Children.Add(buttons);
        insert = Ui.AsyncButton("Insert selected text", async () => { var text = frozenText; if (!validDestination || text is null) return; await host.InsertFromPicker(text); }); insert.IsEnabled = false; buttons.Children.Add(insert);
        copy = Ui.Button("Copy explicitly", () => { if (frozenText is not null) { Clipboard.SetText(frozenText); status.Text = "Copied deliberately. The system clipboard and its history can now contain this text."; } }); copy.IsEnabled = false; buttons.Children.Add(copy);
        more = Ui.AsyncButton("More results", () => Query(true)); more.IsEnabled = false; buttons.Children.Add(more);
        buttons.Children.Add(Ui.Button("Cancel", Close));
        search.TextChanged += (_, _) => BeginQuery(); scope.SelectionChanged += (_, _) => BeginQuery();
        results.SelectionChanged += async (_, _) => await PreviewSelection();
        search.PreviewKeyDown += (_, e) => { if (e.Key == Key.Down && rows.Count > 0) { results.Focus(); results.SelectedIndex = Math.Max(0, results.SelectedIndex); e.Handled = true; } };
        PreviewKeyDown += (_, e) => { if (e.Key == Key.Escape) { e.Handled = true; Close(); } };
        Loaded += (_, _) => { search.Focus(); BeginQuery(); };
        Closed += (_, _) => { lifetime.Cancel(); queryCancellation.Cancel(); selectionCancellation.Cancel(); frozenText = null; preview.Clear(); rows.Clear(); };
    }
    public void InvalidateDestination() { validDestination = false; insert.IsEnabled = false; destination.Text = "The original destination changed. No automatic insertion will occur. Copy deliberately or reopen lookup from the editor."; }
    private void BeginQuery()
    {
        queryCancellation.Cancel(); queryCancellation.Dispose(); queryCancellation = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);
        selectionCancellation.Cancel(); frozenText = null; preview.Clear(); insert.IsEnabled = copy.IsEnabled = more.IsEnabled = false; nextCursor = null;
        _ = Debounce(queryCancellation.Token);
    }
    private async Task Debounce(CancellationToken ct)
    {
        try { await Task.Delay(150, ct); await Query(false); } catch (OperationCanceledException) { }
    }
    private async Task Query(bool append)
    {
        var ct = queryCancellation.Token;
        try
        {
            string q = search.Text; Guard.Text(q, 512, "query", true);
            if (!append) rows.Clear(); status.Text = "Searching locally…"; more.IsEnabled = false;
            if (scope.SelectedIndex == 0)
            {
                foreach (var entry in host.Search(q)) rows.Add(new(entry.Id, entry.Label, entry.Group + " · " + entry.Reason, entry.Text));
                nextCursor = null;
            }
            else
            {
                var provider = await host.GetProvider(ct); var page = await provider.SearchAsync(q, append ? nextCursor : null, ct); ct.ThrowIfCancellationRequested();
                foreach (var p in page.Items) rows.Add(new(p.Id, p.Title, "Prompt Vault", null)); nextCursor = page.NextCursor;
            }
            ct.ThrowIfCancellationRequested(); status.Text = rows.Count == 0 ? "No matching entries." : $"{rows.Count} results. Only the accepted text enters the destination.";
            more.IsEnabled = nextCursor is not null;
            if (!append && rows.Count > 0) results.SelectedIndex = 0;
        }
        catch (OperationCanceledException) { }
        catch (Exception) { if (!ct.IsCancellationRequested) { status.Text = scope.SelectedIndex == 1 ? "Prompt lookup failed. Check Connections and the selected vault. Local repositories still work." : "Lookup failed. Review the query and catalog."; host.Record("LOOKUP_FAILED"); } }
    }
    private async Task PreviewSelection()
    {
        selectionCancellation.Cancel(); selectionCancellation.Dispose(); selectionCancellation = CancellationTokenSource.CreateLinkedTokenSource(queryCancellation.Token, lifetime.Token);
        var ct = selectionCancellation.Token; frozenText = null; preview.Clear(); insert.IsEnabled = copy.IsEnabled = false;
        if (results.SelectedItem is not PickerRow row) return;
        try
        {
            string text; string detail = row.Detail;
            if (row.LocalText is not null) text = row.LocalText;
            else { status.Text = "Retrieving exact prompt…"; var provider = await host.GetProvider(ct); var p = await provider.ReadAsync(row.Id, ct); text = p.Body; detail = "Frozen version: " + p.Revision; }
            ct.ThrowIfCancellationRequested(); Guard.Text(text, Guard.MaxTextBytes, "preview");
            frozenText = text; preview.Text = text; status.Text = detail + " · " + text.Length + " UTF-16 units"; insert.IsEnabled = validDestination; copy.IsEnabled = true;
        }
        catch (OperationCanceledException) { }
        catch (Exception) { if (!ct.IsCancellationRequested) { status.Text = "Could not retrieve a bounded, validated text preview. Nothing is ready to insert."; host.Record("PREVIEW_FAILED"); } }
    }
}
