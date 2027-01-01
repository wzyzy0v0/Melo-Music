import type { CrossfeedMode } from '../services/audio/dspChain';

export interface AutoEqPreset {
  id: string;
  brand: string;
  model: string;
  category: 'tws' | 'over-ear' | 'iem' | 'target';
  /** 10-band EQ gains (dB) matching Melo DSP bands: 31, 62, 125, 250, 500, 1k, 2k, 4k, 8k, 16k Hz */
  gains: [number, number, number, number, number, number, number, number, number, number];
  recommendedCrossfeed?: CrossfeedMode;
}

export const MELO_EQ_BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;

export const AUTO_EQ_PRESETS: AutoEqPreset[] = [
  // 现代参考目标曲线
  {
    id: 'jm1-2025',
    brand: '通用',
    model: '自然平衡',
    category: 'target',
    gains: [1.0, 1.4, 0.2, -0.4, 0.0, 0.2, 0.8, 1.0, 0.2, -0.2],
    recommendedCrossfeed: 'off',
  },
  {
    id: 'ief-2025-neutral',
    brand: '通用',
    model: '中性监听',
    category: 'target',
    gains: [1.2, 1.6, 0.3, -0.3, 0.0, 0.1, 0.6, 0.8, 0.0, -0.3],
    recommendedCrossfeed: 'off',
  },
  {
    id: 'harman-2019',
    brand: '通用',
    model: '流行饱满',
    category: 'target',
    gains: [1.5, 2.0, 0.5, -0.5, 0.0, 0.5, 1.5, 1.8, 0.5, 0.0],
    recommendedCrossfeed: 'off',
  },

  // Apple
  {
    id: 'apple-airpods-pro-3',
    brand: 'Apple',
    model: 'AirPods Pro 3',
    category: 'tws',
    gains: [0.2, -0.6, -1.0, -0.6, 0.2, 0.5, 1.1, 0.8, -0.4, 0.8],
    recommendedCrossfeed: 'gentle',
  },
  {
    id: 'apple-airpods-4-anc',
    brand: 'Apple',
    model: 'AirPods 4 (主动降噪)',
    category: 'tws',
    gains: [2.2, 1.4, -0.8, -1.2, 0.3, 0.8, 1.5, 1.2, -0.5, 0.6],
    recommendedCrossfeed: 'gentle',
  },
  {
    id: 'apple-airpods-pro-2',
    brand: 'Apple',
    model: 'AirPods Pro 2 (USB-C)',
    category: 'tws',
    gains: [0.5, -0.5, -1.2, -0.8, 0.2, 0.6, 1.4, 1.0, -0.5, 1.2],
    recommendedCrossfeed: 'gentle',
  },
  {
    id: 'apple-airpods-max-usbc',
    brand: 'Apple',
    model: 'AirPods Max (USB-C)',
    category: 'over-ear',
    gains: [-0.8, -1.0, -0.5, 0.2, 0.5, 0.4, 1.8, 2.6, 1.2, 0.8],
    recommendedCrossfeed: 'gentle',
  },

  // Sony
  {
    id: 'sony-wh1000xm6',
    brand: 'Sony',
    model: 'WH-1000XM6',
    category: 'over-ear',
    gains: [-1.4, -2.4, -2.0, -1.0, 0.4, 0.9, 1.8, 2.0, 1.0, 0.5],
    recommendedCrossfeed: 'gentle',
  },
  {
    id: 'sony-wf1000xm5',
    brand: 'Sony',
    model: 'WF-1000XM5',
    category: 'tws',
    gains: [-1.2, -2.0, -1.6, -0.6, 0.4, 0.8, 1.6, 2.2, 1.4, 0.8],
    recommendedCrossfeed: 'gentle',
  },
  {
    id: 'sony-wh1000xm5',
    brand: 'Sony',
    model: 'WH-1000XM5',
    category: 'over-ear',
    gains: [-2.0, -3.2, -2.8, -1.5, 0.4, 1.2, 2.2, 2.5, 1.4, 0.6],
    recommendedCrossfeed: 'gentle',
  },
  {
    id: 'sony-mdr-mv1',
    brand: 'Sony',
    model: 'MDR-MV1',
    category: 'over-ear',
    gains: [1.4, -0.8, -1.8, -1.0, 0.5, 0.8, 1.4, 0.6, -2.4, -0.6],
    recommendedCrossfeed: 'spatial',
  },

  // 国产热门 TWS / 旗舰
  {
    id: 'huawei-freebuds-pro-4',
    brand: '华为',
    model: 'FreeBuds Pro 4',
    category: 'tws',
    gains: [-0.8, -1.4, -1.0, -0.4, 0.3, 0.6, 1.2, 0.8, -0.4, 0.5],
    recommendedCrossfeed: 'gentle',
  },
  {
    id: 'huawei-freeclip',
    brand: '华为',
    model: 'FreeClip 耳夹',
    category: 'tws',
    gains: [3.2, 2.4, 0.6, -0.8, -0.4, 0.4, 1.2, 0.8, -0.6, 0.4],
    recommendedCrossfeed: 'gentle',
  },
  {
    id: 'xiaomi-buds-5-pro',
    brand: '小米',
    model: 'Buds 5 Pro (Wi-Fi / 蓝牙)',
    category: 'tws',
    gains: [-1.0, -1.6, -1.2, -0.5, 0.4, 0.7, 1.3, 0.9, -0.3, 0.4],
    recommendedCrossfeed: 'gentle',
  },
  {
    id: 'oppo-enco-x3',
    brand: 'OPPO',
    model: 'Enco X3',
    category: 'tws',
    gains: [-0.9, -1.5, -1.1, -0.4, 0.2, 0.5, 1.1, 0.7, -0.5, 0.4],
    recommendedCrossfeed: 'gentle',
  },
  {
    id: 'vivo-tws-4-hifi',
    brand: 'vivo',
    model: 'TWS 4 Hi-Fi',
    category: 'tws',
    gains: [-1.1, -1.8, -1.3, -0.5, 0.3, 0.6, 1.4, 1.0, -0.4, 0.5],
    recommendedCrossfeed: 'gentle',
  },
  {
    id: 'edifier-stax-s5',
    brand: '漫步者',
    model: 'STAX Spirit S5 平板',
    category: 'over-ear',
    gains: [1.6, 0.8, -0.4, -0.6, 0.2, 0.6, 1.2, 0.8, -0.6, 0.4],
    recommendedCrossfeed: 'spatial',
  },
  {
    id: 'edifier-neobuds-pro-3',
    brand: '漫步者',
    model: 'NeoBuds Pro 3',
    category: 'tws',
    gains: [-1.4, -2.0, -1.2, -0.3, 0.5, 0.8, 1.2, -0.6, -1.0, 0.4],
    recommendedCrossfeed: 'gentle',
  },

  // 国产 Hi-Fi IEM / 头戴（水月雨 / 飞傲 / 达音科 / 天使吉米 / HIFIMAN）
  {
    id: 'moondrop-dusk-dsp',
    brand: '水月雨',
    model: 'Dusk (模拟 / DSP)',
    category: 'iem',
    gains: [0.6, 0.4, -0.2, -0.3, 0.1, 0.2, 0.4, -0.4, 0.2, 0.4],
    recommendedCrossfeed: 'gentle',
  },
  {
    id: 'moondrop-kadenz',
    brand: '水月雨',
    model: 'Kadenz',
    category: 'iem',
    gains: [0.8, 0.5, -0.3, -0.4, 0.2, 0.3, 0.2, -0.6, 0.4, 0.6],
    recommendedCrossfeed: 'gentle',
  },
  {
    id: 'moondrop-blessing-3',
    brand: '水月雨',
    model: 'Blessing 3',
    category: 'iem',
    gains: [1.8, 1.4, 0.6, 0.2, -0.3, -0.4, -0.8, -0.6, 0.5, 0.8],
    recommendedCrossfeed: 'gentle',
  },
  {
    id: 'moondrop-aria-2',
    brand: '水月雨',
    model: 'Aria 2',
    category: 'iem',
    gains: [0.6, 0.4, -0.4, -0.6, 0.2, 0.4, 0.5, -0.8, 0.6, 1.0],
    recommendedCrossfeed: 'gentle',
  },
  {
    id: 'fiio-ft1',
    brand: '飞傲 FiiO',
    model: 'FT1 封闭式动圈',
    category: 'over-ear',
    gains: [-0.8, -1.5, -1.2, -0.4, 0.5, 0.8, 1.4, 0.8, -1.0, 0.4],
    recommendedCrossfeed: 'gentle',
  },
  {
    id: 'fiio-ft1-pro',
    brand: '飞傲 FiiO',
    model: 'FT1 Pro 开放平板',
    category: 'over-ear',
    gains: [1.8, 1.0, -0.2, -0.5, 0.2, 0.4, 0.8, 0.4, -0.8, 0.6],
    recommendedCrossfeed: 'spatial',
  },
  {
    id: 'dunu-davinci',
    brand: '达音科 DUNU',
    model: 'DaVinci 达芬奇',
    category: 'iem',
    gains: [-1.0, -1.4, -0.8, 0.2, 0.5, 0.4, 0.2, -0.4, 0.8, 0.6],
    recommendedCrossfeed: 'gentle',
  },
  {
    id: 'tanchjim-origin',
    brand: '天使吉米',
    model: 'Origin 起源',
    category: 'iem',
    gains: [1.0, 0.6, -0.2, -0.4, 0.0, 0.2, -0.4, -0.6, 0.4, 0.5],
    recommendedCrossfeed: 'gentle',
  },
  {
    id: 'hifiman-edition-xs',
    brand: 'HIFIMAN',
    model: 'Edition XS',
    category: 'over-ear',
    gains: [2.4, 1.6, 0.4, -0.4, 0.0, 0.6, 2.2, 0.4, -1.8, -0.6],
    recommendedCrossfeed: 'spatial',
  },
  {
    id: 'hifiman-arya-organic',
    brand: 'HIFIMAN',
    model: 'Arya Organic',
    category: 'over-ear',
    gains: [1.8, 1.0, 0.2, -0.3, 0.0, 0.4, 1.4, -0.8, -2.2, -0.8],
    recommendedCrossfeed: 'spatial',
  },

  // Bose / Sennheiser / Focal / B&W / Beyerdynamic / Samsung
  {
    id: 'bose-qc-ultra-2',
    brand: 'Bose',
    model: 'QuietComfort Ultra (Gen 1 / 2)',
    category: 'over-ear',
    gains: [-1.5, -2.2, -1.4, -0.5, 0.4, 0.8, 1.6, 1.2, -0.4, 0.6],
    recommendedCrossfeed: 'gentle',
  },
  {
    id: 'samsung-buds-3-pro',
    brand: 'Samsung',
    model: 'Galaxy Buds3 Pro',
    category: 'tws',
    gains: [-1.0, -1.4, -0.8, -0.3, 0.4, 0.6, 0.8, -0.5, -0.8, 0.4],
    recommendedCrossfeed: 'gentle',
  },
  {
    id: 'sennheiser-momentum-4',
    brand: 'Sennheiser',
    model: 'Momentum 4 Wireless',
    category: 'over-ear',
    gains: [-1.8, -2.6, -2.0, -0.8, 0.5, 1.0, 1.8, 1.4, -0.6, 0.4],
    recommendedCrossfeed: 'gentle',
  },
  {
    id: 'sennheiser-hd660s2',
    brand: 'Sennheiser',
    model: 'HD 660S2',
    category: 'over-ear',
    gains: [2.8, 1.6, -0.4, -1.0, -0.2, 0.3, 0.8, 1.2, 0.4, 0.8],
    recommendedCrossfeed: 'spatial',
  },
  {
    id: 'sennheiser-hd600',
    brand: 'Sennheiser',
    model: 'HD 600',
    category: 'over-ear',
    gains: [4.2, 2.8, 0.6, -0.8, -0.4, 0.0, -0.5, -1.2, 0.6, 1.2],
    recommendedCrossfeed: 'spatial',
  },
  {
    id: 'sennheiser-ie600',
    brand: 'Sennheiser',
    model: 'IE 600',
    category: 'iem',
    gains: [-0.8, -1.2, -0.6, 0.2, 0.6, 0.5, 0.2, -1.5, -2.2, 0.4],
    recommendedCrossfeed: 'gentle',
  },
  {
    id: 'focal-bathys',
    brand: 'Focal',
    model: 'Bathys / Bathys MG',
    category: 'over-ear',
    gains: [-0.6, -1.2, -0.8, 0.2, 0.4, 0.8, 1.4, 0.6, -1.2, 0.4],
    recommendedCrossfeed: 'gentle',
  },
  {
    id: 'bw-px7-s3',
    brand: 'Bowers & Wilkins',
    model: 'Px7 S3 / Px8',
    category: 'over-ear',
    gains: [-1.8, -2.6, -1.8, -0.6, 0.6, 1.2, 2.0, 1.4, -0.8, 0.6],
    recommendedCrossfeed: 'gentle',
  },
  {
    id: 'beyerdynamic-dt900-pro-x',
    brand: 'Beyerdynamic',
    model: 'DT 900 Pro X / DT 770 Pro X',
    category: 'over-ear',
    gains: [1.8, 0.8, -0.6, -0.4, 0.2, 0.4, 0.8, -0.8, -2.2, -0.6],
    recommendedCrossfeed: 'spatial',
  },
];

