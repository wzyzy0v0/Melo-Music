using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Melo.App.ViewModels;

namespace Melo.App.Views;

public sealed partial class SettingsView : Page
{
    public PlayerViewModel VM => App.PlayerVM;
    public SettingsView()
    {
        InitializeComponent();
        SidecarDiagText.Text = App.Core.GetSidecarStatusJson();
    }
    private void ProbeExclusive_Click(object sender, RoutedEventArgs e)
    {
        ProbeResultText.Text = App.Core.ProbeWasapiExclusiveJson(null, 96000, 24);
    }
}
