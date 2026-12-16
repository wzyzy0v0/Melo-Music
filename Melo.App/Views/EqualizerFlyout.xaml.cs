using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Controls.Primitives;
using Melo.App.Interop;
using Melo.App.ViewModels;

namespace Melo.App.Views;

public sealed partial class EqualizerFlyout : UserControl
{
    private static readonly string[] BandLabels = { "31", "62", "125", "250", "500", "1k", "2k", "4k", "8k", "16k" };
    private readonly Slider[] _sliders = new Slider[10];
    private bool _syncing;

    public PlayerViewModel VM => App.PlayerVM;

    public EqualizerFlyout()
    {
        InitializeComponent();
        BuildTenBandSliders();
        VM.EqBandsReset += SyncSlidersFromVm;
    }

    private void BuildTenBandSliders()
    {
        for (int i = 0; i < 10; i++)
        {
            EqSlidersGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            var panel = new StackPanel { HorizontalAlignment = HorizontalAlignment.Center, Spacing = 4 };
            int bandIndex = i;
            var slider = new Slider
            {
                Orientation = Orientation.Vertical,
                Height = 115,
                Minimum = -12,
                Maximum = 12,
                StepFrequency = 0.5,
                Value = VM.EqBands[i]
            };
            slider.ValueChanged += (_, e) =>
            {
                if (_syncing) return;
                VM.UpdateEqBand(bandIndex, (float)e.NewValue);
            };
            _sliders[i] = slider;
            panel.Children.Add(slider);
            panel.Children.Add(new TextBlock { Text = BandLabels[i], FontSize = 11, HorizontalAlignment = HorizontalAlignment.Center });
            Grid.SetColumn(panel, i);
            EqSlidersGrid.Children.Add(panel);
        }
    }

    private void SyncSlidersFromVm()
    {
        _syncing = true;
        for (int i = 0; i < 10; i++) _sliders[i].Value = VM.EqBands[i];
        _syncing = false;
    }

    private void Preset_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button b && b.Tag is string preset) VM.ApplyPreset(preset);
    }

    private void Crossfeed_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (sender is ComboBox cb && cb.SelectedIndex >= 0) VM.Crossfeed = (CrossfeedMode)cb.SelectedIndex;
    }

    private void Ambient_ValueChanged(object sender, RangeBaseValueChangedEventArgs e)
    {
        if (sender is Slider s && s.Tag is string tag && int.TryParse(tag, out int id))
            VM.SetAmbient((AmbientSoundId)id, (float)e.NewValue);
    }
}
