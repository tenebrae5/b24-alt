import React, { useCallback, useEffect, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  ExternalLink,
  Flame,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  RotateCcw,
  Send,
  User,
} from 'lucide-react';
import {
  addLegacyTaskComment,
  getLegacyTaskComments,
  getTaskDetail,
  resolveTaskChatId,
  runTaskAction,
} from '../services/bitrixApi';
import { formatListDate, formatMessageTime } from '../services/bbcode';
import { cacheGet, cacheSet } from '../services/localCache';
import { openExternalUrl } from '../services/notifier';
import type { BitrixCounters, BitrixTask, LegacyTaskComment } from '../types/bitrix';
import { ChatView } from './ChatView';
import { MessageText } from './MessageText';
import { TaskCardDrawer } from './TaskCardDrawer';

interface TaskWorkspaceProps {
  taskSummary: BitrixTask;
  myUserId: string;
  portalOrigin: string;
  counters?: BitrixCounters;
  refreshSignal?: number;
  onTaskUpdated: () => void;
  onMarkedRead?: (dialogId: string) => void;
  onOpenUserProfile?: (userId: number) => void;
  onOpenTask?: (taskId: string) => void;
}

export function getTaskStatusInfo(status: string): { label: string; cls: string } {
  switch (String(status)) {
    case '2':
      return { label: 'Ждёт выполнения', cls: 'waiting' };
    case '3':
      return { label: 'Выполняется', cls: 'in-progress' };
    case '4':
      return { label: 'Ждёт контроля', cls: 'waiting' };
    case '5':
      return { label: 'Завершена', cls: 'completed' };
    case '6':
      return { label: 'Отложена', cls: '' };
    default:
      return { label: `Статус ${status}`, cls: '' };
  }
}

export function isTaskOverdue(task: BitrixTask): boolean {
  if (!task.deadline || String(task.status) === '5') return false;
  const dl = new Date(task.deadline).getTime();
  return !Number.isNaN(dl) && dl < Date.now();
}

