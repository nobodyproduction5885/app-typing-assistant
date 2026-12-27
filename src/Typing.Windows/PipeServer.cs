using System.IO.Pipes;
namespace Typing.Windows;

internal sealed class Peer : IDisposable
{
    private readonly NamedPipeServerStream pipe;
    private readonly SemaphoreSlim write = new(1, 1);
    private readonly CancellationToken stop;
    public string Id { get; } = Guid.NewGuid().ToString("N");
    public string Epoch { get; set; } = "";
    public Dictionary<string, long> Sequences { get; } = [];
    public Peer(NamedPipeServerStream pipe, CancellationToken stop) { this.pipe = pipe; this.stop = stop; }
    public async Task SendAsync(Message message)
    {
        await write.WaitAsync(stop);
        try { await Frames.WriteAsync(pipe, message with { Epoch = Epoch }, stop); }
        finally { write.Release(); }
    }
    public Task<Message?> ReadAsync() => Frames.ReadAsync(pipe, stop);
    public void Dispose() { pipe.Dispose(); }
}
internal sealed class PipeServer : IDisposable
{
    private readonly string name;
    private readonly CancellationTokenSource stop = new();
    private readonly Func<Peer, Message, Task> receive;
    private readonly Action<Peer> disconnected;
    private readonly HashSet<Peer> peers = [];
    public PipeServer(string name, Func<Peer, Message, Task> receive, Action<Peer> disconnected) { this.name = name; this.receive = receive; this.disconnected = disconnected; }
    public void Start() => _ = Task.Run(Listen);
    private async Task Listen()
    {
        while (!stop.IsCancellationRequested)
        {
            NamedPipeServerStream? pipe = null;
            try
            {
                pipe = new NamedPipeServerStream(name, PipeDirection.InOut, 4, PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly, 4096, 4096);
                await pipe.WaitForConnectionAsync(stop.Token);
                var peer = new Peer(pipe, stop.Token); lock (peers) peers.Add(peer);
                _ = Handle(peer); pipe = null;
            }
            catch (OperationCanceledException) { pipe?.Dispose(); break; }
            catch (IOException) { pipe?.Dispose(); try { await Task.Delay(250, stop.Token); } catch (OperationCanceledException) { break; } }
        }
    }
    private async Task Handle(Peer peer)
    {
        try
        {
            using var helloDeadline = CancellationTokenSource.CreateLinkedTokenSource(stop.Token); helloDeadline.CancelAfter(3000);
            var hello = await peer.ReadAsync().WaitAsync(helloDeadline.Token);
            if (hello is null || hello.Type != "hello" || hello.Epoch.Length < 16 || hello.Channel.Length != 0) return;
            peer.Epoch = hello.Epoch; await receive(peer, hello);
            while (!stop.IsCancellationRequested)
            {
                var message = await peer.ReadAsync(); if (message is null) break;
                if (message.Epoch != peer.Epoch) break;
                if (message.Channel.Length > 0)
                {
                    peer.Sequences.TryGetValue(message.Channel, out long previous);
                    if (message.Seq <= previous) continue;
                    if (!peer.Sequences.ContainsKey(message.Channel) && peer.Sequences.Count >= 64) break;
                    peer.Sequences[message.Channel] = message.Seq;
                }
                await receive(peer, message);
                if (message.Type == "cancel" && message.Payload.TryGetProperty("reason", out var reason) && reason.GetString() == "document-disconnected") peer.Sequences.Remove(message.Channel);
            }
        }
        catch (Exception e) when (e is IOException or OperationCanceledException or InvalidOperationException or System.Text.Json.JsonException or ObjectDisposedException) { }
        finally { lock (peers) peers.Remove(peer); peer.Dispose(); disconnected(peer); }
    }
    public Peer[] Snapshot() { lock (peers) return peers.ToArray(); }
    public void Dispose() { stop.Cancel(); lock (peers) foreach (var p in peers) p.Dispose(); }
}
