using System.Text.Json;
using System.Text.Json.Serialization;

namespace BlazorTerm;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record ClusterSnapshot(
    DateTimeOffset ObservedAt,
    int Nodes, int ReadyNodes, int Pods, int ReadyPods, int ActiveNamespaces,
    int? CpuPercent, int? MemoryPercent, int?[] CpuHistory, int?[] MemoryHistory)
{
    public bool IsUsable(DateTimeOffset now) =>
        ObservedAt <= now.AddSeconds(10) && ObservedAt > now.AddMinutes(-3) &&
        Nodes > 0 && ReadyNodes >= 0 && ReadyNodes <= Nodes &&
        Pods >= 0 && ReadyPods >= 0 && ReadyPods <= Pods && ActiveNamespaces > 0 &&
        ValidPercent(CpuPercent) && ValidPercent(MemoryPercent) &&
        ValidHistory(CpuHistory) && ValidHistory(MemoryHistory);

    private static bool ValidPercent(int? value) => value is null or >= 0 and <= 100;
    private static bool ValidHistory(int?[]? values) => values is { Length: 0 or 24 } && values.All(ValidPercent);
}

public interface IClusterSnapshotSource
{
    ClusterSnapshot? Current { get; }
}

public sealed class ClusterSnapshotCache(TimeProvider clock) : IClusterSnapshotSource
{
    private volatile ClusterSnapshot? _latest;

    public ClusterSnapshot? Current => _latest is { } snapshot && snapshot.IsUsable(clock.GetUtcNow()) ? snapshot : null;

    public bool TryUpdate(ClusterSnapshot? snapshot)
    {
        if (snapshot is null || !snapshot.IsUsable(clock.GetUtcNow()) || snapshot.ObservedAt < _latest?.ObservedAt)
            return false;

        _latest = snapshot;
        return true;
    }
}

public static class ClusterSnapshotServices
{
    public static void AddClusterSnapshots(this IServiceCollection services, IConfiguration configuration, bool publisher)
    {
        services.AddSingleton(new ClusterSnapshotCache(TimeProvider.System));
        services.AddSingleton<IClusterSnapshotSource>(sp => sp.GetRequiredService<ClusterSnapshotCache>());

        var key = publisher ? "MetricsPublisher:PrometheusUrl" : "ClusterSnapshot:Url";
        var url = configuration[key];
        if (!publisher && string.IsNullOrWhiteSpace(url)) return;
        if (!Uri.TryCreate(url, UriKind.Absolute, out var endpoint) ||
            endpoint.Scheme is not ("http" or "https") || endpoint.UserInfo.Length != 0 ||
            endpoint.Query.Length != 0 || endpoint.Fragment.Length != 0 ||
            endpoint.AbsolutePath != (publisher ? "/" : "/snapshot"))
            throw new InvalidOperationException($"Invalid endpoint for {key}.");

        services.AddHostedService(sp => new SnapshotRefreshService(
            endpoint, publisher, sp.GetRequiredService<ClusterSnapshotCache>(),
            sp.GetRequiredService<ILogger<SnapshotRefreshService>>()));
    }
}

public sealed class SnapshotRefreshService(
    Uri endpoint, bool publisher, ClusterSnapshotCache cache, ILogger<SnapshotRefreshService> logger) : BackgroundService
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        RespectRequiredConstructorParameters = true,
        NumberHandling = JsonNumberHandling.Strict,
        MaxDepth = 4
    };

    public static async Task<ClusterSnapshot?> ReadSnapshotAsync(HttpClient client, CancellationToken token)
    {
        using var response = await client.GetAsync("", HttpCompletionOption.ResponseHeadersRead, token);
        if (response.StatusCode != System.Net.HttpStatusCode.OK ||
            response.Content.Headers.ContentType?.MediaType != "application/json") return null;

        await response.Content.LoadIntoBufferAsync(8192, token);
        return await response.Content.ReadFromJsonAsync<ClusterSnapshot>(Json, token);
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var client = new HttpClient(new SocketsHttpHandler
        {
            AllowAutoRedirect = false, UseCookies = false, UseProxy = false,
            PooledConnectionLifetime = TimeSpan.FromMinutes(5)
        }) { BaseAddress = endpoint, Timeout = TimeSpan.FromSeconds(5) };
        var collector = publisher ? new PrometheusSnapshotClient(client) : null;
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(publisher ? 60 : 20));
        do
        {
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(stoppingToken);
            deadline.CancelAfter(TimeSpan.FromSeconds(publisher ? 20 : 5));
            try
            {
                var next = collector is null
                    ? await ReadSnapshotAsync(client, deadline.Token)
                    : await collector.CollectAsync(deadline.Token);
                if (cache.TryUpdate(next)) continue;
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { return; }
            catch (Exception ex) when (ex is HttpRequestException or IOException or JsonException or OperationCanceledException)
            {
                // Never forward upstream response bodies, service names or URLs.
            }
            logger.LogWarning("Cluster snapshot refresh unavailable; previous samples expire after three minutes.");
        } while (await timer.WaitForNextTickAsync(stoppingToken));
    }
}
