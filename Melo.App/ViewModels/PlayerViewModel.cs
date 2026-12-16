using System;
using System.Collections.Generic;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Microsoft.UI.Dispatching;
using Melo.App.Controls;
using Melo.App.Interop;
using Melo.App.Services;

namespace Melo.App.ViewModels;

public enum PlayMode { ListLoop = 0, SingleLoop = 1, Shuffle = 2 }

public sealed partial class PlayerViewModel : ObservableObject, IDisposable
{
    private readonly MeloCoreClient _core;
    private readonly SidecarApiClient _sidecar;
    private readonly DispatcherQueueTimer? _pollTimer;
    private readonly Random _rng = new();

    private List<LocalTrackDto> _queue = new();
    private int _queueIndex = -1;
    private bool _handledTrackEnd;

    public static readonly IReadOnlyDictionary<string, float[]> EqPresets = new Dictionary<string, float[]>
    {
        ["flat"] = new[] { 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f },
        ["pop"] = new[] { -1f, 1.5f, 3f, 2f, 0.5f, 0f, 1.5f, 2.5f, 2f, 1f },
        ["vocal"] = new[] { -2f, -1.5f, 0f, 2.5f, 3.5f, 3.5f, 2f, 0.5f, -0.5f, -1f },
        ["bass"] = new[] { 5.5f, 4.5f, 3.5f, 1.5f, 0f, 0f, 0f, 0.5f, 1f, 1f },
        ["classical"] = new[] { 2.5f, 1.5f, 0.5f, 0f, -0.5f, 0f, 1f, 2f, 3f, 2.5f },
        ["rock"] = new[] { 3.5f, 2.5f, 1f, -1f, -1.5f, 0.5f, 2.5f, 3.5f, 3f, 2f },
        ["studio"] = new[] { 0.5f, 0f, -0.5f, 0f, 0.5f, 0.5f, 0f, 0.5f, 1f, 0.5f },
    };

    public float[] Spectrum32 { get; } = new float[32];
    public float[] EqBands { get; } = new float[10];
    public event Action? EqBandsReset;

    [ObservableProperty] private bool _isPlaying;
    [ObservableProperty] private string _trackTitle = "未在播放";
    [ObservableProperty] private string _trackArtist = "从本地无损库双击曲目开始播放";
    [ObservableProperty] private string? _currentCoverPath;
    [ObservableProperty] private string _currentRawLyrics = string.Empty;
    [ObservableProperty] private string _qualityTag = "WASAPI 共享 · 48kHz";
    [ObservableProperty] private double _positionSec;
    [ObservableProperty] private double _durationSec = 1.0;
    [ObservableProperty] private bool _isSeeking;
    [ObservableProperty] private float _volume = 0.85f;
    [ObservableProperty] private bool _eqEnabled;
    [ObservableProperty] private CrossfeedMode _crossfeed = CrossfeedMode.Off;
    [ObservableProperty] private bool _exclusiveMode;
    [ObservableProperty] private PlayMode _playMode = PlayMode.ListLoop;
    [ObservableProperty] private BgEffectStyle _backgroundMode = BgEffectStyle.Soft;

    public string PlayModeLabel => PlayMode switch
    {
        PlayMode.SingleLoop => "单曲循环",
        PlayMode.Shuffle => "随机播放",
        _ => "列表循环"
    };

    public PlayerViewModel(MeloCoreClient core, SidecarApiClient sidecar)
    {
        _core = core;
        _sidecar = sidecar;
        var dq = DispatcherQueue.GetForCurrentThread();
        if (dq != null)
        {
            _pollTimer = dq.CreateTimer();
            _pollTimer.Interval = TimeSpan.FromMilliseconds(50);
            _pollTimer.Tick += (_, _) => SyncFromCore();
            _pollTimer.Start();
        }
    }

    private void SyncFromCore()
    {
        var snap = _core.GetPlaybackSnapshot();
        if (snap == null) return;
        IsPlaying = snap.IsPlaying;
        if (!IsSeeking) PositionSec = snap.PositionSec;
        DurationSec = Math.Max(1.0, snap.DurationSec);

        string bp = snap.BitPerfect ? "Bit-Perfect" : snap.OutputMode;
        QualityTag = $"{bp} · {snap.SourceSampleRate / 1000.0:0.#}kHz → {snap.OutputSampleRate / 1000.0:0.#}kHz";
        _core.ReadSpectrum(Spectrum32);

        if (snap.TrackEnded && !_handledTrackEnd && _queue.Count > 0)
        {
            _handledTrackEnd = true;
            if (PlayMode == PlayMode.SingleLoop) PlayIndex(_queueIndex);
            else NextTrack();
        }
        else if (!snap.TrackEnded)
        {
            _handledTrackEnd = false;
        }
    }

    public void PlayQueue(IReadOnlyList<LocalTrackDto> queue, int startIndex)
    {
        _queue = new List<LocalTrackDto>(queue);
        PlayIndex(startIndex);
    }

    private void PlayIndex(int index)
    {
        if (_queue.Count == 0) return;
        _queueIndex = ((index % _queue.Count) + _queue.Count) % _queue.Count;
        var track = _queue[_queueIndex];

        TrackTitle = track.Title;
        TrackArtist = $"{track.Artist} · {track.Album}";
        CurrentCoverPath = track.CoverPath;
        CurrentRawLyrics = _core.ReadLocalLyrics(track.Path);
        _handledTrackEnd = false;
        _core.Load(track.Path, autoplay: true);
    }

    [RelayCommand]
    private void TogglePlayPause()
    {
        if (IsPlaying) _core.Pause();
        else _core.Play();
    }

    [RelayCommand]
    private void PreviousTrack()
    {
        if (_queue.Count == 0) return;
        PlayIndex(PlayMode == PlayMode.Shuffle ? _rng.Next(_queue.Count) : _queueIndex - 1);
    }

    [RelayCommand]
    private void NextTrack()
    {
        if (_queue.Count == 0) return;
        PlayIndex(PlayMode == PlayMode.Shuffle ? _rng.Next(_queue.Count) : _queueIndex + 1);
    }

    [RelayCommand]
    private void CyclePlayMode()
    {
        PlayMode = (PlayMode)(((int)PlayMode + 1) % 3);
        OnPropertyChanged(nameof(PlayModeLabel));
    }

    public void SeekTo(double seconds)
    {
        PositionSec = Math.Clamp(seconds, 0, DurationSec);
        _core.Seek(PositionSec);
    }

    partial void OnVolumeChanged(float value) => _core.SetVolume(value);
    partial void OnCrossfeedChanged(CrossfeedMode value) => _core.SetCrossfeed(value);
    partial void OnExclusiveModeChanged(bool value) => _core.SetExclusiveMode(value);
    partial void OnEqEnabledChanged(bool value) => _core.SetEq(value, EqBands);

    public void UpdateEqBand(int index, float gainDb)
    {
        if (index < 0 || index >= 10) return;
        EqBands[index] = Math.Clamp(gainDb, -12f, 12f);
        _core.SetEq(EqEnabled, EqBands);
    }

    public void ApplyPreset(string presetId)
    {
        if (!EqPresets.TryGetValue(presetId, out var gains)) return;
        Array.Copy(gains, EqBands, 10);
        EqEnabled = presetId != "flat";
        _core.SetEq(EqEnabled, EqBands);
        EqBandsReset?.Invoke();
    }

    public void SetAmbient(AmbientSoundId id, float vol) => _core.SetAmbient(id, vol);
    public void Dispose() => _pollTimer?.Stop();
}
