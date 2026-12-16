using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Melo.App.Interop;

namespace Melo.App.ViewModels;

public sealed partial class LibraryViewModel : ObservableObject
{
    private readonly MeloCoreClient _core;
    private readonly PlayerViewModel _player;
    private readonly string _coverCacheDir;
    private List<LocalTrackDto> _allTracks = new();

    public ObservableCollection<LocalTrackDto> FilteredTracks { get; } = new();

    [ObservableProperty] private bool _isScanning;
    [ObservableProperty] private string _searchQuery = string.Empty;
    [ObservableProperty] private string _statusText = "添加音乐文件夹以扫描本地无损曲库";

    public LibraryViewModel(MeloCoreClient core, PlayerViewModel player, string appDataDir)
    {
        _core = core;
        _player = player;
        _coverCacheDir = Path.Combine(appDataDir, "covers");
        Directory.CreateDirectory(_coverCacheDir);
    }

    partial void OnSearchQueryChanged(string value) => ApplyFilter();

    private void ApplyFilter()
    {
        FilteredTracks.Clear();
        string q = (SearchQuery ?? string.Empty).Trim();
        IEnumerable<LocalTrackDto> src = string.IsNullOrEmpty(q)
            ? _allTracks
            : _allTracks.Where(t =>
                t.Title.Contains(q, StringComparison.OrdinalIgnoreCase) ||
                t.Artist.Contains(q, StringComparison.OrdinalIgnoreCase) ||
                t.Album.Contains(q, StringComparison.OrdinalIgnoreCase));
        foreach (var t in src) FilteredTracks.Add(t);
    }

    [RelayCommand]
    public async Task ScanFoldersAsync(IReadOnlyList<string> folders)
    {
        if (folders.Count == 0 || IsScanning) return;
        IsScanning = true;
        StatusText = "正在通过 Rust lofty 引擎扫描本地无损曲库...";
        try
        {
            _allTracks = await Task.Run(() => _core.ScanLocalDirectories(folders, _coverCacheDir));
            ApplyFilter();
            StatusText = $"共扫描到 {_allTracks.Count} 首本地曲目";
        }
        finally { IsScanning = false; }
    }

    public void PlayFromFiltered(LocalTrackDto track)
    {
        int idx = FilteredTracks.IndexOf(track);
        if (idx >= 0) _player.PlayQueue(FilteredTracks, idx);
    }
}
