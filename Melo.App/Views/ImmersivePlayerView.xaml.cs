using System;
using System.IO;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media.Imaging;
using Melo.App.Controls;
using Melo.App.ViewModels;

namespace Melo.App.Views;

public sealed partial class ImmersivePlayerView : Page
{
    public PlayerViewModel VM => App.PlayerVM;

    public ImmersivePlayerView()
    {
        InitializeComponent();
        SyncCover();
        LyricsView.LoadRawLyrics(VM.CurrentRawLyrics);

        VM.PropertyChanged += (_, e) =>
        {
            if (e.PropertyName == nameof(PlayerViewModel.PositionSec)) LyricsView.UpdatePosition(VM.PositionSec);
            else if (e.PropertyName == nameof(PlayerViewModel.IsPlaying)) FluidBg.IsPlaying = VM.IsPlaying;
            else if (e.PropertyName == nameof(PlayerViewModel.CurrentCoverPath)) SyncCover();
            else if (e.PropertyName == nameof(PlayerViewModel.CurrentRawLyrics)) LyricsView.LoadRawLyrics(VM.CurrentRawLyrics);
        };
    }

    private void SyncCover()
    {
        if (!string.IsNullOrWhiteSpace(VM.CurrentCoverPath) && File.Exists(VM.CurrentCoverPath))
        {
            CoverArt.Source = new BitmapImage(new Uri(VM.CurrentCoverPath));
            _ = FluidBg.SetCoverFileAsync(VM.CurrentCoverPath);
        }
        else
        {
            CoverArt.Source = null;
            _ = FluidBg.SetCoverFileAsync(null);
        }
    }

    private void ModeBox_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (sender is ComboBox cb && cb.SelectedIndex >= 0) FluidBg.Mode = (BgEffectStyle)cb.SelectedIndex;
    }
}
