using System.Globalization;
using System.Net;
using System.Text.Json;

namespace BlazorTerm;

/// <summary>
/// Collects a fixed, sanitized cluster snapshot from a Prometheus-compatible
/// API using only hard-coded PromQL aggregates. The owning code supplies the
/// <see cref="HttpClient"/> with the base address, timeout, and redirect
/// policy; this client never logs, never leaks raw errors, and fails closed.
/// </summary>
public sealed class PrometheusSnapshotClient(HttpClient client)
{
    private const int MaxResponseBytes = 512 * 1024;
    private const int HistorySamples = 24;
    private const double HistoryStepSeconds = 3600;
    private const double MaxCount = 10_000_000;

    // kube-state-metrics exports a 0/1 series per possible condition and phase.
    // Count one series per node, and sum the active flags rather than counting all series.
    private const string NodesQuery = "count(kube_node_status_condition{condition=\"Ready\",status=\"true\"})";
    private const string ReadyNodesQuery = "sum(kube_node_status_condition{condition=\"Ready\",status=\"true\"})";
    private const string PodsQuery = "sum(kube_pod_status_phase{phase!~\"Succeeded|Failed\"})";
    private const string ReadyPodsQuery = "sum(kube_pod_status_ready{condition=\"true\"} and on(namespace,pod,uid) (kube_pod_status_phase{phase!~\"Succeeded|Failed\"} == 1))";
    private const string ActiveNamespacesQuery = "sum(kube_namespace_status_phase{phase=\"Active\"})";
    private const string CpuQuery = "(1 - avg(rate(node_cpu_seconds_total{mode=\"idle\",job=\"node-exporter-prometheus-node-exporter\"}[5m]))) * 100";
    private const string MemoryQuery = "(1 - sum(node_memory_MemAvailable_bytes{job=\"node-exporter-prometheus-node-exporter\"}) / sum(node_memory_MemTotal_bytes{job=\"node-exporter-prometheus-node-exporter\"})) * 100";