export const TaskWorkspace: React.FC<TaskWorkspaceProps> = ({
  taskSummary,
  myUserId,
  portalOrigin,
  counters,
  refreshSignal,
  onTaskUpdated,
  onMarkedRead,
  onOpenUserProfile,
  onOpenTask,
}) => {
  const [detail, setDetail] = useState<BitrixTask>(taskSummary);
  const [chatId, setChatId] = useState<number | null>(
    taskSummary.chatId ? Number(taskSummary.chatId) : null
  );
  const [resolvingChat, setResolvingChat] = useState(true);
  const [legacyComments, setLegacyComments] = useState<LegacyTaskComment[]>([]);
  const [legacyDraft, setLegacyDraft] = useState('');
  const [cardOpen, setCardOpen] = useState<boolean>(() => window.innerWidth >= 1120);
  const [actionBusy, setActionBusy] = useState(false);

  const taskId = taskSummary.id;
  const loadTask = useCallback(async () => {
    const cached = await cacheGet<BitrixTask>(`task:${taskId}`);
    if (cached) {
      setDetail(cached);
      if (cached.chatId && Number(cached.chatId) > 0) {
        setChatId(Number(cached.chatId));
      }
    } else {
      setDetail(taskSummary);
    }

    setResolvingChat(true);
    try {
      const fresh = await getTaskDetail(taskId);
      if (fresh) {
        setDetail(fresh);
        void cacheSet(`task:${taskId}`, fresh);
      }
      const resolved = await resolveTaskChatId(taskId, fresh?.chatId ?? cached?.chatId);
      setChatId(resolved);
      if (!resolved) {
        const legacy = await getLegacyTaskComments(taskId);
        setLegacyComments(legacy);
      }
    } finally {
      setResolvingChat(false);
    }
  }, [taskId]);

  useEffect(() => {
    void loadTask();
  }, [loadTask]);

  const handleAction = async (action: 'start' | 'complete' | 'renew' | 'pause') => {
    if (actionBusy) return;
    setActionBusy(true);
    try {
      await runTaskAction(detail.id, action);
      await loadTask();
      onTaskUpdated();
    } finally {
      setActionBusy(false);
    }
  };

  const handleSendLegacy = async () => {
    const txt = legacyDraft.trim();
    if (!txt) return;
    setLegacyDraft('');
    await addLegacyTaskComment(detail.id, txt);
    const updated = await getLegacyTaskComments(detail.id);
    setLegacyComments(updated);
  };

  const statusInfo = getTaskStatusInfo(detail.status);
  const overdue = isTaskOverdue(detail);
  const isHighPriority = String(detail.priority) === '2';
  const taskWebUrl = portalOrigin
    ? `${portalOrigin}/company/personal/user/${myUserId}/tasks/task/view/${detail.id}/`
    : '';
  const groupName =
    detail.group && !Array.isArray(detail.group) && detail.group.name ? detail.group.name : '';

  return (
    <div className="task-split-shell">
      <div className="task-workspace">
        <div className="task-header-card">
          <div className="task-header-top">
            <div style={{ minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 5, flexWrap: 'wrap' }}>
                <span className="kind-tag">#{detail.id}</span>
                {isHighPriority && (
                  <span className="status-badge overdue" title="Важная задача">
                    <Flame size={12} /> Важная
                  </span>
                )}
                <span className={`status-badge ${statusInfo.cls}`}>{statusInfo.label}</span>
                {overdue && <span className="status-badge overdue">Просрочена</span>}
                {groupName && <span className="kind-tag">{groupName}</span>}
              </div>
              <h2 className="task-title">{detail.title}</h2>
            </div>

            <div className="chat-header-actions">
              {(detail.action ? detail.action.start : String(detail.status) !== '3' && String(detail.status) !== '5') && (
                <button
                  className="icon-btn primary"
                  disabled={actionBusy}
                  onClick={() => void handleAction('start')}
                >
                  <Play size={14} /> В работу
                </button>
              )}
              {(detail.action ? detail.action.pause : String(detail.status) === '3') && (
                <button
                  className="icon-btn"
                  disabled={actionBusy}
                  onClick={() => void handleAction('pause')}
                >
                  <Pause size={14} /> Пауза
                </button>
              )}
              {(detail.action ? detail.action.complete : String(detail.status) !== '5') && (
                <button
                  className="icon-btn"
                  disabled={actionBusy}
                  onClick={() => void handleAction('complete')}
                >
                  <CheckCircle2 size={14} /> Завершить
                </button>
              )}
              {(detail.action ? detail.action.renew : String(detail.status) === '5') && (
                <button
                  className="icon-btn"
                  disabled={actionBusy}
                  onClick={() => void handleAction('renew')}
                >
                  <RotateCcw size={14} /> Возобновить
                </button>
              )}

              <button
                className={`icon-btn${cardOpen ? ' primary' : ''}`}
                onClick={() => setCardOpen((v) => !v)}
                title={cardOpen ? 'Скрыть карточку задачи' : 'Открыть карточку задачи'}
              >
                {cardOpen ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
                <span>Карточка</span>
              </button>

              {taskWebUrl && (
                <button
                  className="icon-btn"
                  onClick={() => void openExternalUrl(taskWebUrl)}
                  title="Открыть задачу в Bitrix24"
                >
                  <ExternalLink size={14} />
                </button>
              )}
            </div>
          </div>

          <div className="task-meta-grid">
            {detail.responsible?.name && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <User size={13} /> Исполнитель:{' '}
                <button
                  type="button"
                  className="bb-context-link"
                  style={{ fontWeight: 600 }}
                  onClick={() => {
                    const id = Number(detail.responsible?.id || detail.responsibleId);
                    if (id > 0) onOpenUserProfile?.(id);
                  }}
                >
                  {detail.responsible.name}
                </button>
              </span>
            )}
            {detail.creator?.name && (
              <span>
                Постановщик:{' '}
                <button
                  type="button"
                  className="bb-context-link"
                  style={{ fontWeight: 600 }}
                  onClick={() => {
                    const id = Number(detail.creator?.id || detail.createdBy);
                    if (id > 0) onOpenUserProfile?.(id);
                  }}
                >
                  {detail.creator.name}
                </button>
              </span>
            )}
            {detail.deadline && (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  color: overdue ? 'var(--danger)' : undefined,
                }}
              >
                <Calendar size={13} /> Крайний срок: <strong>{formatListDate(detail.deadline)}</strong>
              </span>
            )}
          </div>
        </div>

        {/* Integrated Task Chat */}
        <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
          {chatId ? (
            <ChatView
              dialogId={`chat${chatId}`}
              title={`Чат задачи #${detail.id}`}
              myUserId={myUserId}
              portalOrigin={portalOrigin}
              counters={counters}
              refreshSignal={refreshSignal}
              hideHeader
              supportsThreads={false}
              onOpenUserProfile={onOpenUserProfile}
              onOpenTask={onOpenTask}
              onMarkedRead={onMarkedRead}
            />
          ) : resolvingChat ? (
            <div className="empty-stage">Подключаю чат задачи...</div>
          ) : (
            <div className="chat-pane">
              <div className="messages-scroll">
                {legacyComments.length === 0 ? (
                  <div className="list-empty">Комментариев в задаче пока нет.</div>
                ) : (
                  legacyComments.map((c) => (
                    <div
                      key={c.ID}
                      className={`msg-row${String(c.AUTHOR_ID) === String(myUserId) ? ' own' : ''}`}
                    >
                      <div className="msg-bubble">
                        <div className="msg-author">{c.AUTHOR_NAME}</div>
                        <MessageText text={c.POST_MESSAGE} myUserId={myUserId} onOpenTask={onOpenTask} />
                        <div className="msg-meta">{formatMessageTime(c.POST_DATE)}</div>
                      </div>
                    </div>
                  ))
                )}
              </div>
              <div className="composer-wrap">
                <div className="composer-bar">
                  <textarea
                    className="composer-input"
                    rows={1}
                    placeholder="Написать комментарий к задаче..."
                    value={legacyDraft}
                    onChange={(e) => setLegacyDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void handleSendLegacy();
                      }
                    }}
                  />
                  <button
                    className="send-btn"
                    disabled={!legacyDraft.trim()}
                    onClick={() => void handleSendLegacy()}
                  >
                    <Send size={15} />
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {cardOpen && (
        <TaskCardDrawer
          task={detail}
          myUserId={myUserId}
          portalOrigin={portalOrigin}
          statusLabel={statusInfo.label}
          statusCls={statusInfo.cls}
          overdue={overdue}
          onRefreshTask={async () => {
            await loadTask();
            onTaskUpdated();
          }}
          onOpenUserProfile={onOpenUserProfile}
          onOpenTask={onOpenTask}
          onClose={() => setCardOpen(false)}
        />
      )}
    </div>
  );
};
