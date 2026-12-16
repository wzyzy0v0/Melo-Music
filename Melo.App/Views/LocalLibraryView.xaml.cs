using System;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Windows.Storage.Pickers;
using WinRT.Interop;
using Melo.App.Interop;
using Melo.App.ViewModels;

namespace Melo.App.Views;

public sealed partial class LocalLibraryView : Page
{
    public LibraryViewModel VM => App.LibraryVM;
    public LocalLibraryView() => InitializeComponent();

    private async void PickFolder_Click(object sender, RoutedEventArgs e)
    {
        var picker = new FolderPicker();
        picker.FileTypeFilter.Add("*");
        if (App.MainAppWindow != null) InitializeWithWindow.Initialize(picker, WindowNative.GetWindowHandle(App.MainAppWindow));
        var folder = await picker.PickSingleFolderAsync();
        if (folder != null) await VM.ScanFoldersAsync(new[] { folder.Path });
    }

    private void TracksList_DoubleTapped(object sender, DoubleTappedRoutedEventArgs e)
    {
        if (sender is ListView lv && lv.SelectedItem is LocalTrackDto track) VM.PlayFromFiltered(track);
    }
}
