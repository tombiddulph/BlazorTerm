using System.Globalization;
using System.Net;
using System.Text;
using System.Text.Json;

namespace BlazorTerm.Tests;

public sealed class PrometheusSnapshotClientTests
{
    [Fact]
    public async Task CollectAsync_ReturnsSnapshotWithCountsPercentagesAndHistory()
    {
        var timestamps = HourlyTimestamps();
        var handler = new FakeHandler(request => Respond(
            request,
            nodes: 3,
            readyNodes: 2,
            pods: 9,
            readyPods: 7,
            activeNamespaces: 4,
            cpu: 41.6,
            memory: 68.2,
            cpuHistory: Zip(timestamps, Enumerable.Range(0, 24).Select(i => 10.0 + i)),
            memoryHistory: Zip(timestamps, Enumerable.Range(0, 24).Select(i => 30.0 + i))));
        using var client = new HttpClient(handler) { BaseAddress = new Uri("https://prometheus.test") };
        var collector = new PrometheusSnapshotClient(client);

        var snapshot = await collector.CollectAsync(CancellationToken.None);

        Assert.NotNull(snapshot);
        Assert.True(DateTimeOffset.UtcNow - snapshot.ObservedAt < TimeSpan.FromSeconds(5));
        Assert.Equal(3, snapshot.Nodes);
        Assert.Equal(2, snapshot.ReadyNodes);
        Assert.Equal(9, snapshot.Pods);
        Assert.Equal(7, snapshot.ReadyPods);
        Assert.Equal(4, snapshot.ActiveNamespaces);
        Assert.Equal(42, snapshot.CpuPercent);
        Assert.Equal(68, snapshot.MemoryPercent);
        Assert.Equal(24, snapshot.CpuHistory.Length);
        Assert.Equal(24, snapshot.MemoryHistory.Length);
        int?[] expectedCpuHistory = Enumerable.Range(0, 24).Select(i => (int?)(10 + i)).ToArray();
        int?[] expectedMemoryHistory = Enumerable.Range(0, 24).Select(i => (int?)(30 + i)).ToArray();
        Assert.Equal(expectedCpuHistory, snapshot.CpuHistory);
        Assert.Equal(expectedMemoryHistory, snapshot.MemoryHistory);
        Assert.Equal(9, handler.RequestCount);
        Assert.Equal(2, handler.Requests.Count(uri => uri.AbsolutePath.EndsWith("query_range", StringComparison.Ordinal)));
    }

    [Fact]
    public async Task CollectAsync_ReturnsNullWhenACriticalCountIsMissing()
    {
        var handler = new FakeHandler(request => Respond(
            request,
            nodes: 3,
            readyNodes: 2,
            pods: null,
            readyPods: 7,
            activeNamespaces: 4,
            cpu: 10,
            memory: 20));
        using var client = new HttpClient(handler) { BaseAddress = new Uri("https://prometheus.test") };
        var collector = new PrometheusSnapshotClient(client);

        var snapshot = await collector.CollectAsync(CancellationToken.None);

        Assert.Null(snapshot);
    }

    [Fact]
    public async Task CollectAsync_NullsNonCriticalMetricsWhenTheyAreUnavailable()
    {
        var handler = new FakeHandler(request => Respond(
            request,
            nodes: 3,
            readyNodes: 2,
            pods: 9,
            readyPods: 7,
            activeNamespaces: 4,
            cpu: null,
            memory: null));
        using var client = new HttpClient(handler) { BaseAddress = new Uri("https://prometheus.test") };
        var collector = new PrometheusSnapshotClient(client);

        var snapshot = await collector.CollectAsync(CancellationToken.None);

        Assert.NotNull(snapshot);
        Assert.Null(snapshot.CpuPercent);
        Assert.Null(snapshot.MemoryPercent);
        Assert.All(snapshot.CpuHistory, value => Assert.Null(value));
        Assert.All(snapshot.MemoryHistory, value => Assert.Null(value));
    }

    [Fact]
    public async Task CollectAsync_FillsHistoryGapsWithNullOldestFirst()
    {
        var timestamps = HourlyTimestamps();
        var sparseCpu = new List<(long ts, double value)>
        {
            (timestamps[0], 12.0),
            (timestamps[3], 15.0),
            (timestamps[23], 55.0)
        };
        var handler = new FakeHandler(request => Respond(
            request,
            nodes: 2,
            readyNodes: 2,
            pods: 4,
            readyPods: 4,
            activeNamespaces: 1,
            cpu: 12.0,
            memory: 30.0,
            cpuHistory: sparseCpu.ToArray(),
            memoryHistory: Array.Empty<(long ts, double value)>()));
        using var client = new HttpClient(handler) { BaseAddress = new Uri("https://prometheus.test") };
        var collector = new PrometheusSnapshotClient(client);

        var snapshot = await collector.CollectAsync(CancellationToken.None);

        Assert.NotNull(snapshot);
        Assert.Equal(24, snapshot.CpuHistory.Length);
        Assert.Equal(12, snapshot.CpuHistory[0]);
        Assert.Null(snapshot.CpuHistory[1]);
        Assert.Null(snapshot.CpuHistory[2]);
        Assert.Equal(15, snapshot.CpuHistory[3]);
        Assert.Null(snapshot.CpuHistory[4]);
        Assert.Equal(55, snapshot.CpuHistory[23]);
        Assert.All(snapshot.MemoryHistory, value => Assert.Null(value));
    }

