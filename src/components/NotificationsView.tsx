import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Bell, Check, CheckCheck, Loader2, RefreshCw, Search, Trash2 } from 'lucide-react';
import {
  deleteNotification,
  getNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from '../services/bitrixApi';
import { formatListDate, stripBbCode } from '../services/bbcode';
import type { BitrixNotification, ChatUser } from '../types/bitrix';
import { AttachCard } from './AttachCard';
import { Avatar } from './Avatar';
import { MessageText } from './MessageText';

interface NotificationsViewProps {
  myUserId: string;
  portalOrigin: string;
  refreshSignal: number;
  onUnreadChanged: () => void;
  onOpenUserProfile: (userId: number) => void;
  onNavigateInternal: (dialogId: string, messageId?: number, fallbackTitle?: string) => void;
  onOpenTask: (taskId: string) => void;
}

const MODULE_LABELS: Record<string, string> = {
  tasks: 'Задачи',
  im: 'Чат',
  calendar: 'Календарь',
  disk: 'Диск',
  bizproc: 'Бизнес-процессы',
  socialnetwork: 'Группы',
  blog: 'Лента',
  crm: 'CRM',
  timeman: 'Учёт времени',
  main: 'Система',
};

function extractTaskId(text: string): string | null {
  const m = text.match(/\/tasks\/task\/view\/(\d+)/i);
  return m ? m[1] : null;
}

type ResolvedNotifyTarget =
  | { kind: 'task'; taskId: string }
  | { kind: 'dialog'; dialogId: string; messageId?: number }
  | null;

function resolveNotificationTarget(n: BitrixNotification): ResolvedNotifyTarget {
  const text = n.text || '';
  const tag = n.notify_tag || '';
  const attachJson = Array.isArray(n.params?.ATTACH) ? JSON.stringify(n.params.ATTACH) : '';
  const combined = `${text}\n${attachJson}`;

  // 1. Direct task link in text/attach or TASKS tag
  const taskIdFromUrl = extractTaskId(combined);
  if (taskIdFromUrl) return { kind: 'task', taskId: taskIdFromUrl };
  const taskTagMatch = tag.match(/TASKS\|(?:TASK|COMMENT)\|(\d+)/i);
  if (taskTagMatch) return { kind: 'task', taskId: taskTagMatch[1] };

  // 2. Explicit [CONTEXT=chat123/456], [CHAT=123], or IM_DIALOG=chat123 link
  const ctxMatch = combined.match(/\[CONTEXT=(chat\d+|\d+)(?:\/(\d+))?\]/i);
  if (ctxMatch) {
    return {
      kind: 'dialog',
      dialogId: ctxMatch[1],
      messageId: ctxMatch[2] ? Number(ctxMatch[2]) : undefined,
    };
  }
  const chatTagBb = combined.match(/\[CHAT=(\d+)\]/i);
  if (chatTagBb) {
    return { kind: 'dialog', dialogId: `chat${chatTagBb[1]}` };
  }
  const imDialogUrl = combined.match(/IM_DIALOG=(chat\d+|\d+)/i);
  if (imDialogUrl) {
    const msgMatch = combined.match(/IM_MESSAGE=(\d+)/i);
    return {
      kind: 'dialog',
      dialogId: imDialogUrl[1],
      messageId: msgMatch ? Number(msgMatch[1]) : undefined,
    };
  }

  // 3. Bitrix IM notify_tag formats like IM|CHAT|1234, IM|MENTION|chat1234|567, IM|LIKE|chat1234|567, IM|MESS|123
  const imChatTag = tag.match(/IM\|[^|]*\|chat(\d+)(?:\|(\d+))?/i);
  if (imChatTag) {
    return {
      kind: 'dialog',
      dialogId: `chat${imChatTag[1]}`,
      messageId: imChatTag[2] ? Number(imChatTag[2]) : undefined,
    };
  }
  const imChatNumeric = tag.match(/IM\|CHAT\|(\d+)/i);
  if (imChatNumeric) {
    return { kind: 'dialog', dialogId: `chat${imChatNumeric[1]}` };
  }

  // 4. Fallback for IM notifications from a colleague (e.g. reaction/mention in 1-on-1 dialog)
  if (n.notify_module === 'im' && n.author_id > 0) {
    return { kind: 'dialog', dialogId: String(n.author_id) };
  }

  return null;
}

export const NotificationsView: React.FC<NotificationsViewProps> = ({
  myUserId,
  portalOrigin,
  refreshSignal,
  onUnreadChanged,
  onOpenUserProfile,
  onNavigateInternal,
  onOpenTask,
}) => {
  const [items, setItems] = useState<BitrixNotification[]>([]);
  const [users, setUsers] = useState<Record<number, ChatUser>>({});
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [filterMode, setFilterMode] = useState<'all' | 'unread'>('all');
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');

  const fetchFirstPage = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
      setError('');
    }
    try {
      const data = await getNotifications({ limit: 35 });
      setItems(data.notifications);
      setUsers((prev) => ({ ...prev, ...data.users }));
      setHasMore(data.notifications.length >= 35);
    } catch (err) {
      if (!silent) setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchFirstPage(false);
  }, [fetchFirstPage]);

  useEffect(() => {
    if (refreshSignal > 0) {
      void fetchFirstPage(true);
    }
  }, [refreshSignal, fetchFirstPage]);

  const handleLoadMore = async () => {
    const oldest = items[items.length - 1];
    if (!oldest || loadingMore) return;
    setLoadingMore(true);
    try {
      const data = await getNotifications({ lastId: oldest.id, limit: 35 });
      setUsers((prev) => ({ ...prev, ...data.users }));
      setHasMore(data.notifications.length >= 35);
      setItems((prev) => {
        const seen = new Set(prev.map((n) => n.id));
        const extra = data.notifications.filter((n) => !seen.has(n.id));
        return [...prev, ...extra];
      });
    } finally {
      setLoadingMore(false);
    }
  };

  const handleMarkRead = async (id: number) => {
    setItems((prev) =>
      prev.map((n) => (n.id === id ? { ...n, notify_read: 'Y' } : n))
    );
    try {
      await markNotificationRead(id);
      onUnreadChanged();
    } catch {
      void fetchFirstPage(true);
    }
  };

  const handleMarkAllRead = async () => {
    setItems((prev) => prev.map((n) => ({ ...n, notify_read: 'Y' })));
    try {
      await markAllNotificationsRead();
      onUnreadChanged();
    } catch {
      void fetchFirstPage(true);
    }
  };

  const handleDelete = async (id: number) => {
    setItems((prev) => prev.filter((n) => n.id !== id));
    try {
      await deleteNotification(id);
      onUnreadChanged();
    } catch {
      void fetchFirstPage(true);
    }
  };

  const unreadCount = useMemo(
    () => items.filter((n) => n.notify_read !== 'Y').length,
    [items]
  );

  const visibleItems = useMemo(() => {
    let base = filterMode === 'unread' ? items.filter((n) => n.notify_read !== 'Y') : items;
    const q = search.trim().toLowerCase();
    if (!q) return base;
    return base.filter((n) => {
      const author = users[n.author_id]?.name || '';
      const plain = stripBbCode(n.text || '');
      return (
        plain.toLowerCase().includes(q) ||
        author.toLowerCase().includes(q) ||
        (n.notify_title || '').toLowerCase().includes(q)
      );
    });
  }, [items, filterMode, search, users]);

  return (
    <div className="notifications-page">
      <div className="notifications-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Bell size={20} style={{ color: 'var(--accent)' }} />
          <h2 style={{ margin: 0, fontSize: 18 }}>Уведомления</h2>
          {unreadCount > 0 && <span className="unread-pill">{unreadCount}</span>}
        </div>

        <div className="chat-header-actions">
          <div className="filter-pills" style={{ paddingBottom: 0 }}>
            <button
              className={`filter-pill${filterMode === 'all' ? ' active' : ''}`}
              onClick={() => setFilterMode('all')}
            >
              Все
            </button>
            <button
              className={`filter-pill${filterMode === 'unread' ? ' active' : ''}`}
              onClick={() => setFilterMode('unread')}
            >
              Непрочитанные{unreadCount > 0 ? ` (${unreadCount})` : ''}
            </button>
          </div>

          {unreadCount > 0 && (
            <button className="icon-btn" onClick={() => void handleMarkAllRead()}>
              <CheckCheck size={14} /> Прочитать все
            </button>
          )}
          <button
            className="icon-btn"
            onClick={() => void fetchFirstPage(false)}
            title="Обновить уведомления"
          >
            <RefreshCw size={14} />
          </button>
        </div>
      </div>

      <div className="notifications-search-bar">
        <div className="search-box" style={{ maxWidth: 420 }}>
          <Search size={14} />
          <input
            className="search-input"
            placeholder="Поиск по уведомлениям..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      {error && (
        <div className="alert-error" style={{ margin: '10px 24px 0' }}>
          {error}
        </div>
      )}

      <div className="notifications-list">
        {loading && items.length === 0 ? (
          <div className="list-empty" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
            <Loader2 size={16} className="spin" /> Загружаю уведомления...
          </div>
        ) : visibleItems.length === 0 ? (
          <div className="list-empty">
            {filterMode === 'unread' ? 'Все уведомления прочитаны!' : 'Уведомлений пока нет.'}
          </div>
        ) : (
          <>
            {visibleItems.map((n) => {
              const isUnread = n.notify_read !== 'Y';
              const author = n.author_id > 0 ? users[n.author_id] : null;
              const authorName = author?.name || n.notify_title || 'Bitrix24';
              const moduleLabel =
                (n.notify_module && MODULE_LABELS[n.notify_module]) || n.notify_module || '';
              const target = resolveNotificationTarget(n);

              const openNotifyTarget = () => {
                if (!target) return;
                if (isUnread) void handleMarkRead(n.id);
                if (target.kind === 'task') {
                  onOpenTask(target.taskId);
                } else {
                  onNavigateInternal(target.dialogId, target.messageId, authorName);
                }
              };

              return (
                <div
                  key={n.id}
                  className={`notify-card${isUnread ? ' unread' : ''}${target ? ' clickable' : ''}`}
                  onClick={(e) => {
                    if (!target) return;
                    const el = e.target as HTMLElement | null;
                    if (el?.closest('button, a, .clickable-user')) return;
                    openNotifyTarget();
                  }}
                >
                  <div
                    className={n.author_id > 0 ? 'clickable-user' : undefined}
                    onClick={() => {
                      if (n.author_id > 0) onOpenUserProfile(n.author_id);
                    }}
                  >
                    <Avatar
                      name={authorName}
                      url={author?.avatar}
                      color={author?.color}
                      size={38}
                      portalOrigin={portalOrigin}
                    />
                  </div>

                  <div className="notify-card-body">
                    <div className="notify-card-top">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                        {isUnread && <span className="notify-unread-dot" />}
                        <strong
                          className={n.author_id > 0 ? 'clickable-user' : undefined}
                          onClick={() => {
                            if (n.author_id > 0) onOpenUserProfile(n.author_id);
                          }}
                        >
                          {authorName}
                        </strong>
                        {moduleLabel && <span className="kind-tag">{moduleLabel}</span>}
                      </div>
                      <span className="chat-row-time">{formatListDate(n.date)}</span>
                    </div>

                    <MessageText
                      text={n.text}
                      myUserId={myUserId}
                      onNavigateContext={(did, mid) => onNavigateInternal(did, mid)}
                      onNavigateUser={(uid) => onOpenUserProfile(Number(uid))}
                      onOpenTask={onOpenTask}
                    />

                    {Array.isArray(n.params?.ATTACH) && n.params.ATTACH.length > 0 && (
                      <AttachCard
                        attaches={n.params.ATTACH}
                        myUserId={myUserId}
                        portalOrigin={portalOrigin}
                        onNavigateContext={(did, mid) => onNavigateInternal(did, mid)}
                        onNavigateUser={(uid) => onOpenUserProfile(Number(uid))}
                        onOpenTask={onOpenTask}
                      />
                    )}

                    <div className="notify-card-actions">
                      {target && (
                        <button
                          className="icon-btn"
                          style={{ height: 26, fontSize: 12 }}
                          onClick={openNotifyTarget}
                        >
                          {target.kind === 'task'
                            ? `Открыть задачу #${target.taskId}`
                            : 'Перейти в чат'}
                        </button>
                      )}
                      {isUnread && (
                        <button
                          className="icon-btn"
                          style={{ height: 26, fontSize: 12 }}
                          onClick={() => void handleMarkRead(n.id)}
                        >
                          <Check size={13} /> Прочитано
                        </button>
                      )}
                      <button
                        className="icon-btn danger"
                        style={{ height: 26, padding: '0 8px' }}
                        title="Удалить уведомление"
                        onClick={() => void handleDelete(n.id)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}

            {hasMore && (
              <button
                className="load-older-btn"
                style={{ marginTop: 8 }}
                disabled={loadingMore}
                onClick={() => void handleLoadMore()}
              >
                {loadingMore ? 'Загрузка...' : 'Загрузить более ранние уведомления'}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
};
