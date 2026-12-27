using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
namespace Typing.Core;

public static class Codec
{
    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = false,
        MaxDepth = 32,
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.CamelCase) }
    };
    public static T Clone<T>(T value) => JsonSerializer.Deserialize<T>(JsonSerializer.Serialize(value, Json), Json)!;
    public static JsonElement Element<T>(T value) => JsonSerializer.SerializeToElement(value, Json);
}
public sealed record Entry
{
    public string Id { get; init; } = Guid.NewGuid().ToString("N");
    public int Revision { get; init; } = 1;
    public string Kind { get; init; } = "repository";
    public string Label { get; init; } = "";
    public string InsertText { get; init; } = "";
    public List<string> Aliases { get; init; } = [];
    public bool Enabled { get; init; } = true;
}
public sealed record Group
{
    public string Id { get; init; } = Guid.NewGuid().ToString("N");
    public string Name { get; init; } = "New group";
    public string Prefix { get; init; } = "";
    public List<string> IncludeEntryIds { get; init; } = [];
    public List<string> ExcludeEntryIds { get; init; } = [];
    public List<string> PinnedEntryIds { get; init; } = [];
}
public sealed record ScopeRule
{
    public string Scope { get; init; } = "site";
    public string Value { get; init; } = "";
    public string Mode { get; init; } = "automatic";
    public List<string> GroupIds { get; init; } = [];
}
public sealed record Catalog
{
    public int SchemaVersion { get; init; } = 1;
    public string CatalogId { get; init; } = Guid.NewGuid().ToString("N");
    public long Revision { get; init; } = 1;
    public List<Entry> Entries { get; init; } = [];
    public List<Group> Groups { get; init; } = [new() { Id = "main-repos", Name = "Main repos" }];
    public List<string> ActiveGroupIds { get; init; } = ["main-repos"];
    public List<ScopeRule> Rules { get; init; } = [];
}
public sealed record Keys
{
    public string Next { get; init; } = "Shift+Space";
    public string Previous { get; init; } = "Ctrl+Shift+Space";
    public string Accept { get; init; } = "Tab";
    public string Lookup { get; init; } = "Ctrl+Alt+Space";
}
public sealed record MachineSettings
{
    public int SchemaVersion { get; init; } = 1;
    public int MinimumPrefix { get; init; } = 4;
    public bool Paused { get; init; }
    public Keys Keys { get; init; } = new();
    public List<string> NativeApplications { get; init; } = [];
    public List<string> DisabledApplications { get; init; } = [];
    public string NodeExecutable { get; init; } = "";
    public string VaultPath { get; init; } = "";
    public string VaultIdentity { get; init; } = "";
}
public static class Guard
{
    public const int MaxTextBytes = 64 * 1024;
    public static void Text(string? s, int maximum, string name, bool empty = false)
    {
        if (s is null || (!empty && string.IsNullOrWhiteSpace(s)) || Encoding.UTF8.GetByteCount(s) > maximum || s.Contains('\0'))
            throw new InvalidDataException($"Invalid {name}.");
        // Reject malformed UTF-16 before ranges or wire encoding can change its meaning.
        for (int i = 0; i < s.Length; i++)
        {
            if (char.IsHighSurrogate(s[i])) { if (++i >= s.Length || !char.IsLowSurrogate(s[i])) throw new InvalidDataException($"Invalid Unicode in {name}."); }
            else if (char.IsLowSurrogate(s[i])) throw new InvalidDataException($"Invalid Unicode in {name}.");
        }
    }
    public static void Catalog(Catalog c)
    {
        if (c.SchemaVersion != 1 || c.Revision < 1 || c.Entries is null || c.Groups is null || c.Rules is null || c.ActiveGroupIds is null)
            throw new InvalidDataException("Unsupported or malformed catalog; existing data has not been changed.");
        Text(c.CatalogId, 128, "catalog ID");
        if (c.Entries.Count > 10000 || c.Groups.Count > 100 || c.Rules.Count > 200) throw new InvalidDataException("Catalog exceeds supported bounds.");
        var ids = new HashSet<string>(StringComparer.Ordinal);
        foreach (var e in c.Entries)
        {
            Text(e.Id, 128, "entry ID"); Text(e.Label, 256, "label"); Text(e.InsertText, MaxTextBytes, "insert text");
            if (!ids.Add(e.Id) || e.Revision < 1 || e.Kind is not ("repository" or "snippet") || e.Aliases is null || e.Aliases.Count > 30)
                throw new InvalidDataException("Invalid or duplicate entry.");
            if (e.Kind == "repository" && (e.InsertText.Any(char.IsWhiteSpace) || e.InsertText.Length > 256))
                throw new InvalidDataException("Repository names cannot contain whitespace or exceed 256 characters.");
            foreach (var a in e.Aliases) Text(a, 128, "alias");
        }
        var groups = new HashSet<string>(StringComparer.Ordinal);
        foreach (var g in c.Groups)
        {
            Text(g.Id, 128, "group ID"); Text(g.Name, 100, "group name"); Text(g.Prefix, 256, "group prefix", true);
            if (!groups.Add(g.Id) || g.IncludeEntryIds is null || g.ExcludeEntryIds is null || g.PinnedEntryIds is null)
                throw new InvalidDataException("Invalid or duplicate group.");
            if (g.IncludeEntryIds.Concat(g.ExcludeEntryIds).Concat(g.PinnedEntryIds).Any(x => !ids.Contains(x)))
                throw new InvalidDataException("Group refers to an unknown entry.");
        }
        if (c.ActiveGroupIds.Any(x => !groups.Contains(x))) throw new InvalidDataException("Unknown active group.");
        foreach (var r in c.Rules)
        {
            Text(r.Value, 512, "rule scope");
            if (r.Scope is not ("site" or "application") || r.Mode is not ("automatic" or "manual" or "disabled") || r.GroupIds is null || r.GroupIds.Any(x => !groups.Contains(x)))
                throw new InvalidDataException("Invalid rule.");
            if (r.Scope == "site" && (!Uri.TryCreate(r.Value, UriKind.Absolute, out var u) || u.Scheme is not ("http" or "https") || u.GetLeftPart(UriPartial.Authority) != r.Value))
                throw new InvalidDataException("Site rules require an exact http(s) origin without a trailing slash or path.");
        }
    }
    public static void Settings(MachineSettings s)
    {
        if (s.SchemaVersion != 1 || s.MinimumPrefix is < 1 or > 64 || s.Keys is null || s.NativeApplications is null || s.DisabledApplications is null)
            throw new InvalidDataException("Unsupported settings.");
        if (s.NativeApplications.Concat(s.DisabledApplications).Any(x => string.IsNullOrWhiteSpace(x) || x.Length > 120 || x.IndexOfAny(['\\', '/', '\0']) >= 0 || x.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))) throw new InvalidDataException("Application scopes must be process names without paths or .exe.");
        var keys = new[] { s.Keys.Next, s.Keys.Previous, s.Keys.Accept };
        if (keys.Select(KeyChord.Parse).Distinct().Count() != 3) throw new InvalidDataException("Completion keys must be different.");
        foreach (var k in keys.Append(s.Keys.Lookup)) KeyChord.Parse(k);
        var lookup = KeyChord.Parse(s.Keys.Lookup);
        if (!lookup.Control && !lookup.Alt) throw new InvalidDataException("Lookup needs Ctrl or Alt.");
        if (keys.Select(KeyChord.Parse).Contains(lookup)) throw new InvalidDataException("Lookup cannot share a completion key.");
    }
}
public sealed record KeyChord(int VirtualKey, bool Control, bool Shift, bool Alt)
{
    public static KeyChord Parse(string input)
    {
        var parts = input.Split('+', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length == 0 || parts.Distinct(StringComparer.OrdinalIgnoreCase).Count() != parts.Length) throw new InvalidDataException("Invalid shortcut.");
        var last = parts[^1];
        int key = last.ToLowerInvariant() switch { "space" => 32, "tab" => 9, "tilde" => 192, _ => last.Length == 1 && char.IsAsciiLetterOrDigit(last[0]) ? char.ToUpperInvariant(last[0]) : 0 };
        if (key == 0 || parts.Take(parts.Length - 1).Any(x => !new[] { "Ctrl", "Shift", "Alt" }.Contains(x, StringComparer.OrdinalIgnoreCase)))
            throw new InvalidDataException("Use Ctrl/Shift/Alt plus Space, Tab, Tilde, a letter or digit. Enter and command symbols are excluded.");
        return new(key, parts.Contains("Ctrl", StringComparer.OrdinalIgnoreCase), parts.Contains("Shift", StringComparer.OrdinalIgnoreCase), parts.Contains("Alt", StringComparer.OrdinalIgnoreCase));
    }
}
