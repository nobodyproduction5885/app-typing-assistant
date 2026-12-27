using System.IO.Pipes;
using System.Text.Json;
using Typing.Core;

// Edge launches this bridge; it deliberately NEVER launches or restarts the companion.
try
{
    var configPath = Path.Combine(AppContext.BaseDirectory, "bridge.json");
    if (!File.Exists(configPath)) throw new InvalidOperationException("BRIDGE_NOT_REGISTERED");
    using var config = JsonDocument.Parse(File.ReadAllText(configPath));
    string id = config.RootElement.GetProperty("extensionId").GetString() ?? "";
    string profile = config.RootElement.GetProperty("profile").GetString() ?? "default";
    if (id.Length != 32 || id.Any(c => c is < 'a' or > 'p') || args.Length == 0 || args[0].TrimEnd('/') != "chrome-extension://" + id)
        throw new InvalidOperationException("ORIGIN_REJECTED");
    using var stop = new CancellationTokenSource();
    using var pipe = new NamedPipeClientStream(".", LocalIdentity.PipeName(profile), PipeDirection.InOut, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
    await pipe.ConnectAsync(1500, stop.Token);
    using var input = Console.OpenStandardInput(); using var output = Console.OpenStandardOutput();
    async Task Forward(Stream from, Stream to)
    {
        while (!stop.IsCancellationRequested)
        {
            var message = await Frames.ReadAsync(from, stop.Token);
            if (message is null) break;
            await Frames.WriteAsync(to, message, stop.Token);
        }
    }
    var inbound = Forward(input, pipe); var outbound = Forward(pipe, output);
    await Task.WhenAny(inbound, outbound); stop.Cancel();
    try { await Task.WhenAll(inbound, outbound); } catch (OperationCanceledException) { }
    return 0;
}
catch (Exception ex) when (ex is IOException or TimeoutException or InvalidOperationException or System.Text.Json.JsonException or OperationCanceledException)
{
    // Never print exception payloads, paths, or editor text to the native messaging stream.
    Console.Error.WriteLine("TYPING_BRIDGE_UNAVAILABLE"); return 1;
}
