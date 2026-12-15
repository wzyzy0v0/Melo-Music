import React from 'react';

type IconProps = React.SVGProps<SVGSVGElement>;

const baseProps: React.SVGProps<SVGSVGElement> = {
  width: 20,
  height: 20,
  viewBox: '0 0 20 20',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
};

/** 规则歌单（漏斗筛选 + 列表线条） */
export const FilterPlaylistIcon: React.FC<IconProps> = (props) => (
  <svg {...baseProps} {...props}>
    <path d="M3 4.5h14L12 10v4.5l-3 1.5V10L3 4.5z" />
  </svg>
);

/** 切歌过渡（交叉淡入淡出曲线） */
export const CrossfadeWaveIcon: React.FC<IconProps> = (props) => (
  <svg {...baseProps} {...props}>
    <path d="M2.5 14.5C6.5 14.5 7.5 5.5 11.5 5.5H17.5" />
    <path d="M2.5 5.5H6.5C10.5 5.5 11.5 14.5 17.5 14.5" />
    <path d="M15.2 3.5l2.3 2-2.3 2" />
    <path d="M15.2 12.5l2.3 2-2.3 2" />
  </svg>
);

/** 音质与换源（高解析波形徽章） */
export const HiResQualityIcon: React.FC<IconProps> = (props) => (
  <svg {...baseProps} {...props}>
    <rect x="2.5" y="4" width="15" height="12" rx="2.5" />
    <path d="M6.5 12V8" />
    <path d="M10 13.2V6.8" />
    <path d="M13.5 11.5V8.5" />
  </svg>
);

/** 响度均衡（三段音频平衡滑杆） */
export const LoudnessBalanceIcon: React.FC<IconProps> = (props) => (
  <svg {...baseProps} {...props}>
    <path d="M4.5 4v12" />
    <path d="M10 4v12" />
    <path d="M15.5 4v12" />
    <circle cx="4.5" cy="12" r="1.6" fill="currentColor" stroke="none" />
    <circle cx="10" cy="7.5" r="1.6" fill="currentColor" stroke="none" />
    <circle cx="15.5" cy="10.5" r="1.6" fill="currentColor" stroke="none" />
  </svg>
);

/** 音频输出设备（扬声器箱体 + 声波） */
export const AudioOutputDeviceIcon: React.FC<IconProps> = (props) => (
  <svg {...baseProps} {...props}>
    <rect x="4" y="2.8" width="12" height="14.4" rx="2.2" />
    <circle cx="10" cy="6.6" r="1.1" />
    <circle cx="10" cy="12.2" r="2.7" />
    <circle cx="10" cy="12.2" r="0.6" fill="currentColor" stroke="none" />
  </svg>
);

/** 硬件直通输出（DAC 直通芯片线框） */
export const DirectHardwareIcon: React.FC<IconProps> = (props) => (
  <svg {...baseProps} {...props}>
    <rect x="5.2" y="5.2" width="9.6" height="9.6" rx="1.8" />
    <path d="M8 2.5v2.7M12 2.5v2.7M8 14.8v2.7M12 14.8v2.7" />
    <path d="M2.5 8h2.7M2.5 12h2.7M14.8 8h2.7M14.8 12h2.7" />
    <path d="M8.4 10h3.2" />
  </svg>
);

/** 无间隙衔接（两段音轨紧密扣合） */
export const GaplessLinkIcon: React.FC<IconProps> = (props) => (
  <svg {...baseProps} {...props}>
    <path d="M8.5 6.5H6a3.5 3.5 0 0 0 0 7h2.5" />
    <path d="M11.5 6.5H14a3.5 3.5 0 0 1 0 7h-2.5" />
    <path d="M7.2 10h5.6" />
  </svg>
);

/** 内存预载播放（高速闪电缓冲） */
export const RamPreloadIcon: React.FC<IconProps> = (props) => (
  <svg {...baseProps} {...props}>
    <path d="M11.2 2.8L4.8 11h4.6l-0.8 6.2 6.6-8.2h-4.6l0.6-6.2z" />
  </svg>
);

/** 耳机声场融合（头戴耳机 + 声场弧线） */
export const HeadphonesCrossfeedIcon: React.FC<IconProps> = (props) => (
  <svg {...baseProps} {...props}>
    <path d="M3.5 11.5v-1a6.5 6.5 0 0 1 13 0v1" />
    <rect x="3" y="11" width="3" height="5.2" rx="1.2" />
    <rect x="14" y="11" width="3" height="5.2" rx="1.2" />
    <path d="M8.2 10.5a2.5 2.5 0 0 1 3.6 0" />
  </svg>
);

/** 自动扫描本地文件夹（文件夹 + 扫描放大镜） */
export const FolderScanIcon: React.FC<IconProps> = (props) => (
  <svg {...baseProps} {...props}>
    <path d="M2.8 5.5a1.5 1.5 0 0 1 1.5-1.5h3.5l1.6 1.8h6.3a1.5 1.5 0 0 1 1.5 1.5v3.2" />
    <path d="M2.8 5.5v8.2a1.5 1.5 0 0 0 1.5 1.5h5.2" />
    <circle cx="13.8" cy="13.5" r="2.4" />
    <path d="M15.6 15.3l1.7 1.7" />
  </svg>
);

/** 缓存上限（容量仪表盘） */
export const StorageGaugeIcon: React.FC<IconProps> = (props) => (
  <svg {...baseProps} {...props}>
    <path d="M3.2 13.5a7.2 7.2 0 1 1 13.6 0" />
    <path d="M10 12.2l3.4-3.8" />
    <circle cx="10" cy="12.5" r="1.2" fill="currentColor" stroke="none" />
    <path d="M4.5 15.8h11" />
  </svg>
);

/** 在线音频缓存（云端下载到本地磁盘） */
export const AudioCacheIcon: React.FC<IconProps> = (props) => (
  <svg {...baseProps} {...props}>
    <path d="M6.2 14.5H5a3 3 0 0 1-.4-5.96A4.5 4.5 0 0 1 13.3 7a3.2 3.2 0 0 1 1.7 6.1" />
    <path d="M10 10.2v6.5" />
    <path d="M7.8 14.5l2.2 2.2 2.2-2.2" />
  </svg>
);

/** 高清封面缓存（相框封面） */
export const CoverImageCacheIcon: React.FC<IconProps> = (props) => (
  <svg {...baseProps} {...props}>
    <rect x="3" y="3.5" width="14" height="13" rx="2" />
    <circle cx="7.3" cy="7.5" r="1.2" />
    <path d="M3.5 14l4-3.8 2.8 2.6 2.3-2.2 3.9 3.4" />
  </svg>
);

/** 数据备份与换机迁移（双向同步归档） */
export const BackupTransferIcon: React.FC<IconProps> = (props) => (
  <svg {...baseProps} {...props}>
    <path d="M4 7.5h11.5" />
    <path d="M12.8 4.8L15.8 7.5l-3 2.7" />
    <path d="M16 12.5H4.5" />
    <path d="M7.2 9.8L4.2 12.5l3 2.7" />
  </svg>
);
