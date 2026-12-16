using System;
using System.Collections.Generic;
using System.Text.RegularExpressions;
using Microsoft.UI;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Documents;
using Microsoft.UI.Xaml.Media;

namespace Melo.App.Controls;

public sealed record LyricWord(double StartSec, double DurationSec, string Text);
public sealed record LyricLine(double StartSec, string Text, IReadOnlyList<LyricWord>? Words = null);

public sealed partial class WordByWordLyricsControl : UserControl
{
    private static readonly Regex LrcLineRx = new(@"^\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\](.*)$", RegexOptions.Compiled);
    private static readonly Regex YrcLineRx = new(@"^\[(\d+),(\d+)\](.+)$", RegexOptions.Compiled);
    private static readonly Regex YrcWordRx = new(@"\((\d+),(\d+),\d+\)([^\(]*)", RegexOptions.Compiled);

    private readonly List<LyricLine> _lines = new();
    private readonly List<TextBlock> _lineBlocks = new();
    private readonly List<List<(LyricWord Word, Run Run)>> _wordRuns = new();
    private int _activeIndex = -1;

    private static readonly SolidColorBrush LitBrush = new(Colors.White);
    private static readonly SolidColorBrush DimBrush = new(Windows.UI.Color.FromArgb(130, 255, 255, 255));

    public WordByWordLyricsControl() => InitializeComponent();

    public void LoadRawLyrics(string rawText)
    {
        var parsed = ParseLyrics(rawText);
        if (parsed.Count == 0)
        {
            parsed.Add(new LyricLine(0, "暂无本地歌词（支持同目录 .yrc / .lrc 文件）"));
        }
        SetLyrics(parsed);
    }

    public static List<LyricLine> ParseLyrics(string raw)
    {
        var result = new List<LyricLine>();
        if (string.IsNullOrWhiteSpace(raw)) return result;

        foreach (string rawLine in raw.Split('\n'))
        {
            string line = rawLine.Trim();
            if (string.IsNullOrEmpty(line)) continue;

            var ym = YrcLineRx.Match(line);
            if (ym.Success && double.TryParse(ym.Groups[1].Value, out double startMs))
            {
                var words = new List<LyricWord>();
                foreach (Match wm in YrcWordRx.Matches(ym.Groups[3].Value))
                {
                    double ws = double.Parse(wm.Groups[1].Value) / 1000.0;
                    double wd = double.Parse(wm.Groups[2].Value) / 1000.0;
                    words.Add(new LyricWord(ws, wd, wm.Groups[3].Value));
                }
                if (words.Count > 0)
                {
                    result.Add(new LyricLine(startMs / 1000.0, string.Concat(words.ConvertAll(w => w.Text)), words));
                    continue;
                }
            }

            var lm = LrcLineRx.Match(line);
            if (lm.Success)
            {
                int min = int.Parse(lm.Groups[1].Value);
                int sec = int.Parse(lm.Groups[2].Value);
                string fracStr = lm.Groups[3].Value;
                double frac = string.IsNullOrEmpty(fracStr) ? 0 : double.Parse("0." + fracStr);
                string text = lm.Groups[4].Value.Trim();
                if (!string.IsNullOrEmpty(text))
                    result.Add(new LyricLine(min * 60 + sec + frac, text));
            }
        }
        result.Sort((a, b) => a.StartSec.CompareTo(b.StartSec));
        return result;
    }

    public void SetLyrics(IReadOnlyList<LyricLine> lines)
    {
        _lines.Clear(); _lineBlocks.Clear(); _wordRuns.Clear(); LinesHost.Children.Clear();
        _activeIndex = -1;

        foreach (var line in lines)
        {
            _lines.Add(line);
            var tb = new TextBlock { FontSize = 26, FontWeight = FontWeights.SemiBold, TextWrapping = TextWrapping.Wrap, Opacity = 0.28 };
            var runs = new List<(LyricWord, Run)>();

            if (line.Words is { Count: > 0 })
            {
                foreach (var w in line.Words)
                {
                    var run = new Run { Text = w.Text, Foreground = DimBrush };
                    tb.Inlines.Add(run);
                    runs.Add((w, run));
                }
            }
            else
            {
                tb.Text = line.Text;
                tb.Foreground = LitBrush;
            }

            _lineBlocks.Add(tb);
            _wordRuns.Add(runs);
            LinesHost.Children.Add(tb);
        }
    }

    public void UpdatePosition(double currentSec)
    {
        if (_lines.Count == 0) return;
        int idx = 0;
        for (int i = 0; i < _lines.Count; i++)
        {
            if (_lines[i].StartSec <= currentSec) idx = i;
            else break;
        }

        if (idx != _activeIndex)
        {
            _activeIndex = idx;
            for (int i = 0; i < _lineBlocks.Count; i++)
            {
                int dist = Math.Abs(i - _activeIndex);
                _lineBlocks[i].Opacity = dist == 0 ? 1.0 : dist == 1 ? 0.45 : dist == 2 ? 0.28 : 0.16;
            }
            _lineBlocks[_activeIndex].StartBringIntoView(new BringIntoViewOptions { AnimationDesired = true, VerticalAlignmentRatio = 0.42 });
        }

        // Update word-level highlight on the active line
        if (_activeIndex >= 0 && _activeIndex < _wordRuns.Count)
        {
            foreach (var (word, run) in _wordRuns[_activeIndex])
            {
                run.Foreground = currentSec >= word.StartSec ? LitBrush : DimBrush;
            }
        }
    }
}
