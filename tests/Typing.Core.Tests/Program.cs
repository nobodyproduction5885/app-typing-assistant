using System.Buffers.Binary;
using System.Text;
using System.Text.Json;
using Typing.Core;
if (args.Contains("--benchmark", StringComparer.Ordinal)) return MatcherBenchmark.Run(args);
var results = new List<object>(); int failures = 0;
void Test(string name, Action action)
{
    try { action(); results.Add(new { name, status = "PASS" }); Console.WriteLine("PASS " + name); }
    catch (Exception e) { failures++; results.Add(new { name, status = "FAIL", error = e.GetType().Name }); Console.WriteLine("FAIL " + name + ": " + e.Message); }
}
async Task AsyncTest(string name, Func<Task> action)
{
    try { await action(); results.Add(new { name, status = "PASS" }); Console.WriteLine("PASS " + name); }
    catch (Exception e) { failures++; results.Add(new { name, status = "FAIL", error = e.GetType().Name }); Console.WriteLine("FAIL " + name + ": " + e.Message); }
}
void Check(bool value) { if (!value) throw new InvalidOperationException("Assertion failed."); }
void Throws<T>(Action value) where T : Exception
{ try { value(); } catch (T) { return; } throw new InvalidOperationException("Expected " + typeof(T).Name); }
var first = new Entry { Id = "a", Label = "app-example-alpha", InsertText = "app-example-alpha", Aliases = ["aea"] };
var second = new Entry { Id = "b", Label = "app-example-beta", InsertText = "app-example-beta", Aliases = ["aeb"] };
var snippet = new Entry { Id = "s", Kind = "snippet", Label = "Review", InsertText = "Review this\ncarefully.", Aliases = ["review"] };
Catalog Make() => new() { Entries = [first, second, snippet], Groups = [new() { Id = "main", Name = "Main", IncludeEntryIds = ["a", "b", "s"] }], ActiveGroupIds = ["main"] };
EditorSnapshot Snap() => new() { TargetId = "editor-1", Version = 7, Start = 7, End = 18, SelectionStart = 18, SelectionEnd = 18, Expected = "app-example", Before = "Review ", After = "", Kind = "token" };
Candidate[] Choices() => [new("a", first.Label, first.InsertText, "Main", "prefix", 1), new("b", second.Label, second.InsertText, "Main", "prefix", 1)];
Test("valid catalog accepted", () => Guard.Catalog(Make()));
Test("name prefix finds exact candidates", () => Check(new Matcher(Make()).Search("app-example", ["main"], false).Count == 2));
Test("exact alias overrides minimum length", () => Check(new Matcher(Make()).Search("aea", ["main"], false)[0].Id == "a"));
Test("ordinary short prefixes remain quiet", () => Check(new Matcher(Make()).Search("app", ["main"], false).Count == 0));
Test("hyphen segment prefix is searchable", () => Check(new Matcher(Make()).Search("example", ["main"], false).Count == 2));
Test("explicit lookup supports substrings", () => Check(new Matcher(Make()).Search("ample-b", ["main"], true)[0].Id == "b"));
Test("automatic mode excludes snippets", () => Check(new Matcher(Make()).Search("review", ["main"], false).Count == 0));
Test("explicit mode includes snippets", () => Check(new Matcher(Make()).Search("review", ["main"], true).Count == 1));
Test("complete text does not reappear automatically", () => Check(new Matcher(Make()).Search(first.InsertText, ["main"], false).Count == 0));
Test("pins order comparable matches", () => { var c = Make(); c.Groups[0].PinnedEntryIds.Add("b"); Check(new Matcher(c).Search("app-example", ["main"], false)[0].Id == "b"); });
Test("excluded group entry is not suggested", () => { var c = Make(); c.Groups[0].ExcludeEntryIds.Add("a"); Check(new Matcher(c).Search("app-example", ["main"], false).Count == 1); });
Test("first selected group controls overlapping membership and pins", () =>
{
    var c = Make();
    c.Groups[0].PinnedEntryIds.Add("b");
    c.Groups.Add(new() { Id = "other", Name = "Other", IncludeEntryIds = ["a", "b"], PinnedEntryIds = ["a"] });
    var m = new Matcher(c);
    var mainFirst = m.Search("app-example", ["main", "other"], false);
    var otherFirst = m.Search("app-example", ["other", "main"], false);
    Check(mainFirst.Select(x => x.Id).SequenceEqual(["b", "a"]) && mainFirst.All(x => x.Group == "Main"));
    Check(otherFirst.Select(x => x.Id).SequenceEqual(["a", "b"]) && otherFirst.All(x => x.Group == "Other"));
});
Test("duplicate pins preserve the first pin position", () =>
{
    var c = Make(); c.Groups[0].PinnedEntryIds.AddRange(["b", "a", "b"]);
    Check(new Matcher(c).Search("app-example", ["main"], false).Select(x => x.Id).SequenceEqual(["b", "a"]));
});
Test("prefix group populates from approved entries", () => { var c = Make(); c.Groups[0] = c.Groups[0] with { IncludeEntryIds = [], Prefix = "app-" }; Check(new Matcher(c).Search("", ["main"], true).Count == 2); });
Test("unknown groups do not widen lookup", () => Check(new Matcher(Make()).Search("", ["unknown"], true).Count == 0));
Test("disabled entries remain hidden", () => { var c = Make(); c.Entries[0] = first with { Enabled = false }; Check(new Matcher(c).Search("app-example", ["main"], false).Count == 1); });
Test("matching uses immutable catalog snapshot", () => { var c = Make(); var m = new Matcher(c); c.Entries.Clear(); Check(m.Search("app-example", ["main"], false).Count == 2); });
Test("default profile permits completion", () => Check(Rules.Decide(Make(), new(), "https://example.com", "msedge").Automatic));
Test("pause wins over scope rules", () => Check(!Rules.Decide(Make(), new() { Paused = true }, "", "msedge").Allowed));
Test("application exclusion wins", () => Check(!Rules.Decide(Make(), new() { DisabledApplications = ["EXCEL"] }, "", "excel").Allowed));
Test("disabled scope outranks automatic site", () => { var c = Make(); c.Rules.Add(new() { Scope = "application", Value = "msedge", Mode = "disabled" }); c.Rules.Add(new() { Value = "https://example.com", Mode = "automatic" }); Check(!Rules.Decide(c, new(), "https://example.com", "msedge").Allowed); });
Test("manual mode keeps lookup without automatic suggestions", () => { var c = Make(); c.Rules.Add(new() { Value = "https://example.com", Mode = "manual" }); var d = Rules.Decide(c, new(), "https://example.com", "msedge"); Check(d.Allowed && !d.Automatic); });
Test("group references are validated", () => { var c = Make(); c.Groups[0].IncludeEntryIds.Add("missing"); Throws<InvalidDataException>(() => Guard.Catalog(c)); });
Test("duplicate IDs are rejected", () => { var c = Make(); c.Entries.Add(first); Throws<InvalidDataException>(() => Guard.Catalog(c)); });
Test("future schemas rejected", () => Throws<InvalidDataException>(() => Guard.Catalog(Make() with { SchemaVersion = 2 })));
Test("whitespace in repo names rejected", () => { var c = Make(); c.Entries[0] = first with { InsertText = "invalid repo" }; Throws<InvalidDataException>(() => Guard.Catalog(c)); });
Test("malformed UTF16 rejected", () => Throws<InvalidDataException>(() => Guard.Text("\ud800", 100, "test")));
Test("non-BMP Unicode accepted", () => Guard.Text("😀", 4, "test"));
Test("NUL characters rejected", () => Throws<InvalidDataException>(() => Guard.Text("a\0b", 10, "test")));
Test("byte length enforced", () => Throws<InvalidDataException>(() => Guard.Text("😀", 3, "test")));
Test("Enter is not bindable", () => Throws<InvalidDataException>(() => KeyChord.Parse("Enter")));
Test("common command symbols are not bindable", () => { Throws<InvalidDataException>(() => KeyChord.Parse("@")); Throws<InvalidDataException>(() => KeyChord.Parse("/")); });
Test("equivalent key chords cannot collide", () => Throws<InvalidDataException>(() => Guard.Settings(new() { Keys = new() { Next = "Shift+Ctrl+Space", Previous = "Ctrl+Shift+Space" } })));
Test("unmodified global lookup rejected", () => Throws<InvalidDataException>(() => Guard.Settings(new() { Keys = new() { Lookup = "Space" } })));
Test("token boundaries preserve punctuation", () => { var t = Tokens.AtEnd("(app-example),", 12, 12); Check(t is not null && t.Start == 1 && t.Text == "app-example"); });
Test("mid-token does not offer completion", () => Check(Tokens.AtEnd("app-example", 4, 4) is null));
Test("noncollapsed token does not offer completion", () => Check(Tokens.AtEnd("app-example", 0, 11) is null));
Test("session cycles forward and backward", () => { var s = new CompletionSession(Snap(), Choices(), 1); Check(s.Cycle(1, 2, 1) && s.Selected.Id == "b"); Check(s.Cycle(-1, 3, 2) && s.Selected.Id == "a"); });
Test("session rejects stale presentation revision", () => { var s = new CompletionSession(Snap(), Choices(), 1); s.Cycle(1, 2, 1); Check(s.Accept(3, 1) is null); });
Test("session rejects replayed sequence", () => { var s = new CompletionSession(Snap(), Choices(), 1); Check(!s.Cycle(1, 1, 1)); });
Test("accept freezes one exact value", () => { var s = new CompletionSession(Snap(), Choices(), 1); var edit = s.Accept(2, 1); Check(edit?.Text == first.InsertText && s.Accept(3, 1) is null); });
Test("unknown outcomes cannot retry", () => { var s = new CompletionSession(Snap(), Choices(), 1); var edit = s.Accept(2, 1)!; Check(s.Finish(new(edit.OperationId, "OutcomeUnknown"))); Check(s.Accept(3, 1) is null); });
Test("foreign operation acknowledgement refused", () => { var s = new CompletionSession(Snap(), Choices(), 1); s.Accept(2, 1); Check(!s.Finish(new("different", "AppliedConfirmed"))); });
Test("cancellation while applying is uncertain", () => { var s = new CompletionSession(Snap(), Choices(), 1); s.Accept(2, 1); s.Cancel(); Check(s.State == "OutcomeUnknown"); });
Test("changed target fails snapshot comparison", () => Check(!CompletionSession.Matches(Snap(), Snap() with { TargetId = "different" })));
Test("changed version fails snapshot comparison", () => Check(!CompletionSession.Matches(Snap(), Snap() with { Version = 8 })));
Test("bulk import is preview-only until saved", () => { var c = Make(); var p = CatalogOperations.Bulk(c, "app-new\napp-new\napp-example-alpha", "main"); Check(p.Added == 1 && p.Existing == 2 && c.Entries.Count == 3); });
Test("delete cleans group references", () => { var c = Make(); c.Groups[0].PinnedEntryIds.Add("a"); var d = CatalogOperations.Delete(c, "a"); Guard.Catalog(d); Check(d.Entries.Count == 2 && !d.Groups[0].PinnedEntryIds.Contains("a")); });
string temp = Path.Combine(Path.GetTempPath(), "typing-core-tests-" + Guid.NewGuid().ToString("N")); Directory.CreateDirectory(temp);
try
{
    Test("CLI initialization creates a new isolated catalog", () => {
        string path = Path.Combine(temp, "new-cli-root");
        using var store = CatalogStore.CreateNew(path);
        Check(store.Snapshot.Revision == 1 && File.Exists(Path.Combine(path, "catalog.json")));
    });
    Test("CLI initialization accepts an existing empty regular directory", () => {
        string path = Path.Combine(temp, "empty-cli-root"); Directory.CreateDirectory(path);
        using var store = CatalogStore.CreateNew(path);
        Check(File.Exists(Path.Combine(path, "catalog.json")));
    });
    Test("CLI initialization refuses populated directories without changing user files", () => {
        string path = Path.Combine(temp, "foreign-cli-root"); Directory.CreateDirectory(path);
        string marker = Path.Combine(path, "notes.txt"); File.WriteAllText(marker, "preserve");
        Throws<IOException>(() => { using var store = CatalogStore.CreateNew(path); });
        Check(File.ReadAllText(marker) == "preserve" && !File.Exists(Path.Combine(path, "catalog.json")) && !File.Exists(Path.Combine(path, "writer.lock")));
    });
    Test("CLI initialization refuses to reset an existing catalog", () => {
        string path = Path.Combine(temp, "already-initialized");
        using (var store = CatalogStore.CreateNew(path)) { }
        string file = Path.Combine(path, "catalog.json"); byte[] before = File.ReadAllBytes(file);
        Throws<IOException>(() => { using var store = CatalogStore.CreateNew(path); });
        Check(before.SequenceEqual(File.ReadAllBytes(file)));
    });
    Test("store saves and reopens", () => { var path = Path.Combine(temp, "reopen"); using (var s = new CatalogStore(path)) { var c = s.Snapshot; var p = CatalogOperations.Bulk(c, "app-demo", "main-repos"); s.Save(p.Catalog, c.Revision); } using var reopened = new CatalogStore(path); Check(reopened.Snapshot.Entries.Single().InsertText == "app-demo"); });
    Test("stale save rejected without loss", () => { using var s = new CatalogStore(Path.Combine(temp, "stale")); var c = s.Snapshot; s.Save(c, c.Revision); Throws<InvalidOperationException>(() => s.Save(c, c.Revision)); Check(s.Snapshot.Revision == 2); });
    Test("single writer refuses second app", () => { string path = Path.Combine(temp, "owner"); using var s = new CatalogStore(path); Throws<IOException>(() => { using var duplicate = new CatalogStore(path); }); });
    Test("prior save is recoverable", () => { string path = Path.Combine(temp, "backup"); using var s = new CatalogStore(path); var c = s.Snapshot; s.Save(c, c.Revision); Check(CatalogStore.Read(Path.Combine(path, "catalog.json.last-good")).Revision == 1); });
    Test("external file edits prevent overwrite", () => { string path = Path.Combine(temp, "external"); using var s = new CatalogStore(path); var c = s.Snapshot; File.WriteAllText(Path.Combine(path, "catalog.json"), JsonSerializer.Serialize(c with { Revision = 9 }, Codec.Json)); Throws<InvalidOperationException>(() => s.Save(c, c.Revision)); });
    Test("corrupt input is preserved", () => { string path = Path.Combine(temp, "bad"); Directory.CreateDirectory(path); string file = Path.Combine(path, "catalog.json"); File.WriteAllText(file, "{bad"); Throws<JsonException>(() => { using var s = new CatalogStore(path); }); Check(File.ReadAllText(file) == "{bad"); });
    Test("export refuses overwrite", () => { using var s = new CatalogStore(Path.Combine(temp, "exports")); string file = Path.Combine(temp, "keep.json"); File.WriteAllText(file, "keep"); Throws<IOException>(() => s.Export(file)); Check(File.ReadAllText(file) == "keep"); });
    await AsyncTest("frame JSON roundtrip", async () => { using var stream = new MemoryStream(); var m = new Message { Type = "observe", Epoch = "epoch-1", Seq = 1, Payload = Codec.Element(new { snapshot = Snap() }) }; await Frames.WriteAsync(stream, m, CancellationToken.None); stream.Position = 0; var got = await Frames.ReadAsync(stream, CancellationToken.None); Check(got?.Type == "observe" && got.Seq == 1); });
    await AsyncTest("fragmented frame reads correctly", async () => { using var bytes = new MemoryStream(); await Frames.WriteAsync(bytes, new() { Type = "ping" }, CancellationToken.None); using var fragment = new FragmentStream(bytes.ToArray()); Check((await Frames.ReadAsync(fragment, CancellationToken.None))?.Type == "ping"); });
    await AsyncTest("empty pipe is clean EOF", async () => { using var s = new MemoryStream(); Check(await Frames.ReadAsync(s, CancellationToken.None) is null); });
    await AsyncTest("oversized frame rejected before allocation", async () => { byte[] b = new byte[4]; BinaryPrimitives.WriteInt32LittleEndian(b, Frames.MaximumBytes + 1); using var s = new MemoryStream(b); try { await Frames.ReadAsync(s, CancellationToken.None); throw new InvalidOperationException("Expected rejection"); } catch (InvalidDataException) { } });
    await AsyncTest("truncated frame rejected", async () => { using var s = new MemoryStream(new byte[] { 10, 0, 0, 0, 1 }); try { await Frames.ReadAsync(s, CancellationToken.None); throw new InvalidOperationException("Expected rejection"); } catch (EndOfStreamException) { } });
}
finally { Directory.Delete(temp, true); }
int outIndex = Array.IndexOf(args, "--output"); if (outIndex >= 0 && outIndex + 1 < args.Length) { string file = Path.GetFullPath(args[outIndex + 1]); Directory.CreateDirectory(Path.GetDirectoryName(file)!); File.WriteAllText(file, JsonSerializer.Serialize(new { environment = System.Runtime.InteropServices.RuntimeInformation.OSDescription, runtime = Environment.Version.ToString(), results }, new JsonSerializerOptions(Codec.Json) { WriteIndented = true })); }
Console.WriteLine($"{results.Count - failures}/{results.Count} passed."); return failures == 0 ? 0 : 1;
internal sealed class FragmentStream(byte[] bytes) : MemoryStream(bytes)
{
    public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default) => base.ReadAsync(buffer[..Math.Min(buffer.Length, 1)], cancellationToken);
}
