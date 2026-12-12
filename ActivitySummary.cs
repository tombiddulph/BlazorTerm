using System.Text.Json;

namespace BlazorTerm;

// Read the published snapshot once, on the first stats command. The serializer
// skips route geometry; the singleton retains only aggregate counts.
public sealed class ActivitySummary(IWebHostEnvironment environment)
{
    public sealed record Sport(string Name, int Count);
    public sealed record Totals(int ActivityCount, int DistanceKilometers, int ElevationMeters, Sport[] Sports);

    private readonly Lazy<Totals?> _snapshot = new(() =>
    {
        var file = environment.WebRootFileProvider.GetFileInfo("activity-map.json");
        if (!file.Exists) return null;
        try
        {
            using var stream = file.CreateReadStream();
            return JsonSerializer.Deserialize<Totals>(stream, JsonSerializerOptions.Web);
        }
        catch (Exception ex) when (ex is IOException or JsonException)
        {
            return null;
        }
    });

    public Totals? Snapshot => _snapshot.Value;
}
