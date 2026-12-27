using System.Windows.Automation;
namespace Typing.Windows;

internal sealed class RuleWindow : Window
{
    public ScopeRule? Result { get; private set; }
    public RuleWindow(Catalog catalog, ScopeRule original)
    {
        Title = "Edit scope rule"; Width = 570; Height = 600; MinWidth = 420; MinHeight = 420; WindowStartupLocation = WindowStartupLocation.CenterOwner;
        var body = Ui.Stack(); Content = Ui.Scroll(body);
        body.Children.Add(Ui.Text("Where completion is active", 24, true));
        var scope = Ui.Combo(body, "Rule target", ["site", "application"], original.Scope);
        var value = Ui.Field(body, "Exact origin or process name (no .exe)", original.Value);
        body.Children.Add(Ui.Text("For sites use https://example.com without a path or trailing slash. Application rules match a process name, such as notepad. A disabled rule always wins.", 12));
        var mode = Ui.Combo(body, "Behavior", ["automatic", "manual", "disabled"], original.Mode);
        body.Children.Add(Ui.Text("Groups (none selected uses the active default groups)", 12, true));
        var groups = new ListBox { ItemsSource = catalog.Groups, DisplayMemberPath = "Name", SelectionMode = SelectionMode.Multiple, Height = 170 };
        AutomationProperties.SetName(groups, "Rule groups"); foreach (var g in catalog.Groups.Where(g => original.GroupIds.Contains(g.Id))) groups.SelectedItems.Add(g); body.Children.Add(groups);
        var buttons = new WrapPanel(); buttons.Children.Add(Ui.Button("Save rule", () =>
        {
            var rule = new ScopeRule { Scope = (string)scope.SelectedItem, Value = value.Text.Trim(), Mode = (string)mode.SelectedItem, GroupIds = groups.SelectedItems.Cast<Group>().Select(g => g.Id).ToList() };
            var check = Codec.Clone(catalog); check.Rules.Add(rule); Guard.Catalog(check); Result = rule; DialogResult = true;
        })); buttons.Children.Add(Ui.Button("Cancel", Close)); body.Children.Add(buttons);
    }
}
