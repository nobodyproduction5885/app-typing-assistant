using System.Windows.Automation;
using System.Windows.Data;
namespace Typing.Windows;

internal static class Ui
{
    public static TextBlock Text(string text, double size = 14, bool bold = false) => new() { Text = text, FontSize = size, FontWeight = bold ? FontWeights.SemiBold : FontWeights.Normal, Margin = new Thickness(0, 0, 0, 10) };
    public static Button Button(string text, Action click)
    {
        var b = new Button { Content = text }; b.Click += (_, _) => Safe(click); return b;
    }
    public static Button AsyncButton(string text, Func<Task> click)
    {
        var b = new Button { Content = text };
        b.Click += async (_, _) => { b.IsEnabled = false; try { await click(); } catch (OperationCanceledException) { } catch (Exception e) { Error(e); } finally { b.IsEnabled = true; } }; return b;
    }
    public static void Safe(Action action) { try { action(); } catch (Exception e) { Error(e); } }
    public static void Error(Exception e) => MessageBox.Show(e.Message, "Operation not completed", MessageBoxButton.OK, MessageBoxImage.Warning);
    public static TextBox Field(Panel parent, string label, string value = "", bool multiline = false)
    {
        var name = Text(label, 12, true); name.Margin = new Thickness(0, 6, 0, 0); parent.Children.Add(name);
        var box = new TextBox { Text = value, AcceptsReturn = multiline, TextWrapping = multiline ? TextWrapping.Wrap : TextWrapping.NoWrap, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
        if (multiline) box.MinHeight = 90;
        AutomationProperties.SetName(box, label); parent.Children.Add(box); return box;
    }
    public static ComboBox Combo(Panel parent, string label, IEnumerable<string> options, string current)
    {
        parent.Children.Add(Text(label, 12, true)); var c = new ComboBox { ItemsSource = options.ToArray(), SelectedItem = current }; AutomationProperties.SetName(c, label); parent.Children.Add(c); return c;
    }
    public static DataGridTextColumn Column(string heading, string path, double width = 1) => new() { Header = heading, Binding = new Binding(path), Width = new DataGridLength(width, DataGridLengthUnitType.Star) };
    public static StackPanel Stack() => new() { Margin = new Thickness(20) };
    public static ScrollViewer Scroll(FrameworkElement child) => new() { Content = child, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
    public static bool Confirm(string message) => MessageBox.Show(message, "Review change", MessageBoxButton.OKCancel, MessageBoxImage.Question) == MessageBoxResult.OK;
}
