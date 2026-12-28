import React, { useEffect, useState } from 'react';
import { ArrowUpCircle, Download, ExternalLink, Loader2, X } from 'lucide-react';
import { applyGithubUpdate } from '../services/bitrixApi';
import { openExternalUrl } from '../services/notifier';
import type { AppUpdateInfo } from '../types/bitrix';
import { MessageText } from './MessageText';

interface UpdateModalProps {
  info: AppUpdateInfo;
  onClose: () => void;
}

export const UpdateModal: React.FC<UpdateModalProps> = ({ info, onClose }) => {
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !updating) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, updating]);

  const canAutoUpdate = Boolean(info.installerUrl || info.portableUrl);

  const handleApply = async () => {
    if (updating) return;
    setUpdating(true);
    setError('');
    try {
      await applyGithubUpdate(info);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setUpdating(false);
    }
  };

  return (
    <div className="profile-modal-overlay" onClick={() => !updating && onClose()}>
      <div className="profile-modal update-modal" onClick={(e) => e.stopPropagation()}>
        <div className="profile-modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <ArrowUpCircle size={20} style={{ color: 'var(--success)' }} />
            <h2 className="profile-modal-title">Доступно обновление B24 Alt</h2>
          </div>
          {!updating && (
            <button className="icon-btn" onClick={onClose} title="Закрыть (Esc)">
              <X size={16} />
            </button>
          )}
        </div>

        <div className="profile-modal-body">
          <div className="update-version-row">
            <span className="kind-tag" style={{ fontSize: 13, padding: '3px 9px' }}>
              v{info.currentVersion}
            </span>
            <span style={{ color: 'var(--text-muted)' }}>→</span>
            <span className="status-badge completed" style={{ fontSize: 13, padding: '3px 10px' }}>
              v{info.latestVersion}
            </span>
            <span style={{ fontSize: 12, color: 'var(--text-muted)', marginLeft: 'auto' }}>
              {info.isInstalledMode ? 'Режим: установщик' : 'Режим: портативный'}
            </span>
          </div>

          {info.releaseNotes && (
            <div className="profile-card" style={{ maxHeight: 240, overflowY: 'auto' }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', marginBottom: 8 }}>
                ЧТО НОВОГО
              </div>
              <MessageText text={info.releaseNotes} />
            </div>
          )}

          {error && <div className="alert-error" style={{ marginTop: 0 }}>{error}</div>}

          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <button
              className="icon-btn"
              onClick={() => void openExternalUrl(info.releaseUrl)}
              disabled={updating}
            >
              <ExternalLink size={14} /> Страница релиза на GitHub
            </button>

            <div style={{ display: 'flex', gap: 8 }}>
              <button className="icon-btn" onClick={onClose} disabled={updating}>
                Позже
              </button>
              {canAutoUpdate && (
                <button
                  className="send-btn"
                  disabled={updating}
                  onClick={() => void handleApply()}
                >
                  {updating ? (
                    <>
                      <Loader2 size={15} className="spin" /> Скачиваю и обновляю...
                    </>
                  ) : (
                    <>
                      <Download size={15} /> Обновить сейчас
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
