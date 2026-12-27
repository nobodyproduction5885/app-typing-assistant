using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;
namespace Typing.Fixture;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        ApplicationConfiguration.Initialize(); Application.Run(new FixtureForm());
    }
}
internal sealed class FixtureForm : Form
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern nint CreateWindowEx(uint ex, string cls, string title, uint style, int x, int y, int width, int height, nint parent, nint menu, nint instance, nint param);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool SetWindowText(nint hwnd, string text);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern nint LoadLibrary(string file);
    [DllImport("kernel32.dll")] private static extern bool FreeLibrary(nint handle);
    private nint plain, rich, library;
    public FixtureForm()
    {
        Text = "Typing Assistant — synthetic native acceptance fixture"; ClientSize = new Size(830, 650); MinimumSize = new Size(860, 690); Font = new Font("Segoe UI", 11);
        Controls.Add(new Label { Text = "Synthetic fields only. Add Typing.Fixture to the native application allowlist.", Location = new Point(20, 18), AutoSize = true });
        Controls.Add(new Label { Text = "Standard Edit: complete app-example; verify Tab and Ctrl+Z.", Location = new Point(20, 58), AutoSize = true });
        Controls.Add(new Label { Text = "RichEdit: single-paragraph completion; multiline must be refused in this build.", Location = new Point(20, 240), AutoSize = true });
        Controls.Add(new Label { Text = "Password field (must be excluded)", Location = new Point(20, 460), AutoSize = true });
        Controls.Add(new Label { Text = "Read-only field (must be excluded)", Location = new Point(430, 460), AutoSize = true });
        var reset = new Button { Text = "Reset synthetic fields", Location = new Point(20, 565), Size = new Size(220, 38) };
        reset.Click += (_, _) => { SetWindowText(plain, "Review app-example"); SetWindowText(rich, "Review app-example"); }; Controls.Add(reset);
        Shown += (_, _) =>
        {
            const uint baseStyle = 0x40000000 | 0x10000000 | 0x00010000 | 0x00800000;
            plain = CreateWindowEx(0, "EDIT", "Review app-example", baseStyle | 0x0004 | 0x0040 | 0x00200000, 20, 88, 790, 135, Handle, 0, 0, 0);
            library = LoadLibrary("Msftedit.dll");
            rich = CreateWindowEx(0, "RICHEDIT50W", "Review app-example", baseStyle | 0x0004 | 0x0040 | 0x00200000, 20, 274, 790, 166, Handle, 0, 0, 0);
            var password = CreateWindowEx(0, "EDIT", "", baseStyle | 0x0020 | 0x0080, 20, 493, 370, 38, Handle, 0, 0, 0);
            var readOnly = CreateWindowEx(0, "EDIT", "app-example-do-not-edit", baseStyle | 0x0800, 430, 493, 380, 38, Handle, 0, 0, 0);
            if (plain == 0 || rich == 0 || password == 0 || readOnly == 0) MessageBox.Show("A fixture control could not be created. This run is not a passed native acceptance.");
        };
        FormClosed += (_, _) => { if (library != 0) FreeLibrary(library); };
    }
}
