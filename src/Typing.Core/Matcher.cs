namespace Typing.Core;

public sealed record Candidate(string Id, string Label, string Text, string Group, string Reason, int EntryRevision);
public sealed record RuleDecision(bool Allowed, bool Automatic, IReadOnlyList<string> Groups, string Reason);
public static class Rules
{
    public static RuleDecision Decide(Catalog c, MachineSettings s, string site, string application, IReadOnlyList<string>? tabGroups = null)
    {
        if (s.Paused) return new(false, false, [], "Paused");
        if (s.DisabledApplications.Contains(application, StringComparer.OrdinalIgnoreCase)) return new(false, false, [], "Application paused");
        var matches = c.Rules.Where(r => (r.Scope == "site" && r.Value.Equals(site, StringComparison.OrdinalIgnoreCase)) || (r.Scope == "application" && r.Value.Equals(application, StringComparison.OrdinalIgnoreCase))).ToArray();
        if (matches.Any(r => r.Mode == "disabled")) return new(false, false, [], "Disabled by scope rule");
        var specific = matches.LastOrDefault(r => r.Scope == "site") ?? matches.LastOrDefault();
        var groups = tabGroups is { Count: > 0 } ? tabGroups : specific is { GroupIds.Count: > 0 } ? specific.GroupIds : c.ActiveGroupIds;
        return new(true, specific?.Mode != "manual", groups, specific is null ? "Default profile" : $"{specific.Scope} rule: {specific.Mode}");
    }
}
public sealed class Matcher
{
    private readonly Catalog catalog;
    public Matcher(Catalog c) { Guard.Catalog(c); catalog = Codec.Clone(c); }
    public IReadOnlyList<Candidate> Search(string query, IReadOnlyList<string> groupIds, bool explicitLookup, int minimumPrefix = 4, int limit = 50)
    {
        Guard.Text(query, 512, "query", true);
        if (limit is < 1 or > 100) throw new ArgumentOutOfRangeException(nameof(limit));
        var q = query.Trim();
        var memberships = new Dictionary<string, (int GroupRank, int Pin, string Name)>();
        for (int gi = 0; gi < groupIds.Count; gi++)
        {
            var g = catalog.Groups.FirstOrDefault(x => x.Id == groupIds[gi]); if (g is null) continue;
            var included = new HashSet<string>(g.IncludeEntryIds, StringComparer.Ordinal);
            var excluded = new HashSet<string>(g.ExcludeEntryIds, StringComparer.Ordinal);
            var pins = new Dictionary<string, int>(StringComparer.Ordinal);
            for (int pi = 0; pi < g.PinnedEntryIds.Count; pi++) pins.TryAdd(g.PinnedEntryIds[pi], pi);
            foreach (var e in catalog.Entries)
            {
                bool includes = included.Contains(e.Id) || (g.Prefix.Length > 0 && e.InsertText.StartsWith(g.Prefix, StringComparison.OrdinalIgnoreCase));
                if (!includes || excluded.Contains(e.Id) || memberships.ContainsKey(e.Id)) continue;
                memberships[e.Id] = (gi, pins.GetValueOrDefault(e.Id, int.MaxValue), g.Name);
            }
        }
        var matches = new List<(Candidate Value, int Rank, int GroupRank, int Pin)>();
        foreach (var e in catalog.Entries)
        {
            if (!e.Enabled || !memberships.TryGetValue(e.Id, out var m) || (!explicitLookup && e.Kind != "repository")) continue;
            bool alias = e.Aliases.Any(a => a.Equals(q, StringComparison.OrdinalIgnoreCase));
            if (!explicitLookup && ((!alias && q.Length < minimumPrefix) || q.Length == 0 || e.InsertText.Equals(q, StringComparison.Ordinal))) continue;
            int rank = alias ? 0 : e.InsertText.StartsWith(q, StringComparison.OrdinalIgnoreCase) ? 1 :
                e.InsertText.Split('-').Any(s => s.StartsWith(q, StringComparison.OrdinalIgnoreCase)) ? 2 :
                explicitLookup && (e.Label.Contains(q, StringComparison.OrdinalIgnoreCase) || e.InsertText.Contains(q, StringComparison.OrdinalIgnoreCase) || e.Aliases.Any(a => a.Contains(q, StringComparison.OrdinalIgnoreCase))) ? 3 : -1;
            if (rank < 0) continue;
            matches.Add((new(e.Id, e.Label, e.InsertText, m.Name, new[] { "Exact alias", "Name prefix", "Segment prefix", "Search match" }[rank], e.Revision), rank, m.GroupRank, m.Pin));
        }
        return matches.OrderBy(x => x.Rank).ThenBy(x => x.GroupRank).ThenBy(x => x.Pin).ThenBy(x => x.Value.Label, StringComparer.OrdinalIgnoreCase).ThenBy(x => x.Value.Id, StringComparer.Ordinal).Take(limit).Select(x => x.Value).ToArray();
    }
}
public sealed record TokenRange(int Start, int End, string Text);
public static class Tokens
{
    public static string Before(string text, int index)
    { int from = Math.Max(0, index - 32); if (from > 0 && from < text.Length && char.IsLowSurrogate(text[from]) && char.IsHighSurrogate(text[from - 1])) from--; return text[from..index]; }
    public static string After(string text, int index)
    { int to = Math.Min(text.Length, index + 32); if (to > 0 && to < text.Length && char.IsHighSurrogate(text[to - 1]) && char.IsLowSurrogate(text[to])) to++; return text[index..to]; }
    public static bool IsToken(char c) => char.IsAsciiLetterOrDigit(c) || c is '-' or '_' or '.';
    public static TokenRange? AtEnd(string text, int start, int end)
    {
        if (start != end || start < 0 || start > text.Length || (start < text.Length && IsToken(text[start]))) return null;
        int from = start; while (from > 0 && IsToken(text[from - 1])) from--;
        if (from == start || start - from > 256) return null;
        return new(from, start, text[from..start]);
    }
}
