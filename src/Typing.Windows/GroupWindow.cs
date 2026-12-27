using System.Windows.Automation;
namespace Typing.Windows;

internal sealed class MembershipRow
{
    public string Id { get; init; } = "";
    public string Name { get; init; } = "";
    public bool Include { get; set; }
    public bool Exclude { get; set; }
    public int Pin { get; set; }
}
internal sealed class GroupWindow : Window
{
    public Group? Result { get; private set; }
    public GroupWindow(Catalog catalog, Group initial)
    {
        Title = "Edit completion group"; Width = 750; Height = 720; MinWidth = 530; MinHeight = 440; WindowStartupLocation = WindowStartupLocation.CenterOwner;
        var body = Ui.Stack(); Content = Ui.Scroll(body);
        body.Children.Add(Ui.Text("Group membership and order", 24, true));
        var name = Ui.Field(body, "Group name", initial.Name);
        var prefix = Ui.Field(body, "Automatic inclusion prefix (blank means manual membership)", initial.Prefix);
        body.Children.Add(Ui.Text("Rules only organize approved catalog entries. Exclude wins over Include or a prefix. Pin 1 is first; 0 is unpinned. Pins do not create membership.", 12));
        var rows = catalog.Entries.Select(e => new MembershipRow { Id = e.Id, Name = e.Label, Include = initial.IncludeEntryIds.Contains(e.Id), Exclude = initial.ExcludeEntryIds.Contains(e.Id), Pin = initial.PinnedEntryIds.IndexOf(e.Id) + 1 }).ToList();
        var table = new DataGrid { AutoGenerateColumns = false, ItemsSource = rows, CanUserAddRows = false, CanUserDeleteRows = false, Height = 335, SelectionMode = DataGridSelectionMode.Single };
        AutomationProperties.SetName(table, "Entry membership");
        table.Columns.Add(Ui.Column("Entry", "Name", 3)); table.Columns[0].IsReadOnly = true;
        table.Columns.Add(new DataGridCheckBoxColumn { Header = "Include", Binding = new System.Windows.Data.Binding("Include"), Width = 75 });
        table.Columns.Add(new DataGridCheckBoxColumn { Header = "Exclude", Binding = new System.Windows.Data.Binding("Exclude"), Width = 75 });
        table.Columns.Add(new DataGridTextColumn { Header = "Pin order", Binding = new System.Windows.Data.Binding("Pin"), Width = 90 });
        body.Children.Add(table);
        var buttons = new WrapPanel(); buttons.Children.Add(Ui.Button("Save group", () =>
        {
            if (!table.CommitEdit(DataGridEditingUnit.Cell, true) || !table.CommitEdit(DataGridEditingUnit.Row, true)) throw new InvalidDataException("Finish correcting the edited row first.");
            if (rows.Any(r => r.Pin < 0)) throw new InvalidDataException("Pin order must be zero or positive.");
            var g = initial with { Name = name.Text.Trim(), Prefix = prefix.Text.Trim(), IncludeEntryIds = rows.Where(r => r.Include).Select(r => r.Id).ToList(), ExcludeEntryIds = rows.Where(r => r.Exclude).Select(r => r.Id).ToList(), PinnedEntryIds = rows.Where(r => r.Pin > 0).OrderBy(r => r.Pin).ThenBy(r => r.Name, StringComparer.OrdinalIgnoreCase).Select(r => r.Id).ToList() };
            var c = Codec.Clone(catalog); c.Groups.RemoveAll(x => x.Id == g.Id); c.Groups.Add(g); Guard.Catalog(c);
            Result = g; DialogResult = true;
        })); buttons.Children.Add(Ui.Button("Cancel", Close)); body.Children.Add(buttons);
    }
}
