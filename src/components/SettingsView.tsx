import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  Bell,
  LogOut,
  Trash2,
  Sun,
  Moon,
  Check,
  Upload,
  X,
  HardDrive,
  RefreshCw,
} from 'lucide-react';
import {
  checkGithubUpdate,
  clearConfig,
  clearCustomWallpaper,
  clearMediaCache,
  getMediaCacheStats,
  saveConfig,
  saveCustomWallpaper,
  type MediaCacheStats,
} from '../services/bitrixApi';
import { formatFileSize } from '../services/bbcode';
import { clearChatMemorySnapshots } from '../services/chatMemoryStore';
import { cacheClearAll } from '../services/localCache';
import { dispatchDesktopNotification } from '../services/notifier';
import type { AppConfig, AppUpdateInfo, BitrixProfile, ChatBackgroundId } from '../types/bitrix';

const WALLPAPER_OPTIONS: Array<{ id: ChatBackgroundId; label: string; preview?: string }> = [
  { id: 'none', label: 'Без фона' },
  { id: 'doodle', label: 'Паттерн Dev', preview: '/wallpapers/doodle.jpg' },
  { id: 'aurora', label: 'Северное сияние', preview: '/wallpapers/aurora.png' },
  { id: 'topo', label: 'Топография', preview: '/wallpapers/topo.jpg' },
];

