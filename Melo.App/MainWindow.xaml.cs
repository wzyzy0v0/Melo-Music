using System;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Melo.App.ViewModels;
using Melo.App.Views;

namespace Melo.App;

public sealed partial class MainWindow : Window
{
    public PlayerViewModel VM => App.PlayerVM;

    public MainWindow()
    {
        InitializeComponent();
        ExtendsContentIntoTitleBar = true;
        SetTitleBar(AppTitleBar);
        ContentFrame.Navigate(typeof(LocalLibraryView));
        // CI smoke test: MELO_SMOKE_PAGE=immersive opens the immersive page after load
        // (navigating in the constructor gets overridden by NavigationView default selection).
        if (Environment.GetEnvironmentVariable("MELO_SMOKE_PAGE") == "immersive")
            ContentFrame.Loaded += (_, _) => ContentFrame.Navigate(typeof(ImmersivePlayerView));
        _ = VerifySidecarAsync();
    }

    private async System.Threading.Tasks.Task VerifySidecarAsync()
    {
        bool ok = await App.Sidecar.CheckHealthAsync();
        SidecarStatusText.Text = ok ? "Sidecar 已连接 (41920)" : "Sidecar 未启动";
    }

    private void SearchBox_TextChanged(AutoSuggestBox sender, AutoSuggestBoxTextChangedEventArgs args)
    {
        App.LibraryVM.SearchQuery = sender.Text;
        if (ContentFrame.CurrentSourcePageType != typeof(LocalLibraryView))
        {
            ContentFrame.Navigate(typeof(LocalLibraryView));
        }
    }

    private void SeekSlider_PointerEntered(object sender, PointerRoutedEventArgs e) => VM.IsSeeking = true;

    private void SeekSlider_PointerCaptureLost(object sender, PointerRoutedEventArgs e)
    {
        VM.SeekTo(SeekSlider.Value);
        VM.IsSeeking = false;
    }

    private void NavView_SelectionChanged(NavigationView sender, NavigationViewSelectionChangedEventArgs args)
    {
        if (args.IsSettingsSelected) { ContentFrame.Navigate(typeof(SettingsView)); return; }
        if (args.SelectedItem is NavigationViewItem item)
        {
            if ((string?)item.Tag == "immersive") ContentFrame.Navigate(typeof(ImmersivePlayerView));
            else ContentFrame.Navigate(typeof(LocalLibraryView));
        }
    }
}
