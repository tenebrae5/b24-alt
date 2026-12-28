import React, { useState } from 'react';
import { ShieldCheck, ArrowRight, Loader2 } from 'lucide-react';
import { getProfile, saveConfig } from '../services/bitrixApi';
import type { AppConfig, BitrixProfile } from '../types/bitrix';

interface SetupScreenProps {
  initialConfig: AppConfig;
  onConnected: (config: AppConfig, profile: BitrixProfile) => void;
}

export const SetupScreen: React.FC<SetupScreenProps> = ({
  initialConfig,
  onConnected,
}) => {
  const [webhookUrl, setWebhookUrl] = useState(initialConfig.webhookUrl || '');
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const trimmed = webhookUrl.trim();
    if (!trimmed) {
      setError('Вставьте URL входящего вебхука Bitrix24.');
      return;
    }

    setTesting(true);
    try {
      const profile = await getProfile(trimmed);
      const saved = await saveConfig({
        ...initialConfig,
        webhookUrl: trimmed,
      });
      onConnected(saved, profile);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="setup-page">
      <div className="setup-card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14 }}>
          <div className="rail-brand" style={{ marginBottom: 0 }}>
            B24
          </div>
          <div>
            <h1>Подключение к Bitrix24</h1>
            <p className="setup-sub" style={{ marginBottom: 0 }}>
              Быстрый десктоп-клиент для чатов, веток комментариев и задач
            </p>
          </div>
        </div>

        <div className="setup-steps">
          <strong>Где взять персональный вебхук (за 30 секунд):</strong>
          <ol>
            <li>
              В Bitrix24 откройте <strong>Приложения → Разработчикам → Другое → Входящий вебхук</strong>.
            </li>
            <li>
              В блоке «Настройка прав» отметьте: <code>Задачи (task)</code>,{' '}
              <code>Чат и уведомления (im)</code>, <code>Пользователи (user)</code>,{' '}
              <code>Диск (disk)</code>, <code>Рабочие группы (sonet_group)</code>.
            </li>
            <li>Нажмите «Сохранить» и скопируйте URL вебхука сюда.</li>
          </ol>
        </div>

        <form onSubmit={handleSubmit}>
          <label className="field-label" htmlFor="webhook-url">
            URL входящего вебхука
          </label>
          <input
            id="webhook-url"
            type="password"
            className="text-input"
            placeholder="https://company.bitrix24.ru/rest/123/ваш-секретный-код/"
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
            autoFocus
          />

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              marginTop: 8,
              fontSize: 12,
              color: 'var(--text-muted)',
            }}
          >
            <ShieldCheck size={14} />
            <span>
              Вебхук сохраняется только локально в профиле Windows (%APPDATA%) и никуда не отправляется, кроме вашего Bitrix24.
            </span>
          </div>

          {error && <div className="alert-error">{error}</div>}

          <div style={{ marginTop: 18, display: 'flex', justifyContent: 'flex-end' }}>
            <button
              type="submit"
              className="send-btn"
              disabled={testing || !webhookUrl.trim()}
            >
              {testing ? (
                <>
                  <Loader2 size={16} /> Проверяю подключение...
                </>
              ) : (
                <>
                  Подключиться <ArrowRight size={16} />
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
