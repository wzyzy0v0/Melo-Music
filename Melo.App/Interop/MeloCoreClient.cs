using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Melo.App.Interop;

public sealed record PlaybackSnapshot(
    [property: JsonPropertyName("isPlaying")] bool IsPlaying,
    [property: JsonPropertyName("trackEnded")] bool TrackEnded,
    [property: JsonPropertyName("positionSec")] double PositionSec,
    [property: JsonPropertyName("durationSec")] double DurationSec,
    [property: JsonPropertyName("volume")] float Volume,
    [property: JsonPropertyName("sourceSampleRate")] uint SourceSampleRate,
    [property: JsonPropertyName("outputSampleRate")] uint OutputSampleRate,
    [property: JsonPropertyName("bitDepth")] ushort BitDepth,
    [property: JsonPropertyName("exclusiveMode")] bool ExclusiveMode,
    [property: JsonPropertyName("bitPerfect")] bool BitPerfect,
    [property: JsonPropertyName("outputMode")] string OutputMode,
    [property: JsonPropertyName("currentSource")] string CurrentSource,
    [property: JsonPropertyName("error")] string? Error
);

public sealed record LocalTrackDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("path")] string Path,
    [property: JsonPropertyName("title")] string Title,
    [property: JsonPropertyName("artist")] string Artist,
    [property: JsonPropertyName("album")] string Album,
    [property: JsonPropertyName("durationMs")] ulong DurationMs,
    [property: JsonPropertyName("format")] string Format,
    [property: JsonPropertyName("bitrateKbps")] uint? BitrateKbps,
    [property: JsonPropertyName("sampleRateHz")] uint? SampleRateHz,
    [property: JsonPropertyName("bitDepth")] byte? BitDepth,
    [property: JsonPropertyName("lossless")] bool Lossless,
    [property: JsonPropertyName("coverPath")] string? CoverPath
)
{
    public string QualityBadge =>
        SampleRateHz.HasValue && BitDepth.HasValue
            ? $"{Format.ToUpperInvariant()} {SampleRateHz.Value / 1000.0:0.#}kHz/{BitDepth.Value}bit"
            : Format.ToUpperInvariant();
    public string DurationText => TimeSpan.FromMilliseconds(DurationMs).ToString(@"mm\:ss");
}

public sealed record AudioDeviceDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("name")] string Name,
    [property: JsonPropertyName("isDefault")] bool IsDefault
);

public enum CrossfeedMode { Off = 0, Gentle = 1, Standard = 2, Spatial = 3 }
public enum AmbientSoundId { Rain = 0, Vinyl = 1, Fireplace = 2, Cafe = 3 }

public sealed class MeloCoreClient : IDisposable
{
    private bool _disposed;

    public unsafe MeloCoreClient(string appDataDir)
    {
        byte[] utf8 = Encoding.UTF8.GetBytes(appDataDir + "\0");
        fixed (byte* ptr = utf8) { NativeMethods.melo_engine_init(ptr); }
    }

    private static unsafe string ReadAndFree(byte* raw)
    {
        if (raw == null) return string.Empty;
        try { return Marshal.PtrToStringUTF8((nint)raw) ?? string.Empty; }
        finally { NativeMethods.melo_free_string(raw); }
    }

    public unsafe bool Load(string source, bool autoplay = true)
    {
        byte[] utf8 = Encoding.UTF8.GetBytes(source + "\0");
        fixed (byte* ptr = utf8) { return NativeMethods.melo_audio_load(ptr, autoplay) == 0; }
    }

    public bool Play() => NativeMethods.melo_audio_play() == 0;
    public bool Pause() => NativeMethods.melo_audio_pause() == 0;
    public bool Seek(double sec) => NativeMethods.melo_audio_seek(sec) == 0;
    public bool SetVolume(float vol) => NativeMethods.melo_audio_set_volume(vol) == 0;
    public bool SetCrossfeed(CrossfeedMode mode) => NativeMethods.melo_dsp_set_crossfeed((int)mode) == 0;
    public bool SetAmbient(AmbientSoundId id, float vol) => NativeMethods.melo_dsp_set_ambient((int)id, vol) == 0;
    public bool SetExclusiveMode(bool enabled) => NativeMethods.melo_wasapi_set_exclusive(enabled) == 0;

    public unsafe bool SetEq(bool enabled, float[] gains10)
    {
        if (gains10.Length != 10) throw new ArgumentException("Requires 10 bands");
        fixed (float* ptr = gains10) { return NativeMethods.melo_dsp_set_eq(enabled, ptr) == 0; }
    }

    public unsafe PlaybackSnapshot? GetPlaybackSnapshot()
    {
        string json = ReadAndFree(NativeMethods.melo_audio_get_state_json());
        return string.IsNullOrEmpty(json) ? null : JsonSerializer.Deserialize<PlaybackSnapshot>(json);
    }

    public unsafe int ReadSpectrum(float[] buf32)
    {
        fixed (float* ptr = buf32) { return NativeMethods.melo_audio_get_spectrum(ptr, buf32.Length); }
    }

    public unsafe List<AudioDeviceDto> ListAudioDevices()
    {
        string json = ReadAndFree(NativeMethods.melo_wasapi_list_devices_json());
        return JsonSerializer.Deserialize<List<AudioDeviceDto>>(json) ?? new();
    }

    public unsafe string ProbeWasapiExclusiveJson(string? deviceId, uint sampleRate, ushort bitDepth)
    {
        byte[] utf8 = Encoding.UTF8.GetBytes((deviceId ?? string.Empty) + "\0");
        fixed (byte* ptr = utf8) { return ReadAndFree(NativeMethods.melo_wasapi_probe_exclusive_json(ptr, sampleRate, bitDepth)); }
    }

    public unsafe List<LocalTrackDto> ScanLocalDirectories(IEnumerable<string> dirs, string coverCacheDir)
    {
        byte[] d = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(dirs) + "\0");
        byte[] c = Encoding.UTF8.GetBytes(coverCacheDir + "\0");
        fixed (byte* dp = d)
        fixed (byte* cp = c)
        {
            string json = ReadAndFree(NativeMethods.melo_library_scan_json(dp, cp));
            return JsonSerializer.Deserialize<List<LocalTrackDto>>(json) ?? new();
        }
    }

    public unsafe string ReadLocalLyrics(string audioPath)
    {
        byte[] p = Encoding.UTF8.GetBytes(audioPath + "\0");
        fixed (byte* pp = p) { return ReadAndFree(NativeMethods.melo_library_read_lyrics(pp)); }
    }

    public unsafe string GetSidecarToken() => ReadAndFree(NativeMethods.melo_sidecar_get_token());
    public unsafe string GetSidecarStatusJson() => ReadAndFree(NativeMethods.melo_sidecar_get_status_json());

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        NativeMethods.melo_engine_shutdown();
    }
}
