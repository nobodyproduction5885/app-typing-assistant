using System.Text.Json;
using ModelContextProtocol.Client;
using ModelContextProtocol.Protocol;
using Typing.Core;
namespace Typing.Providers;

public sealed record PromptSummary(string Id, string Title);
public sealed record PromptPage(List<PromptSummary> Items, string? NextCursor);
public sealed record FrozenPrompt(string Id, string Title, string Body, string Revision);
public sealed record VaultIdentity(string Contract, string VaultId, string Mode, string Format);

/// <summary>Only the packaged read-only server is launched. No arbitrary agent or tool execution.</summary>
public sealed class VaultClient : IAsyncDisposable
{
    private McpClient? client;
    private readonly SemaphoreSlim serial = new(1, 1);
    public VaultIdentity? Identity { get; private set; }
    public async Task<VaultIdentity> ConnectAsync(string node, string script, string vault, string expectedIdentity, CancellationToken ct)
    {
        if (!Path.IsPathFullyQualified(node) || !File.Exists(node) || !Path.IsPathFullyQualified(script) || !File.Exists(script) || !Path.IsPathFullyQualified(vault) || !File.Exists(vault))
            throw new InvalidOperationException("Select an existing Node executable and an existing vault file.");
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct); timeout.CancelAfter(TimeSpan.FromSeconds(10));
        await DisconnectAsync();
        var transport = new StdioClientTransport(new StdioClientTransportOptions
        {
            Name = "Typing Assistant read-only vault",
            Command = node,
            Arguments = [script, "--vault", vault]
        });
        try
        {
            client = await McpClient.CreateAsync(transport, cancellationToken: timeout.Token);
            Identity = await CallAsync<VaultIdentity>("vault_identity", new Dictionary<string, object?>(), timeout.Token);
            if (Identity.Contract != "typing-vault-readonly-v1" || Identity.Mode != "read-only" || Identity.VaultId.Length != 64 || (expectedIdentity.Length > 0 && Identity.VaultId != expectedIdentity))
                throw new InvalidDataException("Vault identity mismatch. Review and pair the selected vault explicitly.");
            return Identity;
        }
        catch { await DisconnectAsync(); throw; }
    }
    public async Task<PromptPage> SearchAsync(string query, string? cursor, CancellationToken ct)
    {
        Guard.Text(query, 512, "prompt query", true);
        var page = await CallAsync<PromptPage>("search_prompts", new Dictionary<string, object?> { ["query"] = query, ["cursor"] = cursor ?? "0", ["limit"] = 50 }, ct);
        if (page.Items is null || page.Items.Count > 50) throw new InvalidDataException("Invalid prompt page.");
        foreach (var item in page.Items) { Guard.Text(item.Id, 256, "prompt ID"); Guard.Text(item.Title, 256, "prompt title"); }
        return page;
    }
    public async Task<FrozenPrompt> ReadAsync(string id, CancellationToken ct)
    {
        Guard.Text(id, 256, "prompt ID");
        var prompt = await CallAsync<FrozenPrompt>("read_prompt", new Dictionary<string, object?> { ["id"] = id }, ct);
        if (prompt.Id != id) throw new InvalidDataException("Prompt identity mismatch.");
        Guard.Text(prompt.Title, 256, "prompt title"); Guard.Text(prompt.Body, Guard.MaxTextBytes, "prompt text"); Guard.Text(prompt.Revision, 512, "prompt revision");
        return prompt;
    }
    private async Task<T> CallAsync<T>(string tool, Dictionary<string, object?> args, CancellationToken ct)
    {
        if (tool is not ("vault_identity" or "search_prompts" or "read_prompt")) throw new InvalidOperationException("Tool not allowed.");
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct); timeout.CancelAfter(TimeSpan.FromSeconds(5));
        await serial.WaitAsync(timeout.Token);
        try
        {
            var c = client ?? throw new InvalidOperationException("Prompt Vault is not connected.");
            var result = await c.CallToolAsync(tool, args, cancellationToken: timeout.Token);
            if (result.IsError == true || result.Content.Count != 1 || result.Content[0] is not TextContentBlock text)
                throw new InvalidDataException("Provider returned an unsupported response.");
            Guard.Text(text.Text, 240000, "provider response");
            return JsonSerializer.Deserialize<T>(text.Text, Codec.Json) ?? throw new InvalidDataException("Invalid provider payload.");
        }
        finally { serial.Release(); }
    }
    private async Task DisconnectAsync()
    {
        var old = client; client = null; Identity = null;
        if (old is not null) await old.DisposeAsync();
    }
    public async ValueTask DisposeAsync() { await DisconnectAsync(); serial.Dispose(); }
}
