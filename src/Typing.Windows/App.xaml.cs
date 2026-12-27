namespace Typing.Windows;

public partial class App : Application
{
    private AppHost? host;
    protected override async void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        string profile = "default";
        try
        {
            for (int i = 0; i < e.Args.Length - 1; i++) if (e.Args[i] == "--profile") profile = LocalIdentity.ValidateProfile(e.Args[i + 1]);
            if (SystemParameters.HighContrast)
            {
                Resources["Surface"] = SystemColors.WindowBrush;
                Resources["Ink"] = SystemColors.WindowTextBrush;
            }
            host = new AppHost(profile);
            host.Start(!e.Args.Contains("--background", StringComparer.Ordinal));
            DispatcherUnhandledException += (_, error) =>
            {
                host.Cancel("ui-error"); host.Record("UI_ERROR");
                MessageBox.Show("The operation failed. Existing saved data has been preserved. Review Diagnostics before trying again.", "Typing Assistant", MessageBoxButton.OK, MessageBoxImage.Error);
                error.Handled = true;
            };
        }
        catch (IOException)
        {
            if (await ActivateExisting(profile)) { Shutdown(); return; }
            MessageBox.Show("The profile is already in use, or its data could not be read. Use the existing tray icon. For a damaged catalog, follow docs/RECOVERY.md; do not delete it.", "Typing Assistant", MessageBoxButton.OK, MessageBoxImage.Warning); Shutdown(1);
        }
        catch (Exception ex)
        {
            MessageBox.Show("Startup stopped without resetting your data. " + ex.Message, "Typing Assistant", MessageBoxButton.OK, MessageBoxImage.Error); Shutdown(1);
        }
    }
    private static async Task<bool> ActivateExisting(string profile)
    {
        using var timeout = new CancellationTokenSource(1000);
        try
        {
            using var pipe = new System.IO.Pipes.NamedPipeClientStream(".", LocalIdentity.PipeName(profile), System.IO.Pipes.PipeDirection.InOut, System.IO.Pipes.PipeOptions.Asynchronous | System.IO.Pipes.PipeOptions.CurrentUserOnly);
            await pipe.ConnectAsync(timeout.Token);
            string epoch = Guid.NewGuid().ToString("N");
            await Frames.WriteAsync(pipe, new Message { Type = "hello", Epoch = epoch }, timeout.Token);
            if ((await Frames.ReadAsync(pipe, timeout.Token))?.Type != "ready") return false;
            await Frames.WriteAsync(pipe, new Message { Type = "showSettings", Epoch = epoch, Seq = 1 }, timeout.Token);
            return true;
        }
        catch (Exception e) when (e is IOException or OperationCanceledException or InvalidOperationException) { return false; }
    }
    protected override void OnExit(ExitEventArgs e) { host?.Dispose(); base.OnExit(e); }
}
