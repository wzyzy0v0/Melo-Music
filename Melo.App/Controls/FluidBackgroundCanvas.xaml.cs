using System;
using System.Collections.Generic;
using System.IO;
using System.Numerics;
using System.Threading.Tasks;
using Microsoft.Graphics.Canvas;
using Microsoft.Graphics.Canvas.Effects;
using Microsoft.Graphics.Canvas.UI;
using Microsoft.Graphics.Canvas.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace Melo.App.Controls;

public enum BgEffectStyle { Soft = 0, Fluid = 1, Aurora = 2, Cover = 3, Particles = 4, Gradient = 5 }

public sealed partial class FluidBackgroundCanvas : UserControl
{
    private readonly Dictionary<int, PixelShaderEffect> _effects = new();
    private CanvasBitmap? _fallbackPixel;
    private CanvasBitmap? _coverBitmap;
    private float _hasCover;
    private Vector2 _coverSize = new(1f, 1f);
    private float _phase;

    private Vector3 _curBase = new(0.07f, 0.06f, 0.11f);
    private Vector3 _targetBase = new(0.07f, 0.06f, 0.11f);
    private readonly Vector3[] _curOrbs = { new(0.18f, 0.32f, 0.54f), new(0.48f, 0.18f, 0.48f), new(0.12f, 0.43f, 0.51f), new(0.30f, 0.17f, 0.47f) };
    private readonly Vector3[] _targetOrbs = { new(0.18f, 0.32f, 0.54f), new(0.48f, 0.18f, 0.48f), new(0.12f, 0.43f, 0.51f), new(0.30f, 0.17f, 0.47f) };

    public BgEffectStyle Mode { get; set; } = BgEffectStyle.Soft;
    public float Speed { get; set; } = 1.4f;
    public bool StaticMode { get; set; }
    public bool IsPlaying { get; set; } = true;

    public FluidBackgroundCanvas()
    {
        InitializeComponent();
        Unloaded += (_, _) => { BgCanvas.RemoveFromVisualTree(); foreach (var e in _effects.Values) e.Dispose(); _effects.Clear(); _fallbackPixel?.Dispose(); _coverBitmap?.Dispose(); };
    }

    public void SetPalette(Vector3 baseRgb01, Vector3[] orbsRgb01)
    {
        _targetBase = baseRgb01;
        for (int i = 0; i < 4; i++) _targetOrbs[i] = i < orbsRgb01.Length ? orbsRgb01[i] : orbsRgb01[0];
    }

    public async Task SetCoverFileAsync(string? filePath)
    {
        if (string.IsNullOrWhiteSpace(filePath) || !File.Exists(filePath))
        {
            _hasCover = 0f;
            _coverSize = new Vector2(1f, 1f);
            if (_fallbackPixel != null && _effects.TryGetValue(3, out var coverFx)) coverFx.Source1 = _fallbackPixel;
            return;
        }
        try
        {
            var bmp = await CanvasBitmap.LoadAsync(BgCanvas, filePath);
            _coverBitmap?.Dispose();
            _coverBitmap = bmp;
            if (_effects.TryGetValue(3, out var coverFx2)) coverFx2.Source1 = _coverBitmap;
            _coverSize = new Vector2(bmp.SizeInPixels.Width, bmp.SizeInPixels.Height);
            _hasCover = 1.0f;
            ExtractQuadrantPalette(bmp);
        }
        catch { _hasCover = 0f; }
    }

    private void ExtractQuadrantPalette(CanvasBitmap bmp)
    {
        try
        {
            int w = (int)bmp.SizeInPixels.Width;
            int h = (int)bmp.SizeInPixels.Height;
            if (w < 4 || h < 4) return;
            var colors = bmp.GetPixelColors();
            Vector3 Sample(int x0, int y0, int x1, int y1)
            {
                double r = 0, g = 0, b = 0; int n = 0;
                int stepX = Math.Max(1, (x1 - x0) / 8);
                int stepY = Math.Max(1, (y1 - y0) / 8);
                for (int y = y0; y < y1; y += stepY)
                    for (int x = x0; x < x1; x += stepX)
                    {
                        var c = colors[y * w + x];
                        r += c.R; g += c.G; b += c.B; n++;
                    }
                if (n == 0) return new Vector3(0.2f, 0.25f, 0.35f);
                return new Vector3((float)(r / n / 255.0), (float)(g / n / 255.0), (float)(b / n / 255.0));
            }
            var q0 = Sample(0, 0, w / 2, h / 2);
            var q1 = Sample(w / 2, 0, w, h / 2);
            var q2 = Sample(0, h / 2, w / 2, h);
            var q3 = Sample(w / 2, h / 2, w, h);
            var avg = (q0 + q1 + q2 + q3) * 0.25f;
            SetPalette(avg * 0.22f, new[] { q0, q1, q2, q3 });
        }
        catch { }
    }

