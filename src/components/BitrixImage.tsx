import React, { useEffect, useRef, useState } from 'react';
import { Download, Image as ImageIcon, Loader2, X } from 'lucide-react';
import {
  fetchBitrixImageDataUrl,
  getBitrixFileDownloadUrl,
  getCachedImageDataUrlSync,
} from '../services/bitrixApi';
import { formatFileSize } from '../services/bbcode';
import { openExternalUrl } from '../services/notifier';
import type { ChatFile } from '../types/bitrix';

interface BitrixImageProps {
  file: ChatFile;
  onPreviewOpen: (file: ChatFile, dataUrl: string) => void;
}

export const BitrixImage: React.FC<BitrixImageProps> = ({ file, onPreviewOpen }) => {
  const [src, setSrc] = useState<string>(() => getCachedImageDataUrlSync(file.id) || '');
  const [failed, setFailed] = useState(false);
  const [visible, setVisible] = useState<boolean>(() => Boolean(getCachedImageDataUrlSync(file.id)));
  const [naturalDims, setNaturalDims] = useState<{ w: number; h: number } | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Lazy load only when near viewport (skipped if already in RAM cache)
  useEffect(() => {
    if (src) return;
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '250px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [src]);

  useEffect(() => {
    if (!visible || src) return;
    let cancelled = false;
    setFailed(false);
    fetchBitrixImageDataUrl(file.id)
      .then((url) => {
        if (!cancelled) setSrc(url);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [visible, file.id, src]);

  // Compute exact fitted bounds (max 560x540) from metadata or loaded image dimensions.
  // Passing a definite pixel width on the box prevents Chromium from stretching the parent
  // message bubble to the image's raw intrinsic width before max-width resolves.
  const rawW =
    file.image && file.image.width > 0 ? file.image.width : naturalDims?.w || 0;
  const rawH =
    file.image && file.image.height > 0 ? file.image.height : naturalDims?.h || 0;

  let fittedW: number | undefined;
  let fittedH: number | undefined;
  if (rawW > 0 && rawH > 0) {
    const scale = Math.min(560 / rawW, 540 / rawH, 1);
    fittedW = Math.round(rawW * scale);
    fittedH = Math.round(rawH * scale);
  }
  const skeletonW = fittedW ? Math.max(120, fittedW) : 360;
  const skeletonH = fittedH ? Math.max(80, fittedH) : 240;

  if (failed) {
    return (
      <button
        className="file-chip"
        style={{ margin: '0 13px' }}
        onClick={() => {
          void getBitrixFileDownloadUrl(file.id)
            .then((dl) => openExternalUrl(dl))
            .catch(() => {});
        }}
      >
        <ImageIcon size={16} />
        <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {file.name}
        </span>
        {file.size ? (
          <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>
            {formatFileSize(file.size)}
          </span>
        ) : null}
      </button>
    );
  }

  return (
    <div
      ref={containerRef}
      className="bitrix-img-box"
      style={
        src
          ? fittedW
            ? { width: fittedW, maxWidth: '100%' }
            : undefined
          : { width: skeletonW, height: skeletonH, maxWidth: '100%' }
      }
    >
      {src ? (
        <img
          src={src}
          alt={file.name}
          className="file-image-preview"
          onLoad={(e) => {
            if (!rawW || !rawH) {
              const nw = e.currentTarget.naturalWidth;
              const nh = e.currentTarget.naturalHeight;
              if (nw > 0 && nh > 0) setNaturalDims({ w: nw, h: nh });
            }
          }}
          onClick={() => onPreviewOpen(file, src)}
        />
      ) : (
        <div className="bitrix-img-skeleton">
          <Loader2 size={18} className="spin" />
          <span>{file.name}</span>
        </div>
      )}
    </div>
  );
};

interface ImageLightboxProps {
  file: ChatFile;
  dataUrl: string;
  onClose: () => void;
}

export const ImageLightbox: React.FC<ImageLightboxProps> = ({ file, dataUrl, onClose }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleDownload = async () => {
    try {
      const dl = await getBitrixFileDownloadUrl(file.id);
      await openExternalUrl(dl);
    } catch {
      await openExternalUrl(dataUrl);
    }
  };

  return (
    <div className="lightbox-overlay" onClick={onClose}>
      <div className="lightbox-toolbar" onClick={(e) => e.stopPropagation()}>
        <div className="lightbox-caption">
          <strong>{file.name}</strong>
          {file.size ? (
            <span style={{ color: 'var(--text-muted)', marginLeft: 8 }}>
              {formatFileSize(file.size)}
            </span>
          ) : null}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="icon-btn" onClick={() => void handleDownload()}>
            <Download size={15} /> Скачать оригинал
          </button>
          <button className="icon-btn" onClick={onClose} title="Закрыть (Esc)">
            <X size={16} />
          </button>
        </div>
      </div>

      <div className="lightbox-stage" onClick={onClose}>
        <img
          src={dataUrl}
          alt={file.name}
          className="lightbox-img"
          onClick={(e) => e.stopPropagation()}
        />
      </div>
    </div>
  );
};