interface SettingsViewProps {
  config: AppConfig;
  profile: BitrixProfile;
  portalOrigin: string;
  customWallpaperUrl: string | null;
  updateInfo: AppUpdateInfo | null;
  onUpdateInfoChange: (info: AppUpdateInfo) => void;
  onOpenUpdateModal: () => void;
  onCustomWallpaperChange: (url: string | null) => void;
  onConfigChange: (next: AppConfig) => void;
  onDisconnect: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  config,
  profile,
  portalOrigin,
  customWallpaperUrl,
  updateInfo,
  onUpdateInfoChange,
  onOpenUpdateModal,
  onCustomWallpaperChange,
  onConfigChange,
  onDisconnect,
}) => {
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [uploadingBg, setUploadingBg] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [cacheStats, setCacheStats] = useState<MediaCacheStats>({ filesCount: 0, totalBytes: 0 });
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const refreshCacheStats = useCallback(async () => {
    const stats = await getMediaCacheStats();
    setCacheStats(stats);
  }, []);

  useEffect(() => {
    void refreshCacheStats();
  }, [refreshCacheStats]);

  const update = async (patch: Partial<AppConfig>) => {
    const next = { ...config, ...patch };
    const saved = await saveConfig(next);
    onConfigChange(saved);
  };

  const handleTestNotification = async () => {
    await dispatchDesktopNotification(
      'B24 Alt — проверка уведомлений',
      'Если вы видите это окно, системные уведомления Windows работают исправно!',
      config.soundEnabled
    );
    setStatusMsg('Тестовое уведомление отправлено.');
    setTimeout(() => setStatusMsg(''), 3000);
  };

  const handleClearCache = async () => {
    if (clearingCache) return;
    setClearingCache(true);
    try {
      clearChatMemorySnapshots();
      await Promise.all([cacheClearAll(), clearMediaCache()]);
      await refreshCacheStats();
      setStatusMsg('Кэш сообщений, задач и изображений полностью очищен.');
      setTimeout(() => setStatusMsg(''), 3500);
    } finally {
      setClearingCache(false);
    }
  };

  const optimizeWallpaperFile = async (
    file: File
  ): Promise<{ bytes: Uint8Array; mime: string; width: number; height: number }> => {
    // Keep reasonably sized GIFs intact so animations are preserved
    if (file.type === 'image/gif' && file.size <= 8 * 1024 * 1024) {
      const buf = await file.arrayBuffer();
      return { bytes: new Uint8Array(buf), mime: 'image/gif', width: 0, height: 0 };
    }

    const objUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Не удалось декодировать изображение.'));
        el.src = objUrl;
      });

      const maxSide = 2560;
      const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));

      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas недоступен.');
      ctx.drawImage(img, 0, 0, w, h);

      const encode = (mime: string, quality: number) =>
        new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, quality));

      let blob = await encode('image/webp', 0.86);
      let outMime = 'image/webp';
      if (!blob || blob.type !== 'image/webp') {
        blob = await encode('image/jpeg', 0.88);
        outMime = 'image/jpeg';
      }
      if (!blob) throw new Error('Не удалось сжать изображение.');

      // If still large (> 2.5 MB), apply a slightly stronger compression pass
      if (blob.size > 2.5 * 1024 * 1024) {
        const smaller = await encode(outMime, 0.76);
        if (smaller && smaller.size < blob.size) blob = smaller;
      }

      const buf = await blob.arrayBuffer();
      return { bytes: new Uint8Array(buf), mime: outMime, width: w, height: h };
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  };

  const handlePickCustomFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErrorMsg('');

    if (!file.type.startsWith('image/')) {
      setErrorMsg('Выберите файл изображения (PNG, JPG, WebP или GIF).');
      return;
    }
    if (file.size > 50 * 1024 * 1024) {
      setErrorMsg('Файл слишком большой (максимум 50 МБ).');
      return;
    }

    setUploadingBg(true);
    try {
      const optimized = await optimizeWallpaperFile(file);
      const blobUrl = await saveCustomWallpaper(optimized.bytes, optimized.mime);
      onCustomWallpaperChange(blobUrl);
      await update({ chatBackground: 'custom' });
      const dimText =
        optimized.width > 0 ? `${optimized.width}×${optimized.height}, ` : '';
      setStatusMsg(
        `Собственный фон установлен (${dimText}${formatFileSize(optimized.bytes.byteLength)}).`
      );
      setTimeout(() => setStatusMsg(''), 3500);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadingBg(false);
    }
  };

  const handleRemoveCustomWallpaper = async (e: React.MouseEvent) => {
    e.stopPropagation();
    await clearCustomWallpaper();
    onCustomWallpaperChange(null);
    if (config.chatBackground === 'custom') {
      await update({ chatBackground: 'doodle' });
    }
  };

  const handleCheckUpdateNow = async () => {
    if (checkingUpdate) return;
    setCheckingUpdate(true);
    setErrorMsg('');
    try {
      const info = await checkGithubUpdate();
      onUpdateInfoChange(info);
      if (info.available) {
        onOpenUpdateModal();
      } else {
        setStatusMsg(`Установлена актуальная версия (v${info.currentVersion}).`);
        setTimeout(() => setStatusMsg(''), 3500);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleLogout = async () => {
    await Promise.all([clearConfig(), cacheClearAll(), clearMediaCache()]);
    onDisconnect();
  };

  return (
    <div className="settings-page">
      <h2 style={{ marginTop: 0, marginBottom: 18 }}>Настройки B24 Alt</h2>

      <div className="settings-section">
        <h3>Учётная запись Bitrix24</h3>
        <div className="setting-row">
          <div>
            <strong>
              {profile.NAME} {profile.LAST_NAME}
            </strong>
            <div className="setting-desc">
              ID: {profile.ID} • Портал: {portalOrigin || '—'}
            </div>
          </div>
          <button className="icon-btn danger" onClick={handleLogout}>
            <LogOut size={15} /> Сменить вебхук
          </button>
        </div>
      </div>

      <div className="settings-section">
        <h3>Внешний вид</h3>
        <div className="setting-row">
          <div>
            <strong>Тема оформления</strong>
            <div className="setting-desc">Мгновенное переключение между тёмной и светлой темой</div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              className={`icon-btn${config.theme === 'dark' ? ' primary' : ''}`}
              onClick={() => void update({ theme: 'dark' })}
            >
              <Moon size={14} /> Тёмная
            </button>
            <button
              className={`icon-btn${config.theme === 'light' ? ' primary' : ''}`}
              onClick={() => void update({ theme: 'light' })}
            >
              <Sun size={14} /> Светлая
            </button>
          </div>
        </div>

        <div className="setting-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <strong>Фон чатов</strong>
              <div className="setting-desc">Выберите фоновое изображение для переписок</div>
            </div>
            {(config.chatBackground || 'doodle') !== 'none' && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-secondary)' }}>
                <span>Яркость: {config.chatBackgroundOpacity ?? 85}%</span>
                <input
                  type="range"
                  min={15}
                  max={100}
                  step={5}
                  value={config.chatBackgroundOpacity ?? 85}
                  onChange={(e) => void update({ chatBackgroundOpacity: Number(e.target.value) })}
                  style={{ width: 96, accentColor: 'var(--accent)' }}
                />
              </div>
            )}
          </div>

          <div className="wallpaper-grid">
            {WALLPAPER_OPTIONS.map((wp) => {
              const active = (config.chatBackground || 'doodle') === wp.id;
              return (
                <button
                  key={wp.id}
                  className={`wallpaper-card${active ? ' active' : ''}`}
                  onClick={() => void update({ chatBackground: wp.id })}
                >
                  <div
                    className="wallpaper-thumb"
                    style={
                      wp.preview
                        ? { backgroundImage: `url('${wp.preview}')` }
                        : { background: 'var(--bg-canvas)' }
                    }
                  >
                    {!wp.preview && <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Сплошной</span>}
                  </div>
                  <span className="wallpaper-label">{wp.label}</span>
                </button>
              );
            })}

            {/* Custom user wallpaper tile */}
            <div
              role="button"
              tabIndex={0}
              className={`wallpaper-card${config.chatBackground === 'custom' ? ' active' : ''}`}
              onClick={() => {
                if (customWallpaperUrl) {
                  void update({ chatBackground: 'custom' });
                } else {
                  fileInputRef.current?.click();
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  if (customWallpaperUrl) void update({ chatBackground: 'custom' });
                  else fileInputRef.current?.click();
                }
              }}
            >
              <div
                className="wallpaper-thumb"
                style={
                  customWallpaperUrl
                    ? { backgroundImage: `url("${customWallpaperUrl}")`, position: 'relative' }
                    : { background: 'var(--bg-canvas)', position: 'relative' }
                }
              >
                {!customWallpaperUrl && (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--text-secondary)' }}>
                    <Upload size={13} /> {uploadingBg ? '...' : 'Выбрать'}
                  </span>
                )}
                {customWallpaperUrl && (
                  <button
                    className="wallpaper-remove-btn"
                    title="Удалить свой фон"
                    onClick={(e) => void handleRemoveCustomWallpaper(e)}
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
              <span className="wallpaper-label">Своё фото</span>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              style={{ display: 'none' }}
              onChange={(e) => void handlePickCustomFile(e)}
            />
            <button
              className="icon-btn"
              disabled={uploadingBg}
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={14} /> {customWallpaperUrl ? 'Заменить своё фото...' : 'Загрузить своё фото...'}
            </button>
          </div>

          {errorMsg && <div className="alert-error" style={{ marginTop: 4 }}>{errorMsg}</div>}
        </div>

        <div className="setting-row">
          <div>
            <strong>Режим прозрачности (стекло)</strong>
            <div className="setting-desc">
              Полупрозрачная размытая подложка для сообщений, верхней шапки и поля ввода
            </div>
          </div>
          <button
            className={`toggle-switch${config.glassMode ? ' on' : ''}`}
            onClick={() => void update({ glassMode: !config.glassMode })}
            aria-label="Включить режим прозрачности"
          />
        </div>

        {config.glassMode && (
          <div className="glass-controls-box">
            <div className="glass-slider-row">
              <div className="glass-slider-label">
                <span>Уровень прозрачности подложки</span>
                <strong>{config.glassTransparency ?? 35}%</strong>
              </div>
              <input
                type="range"
                min={5}
                max={85}
                step={5}
                value={config.glassTransparency ?? 35}
                onChange={(e) => void update({ glassTransparency: Number(e.target.value) })}
                style={{ width: '100%', accentColor: 'var(--accent)' }}
              />
            </div>

            <div className="glass-slider-row">
              <div className="glass-slider-label">
                <span>Уровень размытия (Blur)</span>
                <strong>{config.glassBlur ?? 12} px</strong>
              </div>
              <input
                type="range"
                min={0}
                max={28}
                step={1}
                value={config.glassBlur ?? 12}
                onChange={(e) => void update({ glassBlur: Number(e.target.value) })}
                style={{ width: '100%', accentColor: 'var(--accent)' }}
              />
            </div>

            <div className="glass-live-preview">
              <div className="glass-preview-bar">Верхняя плашка чата</div>
              <div className="glass-preview-bubbles">
                <div className="msg-bubble" style={{ maxWidth: '75%', fontSize: 12.5 }}>
                  Входящее сообщение со стеклянной подложкой
                </div>
                <div className="msg-row own" style={{ maxWidth: '75%' }}>
                  <div className="msg-bubble" style={{ fontSize: 12.5 }}>
                    Исходящее сообщение
                  </div>
                </div>
              </div>
              <div className="glass-preview-bar">Поле ввода сообщения...</div>
            </div>
          </div>
        )}
      </div>

      <div className="settings-section">
        <h3>Уведомления и синхронизация</h3>

        <div className="setting-row">
          <div>
            <strong>Всплывающие уведомления (как в Telegram)</strong>
            <div className="setting-desc">
              Собственное мини-окно поверх всех программ в правом нижнем углу — не пропадает, пока вы не подвигаете мышкой
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                void dispatchDesktopNotification(
                  'B24 Alt — Тест уведомлений',
                  'Мини-окно работает! Пока мышь не двигается, оно остаётся на экране. Клик откроет клиент.',
                  config.soundEnabled,
                  { kind: 'notify' }
                );
              }}
            >
              Тест
            </button>
            <button
              className={`toggle-switch${config.notificationsEnabled ? ' on' : ''}`}
              onClick={() => void update({ notificationsEnabled: !config.notificationsEnabled })}
              aria-label="Включить уведомления"
            />
          </div>
        </div>

        <div className="setting-row">
          <div>
            <strong>Звуковой сигнал</strong>
            <div className="setting-desc">Короткий мягкий звук при входящем сообщении</div>
          </div>
          <button
            className={`toggle-switch${config.soundEnabled ? ' on' : ''}`}
            onClick={() => void update({ soundEnabled: !config.soundEnabled })}
            aria-label="Включить звук"
          />
        </div>

        <div className="setting-row">
          <div>
            <strong>Уведомлять при @упоминании даже в заглушенных чатах</strong>
            <div className="setting-desc">
              Не пропустите личное обращение к вам, даже если чат на беззвучном режиме
            </div>
          </div>
          <button
            className={`toggle-switch${config.notifyMutedOnMention ? ' on' : ''}`}
            onClick={() => void update({ notifyMutedOnMention: !config.notifyMutedOnMention })}
            aria-label="Уведомлять при упоминаниях"
          />
        </div>

        <div className="setting-row">
          <div>
            <strong>Сворачивать в трей при закрытии окна</strong>
            <div className="setting-desc">
              Программа продолжит отслеживать сообщения в фоне и присылать уведомления
            </div>
          </div>
          <button
            className={`toggle-switch${config.minimizeToTray ? ' on' : ''}`}
            onClick={() => void update({ minimizeToTray: !config.minimizeToTray })}
            aria-label="Сворачивать в трей"
          />
        </div>

        <div className="setting-row">
          <div>
            <strong>Интервал проверки новых сообщений</strong>
            <div className="setting-desc">
              Рекомендуется 3–5 секунд (1 пакетный запрос, не нагружает лимиты Bitrix24)
            </div>
          </div>
          <select
            className="text-input"
            style={{ width: 120, height: 34 }}
            value={config.pollIntervalSec}
            onChange={(e) => void update({ pollIntervalSec: Number(e.target.value) })}
          >
            <option value={3}>3 сек</option>
            <option value={4}>4 сек</option>
            <option value={5}>5 сек</option>
            <option value={10}>10 сек</option>
            <option value={15}>15 сек</option>
          </select>
        </div>

        <div style={{ marginTop: 12, display: 'flex', gap: 10 }}>
          <button className="icon-btn" onClick={handleTestNotification}>
            <Bell size={14} /> Проверить уведомление
          </button>
        </div>
      </div>

      <div className="settings-section">
        <h3>Хранилище и кэш</h3>
        <div className="setting-row">
          <div>
            <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <HardDrive size={15} /> Локальный кэш
            </strong>
            <div className="setting-desc">
              Кэш сообщений, задач и изображений ({cacheStats.filesCount} изобр. •{' '}
              {cacheStats.totalBytes > 0 ? formatFileSize(cacheStats.totalBytes) : '0 Б'})
            </div>
          </div>
          <button
            className="icon-btn danger"
            disabled={clearingCache}
            onClick={() => void handleClearCache()}
          >
            <Trash2 size={15} /> {clearingCache ? 'Очистка...' : 'Очистить кэш'}
          </button>
        </div>
      </div>

      <div className="settings-section">
        <h3>Обновления</h3>
        <div className="setting-row">
          <div>
            <strong>B24 Alt v{updateInfo?.currentVersion || '0.2.7'}</strong>
            <div className="setting-desc">
              {updateInfo?.available
                ? `Доступна новая версия v${updateInfo.latestVersion}!`
                : 'Проверка релизов на GitHub (tenebrae5/b24-alt)'}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {updateInfo?.available && (
              <button className="icon-btn primary" onClick={onOpenUpdateModal}>
                <ArrowUpCircle size={15} /> Обновить до v{updateInfo.latestVersion}
              </button>
            )}
            <button
              className="icon-btn"
              disabled={checkingUpdate}
              onClick={() => void handleCheckUpdateNow()}
            >
              <RefreshCw size={14} className={checkingUpdate ? 'spin' : undefined} />{' '}
              {checkingUpdate ? 'Проверяю...' : 'Проверить'}
            </button>
          </div>
        </div>
      </div>

      {statusMsg && (
        <div className="alert-success" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Check size={15} /> {statusMsg}
        </div>
      )}
    </div>
  );
};