    private void BgCanvas_CreateResources(CanvasAnimatedControl sender, CanvasCreateResourcesEventArgs args)
    {
        foreach (var e in _effects.Values) e.Dispose();
        _effects.Clear();
        _fallbackPixel?.Dispose();
        _fallbackPixel = CanvasBitmap.CreateFromBytes(sender, new byte[] { 20, 20, 28, 255 }, 1, 1, Windows.Graphics.DirectX.DirectXPixelFormat.R8G8B8A8UIntNormalized);
        _hasCover = 0f;
        _coverSize = new Vector2(1f, 1f);
    }

    // One compiled shader per mode (ps_4_0_level_9_3 cannot hold all six).
    private PixelShaderEffect? EnsureEffect(int mode)
    {
        if (_effects.TryGetValue(mode, out var existing)) return existing;
        string path = Path.Combine(AppContext.BaseDirectory, "Assets", "Shaders", $"MeloFluidBackground{mode}.cso");
        if (!File.Exists(path)) return null;
        var effect = new PixelShaderEffect(File.ReadAllBytes(path));
        // Only cover-mesh mode samples the input; other shaders compile to 0 inputs
        // and Win2D throws if Source1 is set on them.
        if (mode == 3)
        {
            if (_coverBitmap != null && _hasCover > 0.5f) effect.Source1 = _coverBitmap;
            else if (_fallbackPixel != null) effect.Source1 = _fallbackPixel;
        }
        _effects[mode] = effect;
        return effect;
    }

    private void BgCanvas_Update(ICanvasAnimatedControl sender, CanvasAnimatedUpdateEventArgs args)
    {
        float dt = MathF.Min(0.05f, (float)args.Timing.ElapsedTime.TotalSeconds);
        float lerp = 1.0f - MathF.Exp(-dt * 2.8f);
        _curBase = Vector3.Lerp(_curBase, _targetBase, lerp);
        for (int i = 0; i < 4; i++) _curOrbs[i] = Vector3.Lerp(_curOrbs[i], _targetOrbs[i], lerp);
        if (!StaticMode && IsPlaying) _phase += dt * MathF.Max(0.25f, Speed);
    }

    private void BgCanvas_Draw(ICanvasAnimatedControl sender, CanvasAnimatedDrawEventArgs args)
    {
      try
      {
        var effect = EnsureEffect((int)Mode);
        if (effect == null) return;
        if ((int)Mode == 3 && effect.Source1 == null) return;
        // Defensive: a uniform optimized out of a mode's shader must not crash Draw.
        void Set(string name, object value)
        {
            try { effect.Properties[name] = value; } catch { }
        }
        Set("u_time", _phase);
        Set("u_hasCover", _hasCover);
        Set("u_res", new Vector2((float)sender.Size.Width, (float)sender.Size.Height));
        Set("u_coverSize", _coverSize);
        Set("u_base", _curBase);
        Set("u_c0", _curOrbs[0]);
        Set("u_c1", _curOrbs[1]);
        Set("u_c2", _curOrbs[2]);
        Set("u_c3", _curOrbs[3]);
        args.DrawingSession.DrawImage(effect);
      }
      catch (Exception ex)
      {
        try
        {
            string dir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "SimonLabs", "Melo");
            Directory.CreateDirectory(dir);
            File.AppendAllText(Path.Combine(dir, "crash.log"),
                $"[{DateTime.Now:yyyy-MM-dd HH:mm:ss}] FluidDraw: {ex}\n\n");
        }
        catch { }
      }
    }
}
