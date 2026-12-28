import React, { useEffect, useRef, useState } from 'react';
import { Download, Film, Loader2, Maximize2, Play, X } from 'lucide-react';
import { getBitrixFileDownloadUrl, getCachedDownloadUrlSync } from '../services/bitrixApi';
import { formatFileSize } from '../services/bbcode';
import { openExternalUrl } from '../services/notifier';
import type { ChatFile } from '../types/bitrix';

function formatDuration(sec?: number): string {
  if (!sec || sec <= 0) return '';
  const total = Math.round(sec);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

interface BitrixVideoProps {
  file: ChatFile;
  onExpand?: (file: ChatFile, videoUrl: string) => void;
  onPlayingChange?: (playing: boolean) => void;
}

export const BitrixVideo: React.FC<BitrixVideoProps> = ({
  file,
  onExpand,
  onPlayingChange,
}) => {
  const [videoUrl, setVideoUrl] = useState<string>(() => getCachedDownloadUrlSync(file.id) || '');
  const [failed, setFailed] = useState(false);
  const [visible, setVisible] = useState<boolean>(() => Boolean(getCachedDownloadUrlSync(file.id)));
  const [playing, setPlaying] = useState(false);
  const [naturalDims, setNaturalDims] = useState<{ w: number; h: number } | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (videoUrl) return;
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
  }, [videoUrl]);

  useEffect(() => {
    if (!visible || videoUrl) return;
    let cancelled = false;
    setFailed(false);
    getBitrixFileDownloadUrl(file.id)
      .then((url) => {
        if (!cancelled) setVideoUrl(url);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [visible, file.id, videoUrl]);

  // Compute exact fitted bounds (max 560x500) to avoid layout jump and bubble over-stretching
  const rawW =
    file.image && file.image.width > 0 ? file.image.width : naturalDims?.w || 0;
  const rawH =
    file.image && file.image.height > 0 ? file.image.height : naturalDims?.h || 0;

  let fittedW: number | undefined;
  let fittedH: number | undefined;
  if (rawW > 0 && rawH > 0) {
    const scale = Math.min(560 / rawW, 500 / rawH, 1);
    fittedW = Math.round(rawW * scale);
    fittedH = Math.round(rawH * scale);
  }
  const skeletonW = fittedW ? Math.max(180, fittedW) : 380;
  const skeletonH = fittedH ? Math.max(120, fittedH) : 220;

  const handleStartPlay = () => {
    setPlaying(true);
    onPlayingChange?.(true);
    requestAnimationFrame(() => {
      const v = videoRef.current;
      if (v) {
        if (v.currentTime < 0.25) v.currentTime = 0;
        void v.play().catch(() => {});
      }
    });
  };

  if (failed) {
    return (
      <button
        className="file-chip"
        style={{ margin: '6px 12px' }}
        onClick={() => {
          void getBitrixFileDownloadUrl(file.id)
            .then((dl) => openExternalUrl(dl))
            .catch(() => {});
        }}
      >
        <Film size={16} />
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

  const durLabel = formatDuration(file.duration);
  const sizeLabel = formatFileSize(file.size);
  const badgeText = [durLabel, sizeLabel].filter(Boolean).join(' • ');

  return (
    <div
      ref={containerRef}
      className={`bitrix-video-box${file.isVideoNote ? ' video-note' : ''}`}
      style={
        file.isVideoNote
          ? undefined
          : videoUrl
            ? fittedW
              ? { width: fittedW, maxWidth: '100%' }
              : undefined
            : { width: skeletonW, height: skeletonH, maxWidth: '100%' }
      }
    >
      {videoUrl ? (
        <>
          <video
            ref={videoRef}
            className="file-video-preview"
            src={`${videoUrl}#t=0.1`}
            preload="metadata"
            controls={playing}
            playsInline
            onLoadedMetadata={(e) => {
              if (!rawW || !rawH) {
                const vw = e.currentTarget.videoWidth;
                const vh = e.currentTarget.videoHeight;
                if (vw > 0 && vh > 0) setNaturalDims({ w: vw, h: vh });
              }
            }}
            onPlay={() => {
              setPlaying(true);
              onPlayingChange?.(true);
            }}
            onPause={() => {
              onPlayingChange?.(false);
            }}
            onEnded={() => {
              setPlaying(false);
              onPlayingChange?.(false);
            }}
            onError={() => setFailed(true)}
          />

          {!playing && (
            <>
              <button
                className="video-play-overlay"
                onClick={handleStartPlay}
                title={`Воспроизвести ${file.name}`}
              >
                <span className="video-play-circle">
                  <Play size={24} fill="currentColor" style={{ marginLeft: 2 }} />
                </span>
              </button>

              {badgeText && <div className="video-info-badge">{badgeText}</div>}
            </>
          )}

          {onExpand && (
            <button
              className="video-expand-btn"
              title="Открыть на весь экран"
              onClick={(e) => {
                e.stopPropagation();
                videoRef.current?.pause();
                setPlaying(false);
                onPlayingChange?.(false);
                onExpand(file, videoUrl);
              }}
            >
              <Maximize2 size={13} />
            </button>
          )}
        </>
      ) : (
        <div className="bitrix-img-skeleton">
          <Loader2 size={18} className="spin" />
          <span>{file.name}</span>
        </div>
      )}
    </div>
  );
};

interface VideoLightboxProps {
  file: ChatFile;
  videoUrl: string;
  onClose: () => void;
}

export const VideoLightbox: React.FC<VideoLightboxProps> = ({ file, videoUrl, onClose }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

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
          <button className="icon-btn" onClick={() => void openExternalUrl(videoUrl)}>
            <Download size={15} /> Скачать видео
          </button>
          <button className="icon-btn" onClick={onClose} title="Закрыть (Esc)">
            <X size={16} />
          </button>
        </div>
      </div>

      <div className="lightbox-stage" onClick={onClose}>
        <video
          src={videoUrl}
          controls
          autoPlay
          playsInline
          className="lightbox-video"
          onClick={(e) => e.stopPropagation()}
        />
      </div>
    </div>
  );
};
