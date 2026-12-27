using System.Text.Json;
namespace Typing.Core;

/// <summary>Single-writer, revision-checked store. Never silently adopts a corrupt/future file.</summary>
public sealed class CatalogStore : IDisposable
{
    private readonly string root;
    private readonly FileStream ownership;
    private readonly object sync = new();
    private Catalog current;
    public string Root => root;
    public Catalog Snapshot { get { lock (sync) return Codec.Clone(current); } }
    public event Action? Changed;
    public CatalogStore(string directory)
    {
        root = Path.GetFullPath(directory);
        Directory.CreateDirectory(root);
        ownership = new FileStream(Path.Combine(root, "writer.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
        try
        {
            var path = Path.Combine(root, "catalog.json");
            current = File.Exists(path) ? Read(path) : new Catalog();
            if (!File.Exists(path)) SaveFile(path, current, false);
        }
        catch { ownership.Dispose(); throw; }
    }
    /// <summary>
    /// Create a CLI-initialized catalog only at a new or completely empty
    /// regular directory. Do not initialize into unrelated user data.
    /// Ordinary profile reopen continues to use the existing constructor.
    /// </summary>
    public static CatalogStore CreateNew(string directory)
    {
        string path = Path.GetFullPath(directory);
        if (File.Exists(path)) throw new IOException("Choose a new or empty regular data directory.");
        if (Directory.Exists(path))
        {
            var existing = new DirectoryInfo(path);
            if (existing.Attributes.HasFlag(FileAttributes.ReparsePoint) || existing.EnumerateFileSystemInfos().Any())
                throw new IOException("Initialization refused: directory is linked or already contains files.");
        }
        return new CatalogStore(path);
    }
    public static Catalog Read(string path)
    {
        using var f = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (f.Length > 16 * 1024 * 1024) throw new InvalidDataException("Catalog file exceeds 16 MiB.");
        var c = JsonSerializer.Deserialize<Catalog>(f, Codec.Json) ?? throw new InvalidDataException("Empty catalog.");
        Guard.Catalog(c); return c;
    }
    public Catalog Save(Catalog proposed, long expectedRevision)
    {
        Catalog saved;
        lock (sync)
        {
            if (current.Revision != expectedRevision) throw new InvalidOperationException("Catalog changed. Reload and try again.");
            var disk = Read(Path.Combine(root, "catalog.json"));
            if (disk.CatalogId != current.CatalogId || disk.Revision != current.Revision || JsonSerializer.Serialize(disk, Codec.Json) != JsonSerializer.Serialize(current, Codec.Json))
                throw new InvalidOperationException("Catalog was edited outside this app. Restart and review it.");
            saved = Codec.Clone(proposed with { CatalogId = current.CatalogId, Revision = checked(current.Revision + 1) });
            Guard.Catalog(saved);
            SaveFile(Path.Combine(root, "catalog.json"), saved, true);
            current = saved;
        }
        Changed?.Invoke(); return Codec.Clone(saved);
    }
    public void Export(string destination)
    {
        lock (sync)
        {
            if (File.Exists(destination)) throw new IOException("Choose a new export filename; existing files are not overwritten.");
            SaveFile(destination, current, false);
        }
    }
    public static void SaveFile<T>(string path, T value, bool backup)
    {
        var full = Path.GetFullPath(path);
        Directory.CreateDirectory(Path.GetDirectoryName(full)!);
        var temp = full + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var file = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough))
            { JsonSerializer.Serialize(file, value, Codec.Json); if (value is Catalog && file.Length > 16 * 1024 * 1024) throw new InvalidDataException("Catalog would exceed the readable 16 MiB bound. Nothing was replaced."); file.Flush(true); }
            if (File.Exists(full)) { if (!backup) throw new IOException("Refusing to overwrite an existing file."); File.Replace(temp, full, full + ".last-good"); }
            else File.Move(temp, full);
        }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }
    public void Dispose() => ownership.Dispose();
}
public sealed record ImportPreview(Catalog Catalog, int Added, int Existing, IReadOnlyList<string> Collisions);
public static class CatalogOperations
{
    public static ImportPreview Bulk(Catalog source, string lines, string groupId)
    {
        Guard.Text(lines, 1024 * 1024, "bulk import", true);
        var c = Codec.Clone(source);
        var g = c.Groups.SingleOrDefault(x => x.Id == groupId) ?? throw new InvalidDataException("Choose a group.");
        int added = 0, existing = 0;
        foreach (var line in lines.Split(['\r', '\n'], StringSplitOptions.RemoveEmptyEntries).Select(x => x.Trim()).Where(x => x.Length > 0))
        {
            var entry = c.Entries.FirstOrDefault(x => x.InsertText.Equals(line, StringComparison.OrdinalIgnoreCase));
            if (entry is null) { entry = new Entry { Label = line, InsertText = line }; c.Entries.Add(entry); added++; }
            else existing++;
            if (!g.IncludeEntryIds.Contains(entry.Id)) g.IncludeEntryIds.Add(entry.Id);
        }
        Guard.Catalog(c);
        return new(c, added, existing, AliasCollisions(c));
    }
    public static IReadOnlyList<string> AliasCollisions(Catalog c) => c.Entries.SelectMany(e => e.Aliases.Select(a => (Key: a.ToUpperInvariant(), e.Id)))
        .GroupBy(x => x.Key).Where(g => g.Select(x => x.Id).Distinct().Count() > 1).Select(g => g.Key).ToArray();
    public static Catalog Delete(Catalog source, string id)
    {
        var c = Codec.Clone(source); c.Entries.RemoveAll(x => x.Id == id);
        foreach (var g in c.Groups) { g.IncludeEntryIds.RemoveAll(x => x == id); g.ExcludeEntryIds.RemoveAll(x => x == id); g.PinnedEntryIds.RemoveAll(x => x == id); }
        return c;
    }
    public static IReadOnlyList<string> Discover(string selectedRoot)
    {
        var root = new DirectoryInfo(selectedRoot);
        if (!root.Exists || root.Attributes.HasFlag(FileAttributes.ReparsePoint)) throw new IOException("Choose a regular existing directory.");
        var names = new List<string>();
        // One level only; never execute Git, scripts, hooks, or traverse reparse points.
        foreach (var child in root.EnumerateDirectories().Take(2000))
        {
            if (child.Attributes.HasFlag(FileAttributes.ReparsePoint)) continue;
            if (Directory.Exists(Path.Combine(child.FullName, ".git")) || File.Exists(Path.Combine(child.FullName, ".git"))) names.Add(child.Name);
        }
        return names.Order(StringComparer.OrdinalIgnoreCase).ToArray();
    }
}
