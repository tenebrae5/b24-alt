import React, { useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  Flame,
  Folder,
  Loader2,
  Plus,
  Search,
  Tag,
  UserPlus,
  X,
} from 'lucide-react';
import {
  createNewTask,
  getUserWorkgroups,
  searchEmployees,
  type UserWorkgroup,
} from '../services/bitrixApi';
import type { BitrixProfile, ChatUser, RecentItem } from '../types/bitrix';
import { Avatar } from './Avatar';

interface CreateTaskModalProps {
  profile: BitrixProfile;
  portalOrigin: string;
  recentDialogs: RecentItem[];
  onClose: () => void;
  onCreated: (taskId: string) => void;
}

function toDatetimeLocal(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(
    d.getMinutes()
  )}`;
}

export const CreateTaskModal: React.FC<CreateTaskModalProps> = ({
  profile,
  portalOrigin,
  recentDialogs,
  onClose,
  onCreated,
}) => {
  const selfUser: ChatUser = useMemo(
    () => ({
      id: Number(profile.ID),
      name: [profile.NAME, profile.LAST_NAME].filter(Boolean).join(' ').trim() || 'Я',
      avatar: profile.PERSONAL_PHOTO,
    }),
    [profile]
  );

  // Instant suggestions from recent 1-on-1 colleagues + self
  const quickColleagues = useMemo(() => {
    const map = new Map<number, ChatUser>();
    map.set(selfUser.id, selfUser);
    for (const item of recentDialogs) {
      if (item.type === 'user' && item.user?.id && !item.user.bot) {
        map.set(item.user.id, {
          id: item.user.id,
          name: item.user.name || item.title,
          avatar: item.user.avatar || item.avatar?.url,
          color: item.user.color || item.avatar?.color,
          work_position: item.user.work_position,
        });
      }
    }
    return [...map.values()];
  }, [recentDialogs, selfUser]);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [highPriority, setHighPriority] = useState(false);
  const [responsible, setResponsible] = useState<ChatUser>(selfUser);
  const [accomplices, setAccomplices] = useState<ChatUser[]>([]);
  const [auditors, setAuditors] = useState<ChatUser[]>([]);
  const [deadline, setDeadline] = useState('');
  const [groupId, setGroupId] = useState<number>(0);
  const [workgroups, setWorkgroups] = useState<UserWorkgroup[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState('');
  const [checklist, setChecklist] = useState<string[]>([]);
  const [checkDraft, setCheckDraft] = useState('');
  const [taskControl, setTaskControl] = useState(false);
  const [allowChangeDeadline, setAllowChangeDeadline] = useState(true);

  // Active employee search picker ('responsible' | 'accomplices' | 'auditors' | null)
  const [pickerTarget, setPickerTarget] = useState<'responsible' | 'accomplices' | 'auditors' | null>(null);
  const [empQuery, setEmpQuery] = useState('');
  const [empResults, setEmpResults] = useState<ChatUser[]>([]);
  const [empSearching, setEmpSearching] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    void getUserWorkgroups().then(setWorkgroups);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        if (pickerTarget) setPickerTarget(null);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, pickerTarget, submitting]);

  // Debounced live employee search
  useEffect(() => {
    if (!pickerTarget) return;
    const q = empQuery.trim();
    if (!q) {
      setEmpResults(quickColleagues);
      setEmpSearching(false);
      return;
    }
    setEmpSearching(true);
    const timer = window.setTimeout(() => {
      void searchEmployees(q)
        .then(setEmpResults)
        .finally(() => setEmpSearching(false));
    }, 240);
    return () => window.clearTimeout(timer);
  }, [empQuery, pickerTarget, quickColleagues]);

  const setDeadlinePreset = (mode: 'today' | 'tomorrow' | 'week' | 'none') => {
    if (mode === 'none') {
      setDeadline('');
      return;
    }
    const d = new Date();
    if (mode === 'tomorrow') d.setDate(d.getDate() + 1);
    if (mode === 'week') d.setDate(d.getDate() + 7);
    d.setHours(18, 0, 0, 0);
    setDeadline(toDatetimeLocal(d));
  };

  const handleSelectEmployee = (u: ChatUser) => {
    if (pickerTarget === 'responsible') {
      setResponsible(u);
      setPickerTarget(null);
      setEmpQuery('');
    } else if (pickerTarget === 'accomplices') {
      setAccomplices((prev) => (prev.some((x) => x.id === u.id) ? prev : [...prev, u]));
      setEmpQuery('');
    } else if (pickerTarget === 'auditors') {
      setAuditors((prev) => (prev.some((x) => x.id === u.id) ? prev : [...prev, u]));
      setEmpQuery('');
    }
  };

  const handleAddChecklist = () => {
    const t = checkDraft.trim();
    if (!t) return;
    setChecklist((prev) => [...prev, t]);
    setCheckDraft('');
  };

  const handleAddTag = () => {
    const t = tagDraft.trim();
    if (!t) return;
    if (!tags.includes(t)) setTags((prev) => [...prev, t]);
    setTagDraft('');
  };

  const handleSubmit = async () => {
    const cleanTitle = title.trim();
    if (!cleanTitle || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      const createdId = await createNewTask({
        title: cleanTitle,
        description,
        responsibleId: responsible.id,
        createdBy: selfUser.id,
        deadline: deadline ? new Date(deadline).toISOString() : undefined,
        priority: highPriority ? '2' : '1',
        groupId: groupId > 0 ? groupId : undefined,
        accomplices: accomplices.map((u) => u.id),
        auditors: auditors.map((u) => u.id),
        tags,
        taskControl,
        allowChangeDeadline,
        checklist,
      });
      onCreated(createdId);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="profile-modal-overlay" onClick={() => !submitting && onClose()}>
      <div className="profile-modal create-task-modal" onClick={(e) => e.stopPropagation()}>
        <div className="profile-modal-header">
          <h2 className="profile-modal-title">Новая задача</h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className={`icon-btn${highPriority ? ' flame-pill' : ''}`}
              onClick={() => setHighPriority((v) => !v)}
              title="Отметить как важную задачу"
            >
              <Flame size={14} /> Важная
            </button>
            <button className="icon-btn" onClick={onClose} disabled={submitting} title="Закрыть (Esc)">
              <X size={16} />
            </button>
          </div>
        </div>

        <div
          className="profile-modal-body"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && e.ctrlKey) {
              e.preventDefault();
              void handleSubmit();
            }
          }}
        >
          {/* Title */}
          <div>
            <label className="field-label" htmlFor="new-task-title">
              Название задачи *
            </label>
            <input
              id="new-task-title"
              className="text-input"
              placeholder="Что нужно сделать?"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              autoFocus
            />
          </div>

          {/* Description */}
          <div>
            <label className="field-label" htmlFor="new-task-desc">
              Описание
            </label>
            <textarea
              id="new-task-desc"
              className="composer-input"
              rows={4}
              style={{ width: '100%', maxHeight: 200, overflowY: 'auto' }}
              placeholder="Подробности задачи (поддерживается Markdown)..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          {/* Responsible & Project row */}
          <div className="create-task-two-col">
            <div>
              <label className="field-label">Исполнитель</label>
              <button
                type="button"
                className="ct-select-btn"
                onClick={() => {
                  setEmpQuery('');
                  setPickerTarget((cur) => (cur === 'responsible' ? null : 'responsible'));
                }}
              >
                <Avatar
                  name={responsible.name}
                  url={responsible.avatar}
                  color={responsible.color}
                  size={24}
                  portalOrigin={portalOrigin}
                />
                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {responsible.name}
                </span>
                <Search size={13} style={{ color: 'var(--text-muted)' }} />
              </button>
            </div>

            <div>
              <label className="field-label" htmlFor="new-task-group">
                <Folder size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                Проект / группа
              </label>
              <select
                id="new-task-group"
                className="text-input"
                value={groupId}
                onChange={(e) => setGroupId(Number(e.target.value))}
              >
                <option value={0}>Без проекта</option>
                {workgroups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Deadline + Quick Presets */}
          <div>
            <label className="field-label" htmlFor="new-task-deadline">
              <Calendar size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
              Крайний срок
            </label>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <input
                id="new-task-deadline"
                type="datetime-local"
                className="text-input"
                style={{ width: 210, height: 34 }}
                value={deadline}
                onChange={(e) => setDeadline(e.target.value)}
              />
              <button type="button" className="filter-pill" onClick={() => setDeadlinePreset('today')}>
                Сегодня 18:00
              </button>
              <button type="button" className="filter-pill" onClick={() => setDeadlinePreset('tomorrow')}>
                Завтра 18:00
              </button>
              <button type="button" className="filter-pill" onClick={() => setDeadlinePreset('week')}>
                Через неделю
              </button>
              {deadline && (
                <button type="button" className="filter-pill" onClick={() => setDeadlinePreset('none')}>
                  Без срока
                </button>
              )}
            </div>
          </div>

          {/* Accomplices & Auditors */}
          <div className="create-task-two-col">
            <div>
              <label className="field-label">Соисполнители</label>
              <div className="ct-chips-box">
                {accomplices.map((u) => (
                  <span key={u.id} className="tc-tag-pill">
                    <span>{u.name}</span>
                    <button
                      type="button"
                      className="tc-tag-x"
                      onClick={() => setAccomplices((prev) => prev.filter((x) => x.id !== u.id))}
                    >
                      <X size={11} />
                    </button>
                  </span>
                ))}
                <button
                  type="button"
                  className="filter-pill"
                  onClick={() => {
                    setEmpQuery('');
                    setPickerTarget((cur) => (cur === 'accomplices' ? null : 'accomplices'));
                  }}
                >
                  <UserPlus size={12} style={{ verticalAlign: 'middle', marginRight: 3 }} /> Добавить
                </button>
              </div>
            </div>

            <div>
              <label className="field-label">Наблюдатели</label>
              <div className="ct-chips-box">
                {auditors.map((u) => (
                  <span key={u.id} className="tc-tag-pill">
                    <span>{u.name}</span>
                    <button
                      type="button"
                      className="tc-tag-x"
                      onClick={() => setAuditors((prev) => prev.filter((x) => x.id !== u.id))}
                    >
                      <X size={11} />
                    </button>
                  </span>
                ))}
                <button
                  type="button"
                  className="filter-pill"
                  onClick={() => {
                    setEmpQuery('');
                    setPickerTarget((cur) => (cur === 'auditors' ? null : 'auditors'));
                  }}
                >
                  <UserPlus size={12} style={{ verticalAlign: 'middle', marginRight: 3 }} /> Добавить
                </button>
              </div>
            </div>
          </div>

          {/* Inline Employee Search Picker */}
          {pickerTarget && (
            <div className="ct-emp-picker">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <strong style={{ fontSize: 12.5 }}>
                  {pickerTarget === 'responsible' && 'Выберите исполнителя'}
                  {pickerTarget === 'accomplices' && 'Добавить соисполнителя'}
                  {pickerTarget === 'auditors' && 'Добавить наблюдателя'}
                </strong>
                <button className="msg-mini-btn" onClick={() => setPickerTarget(null)}>
                  <X size={12} />
                </button>
              </div>
              <div className="search-box" style={{ marginBottom: 8 }}>
                <Search size={14} />
                <input
                  className="search-input"
                  placeholder="Введите имя или фамилию сотрудника..."
                  value={empQuery}
                  onChange={(e) => setEmpQuery(e.target.value)}
                  autoFocus
                />
              </div>
              <div className="ct-emp-list">
                {empSearching ? (
                  <div style={{ padding: 10, fontSize: 12, color: 'var(--text-muted)', display: 'flex', gap: 6, alignItems: 'center' }}>
                    <Loader2 size={13} className="spin" /> Поиск...
                  </div>
                ) : empResults.length === 0 ? (
                  <div style={{ padding: 10, fontSize: 12, color: 'var(--text-muted)' }}>
                    Сотрудников не найдено
                  </div>
                ) : (
                  empResults.map((u) => (
                    <button
                      key={u.id}
                      type="button"
                      className="viewer-row"
                      style={{ padding: '6px 8px' }}
                      onClick={() => handleSelectEmployee(u)}
                    >
                      <Avatar
                        name={u.name}
                        url={u.avatar}
                        color={u.color}
                        size={28}
                        portalOrigin={portalOrigin}
                      />
                      <div className="org-person-text" style={{ flex: 1 }}>
                        <div className="org-person-name">{u.name}</div>
                        {u.work_position && <div className="org-person-pos">{u.work_position}</div>}
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>
          )}

          {/* Checklist & Tags */}
          <div className="create-task-two-col">
            <div>
              <label className="field-label">Чек-лист</label>
              {checklist.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 6 }}>
                  {checklist.map((item, idx) => (
                    <div key={idx} className="tc-check-row" style={{ fontSize: 12.5 }}>
                      <span style={{ flex: 1 }}>• {item}</span>
                      <button
                        type="button"
                        className="msg-mini-btn"
                        style={{ width: 20, height: 20 }}
                        onClick={() => setChecklist((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        <X size={11} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  className="text-input"
                  style={{ height: 32, fontSize: 12.5 }}
                  placeholder="Добавить пункт..."
                  value={checkDraft}
                  onChange={(e) => setCheckDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddChecklist();
                    }
                  }}
                />
                <button
                  type="button"
                  className="icon-btn"
                  style={{ height: 32 }}
                  onClick={handleAddChecklist}
                  disabled={!checkDraft.trim()}
                >
                  <Plus size={14} />
                </button>
              </div>
            </div>

            <div>
              <label className="field-label">
                <Tag size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                Теги
              </label>
              <div className="ct-chips-box" style={{ marginBottom: 6 }}>
                {tags.map((t) => (
                  <span key={t} className="tc-tag-pill">
                    <span>{t}</span>
                    <button
                      type="button"
                      className="tc-tag-x"
                      onClick={() => setTags((prev) => prev.filter((x) => x !== t))}
                    >
                      <X size={11} />
                    </button>
                  </span>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  className="text-input"
                  style={{ height: 32, fontSize: 12.5 }}
                  placeholder="Новый тег..."
                  value={tagDraft}
                  onChange={(e) => setTagDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddTag();
                    }
                  }}
                />
                <button
                  type="button"
                  className="icon-btn"
                  style={{ height: 32 }}
                  onClick={handleAddTag}
                  disabled={!tagDraft.trim()}
                >
                  <Plus size={14} />
                </button>
              </div>
            </div>
          </div>

          {/* Options */}
          <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', fontSize: 13 }}>
            <label className="checklist-item">
              <input
                type="checkbox"
                checked={taskControl}
                onChange={(e) => setTaskControl(e.target.checked)}
              />
              <span>Принять работу после завершения</span>
            </label>
            <label className="checklist-item">
              <input
                type="checkbox"
                checked={allowChangeDeadline}
                onChange={(e) => setAllowChangeDeadline(e.target.checked)}
              />
              <span>Разрешить исполнителю менять срок</span>
            </label>
          </div>

          {error && <div className="alert-error" style={{ marginTop: 0 }}>{error}</div>}

          {/* Footer Buttons */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
            <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Ctrl+Enter — создать</span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="icon-btn" onClick={onClose} disabled={submitting}>
                Отмена
              </button>
              <button
                className="send-btn"
                disabled={submitting || !title.trim()}
                onClick={() => void handleSubmit()}
              >
                {submitting ? (
                  <>
                    <Loader2 size={15} className="spin" /> Создаю...
                  </>
                ) : (
                  <>
                    <Plus size={16} /> Создать задачу
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
