using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Tasks;

namespace Melo.App.Services;

/// <summary>
/// 1:1 C# port of src/services/api.ts Sidecar calls and all 78 protected routes
/// registered by the 11 modules under sidecar/. /api/health is represented by
/// CheckHealthAsync in addition to those 78 routes.
/// </summary>
public sealed class SidecarApiClient : IDisposable
{
    public const string SidecarBaseUrl = "http://127.0.0.1:41920";
    private static readonly JsonSerializerOptions ResponseJson = new(JsonSerializerDefaults.Web)
    {
        PropertyNameCaseInsensitive = true
    };
    private static readonly JsonSerializerOptions RequestJson = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    private readonly HttpClient _http;
    private readonly Func<string> _tokenProvider;
    private readonly Func<Task<string>>? _tokenRefreshProvider;
    private string? _cachedToken;

    public SidecarApiClient(Func<string> tokenProvider, Func<Task<string>>? tokenRefreshProvider = null)
    {
        _tokenProvider = tokenProvider;
        _tokenRefreshProvider = tokenRefreshProvider;
        _http = new HttpClient { BaseAddress = new Uri(SidecarBaseUrl), Timeout = TimeSpan.FromSeconds(15) };
    }

    public async Task<bool> CheckHealthAsync(CancellationToken ct = default)
    {
        try { var res = await GetHealthAsync(ct); return res.Ok; }
        catch { return false; }
    }

    public Task<HealthResponseDto> GetHealthAsync(CancellationToken ct = default)
        => GetJsonAsync<HealthResponseDto>("/api/health", ct);

    public async Task<T> GetJsonAsync<T>(string relativePath, CancellationToken ct = default)
        => (await SendJsonAsync<T>(HttpMethod.Get, relativePath, null, ct))!;

    // ==================== server.mjs: cache / local media / proxy ====================
    public Task<AudioCacheStatsDto> GetCacheStatsAsync(CancellationToken ct = default)
        => GetJsonAsync<AudioCacheStatsDto>("/api/cache/stats", ct);

    public Task<AudioCacheStatsDto> SetCacheConfigAsync(CacheConfigRequest payload, CancellationToken ct = default)
        => SendJsonAsync<AudioCacheStatsDto>(HttpMethod.Post, "/api/cache/config", payload, ct);

    public Task<OkResponseDto> ClearAudioCacheAsync(CancellationToken ct = default)
        => SendJsonAsync<OkResponseDto>(HttpMethod.Post, "/api/cache/clear", null, ct);

    public Task<CacheHasResponseDto> HasAudioCacheAsync(string key, CancellationToken ct = default)
        => GetJsonAsync<CacheHasResponseDto>("/api/cache/has?key=" + Enc(key), ct);

    public Task<LocalDirsResponseDto> RegisterLocalDirsAsync(IEnumerable<string> directories, bool replace = false, CancellationToken ct = default)
    {
        var dirs = directories?.ToList() ?? new List<string>();
        object payload = replace ? new { dirs, replace = true } : new { dirs };
        return SendJsonAsync<LocalDirsResponseDto>(HttpMethod.Post, "/api/local-dirs", payload, ct);
    }

