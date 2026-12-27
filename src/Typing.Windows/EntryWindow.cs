using System.Windows.Automation;
namespace Typing.Windows;

internal sealed class EntryWindow : Window
{
    public Entry? Result { get; private set; }
    public string GroupId { get; private set; } = "";
    public EntryWindow(Catalog catalog, Entry initial, bool isNew)
    {
        Title = isNew ? "Add completion" : "Edit completion"; Width = 650; Height = 690; MinWidth = 480; MinHeight = 430;
        WindowStartupLocation = WindowStartupLocation.CenterOwner;
        var body = Ui.Stack(); Content = Ui.Scroll(body);
        body.Children.Add(Ui.Text(isNew ? "Add exact text" : "Edit exact text", 24, true));
        body.Children.Add(Ui.Text("Acceptance inserts exactly the text below. No automatic space, formatting, or submission."));
        var label = Ui.Field(body, "Display label", initial.Label);
        var kind = Ui.Combo(body, "Entry type", ["repository", "snippet"], initial.Kind);
        var text = Ui.Field(body, "Exact insertion text", initial.InsertText, true); text.MinHeight = 130;
        var aliases = Ui.Field(body, "Aliases — one per line", string.Join(Environment.NewLine, initial.Aliases), true);
        body.Children.Add(Ui.Text("Membership in other groups is preserved. Group rules and exclusions are edited in Library → Groups.", 12));
        var groups = new ComboBox { ItemsSource = catalog.Groups, DisplayMemberPath = "Name", SelectedValuePath = "Id", SelectedValue = catalog.Groups.FirstOrDefault(g => g.IncludeEntryIds.Contains(initial.Id))?.Id ?? catalog.ActiveGroupIds.FirstOrDefault() ?? catalog.Groups.FirstOrDefault()?.Id };
        AutomationProperties.SetName(groups, "Add to group"); body.Children.Add(groups);
        var enabled = new CheckBox { Content = "Enabled", IsChecked = initial.Enabled, Margin = new Thickness(0, 10, 0, 10) }; body.Children.Add(enabled);
        var buttons = new WrapPanel();
        buttons.Children.Add(Ui.Button("Save entry", () =>
        {
            var proposed = initial with { Label = label.Text.Trim(), Kind = (string)kind.SelectedItem, InsertText = text.Text, Aliases = aliases.Text.Split(['\r', '\n'], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Distinct(StringComparer.OrdinalIgnoreCase).ToList(), Enabled = enabled.IsChecked == true, Revision = isNew ? 1 : checked(initial.Revision + 1) };
            var preview = Codec.Clone(catalog); preview.Entries.RemoveAll(x => x.Id == proposed.Id); preview.Entries.Add(proposed); Guard.Catalog(preview);
            if (catalog.Entries.Any(x => x.Id != proposed.Id && x.InsertText.Equals(proposed.InsertText, StringComparison.OrdinalIgnoreCase)) && !Ui.Confirm("Another entry has the same insertion text. Keep this as a separate entry?")) return;
            var collisions = CatalogOperations.AliasCollisions(preview);
            if (collisions.Count > 0 && !Ui.Confirm("These aliases match more than one entry: " + string.Join(", ", collisions) + ". Both choices will be shown. Continue?")) return;
            Result = proposed; GroupId = groups.SelectedValue as string ?? ""; DialogResult = true;
        }));
        buttons.Children.Add(Ui.Button("Cancel", Close)); body.Children.Add(buttons);
    }
}