    [Fact]
    public async Task CollectAsync_DiscardsLabeledSeries()
    {
        // The aggregate queries must not return labels; any labeled series is
        // discarded, leaving the critical count missing so the call fails closed.
        var handler = new FakeHandler(request =>
        {
            var uri = request.RequestUri!;
            var q = Uri.UnescapeDataString(uri.Query);
            if (q.Contains("count(kube_node_status_condition"))
                return LabeledVector("instance", "10.0.0.1", 3.0);
            return Respond(request, nodes: 3, readyNodes: 2, pods: 9, readyPods: 7, activeNamespaces: 4, cpu: 10, memory: 20);
        });
        using var client = new HttpClient(handler) { BaseAddress = new Uri("https://prometheus.test") };
        var collector = new PrometheusSnapshotClient(client);

        var snapshot = await collector.CollectAsync(CancellationToken.None);

        Assert.Null(snapshot);
    }

    [Fact]
    public async Task CollectAsync_ReturnsNullOnNonOkStatus()
    {
        var handler = new FakeHandler(_ => new HttpResponseMessage(HttpStatusCode.ServiceUnavailable)
        {
            Content = new StringContent("internal error: prometheus raw details", Encoding.UTF8, "application/json")
        });
        using var client = new HttpClient(handler) { BaseAddress = new Uri("https://prometheus.test") };
        var collector = new PrometheusSnapshotClient(client);

        var snapshot = await collector.CollectAsync(CancellationToken.None);

        Assert.Null(snapshot);
    }

    [Fact]
    public async Task CollectAsync_RejectsOutOfRangeValues()
    {
        var handler = new FakeHandler(request => Respond(
            request,
            nodes: -1,
            readyNodes: 2,
            pods: 9,
            readyPods: 7,
            activeNamespaces: 4,
            cpu: 100,
            memory: 20));
        using var client = new HttpClient(handler) { BaseAddress = new Uri("https://prometheus.test") };
        var collector = new PrometheusSnapshotClient(client);

        var snapshot = await collector.CollectAsync(CancellationToken.None);

        Assert.Null(snapshot);
    }

    private static long[] HourlyTimestamps()
    {
        var start = DateTimeOffset.UtcNow.AddHours(-23).ToUnixTimeSeconds();
        return Enumerable.Range(0, 24).Select(i => start + i * 3600).ToArray();
    }

    private static (long ts, double value)[] Zip(long[] timestamps, IEnumerable<double> values) =>
        timestamps.Zip(values, (ts, value) => (ts, value)).ToArray();

    private static HttpResponseMessage Respond(
        HttpRequestMessage request,
        double? nodes = null,
        double? readyNodes = null,
        double? pods = null,
        double? readyPods = null,
        double? activeNamespaces = null,
        double? cpu = null,
        double? memory = null,
        (long ts, double value)[]? cpuHistory = null,
        (long ts, double value)[]? memoryHistory = null)
    {
        var uri = request.RequestUri!;
        var q = Uri.UnescapeDataString(uri.Query);

        if (uri.AbsolutePath.EndsWith("query_range", StringComparison.Ordinal))
        {
            if (q.Contains("node_cpu_seconds_total"))
                return Matrix(cpuHistory ?? Array.Empty<(long ts, double value)>());
            if (q.Contains("node_memory_MemAvailable_bytes"))
                return Matrix(memoryHistory ?? Array.Empty<(long ts, double value)>());
        }

        if (q.Contains("node_cpu_seconds_total"))
            return VectorOrEmpty(cpu);
        if (q.Contains("node_memory_MemAvailable_bytes"))
            return VectorOrEmpty(memory);
        if (q.Contains("kube_node_status_condition"))
            return VectorOrEmpty(q.Contains("sum(kube_node_status_condition") ? readyNodes : nodes);
        if (q.Contains("kube_pod_status_ready"))
            return VectorOrEmpty(readyPods);
        if (q.Contains("kube_pod_status_phase"))
            return VectorOrEmpty(pods);
        if (q.Contains("kube_namespace_status_phase"))
            return VectorOrEmpty(activeNamespaces);

        throw new InvalidOperationException($"Unexpected query: {q}");
    }

    private static HttpResponseMessage VectorOrEmpty(double? value) =>
        value is { } number ? Vector(number) : EmptyVector();

    private static HttpResponseMessage Vector(double value) => Json(new
    {
        status = "success",
        data = new
        {
            resultType = "vector",
            result = new object[]
            {
                new
                {
                    metric = new Dictionary<string, string>(),
                    value = new object[] { 1700000000L, value.ToString(CultureInfo.InvariantCulture) }
                }
            }
        }
    });

    private static HttpResponseMessage LabeledVector(string label, string labelValue, double value) => Json(new
    {
        status = "success",
        data = new
        {
            resultType = "vector",
            result = new object[]
            {
                new
                {
                    metric = new Dictionary<string, string> { [label] = labelValue },
                    value = new object[] { 1700000000L, value.ToString(CultureInfo.InvariantCulture) }
                }
            }
        }
    });

    private static HttpResponseMessage EmptyVector() => Json(new
    {
        status = "success",
        data = new { resultType = "vector", result = Array.Empty<object>() }
    });

    private static HttpResponseMessage Matrix(IReadOnlyCollection<(long ts, double value)> samples) => Json(new
    {
        status = "success",
        data = new
        {
            resultType = "matrix",
            result = new object[]
            {
                new
                {
                    metric = new Dictionary<string, string>(),
                    values = samples.Select(s => new object[] { s.ts, s.value.ToString(CultureInfo.InvariantCulture) }).ToArray()
                }
            }
        }
    });

    private static HttpResponseMessage Json(object payload) => new(HttpStatusCode.OK)
    {
        Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json")
    };

    private sealed class FakeHandler(Func<HttpRequestMessage, HttpResponseMessage> respond) : HttpMessageHandler
    {
        public int RequestCount { get; private set; }

        public List<Uri> Requests { get; } = [];

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            RequestCount++;
            Requests.Add(request.RequestUri!);
            return Task.FromResult(respond(request));
        }
    }
}
