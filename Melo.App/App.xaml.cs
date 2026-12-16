using System;
using System.IO;
using Microsoft.UI.Xaml;
using Melo.App.Interop;
using Melo.App.Services;
using Melo.App.ViewModels;

namespace Melo.App;

public partial class App : Application
{
    public static MeloCoreClient Core { get; private set; } = null!;
    public static SidecarApiClient Sidecar { get; private set; } = null!;
    public static PlayerViewModel PlayerVM { get; private set; } = null!;
    public static LibraryViewModel LibraryVM { get; private set; } = null!;
    public static Window? MainAppWindow { get; private set; }

    public App()
    {
        InitializeComponent();
        UnhandledException += (_, e) =>
        {
            try
            {
                string dir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "SimonLabs", "Melo");
                Directory.CreateDirectory(dir);
                File.AppendAllText(Path.Combine(dir, "crash.log"),
                    $"[{DateTime.Now:yyyy-MM-dd HH:mm:ss}] {e.Exception}\n\n");
            }
            catch { }
        };
    }

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        string appDataDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "SimonLabs", "Melo");
        Directory.CreateDirectory(appDataDir);

        Core = new MeloCoreClient(appDataDir);
        Sidecar = new SidecarApiClient(() => Core.GetSidecarToken());
        PlayerVM = new PlayerViewModel(Core, Sidecar);
        LibraryVM = new LibraryViewModel(Core, PlayerVM, appDataDir);

        MainAppWindow = new MainWindow();
        MainAppWindow.Closed += (_, _) =>
        {
            PlayerVM.Dispose();
            Sidecar.Dispose();
            Core.Dispose();
        };
        MainAppWindow.Activate();
    }
}
