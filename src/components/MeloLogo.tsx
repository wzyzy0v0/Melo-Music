import React from 'react';
import meloLogoMask from '../assets/melo-logo-mask.png';

interface MeloLogoProps {
  size?: number;
  color?: string;
  className?: string;
  style?: React.CSSProperties;
}

export const MeloLogo: React.FC<MeloLogoProps> = ({
  size = 24,
  color = 'var(--win-logo-color, var(--win-accent))',
  className,
  style,
}) => {
  return (
    <span
      role="img"
      aria-label="Melo"
      className={className}
      style={{
        display: 'inline-block',
        width: size,
        height: size,
        flexShrink: 0,
        backgroundColor: color,
        WebkitMaskImage: `url(${meloLogoMask})`,
        WebkitMaskRepeat: 'no-repeat',
        WebkitMaskPosition: 'center',
        WebkitMaskSize: 'contain',
        maskImage: `url(${meloLogoMask})`,
        maskRepeat: 'no-repeat',
        maskPosition: 'center',
        maskSize: 'contain',
        transition: 'background-color 0.25s ease',
        ...style,
      }}
    />
  );
};
