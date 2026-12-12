using System.Net;
using System.Text;

namespace BlazorTerm.Tests;

public sealed class LiveDataReaderTests
{
    [Fact]
    public async Task Snapshot_RoundTripsOnlyAggregatesAndExpiresAtSourceTime()
    {
        var clock = new TestClock();
        var cache = new ClusterSnapshotCache(clock);
        var snapshot = new ClusterSnapshot(clock.Now, 6, 5, 40, 38, 12, null, 60, [], new int?[24]);
        var handler = new FakeHandler(_ => Json(System.Text.Json.JsonSerializer.Serialize(snapshot)));
        using var client = new HttpClient(handler) { BaseAddress = new Uri("http://publisher.test/snapshot") };
        var result = await SnapshotRefreshService.ReadSnapshotAsync(client, default);
        Assert.True(cache.TryUpdate(result));
        Assert.Equal(5, cache.Current!.ReadyNodes);
        Assert.Null(cache.Current.CpuPercent);
        Assert.False(cache.TryUpdate(snapshot with { ReadyNodes = 7 }));
        Assert.False(cache.TryUpdate(snapshot with { ObservedAt = clock.Now.AddMinutes(2) }));
        Assert.False(cache.TryUpdate(snapshot with { CpuHistory = [80] }));
        Assert.False(cache.TryUpdate(snapshot with { MemoryPercent = 101 }));
        clock.Now = clock.Now.AddMinutes(3);
        Assert.Null(cache.Current);
        Assert.False(cache.TryUpdate(result));
        Assert.Equal(1, handler.RequestCount);
    }

    private sealed class TestClock : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = DateTimeOffset.UtcNow;
        public override DateTimeOffset GetUtcNow() => Now;
    }

    [Theory]
    [InlineData("{}")]
    [InlineData("{\"metadata\":{\"hostname\":\"internal\"}}")]
    public async Task Snapshot_RejectsMissingFieldsAndRawMetadata(string json)
    {
        using var client = new HttpClient(new FakeHandler(_ => Json(json))) { BaseAddress = new Uri("http://publisher.test/snapshot") };
        await Assert.ThrowsAsync<System.Text.Json.JsonException>(() => SnapshotRefreshService.ReadSnapshotAsync(client, default));
    }

    [Fact]
    public async Task Snapshot_RejectsOversizedBodiesBeforeDeserialization()
    {
        using var client = new HttpClient(new FakeHandler(_ => Json(new string(' ', 9000) + "null")))
        {
            BaseAddress = new Uri("http://publisher.test/snapshot")
        };
        await Assert.ThrowsAnyAsync<HttpRequestException>(() => SnapshotRefreshService.ReadSnapshotAsync(client, default));
    }

    [Fact]
    public async Task Snapshot_FailsClosedWithoutLeakingServerErrors()
    {
        var handler = new FakeHandler(_ => new HttpResponseMessage(HttpStatusCode.Forbidden)
        {
            Content = new StringContent("token=secret; host=node.internal")
        });
        using var client = new HttpClient(handler) { BaseAddress = new Uri("http://publisher.test/snapshot") };
        Assert.Null(await SnapshotRefreshService.ReadSnapshotAsync(client, default));
    }

    [Fact]
    public async Task Strava_RefreshesFiltersAndCachesRides()
    {
        const string activities = """
            [{"name":"Private route name","type":"Ride","start_date":"2026-07-27T08:00:00Z","distance":42500,"moving_time":5400},{"type":"Run","distance":10000,"moving_time":3000},{"type":"VirtualRide","start_date":"2026-07-26T08:00:00Z","distance":20000,"moving_time":3600}]
            """;
        var handler = new FakeHandler(request => request.RequestUri!.AbsolutePath == "/oauth/token"
            ? Json("{\"access_token\":\"short-lived-secret\"}")
            : Json(activities));
        using var reader = new StravaReader(new StravaOptions
        {
            Enabled = true,
            ClientId = "client-id-secret",
            ClientSecret = "client-secret",
            RefreshToken = "refresh-secret",
            OAuthEndpoint = "https://strava.test/oauth/token",
            ActivitiesEndpoint = "https://strava.test/activities",
            CacheMinutes = 10
        }, new HttpClient(handler));

        var first = await reader.GetRidesAsync();
        var second = await reader.GetRidesAsync();
        var output = string.Join('\n', first.Lines.Select(line => line.ToPlainText()));

        Assert.Equal(first, second);
        Assert.Equal(2, handler.RequestCount);
        Assert.Equal(2, first.Lines.OfType<ChartLine>().Count());
        Assert.Contains("42.5 km", output);
        Assert.Contains("virtual", output);
        Assert.DoesNotContain("Private route name", output);
        Assert.DoesNotContain("secret", output);
    }

    [Fact]
    public async Task Strava_FailsClosedWithoutCredentialsOrRemoteErrors()
    {
        using var disabled = new StravaReader(new StravaOptions(), new HttpClient(new FakeHandler(_ => throw new InvalidOperationException())));

        var result = await disabled.GetRidesAsync();

        Assert.Contains("disabled", result.Lines[0].ToPlainText());
    }

    [Fact]
    public async Task Strava_RejectsInsecureEndpointsWithoutSendingCredentials()
    {
        var handler = new FakeHandler(_ => throw new InvalidOperationException());
        using var reader = new StravaReader(new StravaOptions
        {
            Enabled = true,
            ClientId = "client-id",
            ClientSecret = "client-secret",
            RefreshToken = "refresh-token",
            OAuthEndpoint = "http://strava.test/oauth/token"
        }, new HttpClient(handler));

        var result = await reader.GetRidesAsync();

        Assert.Contains("unavailable", result.Lines[0].ToPlainText());
        Assert.Equal(0, handler.RequestCount);
    }

    private static HttpResponseMessage Json(string json) => new(HttpStatusCode.OK)
    {
        Content = new StringContent(json, Encoding.UTF8, "application/json")
    };

    private sealed class FakeHandler(Func<HttpRequestMessage, HttpResponseMessage> respond) : HttpMessageHandler
    {
        public int RequestCount { get; private set; }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            RequestCount++;
            return Task.FromResult(respond(request));
        }
    }
}
