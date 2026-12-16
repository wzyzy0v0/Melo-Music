using System;
using System.Net.Http;
using System.Net.Http.Json;
using System.Threading;
using System.Threading.Tasks;

namespace Melo.App.Services;

public sealed class SidecarApiClient : IDisposable
{
    public const string SidecarBaseUrl = "http://127.0.0.1:41920";
    private readonly HttpClient _http;
    private readonly Func<string> _tokenProvider;

    public SidecarApiClient(Func<string> tokenProvider)
    {
        _tokenProvider = tokenProvider;
        _http = new HttpClient { BaseAddress = new Uri(SidecarBaseUrl), Timeout = TimeSpan.FromSeconds(15) };
    }

    public async Task<bool> CheckHealthAsync(CancellationToken ct = default)
    {
        using var req = CreateReq(HttpMethod.Get, "/api/cache/stats");
        try { using var resp = await _http.SendAsync(req, ct); return resp.IsSuccessStatusCode; }
        catch { return false; }
    }

    public async Task<T?> GetJsonAsync<T>(string relativePath, CancellationToken ct = default)
    {
        using var req = CreateReq(HttpMethod.Get, relativePath);
        using var resp = await _http.SendAsync(req, ct);
        resp.EnsureSuccessStatusCode();
        return await resp.Content.ReadFromJsonAsync<T>(cancellationToken: ct);
    }

    private HttpRequestMessage CreateReq(HttpMethod method, string path)
    {
        var req = new HttpRequestMessage(method, path);
        string tok = _tokenProvider();
        if (!string.IsNullOrEmpty(tok)) req.Headers.Add("X-Melo-Token", tok);
        return req;
    }

    public void Dispose() => _http.Dispose();
}
