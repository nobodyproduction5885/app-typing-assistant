using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;
using Typing.Core;

internal static class MatcherBenchmark
{
    public static int Run(string[] args)
    {
        const int warmup = 20, samples = 100;
        var results = new List<object>();
        bool passed = true;
        foreach (int count in new[] { 100, 1000, 10000 })
        {
            var entries = Enumerable.Range(0, count).Select(i => new Entry { Id = "entry-" + i, Label = $"app-example-{i:D5}", InsertText = $"app-example-{i:D5}" }).ToList();
            var catalog = new Catalog
            {
                Entries = entries,
                Groups = [new Group { Id = "benchmark", Name = "Benchmark", IncludeEntryIds = entries.Select(e => e.Id).ToList() }],
                ActiveGroupIds = ["benchmark"]
            };
            var matcher = new Matcher(catalog);
            for (int i = 0; i < warmup; i++) matcher.Search("app-example-", catalog.ActiveGroupIds, false);
            var durations = new double[samples];
            for (int i = 0; i < samples; i++)
            {
                long start = Stopwatch.GetTimestamp();
                var matches = matcher.Search("app-example-", catalog.ActiveGroupIds, false);
                durations[i] = Stopwatch.GetElapsedTime(start).TotalMilliseconds;
                if (matches.Count != 50 || matches[0].Id != "entry-0") throw new InvalidOperationException("Benchmark search result changed.");
            }
            Array.Sort(durations);
            double p95 = durations[(int)Math.Ceiling(samples * 0.95) - 1];
            bool withinTarget = p95 < 50;
            passed &= withinTarget;
            results.Add(new { entries = count, samples, warmup, p50Ms = durations[samples / 2], p95Ms = p95, maxMs = durations[^1], targetP95Ms = 50, status = withinTarget ? "PASS" : "FAIL" });
            Console.WriteLine($"{count} entries: warm matcher p95 {p95:F3} ms; target <50 ms: {(withinTarget ? "PASS" : "FAIL")}");
        }
        int outputIndex = Array.IndexOf(args, "--output");
        if (outputIndex >= 0 && outputIndex + 1 < args.Length)
        {
            string output = Path.GetFullPath(args[outputIndex + 1]);
            Directory.CreateDirectory(Path.GetDirectoryName(output)!);
            File.WriteAllText(output, JsonSerializer.Serialize(new { scope = "In-process Matcher.Search on one explicitly populated group; excludes UI, transport, idle CPU/memory and end-to-end suggestion latency", environment = RuntimeInformation.OSDescription, runtime = Environment.Version.ToString(), results }, new JsonSerializerOptions(Codec.Json) { WriteIndented = true }) + "\n");
        }
        return passed ? 0 : 1;
    }
}
