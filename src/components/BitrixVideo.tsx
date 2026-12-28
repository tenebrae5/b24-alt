import React, { useEffect, useRef, useState } from 'react';
import { Download, Film, Loader2, Maximize2, Play, X } from 'lucide-react';
import { getBitrixFileDownloadUrl } from '../services/bitrixApi';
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
  const [videoUrl, setVideoUrl] = useState<string>('');
  const [failed, setFailed] = useState(false);
  const [visible, setVisible] = useState(false);
  const [playing, setPlaying] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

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
  }, [visible, file.id]);

  // Compute aspect-preserving placeholder dimensions
  let skeletonW = 380;
  let skeletonH = 220;
  if (file.image && file.image.width > 0 && file.image.height > 0) {
    const maxW = 500;
    const maxH = 480;
    const scale = Math.min(maxW / file.image.width, maxH / file.image.height, 1);
    skeletonW = Math.max(180, Math.round(file.image.width * scale));
    skeletonH = Math.max(120, Math.round(file.image.height * scale));
  }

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
      style={videoUrl ? undefined : { width: skeletonW, height: skeletonH }}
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
