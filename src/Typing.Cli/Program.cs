using System.Text.Json;
using Typing.Core;
try
{
    string command = args.FirstOrDefault() ?? "help";
    string Option(string key, string? fallback = null)
    {
        int i = Array.IndexOf(args, key);
        return i >= 0 && i + 1 < args.Length ? args[i + 1] : fallback ?? throw new ArgumentException("Missing " + key);
    }
    void Print(object value) => Console.WriteLine(JsonSerializer.Serialize(value, new JsonSerializerOptions(Codec.Json) { WriteIndented = true }));
    switch (command)
    {
        case "help":
            Console.WriteLine("""
Typing Assistant catalog CLI — never types into an active application.

validate --file <catalog.json>
query --file <catalog.json> --text <query> [--group <id>] [--automatic]
status --root <explicit-data-directory>
init --root <explicit-new-data-directory>
import --root <data-directory> --file <names.txt> --group <id>
import --root <data-directory> --file <names.txt> --group <id> --apply --expected-revision <number>
export --root <data-directory> --file <new-output.json>

Import defaults to preview. Catalog writes require closing the companion first.
Paths are explicit; this CLI never discovers or modifies an unrelated checkout.
"""); return 0;
        case "validate":
            {
                var c = CatalogStore.Read(Path.GetFullPath(Option("--file"))); Print(new { valid = true, c.SchemaVersion, c.CatalogId, c.Revision, entries = c.Entries.Count, groups = c.Groups.Count, aliasCollisions = CatalogOperations.AliasCollisions(c) }); break;
            }
        case "query":
            {
                var c = CatalogStore.Read(Path.GetFullPath(Option("--file"))); string group = Option("--group", "");
                var choices = new Matcher(c).Search(Option("--text", ""), group.Length > 0 ? new[] { group } : c.ActiveGroupIds, !args.Contains("--automatic", StringComparer.Ordinal)); Print(choices); break;
            }
        case "status":
            {
                string root = Path.GetFullPath(Option("--root")), path = Path.Combine(root, "catalog.json");
                if (!File.Exists(path)) { Print(new { initialized = false }); break; }
                var c = CatalogStore.Read(path); Print(new { initialized = true, c.Revision, entries = c.Entries.Count, groups = c.Groups.Count }); break;
            }
        case "init":
            {
                string root = Path.GetFullPath(Option("--root"));
                using var store = CatalogStore.CreateNew(root); Print(new { created = true, store.Snapshot.Revision }); break;
            }
        case "import":
            {
                string root = Path.GetFullPath(Option("--root")), file = Path.GetFullPath(Option("--file"));
                if (new FileInfo(file).Length > 1024 * 1024) throw new InvalidDataException("Import exceeds 1 MiB.");
                var c = CatalogStore.Read(Path.Combine(root, "catalog.json")); var preview = CatalogOperations.Bulk(c, File.ReadAllText(file), Option("--group"));
                if (!args.Contains("--apply", StringComparer.Ordinal)) { Print(new { mode = "preview", preview.Added, preview.Existing, expectedRevision = c.Revision, preview.Collisions }); break; }
                if (!long.TryParse(Option("--expected-revision"), out long revision) || revision != c.Revision) throw new InvalidOperationException("Revision changed; review a fresh preview.");
                using var store = new CatalogStore(root); var saved = store.Save(preview.Catalog, revision); Print(new { applied = true, saved.Revision, preview.Added, preview.Existing }); break;
            }
        case "export":
            {
                var c = CatalogStore.Read(Path.Combine(Path.GetFullPath(Option("--root")), "catalog.json")); string output = Path.GetFullPath(Option("--file"));
                if (File.Exists(output)) throw new IOException("Choose a new export filename."); CatalogStore.SaveFile(output, c, false); Print(new { exported = true, c.Revision }); break;
            }
        default: throw new ArgumentException("Unknown command. Use help.");
    }
    return 0;
}
catch (Exception e) when (e is IOException or InvalidOperationException or ArgumentException or JsonException)
{ Console.Error.WriteLine(e.Message); return 1; }
