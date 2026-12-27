using System.Windows.Interop;
namespace Typing.Windows;

internal sealed class SuggestionWindow : Window
{
    private readonly TextBlock title = Ui.Text("", 12, true);
    private readonly ListBox items = new() { BorderThickness = new Thickness(0), IsHitTestVisible = false, Focusable = false, Background = Brushes.Transparent, MaxHeight = 180 };
    private readonly TextBlock help = Ui.Text("", 11);
    public SuggestionWindow()
    {
        Width = 440; SizeToContent = SizeToContent.Height; WindowStyle = WindowStyle.None; ResizeMode = ResizeMode.NoResize;
        ShowInTaskbar = false; ShowActivated = false; Focusable = false; Topmost = true; IsHitTestVisible = false;
        var panel = new StackPanel { Margin = new Thickness(14) }; panel.Children.Add(title); panel.Children.Add(items); panel.Children.Add(help);
        Content = new Border { BorderBrush = new SolidColorBrush(Color.FromRgb(65, 137, 129)), BorderThickness = new Thickness(1), Child = panel };
        SourceInitialized += (_, _) => { var handle = new WindowInteropHelper(this).Handle; NativeMethods.SetWindowLongPtr(handle, -20, NativeMethods.GetWindowLongPtr(handle, -20) | 0x08000080); };
    }
    public void Present(CompletionSession session, Keys keys, nint target)
    {
        title.Text = $"{session.Selected.Group} · {session.SelectedIndex + 1} / {session.Candidates.Count}";
        int first = Math.Max(0, session.SelectedIndex - 2);
        var visible = session.Candidates.Skip(first).Take(5).Select(x => x.Label).ToArray();
        items.ItemsSource = visible; items.SelectedIndex = session.SelectedIndex - first;
        help.Text = $"{keys.Next}: next   {keys.Accept}: insert   Esc: dismiss";
        if (!IsVisible) Show();
        var screen = System.Windows.Forms.Screen.FromHandle(target).WorkingArea;
        var s = session.Snapshot;
        int x = (int)Math.Round(s.X * s.Scale), y = (int)Math.Round(s.Y * s.Scale + 8);
        var source = PresentationSource.FromVisual(this); double scale = source?.CompositionTarget?.TransformToDevice.M11 ?? 1;
        int width = (int)(Width * scale), height = (int)(Math.Max(ActualHeight, 180) * scale);
        if (x < screen.Left || x > screen.Right || y < screen.Top || y > screen.Bottom)
        { NativeMethods.GetWindowRect(target, out var r); x = r.Left + 30; y = r.Bottom - height - 40; }
        x = Math.Clamp(x, screen.Left + 4, Math.Max(screen.Left + 4, screen.Right - width - 4));
        y = Math.Clamp(y, screen.Top + 4, Math.Max(screen.Top + 4, screen.Bottom - height - 4));
        NativeMethods.SetWindowPos(new WindowInteropHelper(this).Handle, -1, x, y, 0, 0, 0x0010 | 0x0001);
    }
}
