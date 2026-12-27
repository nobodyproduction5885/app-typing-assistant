using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using ModelContextProtocol;
using Typing.Core;
using Typing.Providers;

string Option(string name, string? fallback = null)
{
    int index = Array.IndexOf(args, name);
    return index >= 0 && index + 1 < args.Length ? args[index + 1] : fallback ?? throw new ArgumentException("Missing " + name);
}
string root = Path.GetFullPath(Option("--root", Directory.GetCurrentDirectory()));
string node = Path.GetFullPath(Option("--node"));
string script = Path.Combine(root, "providers", "prompt-vault-readonly", "server.mjs");
string fixture = Path.Combine(root, "fixtures", "prompts.json");
byte[] original = File.ReadAllBytes(fixture);
using var fixtureJson = JsonDocument.Parse(original);
string expectedBody = fixtureJson.RootElement.GetProperty("prompts").EnumerateArray().Single(p => p.GetProperty("id").GetString() == "test-plan").GetProperty("body").GetString()!;
string temp = Path.Combine(Path.GetTempPath(), "typing-provider-tests-" + Guid.NewGuid().ToString("N"));
Directory.CreateDirectory(temp);
var results = new List<object>();
int failures = 0;
void Check(bool condition) { if (!condition) throw new InvalidOperationException("Assertion failed."); }
async Task Test(string name, Func<Task> action)
{
    try { await action(); results.Add(new { name, status = "PASS" }); Console.WriteLine("PASS " + name); }
    catch (Exception e) { failures++; results.Add(new { name, status = "FAIL", error = e.GetType().Name }); Console.WriteLine("FAIL " + name + ": " + e.Message); }
}
async Task Rejects(Func<Task> action)
{
    try { await action(); }
    catch (Exception e) when (e is InvalidDataException or IOException or InvalidOperationException or McpException) { return; }
    throw new InvalidOperationException("Expected a provider or validation rejection.");
}
string CopyFixture(string name)
{
    string file = Path.Combine(temp, name + ".json");
    File.WriteAllBytes(file, original);
    return file;
}
try
{
    await using (var client = new VaultClient())
    {
        await Test("C# client pairs shipped synthetic fixture read-only", async () =>
        {
            var identity = await client.ConnectAsync(node, script, fixture, "", CancellationToken.None);
            Check(identity.Contract == "typing-vault-readonly-v1" && identity.Mode == "read-only" && identity.Format == "snapshot-json" && identity.VaultId.Length == 64);
        });
        await Test("C# search returns both fixture summaries", async () =>
        {
            var page = await client.SearchAsync("", null, CancellationToken.None);
            Check(page.Items.Count == 2 && page.NextCursor is null && page.Items.Any(p => p.Id == "test-plan"));
        });
        await Test("C# read freezes exact multiline text and revision", async () =>
        {
            var prompt = await client.ReadAsync("test-plan", CancellationToken.None);
            Check(prompt.Body == expectedBody && prompt.Revision == Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(expectedBody))).ToLowerInvariant());
        });
        await Test("C# search treats wildcard syntax literally", async () => Check((await client.SearchAsync("%_.*", null, CancellationToken.None)).Items.Count == 0));
        await Test("missing prompt rejects and leaves client usable", async () =>
        {
            await Rejects(async () => { await client.ReadAsync("does-not-exist", CancellationToken.None); });
            Check((await client.SearchAsync("focused", null, CancellationToken.None)).Items.Single().Id == "test-plan");
        });
        await Test("query validation preserves connected client", async () =>
        {
            await Rejects(async () => { await client.SearchAsync(new string('x', 513), null, CancellationToken.None); });
            Check((await client.SearchAsync("", null, CancellationToken.None)).Items.Count == 2);
        });
        await Test("cancelled C# request does not poison later requests", async () =>
        {
            using var cancelled = new CancellationTokenSource();
            cancelled.Cancel();
            bool rejected = false;
            try { await client.SearchAsync("", null, cancelled.Token); }
            catch (OperationCanceledException) { rejected = true; }
            Check(rejected && (await client.SearchAsync("", null, CancellationToken.None)).Items.Count == 2);
        });
    }
    await Test("wrong pairing identity disconnects client", async () =>
    {
        await using var client = new VaultClient();
        await Rejects(async () => { await client.ConnectAsync(node, script, fixture, new string('0', 64), CancellationToken.None); });
        Check(client.Identity is null);
        await Rejects(async () => { await client.SearchAsync("", null, CancellationToken.None); });
    });
    await Test("missing vault never creates a file", async () =>
    {
        string missing = Path.Combine(temp, "missing.json");
        await using var client = new VaultClient();
        await Rejects(async () => { await client.ConnectAsync(node, script, missing, "", CancellationToken.None); });
        Check(!File.Exists(missing) && client.Identity is null);
    });
    await Test("unsupported snapshot schema rejects without migration", async () =>
    {
        string file = Path.Combine(temp, "future.json");
        const string content = "{\"schemaVersion\":99,\"prompts\":[]}";
        File.WriteAllText(file, content);
        await using var client = new VaultClient();
        await Rejects(async () => { await client.ConnectAsync(node, script, file, "", CancellationToken.None); });
        Check(client.Identity is null && File.ReadAllText(file) == content);
    });
    await Test("frozen preview survives external change to disposable copy", async () =>
    {
        string file = CopyFixture("changed");
        await using var client = new VaultClient();
        await client.ConnectAsync(node, script, file, "", CancellationToken.None);
        var frozen = await client.ReadAsync("test-plan", CancellationToken.None);
        const string changed = "{\"schemaVersion\":1,\"prompts\":[]}";
        File.WriteAllText(file, changed);
        Check(frozen.Body == expectedBody && File.ReadAllText(file) == changed);
    });
    await Test("replaced vault copy is rejected without touching replacement", async () =>
    {
        string file = CopyFixture("replaced"), replacement = CopyFixture("replacement");
        await using var client = new VaultClient();
        await client.ConnectAsync(node, script, file, "", CancellationToken.None);
        File.Move(replacement, file, true);
        await Rejects(async () => { await client.ReadAsync("test-plan", CancellationToken.None); });
        Check(File.ReadAllBytes(file).SequenceEqual(original));
    });
    await Test("shipped fixture bytes preserved after all C# client operations", () =>
    {
        Check(File.ReadAllBytes(fixture).SequenceEqual(original));
        return Task.CompletedTask;
    });
}
finally { Directory.Delete(temp, true); }
string output = Option("--output", "");
if (output.Length > 0)
{
    Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(output))!);
    File.WriteAllText(output, JsonSerializer.Serialize(new { scope = "C# MCP client and packaged read-only provider with synthetic data; not picker/clipboard/native insertion acceptance", runtime = Environment.Version.ToString(), fixtureSha256 = Convert.ToHexString(SHA256.HashData(original)).ToLowerInvariant(), results }, new JsonSerializerOptions(Codec.Json) { WriteIndented = true }) + "\n");
}
Console.WriteLine($"{results.Count - failures}/{results.Count} passed.");
return failures == 0 ? 0 : 1;
