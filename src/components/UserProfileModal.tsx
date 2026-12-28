import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Building2,
  Calendar,
  Check,
  Clock,
  Copy,
  ExternalLink,
  Loader2,
  Mail,
  MessageCircle,
  Phone,
  Smartphone,
  Users,
  X,
} from 'lucide-react';
import { getEmployeeCardData } from '../services/bitrixApi';
import { openExternalUrl } from '../services/notifier';
import type { EmployeeCardData } from '../types/bitrix';
import { Avatar } from './Avatar';

interface UserProfileModalProps {
  userId: number;
  portalOrigin: string;
  onClose: () => void;
  onOpenChat: (userId: number, name: string) => void;
}

function formatFullDateTime(iso?: string | false): string {
  if (!iso || typeof iso !== 'string') return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('ru-RU', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatBirthday(raw: string): string {
  if (!raw) return '';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
}

function getPresenceBadge(data: EmployeeCardData): { label: string; online: boolean; device?: string } {
  if (data.absent) return { label: 'Отсутствует', online: false };
  const lastStr = typeof data.lastActivityDate === 'string' ? data.lastActivityDate : '';
  const lastMs = lastStr ? new Date(lastStr).getTime() : 0;
  const isRecent = lastMs > 0 && Date.now() - lastMs <= 15 * 60 * 1000;

  let device: string | undefined;
  const mobMs = typeof data.mobileLastDate === 'string' ? new Date(data.mobileLastDate).getTime() : 0;
  const deskMs = typeof data.desktopLastDate === 'string' ? new Date(data.desktopLastDate).getTime() : 0;
  if (mobMs > deskMs && Date.now() - mobMs <= 20 * 60 * 1000) {
    device = 'Мобильное приложение';
  } else if (deskMs > 0 && Date.now() - deskMs <= 20 * 60 * 1000) {
    device = 'Десктоп';
  }

  if ((isRecent || data.status === 'online') && !data.idle) {
    return { label: device || 'Онлайн', online: true, device };
  }
  if (isRecent && data.idle) {
    return { label: 'Отошёл', online: false };
  }
  return { label: 'Не в сети', online: false };
}

export const UserProfileModal: React.FC<UserProfileModalProps> = ({
  userId,
  portalOrigin,
  onClose,
  onOpenChat,
}) => {
  const [history, setHistory] = useState<number[]>([userId]);
  const currentId = history[history.length - 1];

  const [data, setData] = useState<EmployeeCardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [copiedField, setCopiedField] = useState<string>('');
  const [showAllPeople, setShowAllPeople] = useState(false);

  useEffect(() => {
    setHistory([userId]);
  }, [userId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    setShowAllPeople(false);

    getEmployeeCardData(currentId)
      .then((res) => {
        if (!cancelled) {
          setData(res);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [currentId]);

  const copyValue = (key: string, val: string) => {
    if (!val) return;
    void navigator.clipboard?.writeText(val).then(() => {
      setCopiedField(key);
      setTimeout(() => setCopiedField((cur) => (cur === key ? '' : cur)), 1500);
    });
  };

  const navigateToPerson = (targetId: number) => {
    if (targetId === currentId) return;
    setHistory((prev) => [...prev, targetId]);
  };

  const goBack = () => {
    setHistory((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));
  };

  const presence = data ? getPresenceBadge(data) : null;
  const visiblePeople = data
    ? showAllPeople
      ? data.subordinates
      : data.subordinates.slice(0, 6)
    : [];
  const hiddenCount = data ? Math.max(0, data.subordinates.length - visiblePeople.length) : 0;

  return (
    <div className="profile-modal-overlay" onClick={onClose}>
      <div className="profile-modal" onClick={(e) => e.stopPropagation()}>
        <div className="profile-modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            {history.length > 1 && (
              <button className="icon-btn" onClick={goBack} title="Назад">
                <ArrowLeft size={15} />
              </button>
            )}
            <h2 className="profile-modal-title">{data?.name || `Сотрудник #${currentId}`}</h2>
          </div>
          <button className="icon-btn" onClick={onClose} title="Закрыть (Esc)">
            <X size={16} />
          </button>
        </div>

        <div className="profile-modal-body">
          {loading ? (
            <div className="list-empty" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
              <Loader2 size={18} className="spin" /> Загружаю карточку сотрудника...
            </div>
          ) : error || !data ? (
            <div className="alert-error">{error || 'Профиль недоступен'}</div>
          ) : (
            <>
              <div className="profile-grid">
                {/* Left Card: Avatar + Presence + Actions */}
                <div className="profile-card profile-left-card">
                  {presence && (
                    <div className={`profile-presence${presence.online ? ' online' : ''}`}>
                      <span className="presence-dot" />
                      <span>{presence.label}</span>
                    </div>
                  )}

                  <div style={{ margin: '10px 0 14px' }}>
                    <Avatar
                      name={data.name}
                      url={data.avatar}
                      color={data.color}
                      size={126}
                      portalOrigin={portalOrigin}
                    />
                  </div>

                  <div className="profile-left-name">{data.name}</div>
                  {data.workPosition && (
                    <div className="profile-left-pos">{data.workPosition}</div>
                  )}

                  <div className="profile-left-actions">
                    <button
                      className="send-btn"
                      style={{ width: '100%', justifyContent: 'center' }}
                      onClick={() => {
                        onOpenChat(data.id, data.name);
                        onClose();
                      }}
                    >
                      <MessageCircle size={15} /> Написать в чат
                    </button>

                    {portalOrigin && (
                      <button
                        className="icon-btn"
                        style={{ width: '100%', justifyContent: 'center', height: 36 }}
                        onClick={() =>
                          void openExternalUrl(`${portalOrigin}/company/personal/user/${data.id}/`)
                        }
                      >
                        <ExternalLink size={14} /> Открыть в Bitrix24
                      </button>
                    )}
                  </div>
                </div>

                {/* Right Card: Contact Information */}
                <div className="profile-card profile-info-card">
                  <h3 className="profile-card-heading">Контактная информация</h3>

                  <div className="profile-fields">
                    {data.lastName && (
                      <div className="profile-field">
                        <span className="profile-field-label">Фамилия</span>
                        <span className="profile-field-value">{data.lastName}</span>
                      </div>
                    )}
                    {data.firstName && (
                      <div className="profile-field">
                        <span className="profile-field-label">Имя</span>
                        <span className="profile-field-value">{data.firstName}</span>
                      </div>
                    )}
                    {data.secondName && (
                      <div className="profile-field">
                        <span className="profile-field-label">Отчество</span>
                        <span className="profile-field-value">{data.secondName}</span>
                      </div>
                    )}
                    <div className="profile-field">
                      <span className="profile-field-label">Должность</span>
                      <span className="profile-field-value">
                        {data.workPosition || <span className="muted-empty">не заполнено</span>}
                      </span>
                    </div>

                    {data.departments.length > 0 && (
                      <div className="profile-field">
                        <span className="profile-field-label">
                          <Building2 size={12} /> Подразделение
                        </span>
                        <span className="profile-field-value">
                          {data.departments.map((d) => d.full_name || d.name).join(' • ')}
                        </span>
                      </div>
                    )}

                    {data.email && (
                      <div className="profile-field">
                        <span className="profile-field-label">
                          <Mail size={12} /> Почта
                        </span>
                        <button
                          className="profile-copy-value"
                          onClick={() => copyValue('email', data.email)}
                          title="Скопировать почту"
                        >
                          <span>{data.email}</span>
                          {copiedField === 'email' ? <Check size={13} /> : <Copy size={13} />}
                        </button>
                      </div>
                    )}

                    {data.innerPhone && (
                      <div className="profile-field">
                        <span className="profile-field-label">
                          <Phone size={12} /> Внутренний телефон
                        </span>
                        <button
                          className="profile-copy-value"
                          onClick={() => copyValue('inner', data.innerPhone)}
                          title="Скопировать номер"
                        >
                          <span>{data.innerPhone}</span>
                          {copiedField === 'inner' ? <Check size={13} /> : <Copy size={13} />}
                        </button>
                      </div>
                    )}

                    {data.workPhone && (
                      <div className="profile-field">
                        <span className="profile-field-label">
                          <Phone size={12} /> Рабочий телефон
                        </span>
                        <button
                          className="profile-copy-value"
                          onClick={() => copyValue('work', data.workPhone)}
                          title="Скопировать номер"
                        >
                          <span>{data.workPhone}</span>
                          {copiedField === 'work' ? <Check size={13} /> : <Copy size={13} />}
                        </button>
                      </div>
                    )}

                    {data.mobilePhone && (
                      <div className="profile-field">
                        <span className="profile-field-label">
                          <Smartphone size={12} /> Мобильный телефон
                        </span>
                        <button
                          className="profile-copy-value"
                          onClick={() => copyValue('mobile', data.mobilePhone)}
                          title="Скопировать номер"
                        >
                          <span>{data.mobilePhone}</span>
                          {copiedField === 'mobile' ? <Check size={13} /> : <Copy size={13} />}
                        </button>
                      </div>
                    )}

                    {data.birthday && (
                      <div className="profile-field">
                        <span className="profile-field-label">
                          <Calendar size={12} /> День рождения
                        </span>
                        <span className="profile-field-value">{formatBirthday(data.birthday)}</span>
                      </div>
                    )}

                    {data.lastActivityDate && (
                      <div className="profile-field">
                        <span className="profile-field-label">
                          <Clock size={12} /> Последняя активность
                        </span>
                        <span className="profile-field-value">
                          {formatFullDateTime(data.lastActivityDate)}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Bottom Org Card: Manager & Subordinates / Colleagues */}
              {(data.managers.length > 0 || data.subordinates.length > 0) && (
                <div className="profile-card profile-org-card">
                  <h3 className="profile-card-heading">
                    <Users size={15} /> Структура и команда
                  </h3>

                  {data.managers.length > 0 && (
                    <div className="org-group">
                      <div className="org-group-label">Руководитель</div>
                      <div className="org-people-grid">
                        {data.managers.map((m) => (
                          <button
                            key={m.id}
                            className="org-person-btn"
                            onClick={() => navigateToPerson(Number(m.id))}
                          >
                            <Avatar
                              name={m.name}
                              url={m.avatar}
                              color={m.color}
                              size={38}
                              portalOrigin={portalOrigin}
                            />
                            <div className="org-person-text">
                              <div className="org-person-name">{m.name}</div>
                              {m.work_position && (
                                <div className="org-person-pos">{m.work_position}</div>
                              )}
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {data.subordinates.length > 0 && (
                    <div className="org-group">
                      <div className="org-group-label">
                        {data.isHeadOfDepartment ? 'Подчинённые' : 'Коллеги по отделу'} (
                        {data.subordinates.length})
                      </div>
                      <div className="org-people-grid">
                        {visiblePeople.map((emp) => (
                          <button
                            key={emp.id}
                            className="org-person-btn"
                            onClick={() => navigateToPerson(Number(emp.id))}
                          >
                            <Avatar
                              name={emp.name}
                              url={emp.avatar}
                              color={emp.color}
                              size={38}
                              portalOrigin={portalOrigin}
                            />
                            <div className="org-person-text">
                              <div className="org-person-name">{emp.name}</div>
                              {emp.work_position && (
                                <div className="org-person-pos">{emp.work_position}</div>
                              )}
                            </div>
                          </button>
                        ))}
                      </div>

                      {hiddenCount > 0 && (
                        <button
                          className="bb-context-link"
                          style={{ marginTop: 10, fontSize: 13 }}
                          onClick={() => setShowAllPeople(true)}
                        >
                          Показать ещё ({hiddenCount})
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
