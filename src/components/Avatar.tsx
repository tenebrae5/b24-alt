import React, { useEffect, useState } from 'react';
import { resolveBitrixUrl } from '../services/bitrixApi';

interface AvatarProps {
  name: string;
  url?: string;
  color?: string;
  size?: number;
  portalOrigin?: string;
}

const PALETTE = [
  '#2563eb',
  '#7c3aed',
  '#0891b2',
  '#059669',
  '#d97706',
  '#dc2626',
  '#db2777',
  '#4f46e5',
];

function pickColor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) {
    h = (h * 31 + seed.charCodeAt(i)) | 0;
  }
  return PALETTE[Math.abs(h) % PALETTE.length];
}

function getInitials(name: string): string {
  const parts = (name || '?').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export const Avatar: React.FC<AvatarProps> = ({
  name,
  url,
  color,
  size = 38,
  portalOrigin = '',
}) => {
  const [imgBroken, setImgBroken] = useState(false);

  useEffect(() => {
    setImgBroken(false);
  }, [url]);

  const resolvedUrl = !imgBroken && url ? resolveBitrixUrl(url, portalOrigin) : '';
  const bg = color && color.startsWith('#') ? color : pickColor(name || 'b24');

  return (
    <div
      className="avatar"
      style={{
        width: size,
        height: size,
        backgroundColor: bg,
        fontSize: Math.max(11, Math.round(size * 0.36)),
      }}
      title={name}
    >
      {resolvedUrl ? (
        <img
          src={resolvedUrl}
          alt={name}
          loading="lazy"
          onError={() => setImgBroken(true)}
        />
      ) : (
        getInitials(name)
      )}
    </div>
  );
};
