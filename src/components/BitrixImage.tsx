import React, { useEffect, useRef, useState } from 'react';
import { Download, Image as ImageIcon, Loader2, X } from 'lucide-react';
import { fetchBitrixImageDataUrl, getBitrixFileDownloadUrl } from '../services/bitrixApi';
import { formatFileSize } from '../services/bbcode';
import { openExternalUrl } from '../services/notifier';
import type { ChatFile } from '../types/bitrix';

interface BitrixImageProps {
  file: ChatFile;
  onPreviewOpen: (file: ChatFile, dataUrl: string) => void;
}

export const BitrixImage: React.FC<BitrixImageProps> = ({ file, onPreviewOpen }) => {
  const [src, setSrc] = useState<string>('');
  const [failed, setFailed] = useState(false);
  const [visible, setVisible] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Lazy load only when near viewport
  useEffect(() => {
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
  }, []);

  useEffect(() => {
    if (!visible) return;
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
  }, [visible, file.id]);

  // Compute stable preview dimensions for the loading skeleton only
  let skeletonW = 360;
  let skeletonH = 240;
  if (file.image && file.image.width > 0 && file.image.height > 0) {
    const maxW = 480;
    const maxH = 520;
    const scale = Math.min(maxW / file.image.width, maxH / file.image.height, 1);
    skeletonW = Math.max(140, Math.round(file.image.width * scale));
    skeletonH = Math.max(100, Math.round(file.image.height * scale));
  }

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
      style={src ? undefined : { width: skeletonW, height: skeletonH }}
    >
      {src ? (
        <img
          src={src}
          alt={file.name}
          className="file-image-preview"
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
