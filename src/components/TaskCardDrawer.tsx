import React, { useEffect, useRef, useState } from 'react';
import {
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Flame,
  Folder,
  GitBranch,
  Link2,
  Paperclip,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Save,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import {
  addTaskChecklistItem,
  createSubtask,
  deleteTaskChecklistItem,
  getRelatedTasks,
  getSubtasks,
  getTaskAttachedFiles,
  getTaskDetail,
  getTaskStages,
  runTaskAction,
  toggleTaskChecklistItem,
  updateTaskFields,
} from '../services/bitrixApi';
import { formatFileSize, formatListDate } from '../services/bbcode';
import { openExternalUrl } from '../services/notifier';
import type { BitrixTask, TaskAttachedFile, TaskStage } from '../types/bitrix';
import { Avatar } from './Avatar';
import { MessageText } from './MessageText';

const DRAWER_WIDTH_KEY = 'b24alt_task_card_width';
const MIN_WIDTH = 340;
const DEFAULT_WIDTH = 440;

function readSavedWidth(): number {
  try {
    const n = Number(localStorage.getItem(DRAWER_WIDTH_KEY));
    if (n >= MIN_WIDTH && n <= 900) return n;
  } catch {
    // ignore
  }
  return DEFAULT_WIDTH;
}

function formatDateTimeFull(iso?: string | null): string {
  if (!iso) return 'Без срока';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('ru-RU', {
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function toDatetimeLocalValue(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(
    d.getMinutes()
  )}`;
}

function getFileExtBadge(filename: string): { ext: string; color: string } {
  const m = filename.match(/\.([a-zA-Z0-9]{1,5})$/);
  const ext = (m ? m[1] : 'FILE').toUpperCase();
  if (['XLS', 'XLSX', 'CSV'].includes(ext)) return { ext, color: '#16a34a' };
  if (['DOC', 'DOCX', 'RTF'].includes(ext)) return { ext, color: '#2563eb' };
  if (ext === 'PDF') return { ext, color: '#dc2626' };
  if (['PNG', 'JPG', 'JPEG', 'WEBP', 'GIF'].includes(ext)) return { ext, color: '#9333ea' };
  if (['ZIP', 'RAR', '7Z'].includes(ext)) return { ext, color: '#d97706' };
  return { ext, color: '#475569' };
}

interface TaskCardDrawerProps {
  task: BitrixTask;
  myUserId: string;
  portalOrigin: string;
  statusLabel: string;
  statusCls: string;
  overdue: boolean;
  onRefreshTask: () => Promise<void>;
  onOpenUserProfile?: (userId: number) => void;
  onOpenTask?: (taskId: string) => void;
  onClose: () => void;
}

export const TaskCardDrawer: React.FC<TaskCardDrawerProps> = ({
  task,
  myUserId,
  portalOrigin,
  statusLabel,
  statusCls,
  overdue,
  onRefreshTask,
  onOpenUserProfile,
  onOpenTask,
  onClose,
}) => {
  const [width, setWidth] = useState<number>(readSavedWidth);
  const [resizing, setResizing] = useState(false);
  const startXRef = useRef(0);
  const startWRef = useRef(width);

  const [files, setFiles] = useState<TaskAttachedFile[]>([]);
  const [filesExpanded, setFilesExpanded] = useState(false);
  const [stages, setStages] = useState<TaskStage[]>([]);
  const [subtasks, setSubtasks] = useState<BitrixTask[]>([]);
  const [relatedTasks, setRelatedTasks] = useState<BitrixTask[]>([]);
  const [parentTask, setParentTask] = useState<BitrixTask | null>(null);
  const [newSubtaskTitle, setNewSubtaskTitle] = useState('');
  const [showSubtaskInput, setShowSubtaskInput] = useState(false);
  const [showAllAuditors, setShowAllAuditors] = useState(false);
  const [descExpanded, setDescExpanded] = useState(false);

  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState(task.title);
  const [editDesc, setEditDesc] = useState(task.description || '');
  const [editingDeadline, setEditingDeadline] = useState(false);
  const [deadlineInput, setDeadlineInput] = useState(toDatetimeLocalValue(task.deadline));
  const [newCheckItem, setNewCheckItem] = useState('');
  const [newTag, setNewTag] = useState('');

  const [busy, setBusy] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [errMsg, setErrMsg] = useState('');

  const canEdit = Boolean(task.action?.edit);
  const canChangeDeadline = Boolean(task.action?.changeDeadline || task.action?.edit);
  const canAddChecklist = Boolean(task.checkListCanAdd || task.action?.checklistAddItems || canEdit);
  const isHighPriority = String(task.priority) === '2';

  useEffect(() => {
    setEditTitle(task.title);
    setEditDesc(task.description || '');
    setDeadlineInput(toDatetimeLocalValue(task.deadline));
    setEditing(false);
    setEditingDeadline(false);
    setErrMsg('');
  }, [task.id, task.title, task.description, task.deadline]);

  // Fetch attached files & project stages
  useEffect(() => {
    let cancelled = false;
    const ids = task.ufTaskWebdavFiles || [];
    if (ids.length > 0) {
      void getTaskAttachedFiles(ids).then((list) => {
        if (!cancelled) setFiles(list);
      });
    } else {
      setFiles([]);
    }

    const gid = Number(task.groupId || 0);
    if (gid >= 0) {
      void getTaskStages(gid).then((st) => {
        if (!cancelled) setStages(st);
      });
    } else {
      setStages([]);
    }

    void getSubtasks(task.id).then((list) => {
      if (!cancelled) setSubtasks(list);
    });
    void getRelatedTasks(task.id).then((list) => {
      if (!cancelled) setRelatedTasks(list);
    });
    const pid = Number(task.parentId || 0);
    if (pid > 0) {
      void getTaskDetail(String(pid)).then((pt) => {
        if (!cancelled) setParentTask(pt);
      });
    } else {
      setParentTask(null);
    }

    return () => {
      cancelled = true;
    };
  }, [task.id, task.groupId, task.parentId, task.ufTaskWebdavFiles?.join(',')]);

  // Resize drag handler
  useEffect(() => {
    if (!resizing) return;
    const onMove = (e: MouseEvent) => {
      const delta = startXRef.current - e.clientX;
      const maxW = Math.max(MIN_WIDTH + 80, Math.floor(window.innerWidth * 0.65));
      setWidth(Math.min(maxW, Math.max(MIN_WIDTH, startWRef.current + delta)));
    };
    const onUp = () => {
      setResizing(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [resizing]);

  useEffect(() => {
    try {
      localStorage.setItem(DRAWER_WIDTH_KEY, String(width));
    } catch {
      // ignore
    }
  }, [width]);

  const runSafe = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setErrMsg('');
    try {
      await fn();
      await onRefreshTask();
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEdit = async () => {
    const t = editTitle.trim();
    if (!t) return;
    await runSafe(async () => {
      await updateTaskFields(task.id, {
        TITLE: t,
        DESCRIPTION: editDesc,
      });
      setEditing(false);
    });
  };

  const handleTogglePriority = async () => {
    if (!canEdit) return;
    await runSafe(async () => {
      await updateTaskFields(task.id, {
        PRIORITY: isHighPriority ? '1' : '2',
      });
    });
  };

  const handleSaveDeadline = async (clear = false) => {
    await runSafe(async () => {
      await updateTaskFields(task.id, {
        DEADLINE: clear || !deadlineInput ? '' : new Date(deadlineInput).toISOString(),
      });
      setEditingDeadline(false);
    });
  };

  const handleStageChange = async (nextStageId: string) => {
    await runSafe(async () => {
      await updateTaskFields(task.id, { STAGE_ID: Number(nextStageId) });
    });
  };

  const handleAddChecklist = async () => {
    const title = newCheckItem.trim();
    if (!title) return;
    setNewCheckItem('');
    await runSafe(async () => {
      await addTaskChecklistItem(task.id, title);
    });
  };

  const handleAddTag = async () => {
    const tag = newTag.trim();
    if (!tag) return;
    const current = task.tags || [];
    if (current.includes(tag)) {
      setNewTag('');
      return;
    }
    setNewTag('');
    await runSafe(async () => {
      await updateTaskFields(task.id, { TAGS: [...current, tag] });
    });
  };

  const handleAddSubtask = async () => {
    const title = newSubtaskTitle.trim();
    if (!title) return;
    setNewSubtaskTitle('');
    await runSafe(async () => {
      await createSubtask(task, title, myUserId);
      const updated = await getSubtasks(task.id);
      setSubtasks(updated);
      setShowSubtaskInput(false);
    });
  };

  const handleRemoveTag = async (tagToRemove: string) => {
    const next = (task.tags || []).filter((t) => t !== tagToRemove);
    await runSafe(async () => {
      await updateTaskFields(task.id, { TAGS: next });
    });
  };

  const copyTaskId = () => {
    void navigator.clipboard?.writeText(String(task.id)).then(() => {
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 1400);
    });
  };

  const groupName =
    task.group && !Array.isArray(task.group) && task.group.name ? task.group.name : '';
  const accomplices = task.accomplicesData ? Object.values(task.accomplicesData) : [];
  const auditors = task.auditorsData ? Object.values(task.auditorsData) : [];
  const visibleAuditors = showAllAuditors ? auditors : auditors.slice(0, 4);
  const hiddenAuditors = Math.max(0, auditors.length - visibleAuditors.length);
  const checklist = Array.isArray(task.checklist) ? task.checklist : [];
  const doneChecklist = checklist.filter((c) => c.isComplete).length;
  const visibleFiles = filesExpanded ? files : files.slice(0, 4);
  const totalFilesBytes = files.reduce((s, f) => s + (f.size || 0), 0);
  const taskWebUrl = portalOrigin
    ? `${portalOrigin}/company/personal/user/${myUserId}/tasks/task/view/${task.id}/`
    : '';

  return (
    <aside className="task-card-drawer" style={{ width }}>
      <div
        className={`drawer-resizer${resizing ? ' active' : ''}`}
        onMouseDown={(e) => {
          e.preventDefault();
          startXRef.current = e.clientX;
          startWRef.current = width;
          setResizing(true);
        }}
        onDoubleClick={() => setWidth(DEFAULT_WIDTH)}
        title="Потяните, чтобы изменить ширину (двойной клик — сбросить)"
      />

      {/* Drawer Top Bar */}
      <div className="chat-header" style={{ minHeight: 54 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <h3 className="chat-header-title" style={{ fontSize: 14.5 }}>
            Карточка задачи
          </h3>
          <button
            className={`msg-mini-btn${isHighPriority ? ' flame-active' : ''}`}
            disabled={!canEdit || busy}
            onClick={() => void handleTogglePriority()}
            title={
              isHighPriority
                ? 'Важная задача (нажмите, чтобы снять приоритет)'
                : canEdit
                  ? 'Сделать важной задачей'
                  : 'Обычный приоритет'
            }
          >
            <Flame size={14} />
          </button>
        </div>

        <div className="chat-header-actions">
          {canEdit && !editing && (
            <button className="icon-btn" onClick={() => setEditing(true)}>
              <Pencil size={13} /> Изменить
            </button>
          )}
          {taskWebUrl && (
            <button
              className="icon-btn"
              onClick={() => void openExternalUrl(taskWebUrl)}
              title="Открыть в Bitrix24"
            >
              <ExternalLink size={14} />
            </button>
          )}
          <button className="icon-btn" onClick={onClose} title="Скрыть карточку">
            <X size={15} />
          </button>
        </div>
      </div>

      <div className="task-card-scroll">
        {errMsg && <div className="alert-error" style={{ marginTop: 0 }}>{errMsg}</div>}

        {/* Title + Description Block */}
        <div className="tc-section">
          {editing ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <input
                className="text-input"
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                placeholder="Название задачи"
              />
              <textarea
                className="composer-input"
                rows={5}
                style={{ maxHeight: 240, overflowY: 'auto' }}
                value={editDesc}
                onChange={(e) => setEditDesc(e.target.value)}
                placeholder="Описание задачи..."
              />
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                <button className="icon-btn" onClick={() => setEditing(false)}>
                  Отмена
                </button>
                <button
                  className="icon-btn primary"
                  disabled={busy || !editTitle.trim()}
                  onClick={() => void handleSaveEdit()}
                >
                  <Save size={13} /> Сохранить
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="tc-title">{task.title}</div>
              {task.description ? (
                <div className={`tc-desc${descExpanded ? ' expanded' : ''}`}>
                  <MessageText text={task.description} myUserId={myUserId} />
                </div>
              ) : (
                <div className="muted-empty" style={{ fontSize: 12.5, marginTop: 4 }}>
                  Описание не заполнено
                </div>
              )}
              {task.description && task.description.length > 220 && (
                <button
                  className="bb-context-link"
                  style={{ marginTop: 6, fontSize: 12 }}
                  onClick={() => setDescExpanded((v) => !v)}
                >
                  {descExpanded ? 'Свернуть описание' : 'Развернуть описание'}
                </button>
              )}
            </>
          )}

          {/* Permission-based status action buttons */}
          <div className="tc-actions-row">
            {task.action?.start && (
              <button
                className="icon-btn primary"
                disabled={busy}
                onClick={() => void runSafe(() => runTaskAction(task.id, 'start'))}
              >
                <Play size={13} /> В работу
              </button>
            )}
            {task.action?.pause && (
              <button
                className="icon-btn"
                disabled={busy}
                onClick={() => void runSafe(() => runTaskAction(task.id, 'pause'))}
              >
                <Pause size={13} /> Пауза
              </button>
            )}
            {task.action?.complete && (
              <button
                className="icon-btn"
                disabled={busy}
                onClick={() => void runSafe(() => runTaskAction(task.id, 'complete'))}
              >
                <CheckCircle2 size={13} /> Завершить
              </button>
            )}
            {task.action?.approve && (
              <button
                className="icon-btn primary"
                disabled={busy}
                onClick={() => void runSafe(() => runTaskAction(task.id, 'approve'))}
              >
                <Check size={13} /> Принять работу
              </button>
            )}
            {task.action?.disapprove && (
              <button
                className="icon-btn"
                disabled={busy}
                onClick={() => void runSafe(() => runTaskAction(task.id, 'disapprove'))}
              >
                <RotateCcw size={13} /> Доделать
              </button>
            )}
            {task.action?.renew && (
              <button
                className="icon-btn"
                disabled={busy}
                onClick={() => void runSafe(() => runTaskAction(task.id, 'renew'))}
              >
                <RotateCcw size={13} /> Возобновить
              </button>
            )}
            {task.action?.defer && (
              <button
                className="icon-btn"
                disabled={busy}
                onClick={() => void runSafe(() => runTaskAction(task.id, 'defer'))}
              >
                Отложить
              </button>
            )}
          </div>
        </div>

        {/* Main Meta Table (Creator, Responsible, Deadline, Status, Created Date / ID) */}
        <div className="tc-section tc-kv-grid">
          <div className="tc-kv-label">Постановщик</div>
          <div className="tc-kv-value">
            {task.creator?.name ? (
              <button
                type="button"
                className="tc-person-inline"
                onClick={() => {
                  const id = Number(task.creator?.id || task.createdBy);
                  if (id > 0) onOpenUserProfile?.(id);
                }}
              >
                <Avatar
                  name={task.creator.name}
                  url={task.creator.icon}
                  size={24}
                  portalOrigin={portalOrigin}
                />
                <span>{task.creator.name}</span>
              </button>
            ) : (
              '—'
            )}
          </div>

          <div className="tc-kv-label">Исполнитель</div>
          <div className="tc-kv-value">
            {task.responsible?.name ? (
              <button
                type="button"
                className="tc-person-inline"
                onClick={() => {
                  const id = Number(task.responsible?.id || task.responsibleId);
                  if (id > 0) onOpenUserProfile?.(id);
                }}
              >
                <Avatar
                  name={task.responsible.name}
                  url={task.responsible.icon}
                  size={24}
                  portalOrigin={portalOrigin}
                />
                <span>{task.responsible.name}</span>
              </button>
            ) : (
              '—'
            )}
          </div>

          <div className="tc-kv-label">Крайний срок</div>
          <div className="tc-kv-value">
            {editingDeadline ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <input
                  type="datetime-local"
                  className="text-input"
                  style={{ height: 32, fontSize: 12.5 }}
                  value={deadlineInput}
                  onChange={(e) => setDeadlineInput(e.target.value)}
                />
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    className="icon-btn primary"
                    style={{ height: 26, fontSize: 12 }}
                    disabled={busy}
                    onClick={() => void handleSaveDeadline(false)}
                  >
                    Сохранить
                  </button>
                  {task.deadline && (
                    <button
                      className="icon-btn danger"
                      style={{ height: 26, fontSize: 12 }}
                      disabled={busy}
                      onClick={() => void handleSaveDeadline(true)}
                    >
                      Убрать
                    </button>
                  )}
                  <button
                    className="icon-btn"
                    style={{ height: 26, fontSize: 12 }}
                    onClick={() => setEditingDeadline(false)}
                  >
                    Отмена
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Calendar size={14} style={{ color: overdue ? 'var(--danger)' : 'var(--accent)' }} />
                <span style={{ color: overdue ? 'var(--danger)' : undefined, fontWeight: overdue ? 600 : 400 }}>
                  {formatDateTimeFull(task.deadline)}
                </span>
                {canChangeDeadline && (
                  <button
                    className="msg-mini-btn"
                    style={{ width: 22, height: 22 }}
                    title="Изменить крайний срок"
                    onClick={() => setEditingDeadline(true)}
                  >
                    <Pencil size={11} />
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="tc-kv-label">Статус</div>
          <div className="tc-kv-value">
            <span className={`status-badge ${statusCls}`}>{statusLabel}</span>
            {overdue && (
              <span className="status-badge overdue" style={{ marginLeft: 6 }}>
                Просрочена
              </span>
            )}
          </div>

          <div className="tc-kv-label">Дата создания</div>
          <div className="tc-kv-value" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span>{task.createdDate ? formatDateTimeFull(task.createdDate) : '—'}</span>
            <span style={{ color: 'var(--text-muted)' }}>/</span>
            <button
              type="button"
              className="profile-copy-value"
              style={{ marginLeft: 0, fontSize: 12.5 }}
              onClick={copyTaskId}
              title="Скопировать ID задачи"
            >
              <span>ID: {task.id}</span>
              {copiedId ? <Check size={12} /> : <Copy size={12} />}
            </button>
          </div>
        </div>

        {/* Files Section */}
        {files.length > 0 && (
          <div className="tc-section">
            <div className="tc-section-head">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
                <Paperclip size={14} style={{ color: 'var(--accent)' }} /> Файлы: {files.length}
              </span>
              {totalFilesBytes > 0 && (
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  {formatFileSize(totalFilesBytes)}
                </span>
              )}
            </div>

            <div className="tc-files-grid">
              {visibleFiles.map((f) => {
                const badge = getFileExtBadge(f.name);
                return (
                  <button
                    key={f.id}
                    className="tc-file-tile"
                    title={`${f.name} (${formatFileSize(f.size)})`}
                    onClick={() => {
                      if (f.downloadUrl) void openExternalUrl(f.downloadUrl);
                    }}
                  >
                    <span className="tc-file-ext" style={{ backgroundColor: badge.color }}>
                      {badge.ext}
                    </span>
                    <span className="tc-file-name">{f.name}</span>
                    <Download size={12} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                  </button>
                );
              })}
            </div>

            {files.length > 4 && (
              <button
                className="bb-context-link"
                style={{ marginTop: 8, fontSize: 12 }}
                onClick={() => setFilesExpanded((v) => !v)}
              >
                {filesExpanded ? 'Свернуть' : `Показать все (${files.length})`}
              </button>
            )}
          </div>
        )}

        {/* Checklist Section */}
        {(checklist.length > 0 || canAddChecklist) && (
          <div className="tc-section">
            <div className="tc-section-head">
              <span style={{ fontWeight: 700 }}>
                Чек-лист {checklist.length > 0 ? `(${doneChecklist}/${checklist.length})` : ''}
              </span>
            </div>

            {checklist.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 8 }}>
                {checklist.map((item) => (
                  <div key={String(item.id)} className="tc-check-row">
                    <label className={`checklist-item${item.isComplete ? ' done' : ''}`} style={{ flex: 1 }}>
                      <input
                        type="checkbox"
                        checked={item.isComplete}
                        disabled={busy}
                        onChange={() =>
                          void runSafe(() =>
                            toggleTaskChecklistItem(task.id, item.id, !item.isComplete)
                          )
                        }
                      />
                      <span>{item.title}</span>
                    </label>
                    {canEdit && (
                      <button
                        className="msg-mini-btn tc-check-del"
                        title="Удалить пункт"
                        onClick={() =>
                          void runSafe(() => deleteTaskChecklistItem(task.id, item.id))
                        }
                      >
                        <Trash2 size={11} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}

            {canAddChecklist && (
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  className="text-input"
                  style={{ height: 32, fontSize: 12.5 }}
                  placeholder="+ Новый пункт чек-листа..."
                  value={newCheckItem}
                  onChange={(e) => setNewCheckItem(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleAddChecklist();
                    }
                  }}
                />
                <button
                  className="icon-btn"
                  style={{ height: 32 }}
                  disabled={busy || !newCheckItem.trim()}
                  onClick={() => void handleAddChecklist()}
                >
                  <Plus size={14} />
                </button>
              </div>
            )}
          </div>
        )}

        {/* Project & Stage Section */}
        {(groupName || stages.length > 0) && (
          <div className="tc-section tc-kv-grid">
            {groupName && (
              <>
                <div className="tc-kv-label">Проект</div>
                <div className="tc-kv-value" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Folder size={14} style={{ color: 'var(--accent)' }} />
                  <strong>{groupName}</strong>
                </div>
              </>
            )}

            {stages.length > 0 && (
              <>
                <div className="tc-kv-label">Стадия</div>
                <div className="tc-kv-value">
                  {canEdit ? (
                    <select
                      className="text-input"
                      style={{ height: 30, fontSize: 12.5, padding: '0 8px', width: 'auto', maxWidth: '100%' }}
                      value={String(task.stageId || '')}
                      disabled={busy}
                      onChange={(e) => void handleStageChange(e.target.value)}
                    >
                      {stages.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.title}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="status-badge">
                      {stages.find((s) => s.id === String(task.stageId))?.title || '—'}
                    </span>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* Accomplices & Auditors */}
        {(accomplices.length > 0 || auditors.length > 0) && (
          <div className="tc-section tc-kv-grid">
            {accomplices.length > 0 && (
              <>
                <div className="tc-kv-label">Соисполнители</div>
                <div className="tc-kv-value tc-people-col">
                  {accomplices.map((u) => (
                    <button
                      key={u.id}
                      type="button"
                      className="tc-person-inline"
                      onClick={() => onOpenUserProfile?.(Number(u.id))}
                    >
                      <Avatar name={u.name} url={u.icon} size={24} portalOrigin={portalOrigin} />
                      <span>{u.name}</span>
                    </button>
                  ))}
                </div>
              </>
            )}

            {auditors.length > 0 && (
              <>
                <div className="tc-kv-label">Наблюдатели</div>
                <div className="tc-kv-value tc-people-col">
                  {visibleAuditors.map((u) => (
                    <button
                      key={u.id}
                      type="button"
                      className="tc-person-inline"
                      onClick={() => onOpenUserProfile?.(Number(u.id))}
                    >
                      <Avatar name={u.name} url={u.icon} size={24} portalOrigin={portalOrigin} />
                      <span>{u.name}</span>
                    </button>
                  ))}
                  {hiddenAuditors > 0 && (
                    <button
                      className="bb-context-link"
                      style={{ fontSize: 12, textAlign: 'left' }}
                      onClick={() => setShowAllAuditors(true)}
                    >
                      и ещё {hiddenAuditors}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* Parent Task */}
        {parentTask && (
          <div className="tc-section">
            <div className="tc-section-head" style={{ marginBottom: 6 }}>
              <span style={{ fontWeight: 700, fontSize: 12.5, color: 'var(--text-muted)' }}>
                Родительская задача
              </span>
            </div>
            <button
              type="button"
              className="tc-subtask-row"
              onClick={() => onOpenTask?.(parentTask.id)}
            >
              <span className="tc-subtask-title">#{parentTask.id} {parentTask.title}</span>
            </button>
          </div>
        )}

        {/* Subtasks */}
        <div className="tc-section">
          <div className="tc-section-head">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
              <GitBranch size={14} style={{ color: 'var(--accent)' }} /> Подзадачи: {subtasks.length}
            </span>
            <button
              className="msg-mini-btn"
              title="Добавить подзадачу"
              onClick={() => setShowSubtaskInput((v) => !v)}
            >
              <Plus size={14} />
            </button>
          </div>

          {subtasks.length > 0 && (
            <div className="tc-subtasks-list">
              {subtasks.map((st) => {
                const stBadge =
                  String(st.status) === '5'
                    ? 'Завершена'
                    : String(st.status) === '6'
                      ? 'Отложена'
                      : st.deadline
                        ? formatListDate(st.deadline)
                        : 'Без срока';
                return (
                  <button
                    key={st.id}
                    type="button"
                    className="tc-subtask-row"
                    onClick={() => onOpenTask?.(st.id)}
                  >
                    <span className={`tc-subtask-title${String(st.status) === '5' ? ' done' : ''}`}>
                      {st.title}
                    </span>
                    {st.responsible?.name && (
                      <Avatar
                        name={st.responsible.name}
                        url={st.responsible.icon}
                        size={22}
                        portalOrigin={portalOrigin}
                      />
                    )}
                    <span className="kind-tag">{stBadge}</span>
                  </button>
                );
              })}
            </div>
          )}

          {showSubtaskInput && (
            <div style={{ display: 'flex', gap: 6, marginTop: subtasks.length > 0 ? 8 : 0 }}>
              <input
                className="text-input"
                style={{ height: 32, fontSize: 12.5 }}
                placeholder="Название новой подзадачи..."
                value={newSubtaskTitle}
                onChange={(e) => setNewSubtaskTitle(e.target.value)}
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleAddSubtask();
                  }
                }}
              />
              <button
                className="icon-btn primary"
                style={{ height: 32 }}
                disabled={busy || !newSubtaskTitle.trim()}
                onClick={() => void handleAddSubtask()}
              >
                Создать
              </button>
            </div>
          )}
        </div>

        {/* Related Tasks */}
        {relatedTasks.length > 0 && (
          <div className="tc-section">
            <div className="tc-section-head">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
                <Link2 size={14} style={{ color: 'var(--accent)' }} /> Связанные задачи: {relatedTasks.length}
              </span>
            </div>
            <div className="tc-subtasks-list">
              {relatedTasks.map((rt) => {
                const rtBadge =
                  String(rt.status) === '5'
                    ? 'Завершена'
                    : String(rt.status) === '6'
                      ? 'Отложена'
                      : rt.deadline
                        ? formatListDate(rt.deadline)
                        : 'Без срока';
                return (
                  <button
                    key={rt.id}
                    type="button"
                    className="tc-subtask-row"
                    onClick={() => onOpenTask?.(rt.id)}
                  >
                    <span className={`tc-subtask-title${String(rt.status) === '5' ? ' done' : ''}`}>
                      {rt.title}
                    </span>
                    {rt.responsible?.name && (
                      <Avatar
                        name={rt.responsible.name}
                        url={rt.responsible.icon}
                        size={22}
                        portalOrigin={portalOrigin}
                      />
                    )}
                    <span className="kind-tag">{rtBadge}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Tags */}
        {((task.tags && task.tags.length > 0) || canEdit) && (
          <div className="tc-section">
            <div className="tc-kv-label" style={{ marginBottom: 8, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Tag size={12} /> Теги
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              {(task.tags || []).map((tag) => (
                <span key={tag} className="tc-tag-pill">
                  <span>{tag}</span>
                  {canEdit && (
                    <button
                      type="button"
                      className="tc-tag-x"
                      onClick={() => void handleRemoveTag(tag)}
                      title="Удалить тег"
                    >
                      <X size={11} />
                    </button>
                  )}
                </span>
              ))}
              {canEdit && (
                <div style={{ display: 'inline-flex', gap: 4 }}>
                  <input
                    className="text-input"
                    style={{ height: 26, width: 110, fontSize: 12, padding: '0 8px' }}
                    placeholder="+ тег"
                    value={newTag}
                    onChange={(e) => setNewTag(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleAddTag();
                      }
                    }}
                  />
                  {newTag.trim() && (
                    <button
                      className="icon-btn"
                      style={{ height: 26, padding: '0 7px' }}
                      onClick={() => void handleAddTag()}
                    >
                      <Plus size={12} />
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
