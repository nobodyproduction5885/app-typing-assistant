namespace Typing.Core;

public sealed class CompletionSession
{
    public string Id { get; } = Guid.NewGuid().ToString("N");
    public EditorSnapshot Snapshot { get; }
    public IReadOnlyList<Candidate> Candidates { get; }
    public int SelectedIndex { get; private set; }
    public int PresentationRevision { get; private set; } = 1;
    public string State { get; private set; } = "presented";
    private long lastSequence;
    private string? operation;
    public Candidate Selected => Candidates[SelectedIndex];
    public CompletionSession(EditorSnapshot snapshot, IReadOnlyList<Candidate> candidates, long sequence)
    {
        snapshot.Validate();
        if (candidates.Count == 0 || candidates.Count > 100) throw new ArgumentException("A session requires bounded candidates.");
        foreach (var c in candidates) Guard.Text(c.Text, Guard.MaxTextBytes, "candidate");
        Snapshot = Codec.Clone(snapshot); Candidates = candidates.ToArray(); lastSequence = sequence;
    }
    public bool Cycle(int direction, long sequence, int presentedRevision)
    {
        if (State != "presented" || sequence <= lastSequence || presentedRevision != PresentationRevision || direction is not (-1 or 1)) return false;
        lastSequence = sequence; SelectedIndex = (SelectedIndex + direction + Candidates.Count) % Candidates.Count; PresentationRevision++; return true;
    }
    public ApplyEdit? Accept(long sequence, int presentedRevision, bool picker = false)
    {
        if (State != "presented" || sequence <= lastSequence || presentedRevision != PresentationRevision) return null;
        lastSequence = sequence; State = "applying"; operation = Guid.NewGuid().ToString("N");
        return new(operation, Snapshot, Selected.Text, picker);
    }
    public bool Finish(EditResult result)
    {
        if (State != "applying" || operation != result.OperationId || result.Status is not ("AppliedConfirmed" or "RejectedBeforeEdit" or "OutcomeUnknown")) return false;
        State = result.Status; return true;
    }
    public void Cancel() { State = State == "applying" ? "OutcomeUnknown" : "cancelled"; }
    public static bool Matches(EditorSnapshot expected, EditorSnapshot actual) =>
        expected.TargetId == actual.TargetId && expected.Version == actual.Version && expected.Start == actual.Start && expected.End == actual.End && expected.Expected == actual.Expected && expected.Before == actual.Before && expected.After == actual.After && expected.SelectionStart == actual.SelectionStart && expected.SelectionEnd == actual.SelectionEnd;
}