/**
 * Parse standard AutoEQ GraphicEQ or ParametricEQ text exported from autoeq.app / GitHub AutoEq
 * into Melo's 10-band EQ gains [31, 62, 125, 250, 500, 1k, 2k, 4k, 8k, 16k].
 */
export function parseAutoEqText(raw: string): number[] | null {
  const text = raw.trim();
  if (!text) return null;

  // Format 1: EqualizerAPO GraphicEQ: 25 1.2; 40 0.8; ...
  const graphicMatch = text.match(/GraphicEQ\s*:\s*([^\r\n]+)/i);
  if (graphicMatch) {
    const pairs: Array<[number, number]> = [];
    for (const seg of graphicMatch[1].split(';')) {
      const m = seg.trim().match(/^(\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)$/);
      if (m) pairs.push([Number(m[1]), Number(m[2])]);
    }
    if (pairs.length >= 3) {
      pairs.sort((a, b) => a[0] - b[0]);
      return MELO_EQ_BANDS.map((freq) => {
        if (freq <= pairs[0][0]) return clampGain(pairs[0][1]);
        if (freq >= pairs[pairs.length - 1][0]) return clampGain(pairs[pairs.length - 1][1]);
        for (let i = 0; i < pairs.length - 1; i++) {
          const [f0, g0] = pairs[i];
          const [f1, g1] = pairs[i + 1];
          if (freq >= f0 && freq <= f1) {
            const t = (Math.log2(freq) - Math.log2(f0)) / Math.max(1e-6, Math.log2(f1) - Math.log2(f0));
            return clampGain(g0 + (g1 - g0) * t);
          }
        }
        return 0;
      });
    }
  }

  // Format 2: EqualizerAPO ParametricEQ: Filter 1: ON PK Fc 105 Hz Gain -2.3 dB Q 0.70
  const filters: Array<{ fc: number; gain: number; q: number }> = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(
      /Filter\s+\d+\s*:\s*ON\s+\w+\s+Fc\s+(\d+(?:\.\d+)?)\s*Hz\s+Gain\s+([+-]?\d+(?:\.\d+)?)\s*dB(?:\s+Q\s+(\d+(?:\.\d+)?))?/i
    );
    if (m) {
      filters.push({
        fc: Number(m[1]),
        gain: Number(m[2]),
        q: Math.max(0.2, Number(m[3] || 1.0)),
      });
    }
  }
  if (filters.length > 0) {
    return MELO_EQ_BANDS.map((freq) => {
      let sum = 0;
      for (const f of filters) {
        const oct = Math.log2(freq / f.fc);
        const bw = 1.1 / f.q;
        sum += f.gain * Math.exp(-(oct * oct) / (2 * bw * bw));
      }
      return clampGain(sum);
    });
  }

  return null;
}

function clampGain(v: number): number {
  return Math.round(Math.max(-12, Math.min(12, v)) * 10) / 10;
}
