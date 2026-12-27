using System.Buffers.Binary;
using System.Text.Json;
namespace Typing.Core;

public sealed record Message
{
    public int V { get; init; } = 1;
    public string Type { get; init; } = "";
    public string Channel { get; init; } = "";
    public string Epoch { get; init; } = "";
    public long Seq { get; init; }
    public string Session { get; init; } = "";
    public int Revision { get; init; }
    public JsonElement Payload { get; init; } = Codec.Element(new { });
    public T Read<T>() => Payload.Deserialize<T>(Codec.Json) ?? throw new InvalidDataException("Missing message payload.");
}
public sealed record EditorSnapshot
{
    public string TargetId { get; init; } = "";
    public long Version { get; init; }
    public int Start { get; init; }
    public int End { get; init; }
    public int SelectionStart { get; init; }
    public int SelectionEnd { get; init; }
    public string Expected { get; init; } = "";
    public string Before { get; init; } = "";
    public string After { get; init; } = "";
    public string Site { get; init; } = "";
    public string Kind { get; init; } = "token";
    public double X { get; init; }
    public double Y { get; init; }
    public double Scale { get; init; } = 1;
    public List<string>? GroupIds { get; init; }
    public void Validate()
    {
        Guard.Text(TargetId, 128, "target"); Guard.Text(Expected, Guard.MaxTextBytes, "expected text", true);
        Guard.Text(Before, 256, "range prefix", true); Guard.Text(After, 256, "range suffix", true);
        Guard.Text(Site, 512, "origin", true);
        if (Kind is not ("token" or "repos" or "prompts" or "manual") || Version < 0 || Start < 0 || End < Start || End - Start != Expected.Length || End > 65536 || SelectionStart < 0 || SelectionEnd < SelectionStart || SelectionEnd > 65536 || !double.IsFinite(X) || !double.IsFinite(Y) || !double.IsFinite(Scale) || Scale is < 0.25 or > 8)
            throw new InvalidDataException("Invalid editor snapshot.");
        if (GroupIds is not null && (GroupIds.Count > 20 || GroupIds.Any(x => string.IsNullOrWhiteSpace(x) || x.Length > 128))) throw new InvalidDataException("Invalid profile override.");
        if (Kind == "token" && (SelectionStart != SelectionEnd || SelectionEnd != End || Expected.Length > 256)) throw new InvalidDataException("Automatic completion needs a collapsed caret at a token end.");
    }
}
public sealed record ApplyEdit(string OperationId, EditorSnapshot Snapshot, string Text, bool FromPicker);
public sealed record EditResult(string OperationId, string Status);
public static class Frames
{
    public const int MaximumBytes = 256 * 1024;
    public static async Task<Message?> ReadAsync(Stream stream, CancellationToken ct)
    {
        byte[] length = new byte[4]; int n = await stream.ReadAsync(length.AsMemory(0, 4), ct);
        if (n == 0) return null;
        await stream.ReadExactlyAsync(length.AsMemory(n, 4 - n), ct);
        uint size = BinaryPrimitives.ReadUInt32LittleEndian(length);
        if (size == 0 || size > MaximumBytes) throw new InvalidDataException("Frame exceeds bounds.");
        byte[] bytes = new byte[(int)size]; await stream.ReadExactlyAsync(bytes, ct);
        var result = JsonSerializer.Deserialize<Message>(bytes, Codec.Json) ?? throw new InvalidDataException("Invalid frame.");
        Validate(result); return result;
    }
    public static void Validate(Message m)
    {
        if (m.V != 1 || m.Seq < 0 || m.Revision < 0) throw new InvalidDataException("Unsupported protocol.");
        Guard.Text(m.Type, 40, "message type"); Guard.Text(m.Channel, 256, "channel", true); Guard.Text(m.Epoch, 128, "epoch", true); Guard.Text(m.Session, 128, "session", true);
    }
    public static async Task WriteAsync(Stream stream, Message message, CancellationToken ct)
    {
        Validate(message); byte[] data = JsonSerializer.SerializeToUtf8Bytes(message, Codec.Json);
        if (data.Length > MaximumBytes) throw new InvalidDataException("Encoded frame exceeds bounds.");
        byte[] prefix = new byte[4]; BinaryPrimitives.WriteInt32LittleEndian(prefix, data.Length);
        await stream.WriteAsync(prefix, ct); await stream.WriteAsync(data, ct); await stream.FlushAsync(ct);
    }
}