    public string ToLocalAudioStreamUrl(string? filePath)
    {
        if (string.IsNullOrEmpty(filePath)) return string.Empty;
        if (filePath.StartsWith("http://", StringComparison.OrdinalIgnoreCase) || filePath.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            return WithSidecarToken(filePath);
        return WithSidecarToken(SidecarBaseUrl + "/api/local-audio?path=" + Enc(filePath));
    }

    public Task<byte[]> GetLocalAudioAsync(string filePath, CancellationToken ct = default)
        => GetBytesAsync("/api/local-audio?path=" + Enc(filePath), ct);

    public string ToCoverProxyUrl(string imageUrl)
    {
        if (string.IsNullOrEmpty(imageUrl)) return string.Empty;
        if (!imageUrl.StartsWith("http://", StringComparison.OrdinalIgnoreCase) && !imageUrl.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            return WithSidecarToken(imageUrl);
        return WithSidecarToken(SidecarBaseUrl + "/api/cover-proxy?url=" + Enc(imageUrl));
    }

    public Task<byte[]> GetCoverProxyAsync(string imageUrl, CancellationToken ct = default)
        => GetBytesAsync("/api/cover-proxy?url=" + Enc(imageUrl), ct);

    public string ToAudioProxyUrl(string url, string? cacheKey = null)
    {
        string path = "/api/audio-proxy?url=" + Enc(url);
        if (!string.IsNullOrEmpty(cacheKey)) path += "&cacheKey=" + Enc(cacheKey);
        return WithSidecarToken(SidecarBaseUrl + path);
    }

    public Task<byte[]> GetAudioProxyAsync(string url, string? cacheKey = null, CancellationToken ct = default)
    {
        string path = "/api/audio-proxy?url=" + Enc(url);
        if (!string.IsNullOrEmpty(cacheKey)) path += "&cacheKey=" + Enc(cacheKey);
        return GetBytesAsync(path, ct);
    }

    // ==================== netease.mjs: 22 routes ====================
    public Task<NeteaseAccountDto> GetNeteaseAccountAsync(CancellationToken ct = default)
        => GetJsonAsync<NeteaseAccountDto>("/api/netease/account", ct);

    public Task<NeteaseQrCreateDto> CreateNeteaseQrAsync(CancellationToken ct = default)
        => SendJsonAsync<NeteaseQrCreateDto>(HttpMethod.Post, "/api/netease/login/qr/create", null, ct);

    public Task<NeteaseQrCheckDto> CheckNeteaseQrAsync(string key, CancellationToken ct = default)
        => GetJsonAsync<NeteaseQrCheckDto>("/api/netease/login/qr/check?key=" + Enc(key), ct);

    public Task<NeteaseCookieLoginDto> LoginNeteaseCookieAsync(string cookie, CancellationToken ct = default)
        => SendJsonAsync<NeteaseCookieLoginDto>(HttpMethod.Post, "/api/netease/login/cookie", new { cookie }, ct);

    public Task<OkResponseDto> LogoutNeteaseAsync(CancellationToken ct = default)
        => SendJsonAsync<OkResponseDto>(HttpMethod.Post, "/api/netease/logout", null, ct);

    public Task<SongsResponseDto> GetNeteaseRecommendSongsAsync(CancellationToken ct = default)
        => GetJsonAsync<SongsResponseDto>("/api/netease/recommend/songs", ct);

    public async Task<List<PlaylistSummaryDto>> GetNeteaseRecommendPlaylistsAsync(CancellationToken ct = default)
    {
        var res = await GetJsonAsync<PlaylistsResponseDto>("/api/netease/recommend/playlists?limit=12", ct);
        return (res.Playlists ?? new()).Select(p => p with { Source = "netease" }).ToList();
    }

    public async Task<List<PlaylistSummaryDto>> GetNeteaseUserPlaylistsAsync(long uid, CancellationToken ct = default)
    {
        var res = await GetJsonAsync<PlaylistsResponseDto>("/api/netease/user/playlists?uid=" + Num(uid), ct);
        return (res.Playlists ?? new()).Select(p => p with { Source = "netease" }).ToList();
    }

    public Task<NeteasePlaylistTracksDto> GetNeteasePlaylistTracksAsync(string id, CancellationToken ct = default)
        => GetJsonAsync<NeteasePlaylistTracksDto>("/api/netease/playlist/tracks?id=" + Enc(id), ct);

    public Task<NeteaseSearchDto> SearchNeteaseAsync(string keywords, int limit = 30, CancellationToken ct = default)
        => GetJsonAsync<NeteaseSearchDto>("/api/netease/search?keywords=" + Enc(keywords) + "&limit=" + Num(limit), ct);

    public Task<NeteaseSongUrlDto> GetNeteaseSongUrlAsync(string id, string level = "exhigh", CancellationToken ct = default)
        => GetJsonAsync<NeteaseSongUrlDto>("/api/netease/song/url?id=" + Enc(id) + "&level=" + Enc(level), ct);

    public Task<NeteaseQualitiesDto> GetNeteaseSongQualitiesAsync(string id, CancellationToken ct = default)
        => GetJsonAsync<NeteaseQualitiesDto>("/api/netease/song/qualities?id=" + Enc(id), ct);

    public Task<LyricBundleDto> GetNeteaseLyricAsync(string id, CancellationToken ct = default)
        => GetJsonAsync<LyricBundleDto>("/api/netease/lyric?id=" + Enc(id), ct);

    public Task<NeteaseArtistDetailDto> GetNeteaseArtistDetailAsync(string? id = null, string? name = null, CancellationToken ct = default)
    {
        var qs = new List<string>();
        if (!string.IsNullOrEmpty(id)) qs.Add("id=" + Enc(id));
        if (!string.IsNullOrEmpty(name)) qs.Add("name=" + Enc(name));
        return GetJsonAsync<NeteaseArtistDetailDto>("/api/netease/artist/detail?" + string.Join("&", qs), ct);
    }

    public Task<NeteaseAlbumDetailDto> GetNeteaseAlbumDetailAsync(string? id = null, string? name = null, CancellationToken ct = default)
    {
        var qs = new List<string>();
        if (!string.IsNullOrEmpty(id)) qs.Add("id=" + Enc(id));
        if (!string.IsNullOrEmpty(name)) qs.Add("name=" + Enc(name));
        return GetJsonAsync<NeteaseAlbumDetailDto>("/api/netease/album/detail?" + string.Join("&", qs), ct);
    }

    public async Task<List<PlaylistSummaryDto>> GetNeteaseToplistsAsync(CancellationToken ct = default)
    {
        var res = await GetJsonAsync<PlaylistsResponseDto>("/api/netease/toplists", ct);
        return (res.Playlists ?? new()).Select(p => p with { Source = "netease" }).ToList();
    }

    public Task<SongsResponseDto> GetNeteasePersonalFmAsync(CancellationToken ct = default)
        => GetJsonAsync<SongsResponseDto>("/api/netease/personal_fm", ct);

    public Task<NeteaseCloudDto> GetNeteaseCloudAsync(int limit = 200, int offset = 0, CancellationToken ct = default)
        => GetJsonAsync<NeteaseCloudDto>("/api/netease/cloud?limit=" + Num(limit) + "&offset=" + Num(offset), ct);

    public Task<IdsResponseDto> GetNeteaseLikeListAsync(long uid, CancellationToken ct = default)
        => GetJsonAsync<IdsResponseDto>("/api/netease/likelist?uid=" + Num(uid), ct);

    public Task<OkResponseDto> LikeNeteaseSongAsync(string id, bool like, CancellationToken ct = default)
        => SendJsonAsync<OkResponseDto>(HttpMethod.Post, "/api/netease/like", new { id, like }, ct);

    public Task<NeteaseMessageResponseDto> AddNeteaseToPlaylistAsync(string pid, string trackId, string op = "add", CancellationToken ct = default)
        => SendJsonAsync<NeteaseMessageResponseDto>(HttpMethod.Post, "/api/netease/playlist/add", new { pid, trackId, op }, ct);

    public Task<HeartbeatTracksDto> GetNeteaseHeartbeatAsync(string? id = null, string? pid = null, string? keyword = null, CancellationToken ct = default)
    {
        var qs = new List<string>();
        if (!string.IsNullOrEmpty(id)) qs.Add("id=" + Enc(id));
        if (!string.IsNullOrEmpty(pid)) qs.Add("pid=" + Enc(pid));
        if (!string.IsNullOrEmpty(keyword)) qs.Add("keyword=" + Enc(keyword));
        return GetJsonAsync<HeartbeatTracksDto>("/api/netease/heartbeat?" + string.Join("&", qs), ct);
    }

    // ==================== lx-engine.mjs + qq.mjs lx/search: 7 API helpers ====================
    public Task<LxListDto> GetLxSourcesAsync(CancellationToken ct = default)
        => GetJsonAsync<LxListDto>("/api/lx/sources", ct);

    public Task<LxImportDto> ImportLxScriptAsync(LxImportRequest payload, CancellationToken ct = default)
        => SendJsonAsync<LxImportDto>(HttpMethod.Post, "/api/lx/import", payload, ct);

    public Task<LxMutationDto> SetLxActiveAsync(string? id, CancellationToken ct = default)
        => SendJsonAsync<LxMutationDto>(HttpMethod.Post, "/api/lx/active", new Dictionary<string, object?> { ["id"] = id }, ct);

    public Task<LxMutationDto> RemoveLxSourceAsync(string id, CancellationToken ct = default)
        => SendJsonAsync<LxMutationDto>(HttpMethod.Delete, "/api/lx/sources/" + Enc(id), null, ct);

    public Task<LxImportDto> ReinitLxSourceAsync(string id, CancellationToken ct = default)
        => SendJsonAsync<LxImportDto>(HttpMethod.Post, "/api/lx/reinit/" + Enc(id), null, ct);

    public Task<LxMusicUrlDto> ResolveLxMusicUrlAsync(LxMusicUrlRequest payload, CancellationToken ct = default)
        => SendJsonAsync<LxMusicUrlDto>(HttpMethod.Post, "/api/lx/music-url", payload, ct);

    public Task<SongsResponseDto> SearchLxAsync(string keywords, string platform = "tx", int limit = 30, CancellationToken ct = default)
        => GetJsonAsync<SongsResponseDto>("/api/lx/search?keywords=" + Enc(keywords) + "&platform=" + Enc(platform) + "&limit=" + Num(limit), ct);

    // ==================== qq.mjs: 8 QQ routes (+ /api/lx/search above) ====================
    public Task<QqAccountDto> GetQqAccountAsync(CancellationToken ct = default)
        => GetJsonAsync<QqAccountDto>("/api/qq/account", ct);

    public Task<QqLoginDto> LoginQqCookieAsync(string cookie, CancellationToken ct = default)
        => SendJsonAsync<QqLoginDto>(HttpMethod.Post, "/api/qq/login/cookie", new { cookie }, ct);

    public Task<OkResponseDto> LogoutQqAsync(CancellationToken ct = default)
        => SendJsonAsync<OkResponseDto>(HttpMethod.Post, "/api/qq/logout", null, ct);

    public Task<SongsResponseDto> SearchQqAsync(string keywords, int limit = 30, CancellationToken ct = default)
        => GetJsonAsync<SongsResponseDto>("/api/qq/search?keywords=" + Enc(keywords) + "&limit=" + Num(limit), ct);

    public async Task<List<PlaylistSummaryDto>> GetQqToplistsAsync(CancellationToken ct = default)
    {
        var res = await GetJsonAsync<PlaylistsResponseDto>("/api/qq/toplists", ct);
        return (res.Playlists ?? new()).Select(p => p with { Source = "qq" }).ToList();
    }

    public Task<NeteasePlaylistTracksDto> GetQqPlaylistTracksAsync(string id, CancellationToken ct = default)
        => GetJsonAsync<NeteasePlaylistTracksDto>("/api/qq/playlist/tracks?id=" + Enc(id), ct);

    public Task<QqSongUrlDto> GetQqSongUrlAsync(string mid, string quality = "320k", CancellationToken ct = default)
        => GetJsonAsync<QqSongUrlDto>("/api/qq/song/url?mid=" + Enc(mid) + "&quality=" + Enc(quality), ct);

    public Task<LyricBundleDto> GetQqLyricAsync(string mid, CancellationToken ct = default)
        => GetJsonAsync<LyricBundleDto>("/api/qq/lyric?mid=" + Enc(mid), ct);

    // ==================== lyrics-extra.mjs: 3 routes ====================
    public Task<LrclibLyricsDto> GetLrclibLyricsAsync(string title, string? artist = null, string? album = null, double? duration = null, CancellationToken ct = default)
    {
        var qs = new List<string> { "title=" + Enc(title) };
        if (!string.IsNullOrEmpty(artist)) qs.Add("artist=" + Enc(artist));
        if (!string.IsNullOrEmpty(album)) qs.Add("album=" + Enc(album));
        if (duration.HasValue && duration.Value != 0) qs.Add("duration=" + Math.Floor(duration.Value + 0.5).ToString(CultureInfo.InvariantCulture));
        return GetJsonAsync<LrclibLyricsDto>("/api/lyrics/lrclib?" + string.Join("&", qs), ct);
    }

    public Task<KugouLyricsDto> GetKugouLyricsAsync(string title, string artist = "", double durationMs = 0, CancellationToken ct = default)
    {
        var qs = new List<string> { "title=" + Enc(title), "artist=" + Enc(artist) };
        if (durationMs > 10000) qs.Add("durationMs=" + Math.Floor(durationMs + 0.5).ToString(CultureInfo.InvariantCulture));
        return GetJsonAsync<KugouLyricsDto>("/api/lyrics/kugou?" + string.Join("&", qs), ct);
    }

    public Task<LastFmResponseDto> ScrobbleLastFmAsync(LastFmScrobbleRequest payload, CancellationToken ct = default)
        => SendJsonAsync<LastFmResponseDto>(HttpMethod.Post, "/api/lastfm/scrobble", payload, ct);

    // ==================== cloud-library.mjs: 7 routes ====================
    public Task<CloudServersDto> GetCloudServersAsync(CancellationToken ct = default)
        => GetJsonAsync<CloudServersDto>("/api/cloud/servers", ct);

    public Task<CloudSaveDto> SaveCloudServerAsync(CloudServerSaveRequest payload, CancellationToken ct = default)
        => SendJsonAsync<CloudSaveDto>(HttpMethod.Post, "/api/cloud/servers", payload, ct);

    public Task<CloudMutationDto> DeleteCloudServerAsync(string id, CancellationToken ct = default)
        => SendJsonAsync<CloudMutationDto>(HttpMethod.Delete, "/api/cloud/servers/" + Enc(id), null, ct);

    public Task<CloudTestDto> TestCloudConnectionAsync(CloudConnectionTestRequest payload, CancellationToken ct = default)
        => SendJsonAsync<CloudTestDto>(HttpMethod.Post, "/api/cloud/test", payload, ct);

    public Task<CloudBrowseDto> BrowseCloudAsync(string serverId, string relPath = "", string q = "", CancellationToken ct = default)
    {
        var qs = new List<string> { "serverId=" + Enc(serverId) };
        if (!string.IsNullOrEmpty(relPath)) qs.Add("path=" + Enc(relPath));
        if (!string.IsNullOrEmpty(q)) qs.Add("q=" + Enc(q));
        return GetJsonAsync<CloudBrowseDto>("/api/cloud/browse?" + string.Join("&", qs), ct);
    }

    public string ToCloudCoverUrl(string serverId, string coverId)
        => WithSidecarToken(SidecarBaseUrl + "/api/cloud/cover?serverId=" + Enc(serverId) + "&coverId=" + Enc(coverId));

    public Task<byte[]> GetCloudCoverAsync(string serverId, string coverId, CancellationToken ct = default)
        => GetBytesAsync("/api/cloud/cover?serverId=" + Enc(serverId) + "&coverId=" + Enc(coverId), ct);

    public string ToCloudStreamUrl(string serverId, string? songId = null, string? target = null)
    {
        var qs = new List<string> { "serverId=" + Enc(serverId) };
        if (!string.IsNullOrEmpty(songId)) qs.Add("songId=" + Enc(songId));
        if (!string.IsNullOrEmpty(target)) qs.Add("target=" + Enc(target));
        return WithSidecarToken(SidecarBaseUrl + "/api/cloud/stream?" + string.Join("&", qs));
    }

    public Task<byte[]> GetCloudStreamAsync(string serverId, string? songId = null, string? target = null, CancellationToken ct = default)
    {
        var qs = new List<string> { "serverId=" + Enc(serverId) };
        if (!string.IsNullOrEmpty(songId)) qs.Add("songId=" + Enc(songId));
        if (!string.IsNullOrEmpty(target)) qs.Add("target=" + Enc(target));
        return GetBytesAsync("/api/cloud/stream?" + string.Join("&", qs), ct);
    }

    // ==================== apple-bridge.mjs: 10 routes ====================
    public Task<AppleMusicStatusDto> GetAppleStatusAsync(CancellationToken ct = default)
        => GetJsonAsync<AppleMusicStatusDto>("/api/apple/status", ct);

    public Task<OkResponseDto> SendAppleCommandAsync(IReadOnlyDictionary<string, object?> command, CancellationToken ct = default)
        => SendJsonAsync<OkResponseDto>(HttpMethod.Post, "/api/apple/command", command, ct);

    public Task<AppleConfigDto> GetAppleConfigAsync(CancellationToken ct = default)
        => GetJsonAsync<AppleConfigDto>("/api/apple/config", ct);

    public Task<OkResponseDto> SaveAppleConfigAsync(AppleConfigRequest payload, CancellationToken ct = default)
        => SendJsonAsync<OkResponseDto>(HttpMethod.Post, "/api/apple/config", payload, ct);

    public Task<SongsResponseDto> GetAppleLibrarySongsAsync(CancellationToken ct = default)
        => GetJsonAsync<SongsResponseDto>("/api/apple/library/songs?limit=60", ct);

    public async Task<List<PlaylistSummaryDto>> GetAppleLibraryPlaylistsAsync(CancellationToken ct = default)
    {
        var res = await GetJsonAsync<PlaylistsResponseDto>("/api/apple/library/playlists", ct);
        return (res.Playlists ?? new()).Select(p => p with { Source = "apple" }).ToList();
    }

    public Task<SongsResponseDto> GetAppleRecentSongsAsync(CancellationToken ct = default)
        => GetJsonAsync<SongsResponseDto>("/api/apple/library/recent", ct);

    public Task<SongsResponseDto> SearchAppleAsync(string term, CancellationToken ct = default)
        => GetJsonAsync<SongsResponseDto>("/api/apple/search?term=" + Enc(term), ct);

    public Task<OkResponseDto> PostAppleBridgeStateAsync(IReadOnlyDictionary<string, object?> state, CancellationToken ct = default)
        => SendJsonAsync<OkResponseDto>(HttpMethod.Post, "/api/apple/bridge/state", state, ct);

    public Task<AppleBridgeCommandsDto> GetAppleBridgeCommandsAsync(CancellationToken ct = default)
        => GetJsonAsync<AppleBridgeCommandsDto>("/api/apple/bridge/commands", ct);

    // ==================== playlist-import.mjs: 1 route ====================
    public Task<ImportedPlaylistResultDto> ImportPlaylistAsync(string input, string? name = null, CancellationToken ct = default)
        => SendJsonAsync<ImportedPlaylistResultDto>(HttpMethod.Post, "/api/playlist/import", new { input, name }, ct);

    // ==================== ai-stem.mjs: 5 routes ====================
    public Task<AutomixAiStatusDto> GetAutomixAiStatusAsync(CancellationToken ct = default)
        => GetJsonAsync<AutomixAiStatusDto>("/api/automix/ai-status", ct);

    public Task<AutomixSetupDto> SetupAutomixAiAsync(CancellationToken ct = default)
        => SendJsonAsync<AutomixSetupDto>(HttpMethod.Post, "/api/automix/ai-setup", null, ct);

    public Task<OkResponseDto> ClearAutomixCacheAsync(CancellationToken ct = default)
        => SendJsonAsync<OkResponseDto>(HttpMethod.Post, "/api/automix/clear-cache", null, ct);

    public string ToAutomixStemFileUrl(string key, string stem = "other")
        => WithSidecarToken(SidecarBaseUrl + "/api/automix/stem-file?key=" + Enc(key) + "&stem=" + Enc(stem));

    public Task<byte[]> GetAutomixStemFileAsync(string key, string stem = "other", CancellationToken ct = default)
        => GetBytesAsync("/api/automix/stem-file?key=" + Enc(key) + "&stem=" + Enc(stem), ct);

    public Task<AutomixStemResultDto> RequestAutomixStemsAsync(AutomixStemsRequest payload, CancellationToken ct = default)
        => SendJsonAsync<AutomixStemResultDto>(HttpMethod.Post, "/api/automix/stems", payload, ct);

    // ==================== remote-control.mjs: 3 routes ====================
    public Task<RemoteStatusDto> GetRemoteStatusAsync(CancellationToken ct = default)
        => GetJsonAsync<RemoteStatusDto>("/api/remote/status", ct);

    public Task<RemoteStatusDto> SetRemoteEnabledAsync(bool enabled, CancellationToken ct = default)
        => SendJsonAsync<RemoteStatusDto>(HttpMethod.Post, "/api/remote/toggle", new { enabled }, ct);

    public Task<RemoteSyncDto> SyncRemoteAsync(RemoteSyncRequest state, CancellationToken ct = default)
        => SendJsonAsync<RemoteSyncDto>(HttpMethod.Post, "/api/remote/sync", state, ct);

    // ==================== extras.mjs: 4 routes ====================
    public Task<ListenBrainzResponseDto> SubmitListenBrainzAsync(ListenBrainzSubmitRequest payload, CancellationToken ct = default)
        => SendJsonAsync<ListenBrainzResponseDto>(HttpMethod.Post, "/api/listenbrainz/submit", payload, ct);

    public Task<AiTestResponseDto> TestAiAsync(AiTestRequest payload, CancellationToken ct = default)
        => SendJsonAsync<AiTestResponseDto>(HttpMethod.Post, "/api/ai/test", payload, ct);

    public Task<AiBuildPlaylistResponseDto> BuildAiPlaylistAsync(AiBuildPlaylistRequest payload, CancellationToken ct = default)
        => SendJsonAsync<AiBuildPlaylistResponseDto>(HttpMethod.Post, "/api/ai/build-playlist", payload, ct);

    public Task<FingerprintResponseDto> IdentifyFingerprintAsync(string localPath, string? acoustIdKey = null, CancellationToken ct = default)
        => SendJsonAsync<FingerprintResponseDto>(HttpMethod.Post, "/api/fingerprint/identify", new { localPath, acoustIdKey }, ct);

    // ==================== Transport: token auth, 403 refresh retry, errors ====================
    private async Task<T> SendJsonAsync<T>(HttpMethod method, string relativePath, object? body, CancellationToken ct)
    {
        using var response = await SendWithAuthRetryAsync(method, relativePath, body, false, ct);
        string raw = await response.Content.ReadAsStringAsync(ct);
        T? data = default;
        if (!string.IsNullOrWhiteSpace(raw))
        {
            try { data = JsonSerializer.Deserialize<T>(raw, ResponseJson); }
            catch (JsonException) when (response.IsSuccessStatusCode) { return default!; }
            catch (JsonException) { }
        }
        if (!response.IsSuccessStatusCode) throw CreateApiError(response.StatusCode, raw);
        return data!;
    }

    private async Task<byte[]> GetBytesAsync(string relativePath, CancellationToken ct)
    {
        using var response = await SendWithAuthRetryAsync(HttpMethod.Get, relativePath, null, false, ct);
        if (!response.IsSuccessStatusCode)
        {
            string raw = await response.Content.ReadAsStringAsync(ct);
            throw CreateApiError(response.StatusCode, raw);
        }
        return await response.Content.ReadAsByteArrayAsync(ct);
    }

    private async Task<HttpResponseMessage> SendWithAuthRetryAsync(HttpMethod method, string relativePath, object? body, bool retried, CancellationToken ct)
    {
        string token = await ResolveTokenAsync(retried);
        var req = new HttpRequestMessage(method, relativePath);
        if (!string.IsNullOrEmpty(token)) req.Headers.TryAddWithoutValidation("X-Melo-Token", token);
        if (body != null)
        {
            string json = body as string ?? JsonSerializer.Serialize(body, RequestJson);
            var content = new ByteArrayContent(Encoding.UTF8.GetBytes(json));
            content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
            req.Content = content;
        }
        else
        {
            req.Headers.TryAddWithoutValidation("Content-Type", "application/json");
        }
        HttpResponseMessage response = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
        req.Dispose();
        if (response.StatusCode == HttpStatusCode.Forbidden && !retried)
        {
            response.Dispose();
            return await SendWithAuthRetryAsync(method, relativePath, body, true, ct);
        }
        return response;
    }

    private async Task<string> ResolveTokenAsync(bool forceRefresh)
    {
        if (forceRefresh && _tokenRefreshProvider != null)
        {
            _cachedToken = ((await _tokenRefreshProvider()) ?? string.Empty).Trim();
            return _cachedToken;
        }
        if (!forceRefresh && _cachedToken != null) return _cachedToken;
        _cachedToken = (_tokenProvider() ?? string.Empty).Trim();
        await Task.CompletedTask;
        return _cachedToken;
    }

    private string CurrentToken() => _cachedToken ?? (_tokenProvider() ?? string.Empty).Trim();

    public string WithSidecarToken(string url)
    {
        string token = CurrentToken();
        if (string.IsNullOrEmpty(token) || string.IsNullOrEmpty(url) || !url.StartsWith(SidecarBaseUrl, StringComparison.Ordinal)) return url;
        if (url.Contains("token=", StringComparison.Ordinal)) return url;
        return url + (url.Contains('?') ? "&token=" : "?token=") + Uri.EscapeDataString(token);
    }

    private static SidecarApiException CreateApiError(HttpStatusCode statusCode, string raw)
    {
        string? error = null;
        try
        {
            using var doc = JsonDocument.Parse(raw);
            if (doc.RootElement.ValueKind == JsonValueKind.Object && doc.RootElement.TryGetProperty("error", out var e) && e.ValueKind == JsonValueKind.String)
                error = e.GetString();
        }
        catch { }
        return new SidecarApiException(statusCode, string.IsNullOrEmpty(error) ? $"侧车请求失败: HTTP {(int)statusCode}" : error);
    }

    private static string Enc(string? value) => Uri.EscapeDataString(value ?? string.Empty);
    private static string Num(int value) => value.ToString(CultureInfo.InvariantCulture);
    private static string Num(long value) => value.ToString(CultureInfo.InvariantCulture);

    public void Dispose() => _http.Dispose();
}

public sealed class SidecarApiException : Exception
{
    public HttpStatusCode StatusCode { get; }
    public SidecarApiException(HttpStatusCode statusCode, string message) : base(message) { StatusCode = statusCode; }
}

// ==================== Shared response DTOs ====================
public sealed record HealthResponseDto(bool Ok, string? Service = null, string? Version = null);
public sealed record OkResponseDto(bool Ok);
public sealed record OkErrorDto(bool Ok, string? Error = null);
public sealed record MessageResponseDto(bool Ok, string? Message = null, string? Error = null);
public sealed record SongsResponseDto(List<TrackDto> Songs);
public sealed record PlaylistsResponseDto(List<PlaylistSummaryDto> Playlists);
public sealed record IdsResponseDto(List<string> Ids);
public sealed record ArtistRefDto(string? Id, string Name);
public sealed record TrackDto(
    string Id, string? RawId, string Source, string Title, string Artist, string Album,
    double DurationMs, string CoverUrl, List<ArtistRefDto>? Artists = null,
    string? AlbumId = null, string? LocalCoverPath = null, string? LocalPath = null,
    string? Format = null, int? BitrateKbps = null, long? SampleRateHz = null,
    int? BitDepth = null, bool? Lossless = null, string? LxPlatform = null,
    string? AudioUrl = null, double? CueStartMs = null, double? CueEndMs = null,
    string? CueSheetPath = null, string? LibraryId = null, int? Fee = null,
    string? CloudServerId = null, string? CloudServerName = null);
public sealed record PlaylistSummaryDto(
    string Id, string Name, string CoverUrl, string? Description = null,
    long? PlayCount = null, int? TrackCount = null, string? Creator = null, string? Source = null);
public sealed record NeteaseProfileDto(long UserId, string Nickname, string AvatarUrl, string Signature, int VipType);
public sealed record QqProfileDto(string Uin, string Nickname, string AvatarUrl, bool? IsVip = null);
public sealed record LyricBundleDto(string? Lrc = null, string? Yrc = null, string? Tlyric = null, string? Ytlrc = null, string? Romalrc = null, string? Yromalrc = null);
public sealed record CloudServerInfoDto(string Id, string Name, string Type, string Url, string Username, bool HasPassword, string RootPath, long CreatedAt);
public sealed record LxSourceInfoDto(string Id, string Name, string Description, string Version, string Author, string Status, string? Homepage = null, string? Error = null, Dictionary<string, LxSourceCapabilityDto>? Sources = null);
public sealed record LxSourceCapabilityDto(string? Name = null, string? Type = null, List<string>? Actions = null, List<string>? Qualitys = null);
public sealed record AppleNowPlayingDto(string Id, string Title, string Artist, string Album, double DurationMs, string CoverUrl);
public sealed record AppleMusicStatusDto(bool BridgeConnected, bool Authorized, bool IsPlaying, double CurrentTimeMs, double DurationMs, AppleNowPlayingDto? NowPlaying, bool HasDeveloperToken, bool HasUserToken, string Storefront, bool HasManualConfig);

// ==================== Cache / local media DTOs ====================
public sealed record AudioCacheStatsDto(bool Ok, long MaxBytes, bool AudioCacheEnabled, long AudioBytes, int AudioFiles, string AudioCacheDir);
public sealed record CacheConfigRequest(long? MaxBytes = null, bool? AudioCacheEnabled = null);
public sealed record CacheHasResponseDto(bool Cached);
public sealed record LocalDirsResponseDto(bool Ok, int Count);

// ==================== NetEase DTOs ====================
public sealed record NeteaseAccountDto(bool LoggedIn, NeteaseProfileDto? Profile);
public sealed record NeteaseQrCreateDto(string Key, string Qrurl, string Qrimg);
public sealed record NeteaseQrCheckDto(int Code, string Message, string? Nickname = null, string? AvatarUrl = null);
public sealed record NeteaseCookieLoginDto(bool Ok, NeteaseProfileDto? Profile);
public sealed record NeteasePlaylistTracksDto(PlaylistSummaryDto? Playlist, List<TrackDto> Songs);
public sealed record NeteaseSearchDto(List<TrackDto> Songs, int Total);
public sealed record NeteaseSongUrlDto(string? Url, string? Level, int Bitrate, string Type, bool IsTrial);
public sealed record NeteaseQualityDto(string Id, string Label, string Tag, string Tier, string Desc);
public sealed record NeteaseQualitiesDto(List<NeteaseQualityDto> Qualities);
public sealed record NeteaseArtistDto(string Id, string Name, string AvatarUrl, string BriefDesc, int MusicSize, int AlbumSize);
public sealed record NeteaseAlbumBriefDto(string Id, string Name, string CoverUrl, long PublishTime, int Size, string ArtistName);
public sealed record NeteaseArtistDetailDto(NeteaseArtistDto Artist, List<TrackDto> Songs, List<NeteaseAlbumBriefDto> Albums);
public sealed record NeteaseAlbumDto(string Id, string Name, string CoverUrl, string ArtistName, long PublishTime, string Company, string Description, string? ArtistId = null);
public sealed record NeteaseAlbumDetailDto(NeteaseAlbumDto Album, List<TrackDto> Songs);
public sealed record NeteaseCloudDto(List<TrackDto> Songs, int Count, string? Size = null, string? MaxSize = null);
public sealed record NeteaseMessageResponseDto(bool Ok, string? Message = null);
public sealed record HeartbeatTracksDto(List<TrackDto> Tracks);

// ==================== LX / QQ DTOs ====================
public sealed record LxListDto(string? ActiveId, List<LxSourceInfoDto> Sources);
public sealed record LxImportDto(bool Ok, LxSourceInfoDto Source, string? ActiveId, List<LxSourceInfoDto> Sources);
public sealed record LxMutationDto(bool Ok, string? ActiveId, List<LxSourceInfoDto> Sources);
public sealed record LxMusicUrlDto(bool Ok, string Url, string Quality, string SourceName);
public sealed record LxImportRequest(string? Script = null, string? Url = null, string? Filename = null);
public sealed record LxMusicUrlRequest(Dictionary<string, object?> MusicInfo, string? SourceId = null, string? Platform = null, string? Quality = null);
public sealed record QqAccountDto(bool LoggedIn, QqProfileDto? Profile, List<PlaylistSummaryDto> Playlists);
public sealed record QqLoginDto(bool Ok, bool LoggedIn, QqProfileDto? Profile, List<PlaylistSummaryDto> Playlists);
public sealed record QqSongUrlDto(string? Url, string? Quality, int Bitrate, string Type);

// ==================== Lyrics / Last.fm DTOs ====================
public sealed record LrclibLyricsItemDto(string Id, string Title, string Artist, string Album, bool Synced, string Lrc);
public sealed record LrclibLyricsDto(string Lrc, LrclibLyricsItemDto? Item, List<LrclibLyricsItemDto> Candidates);
public sealed record KugouLyricsItemDto(string Id, string Title, string Artist, string Lrc, double? DurationMs = null);
public sealed record KugouLyricsDto(string Lrc, KugouLyricsItemDto? Item = null);
public sealed record LastFmScrobbleRequest(string ApiKey, string ApiSecret, string SessionKey, string Artist, string Track, string? Album = null, string? Method = null);
public sealed record LastFmResponseDto(bool Ok, string? Error = null);

// ==================== Cloud / Apple DTOs ====================
public sealed record CloudServersDto(List<CloudServerInfoDto> Servers);
public sealed record CloudServerSaveRequest(string Name, string Type, string Url, string? Id = null, string? Username = null, string? Password = null, string? RootPath = null);
public sealed record CloudSaveDto(bool Ok, CloudServerInfoDto Server, List<CloudServerInfoDto> Servers);
public sealed record CloudMutationDto(bool Ok, List<CloudServerInfoDto> Servers);
public sealed record CloudConnectionTestRequest(string? ServerId = null, string? Type = null, string? Url = null, string? Username = null, string? Password = null, string? RootPath = null);
public sealed record CloudTestDto(bool Ok, string? Message = null, string? Error = null);
public sealed record CloudDirDto(string Name, string Path);
public sealed record CloudBrowseDto(string Type, List<CloudDirDto> Dirs, List<TrackDto> Tracks, string CurrentPath);
public sealed record AppleConfigDto(string DeveloperToken, string MusicUserToken, string Storefront, bool Configured);
public sealed record AppleConfigRequest(string? DeveloperToken = null, string? MusicUserToken = null, string? Storefront = null);
public sealed record AppleBridgeCommandsDto(List<Dictionary<string, JsonElement>> Commands);

// ==================== Import / Automix / Remote / AI DTOs ====================
public sealed record ImportedPlaylistResultDto(string Platform, string PlatformLabel, string SourcePlaylistId, string Name, string CoverUrl, string Description, List<TrackDto> Tracks, string? SourceUrl = null);
public sealed record AutomixAiStatusDto(bool Ready, bool? HasDemucs, bool? HasBeatThis, string Engine, string Model, bool PythonFound, string PythonVersion, bool? UvReady, bool FfmpegFound, int CacheCount, long CacheBytes, bool Installing, double? Progress, string Stage, string LastLog, string Error);
public sealed record AutomixSetupDto(bool Ok, bool Installing);
public sealed record AutomixStemsRequest(string TrackId, string Mode, string? AudioUrl = null, string? LocalPath = null, double? DurationSec = null);
public sealed record AutomixStemResultDto(bool Ok, bool? Ready = null, string? Key = null, double? OffsetSec = null, double? Bpm = null, List<double>? Beats = null, List<double>? Downbeats = null, string? BeatEngine = null, string? VocalsUrl = null, string? DrumsUrl = null, string? BassUrl = null, string? OtherUrl = null, string? Error = null);
public sealed record RemoteStatusDto(bool Ok, bool Enabled, int Port, string Pin, string Url);
public sealed record RemoteSyncRequest(string Title, string Artist, string Album, string CoverUrl, bool IsPlaying, double CurrentTimeMs, double DurationMs, double Volume, string LyricLine);
public sealed record RemoteCommandDto(string Action, JsonElement? Value = null);
public sealed record RemoteSyncDto(bool Ok, List<RemoteCommandDto> Commands);
public sealed record ListenBrainzSubmitRequest(string Token, string Artist, string Track, string ListenType = "playing_now", string? Album = null, double? DurationMs = null);
public sealed record ListenBrainzResponseDto(bool Ok, string? Error = null);
public sealed record AiTestRequest(string BaseUrl, string ApiKey, string Model, string? Provider = null);
public sealed record AiTestResponseDto(bool Ok, string? Reply = null, string? Error = null);
public sealed record AiCatalogItemDto(string Id, string Title, string Artist, string Album);
public sealed record AiBuildPlaylistRequest(string BaseUrl, string ApiKey, string Model, string Prompt, List<AiCatalogItemDto> Catalog, string? Provider = null, int? Limit = null);
public sealed record AiBuildPlaylistResponseDto(bool Ok, string Name, List<string> TrackIds, string? Error = null);
public sealed record FingerprintResponseDto(bool Ok, bool? FpcalcMissing = null, string? Title = null, string? Artist = null, string? Album = null, string? Error = null);