    public async Task<ClusterSnapshot?> CollectAsync(CancellationToken cancellationToken)
    {
        try
        {
            var observedAt = DateTimeOffset.UtcNow;

            var nodes = await QueryInstantAsync(NodesQuery, cancellationToken);
            var readyNodes = await QueryInstantAsync(ReadyNodesQuery, cancellationToken);
            var pods = await QueryInstantAsync(PodsQuery, cancellationToken);
            var readyPods = await QueryInstantAsync(ReadyPodsQuery, cancellationToken);
            var activeNamespaces = await QueryInstantAsync(ActiveNamespacesQuery, cancellationToken);

            // The five cluster counts are critical: a partial or missing set
            // fails closed rather than returning a misleading snapshot.
            if (!TryCount(nodes, out var nodesCount)
                || !TryCount(readyNodes, out var readyNodesCount)
                || !TryCount(pods, out var podsCount)
                || !TryCount(readyPods, out var readyPodsCount)
                || !TryCount(activeNamespaces, out var activeNamespacesCount))
            {
                return null;
            }

            var cpuPercent = await QueryInstantAsync(CpuQuery, cancellationToken);
            var memoryPercent = await QueryInstantAsync(MemoryQuery, cancellationToken);
            var cpuHistory = await QueryRangeAsync(CpuQuery, cancellationToken);
            var memoryHistory = await QueryRangeAsync(MemoryQuery, cancellationToken);
            return new ClusterSnapshot(
                observedAt,
                nodesCount,
                readyNodesCount,
                podsCount,
                readyPodsCount,
                activeNamespacesCount,
                ToPercent(cpuPercent),
                ToPercent(memoryPercent),
                cpuHistory,
                memoryHistory);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch
        {
            return null;
        }
    }

    private async Task<double?> QueryInstantAsync(string query, CancellationToken cancellationToken)
    {
        try
        {
            var bytes = await GetBytesAsync($"api/v1/query?query={Uri.EscapeDataString(query)}", cancellationToken);
            if (bytes is null)
                return null;

            using var document = JsonDocument.Parse(bytes);
            var root = document.RootElement;
            if (!IsSuccess(root) || !TryGetResultArray(root, out var result))
                return null;

            foreach (var element in result.EnumerateArray())
            {
                if (!IsUnlabeled(element))
                    continue;
                if (ReadScalarSample(element) is not { } value || !double.IsFinite(value))
                    continue;
                return value;
            }

            return null;
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch
        {
            return null;
        }
    }

    private async Task<int?[]> QueryRangeAsync(string query, CancellationToken cancellationToken)
    {
        var history = new int?[HistorySamples];
        try
        {
            var now = DateTimeOffset.UtcNow;
            var start = now.AddHours(1 - HistorySamples);
            var startSeconds = start.ToUnixTimeSeconds();
            var endSeconds = now.ToUnixTimeSeconds();
            var uri = $"api/v1/query_range?query={Uri.EscapeDataString(query)}"
                + $"&start={startSeconds}&end={endSeconds}&step={(long)HistoryStepSeconds}";

            var bytes = await GetBytesAsync(uri, cancellationToken);
            if (bytes is null)
                return history;

            using var document = JsonDocument.Parse(bytes);
            var root = document.RootElement;
            if (!IsSuccess(root) || !TryGetResultArray(root, out var result))
                return history;

            // Only the first unlabeled series is used; the aggregate queries
            // produce a single series with an empty label set.
            foreach (var element in result.EnumerateArray())
            {
                if (!IsUnlabeled(element))
                    continue;
                if (!element.TryGetProperty("values", out var values) || values.ValueKind != JsonValueKind.Array)
                    continue;

                foreach (var sample in values.EnumerateArray())
                {
                    if (sample.ValueKind != JsonValueKind.Array || sample.GetArrayLength() < 2)
                        continue;
                    if (!sample[0].TryGetDouble(out var timestamp))
                        continue;
                    if (!TryReadPromValue(sample[1], out var value) || !double.IsFinite(value))
                        continue;

                    var index = (int)Math.Round((timestamp - startSeconds) / HistoryStepSeconds);
                    if (index < 0 || index >= HistorySamples)
                        continue;
                    if (value < 0 || value > 100)
                        continue;
                    history[index] = (int)Math.Round(value);
                }

                break;
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch
        {
            // Leave gaps as null rather than failing the whole snapshot.
        }

        return history;
    }

    private async Task<byte[]?> GetBytesAsync(string pathAndQuery, CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, pathAndQuery);
        using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
        if (response.StatusCode != HttpStatusCode.OK)
            return null;
        return await ReadBoundedAsync(response.Content, cancellationToken);
    }

    private static async Task<byte[]?> ReadBoundedAsync(HttpContent content, CancellationToken cancellationToken)
    {
        await using var stream = await content.ReadAsStreamAsync(cancellationToken);
        using var buffer = new MemoryStream();
        var chunk = new byte[8192];
        var total = 0;
        while (true)
        {
            var read = await stream.ReadAsync(chunk, cancellationToken);
            if (read == 0)
                break;
            total += read;
            if (total > MaxResponseBytes)
                return null;
            buffer.Write(chunk, 0, read);
        }

        return buffer.ToArray();
    }

    private static bool IsSuccess(JsonElement root) =>
        root.ValueKind == JsonValueKind.Object
        && root.TryGetProperty("status", out var status)
        && status.ValueKind == JsonValueKind.String
        && string.Equals(status.GetString(), "success", StringComparison.Ordinal);

    private static bool TryGetResultArray(JsonElement root, out JsonElement result)
    {
        result = default;
        return root.TryGetProperty("data", out var data)
            && data.ValueKind == JsonValueKind.Object
            && data.TryGetProperty("result", out result)
            && result.ValueKind == JsonValueKind.Array && result.GetArrayLength() == 1;
    }

    private static bool IsUnlabeled(JsonElement element) =>
        element.TryGetProperty("metric", out var metric)
        && metric.ValueKind == JsonValueKind.Object && !metric.EnumerateObject().Any();

    private static double? ReadScalarSample(JsonElement element)
    {
        if (!element.TryGetProperty("value", out var value) || value.ValueKind != JsonValueKind.Array || value.GetArrayLength() < 2)
            return null;
        return TryReadPromValue(value[1], out var parsed) ? parsed : (double?)null;
    }

    private static bool TryReadPromValue(JsonElement element, out double value)
    {
        if (element.ValueKind == JsonValueKind.String)
        {
            var text = element.GetString();
            if (text is not null && double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out value))
                return true;
        }
        else if (element.ValueKind == JsonValueKind.Number && element.TryGetDouble(out value))
        {
            return true;
        }

        value = 0;
        return false;
    }

    private static bool TryCount(double? value, out int count)
    {
        count = 0;
        if (value is not { } number || !double.IsFinite(number) || number < 0 || number > MaxCount)
            return false;
        count = (int)Math.Round(number);
        return true;
    }

    private static int? ToPercent(double? value)
    {
        if (value is not { } number || !double.IsFinite(number) || number < 0 || number > 100)
            return null;
        return (int)Math.Round(number);
    }
}
