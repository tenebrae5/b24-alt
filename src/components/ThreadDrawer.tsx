import React, { useEffect, useRef, useState } from 'react';
import { Bell, BellOff, X } from 'lucide-react';
import { subscribeCommentThread } from '../services/bitrixApi';
import type { BitrixCounters } from '../types/bitrix';
import { ChatView, type ActiveThreadTarget } from './ChatView';
import { MessageText } from './MessageText';

const WIDTH_STORAGE_KEY = 'b24alt_thread_drawer_width';
const MIN_WIDTH = 320;
const DEFAULT_WIDTH = 440;

function readSavedWidth(): number {
  try {
    const raw = Number(localStorage.getItem(WIDTH_STORAGE_KEY));
    if (raw >= MIN_WIDTH && raw <= 1200) return raw;
  } catch {
    // ignore
  }
  return DEFAULT_WIDTH;
}

interface ThreadDrawerProps {
  thread: ActiveThreadTarget;
  myUserId: string;
  portalOrigin: string;
  counters?: BitrixCounters;
  refreshSignal?: number;
  onNavigateInternal?: (dialogId: string, messageId?: number, fallbackTitle?: string) => void;
  onOpenUserProfile?: (userId: number) => void;
  onOpenTask?: (taskId: string) => void;
  onClose: () => void;
  onMarkedRead?: (dialogId: string) => void;
}

export const ThreadDrawer: React.FC<ThreadDrawerProps> = ({
  thread,
  myUserId,
  portalOrigin,
  counters,
  refreshSignal,
  onNavigateInternal,
  onOpenUserProfile,
  onOpenTask,
  onClose,
  onMarkedRead,
}) => {
  const [subscribed, setSubscribed] = useState(
    thread.threadInfo.isUserSubscribed !== false
  );
  const [subBusy, setSubBusy] = useState(false);
  const [width, setWidth] = useState<number>(readSavedWidth);
  const [resizing, setResizing] = useState(false);
  const drawerRef = useRef<HTMLElement | null>(null);
  const startXRef = useRef(0);
  const startWidthRef = useRef(width);

  useEffect(() => {
    setSubscribed(thread.threadInfo.isUserSubscribed !== false);
  }, [thread.parentMessage.id, thread.threadInfo.isUserSubscribed]);

  useEffect(() => {
    if (!resizing) return;

    const onMouseMove = (e: MouseEvent) => {
      const delta = startXRef.current - e.clientX;
      const parentW = drawerRef.current?.parentElement?.clientWidth || window.innerWidth;
      const maxWidth = Math.max(MIN_WIDTH + 80, parentW - 40);
      const next = Math.min(maxWidth, Math.max(MIN_WIDTH, startWidthRef.current + delta));
      setWidth(next);
    };

    const onMouseUp = () => {
      setResizing(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };

    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [resizing]);

  useEffect(() => {
    try {
      localStorage.setItem(WIDTH_STORAGE_KEY, String(width));
    } catch {
      // ignore
    }
  }, [width]);

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    startXRef.current = e.clientX;
    startWidthRef.current = width;
    setResizing(true);
  };

  const toggleSub = async () => {
    if (subBusy) return;
    setSubBusy(true);
    try {
      await subscribeCommentThread(thread.parentMessage.id, !subscribed);
      setSubscribed(!subscribed);
    } catch {
      // non-fatal
    } finally {
      setSubBusy(false);
    }
  };

  return (
    <aside ref={drawerRef} className="thread-drawer" style={{ width }}>
      <div
        className={`drawer-resizer${resizing ? ' active' : ''}`}
        onMouseDown={startResize}
        onDoubleClick={() => setWidth(DEFAULT_WIDTH)}
        title="Потяните, чтобы изменить ширину (двойной клик — сбросить)"
      />

      <div className="chat-header" style={{ minHeight: 54 }}>
        <div style={{ minWidth: 0 }}>
          <h3 className="chat-header-title" style={{ fontSize: 14 }}>
            Комментарии к сообщению
          </h3>
          <div className="chat-header-sub">Автор: {thread.parentAuthorName}</div>
        </div>
        <div className="chat-header-actions">
          <button
            className="icon-btn"
            onClick={() => void toggleSub()}
            disabled={subBusy}
            title={subscribed ? 'Отписаться от ветки' : 'Подписаться на ветку'}
          >
            {subscribed ? <Bell size={14} /> : <BellOff size={14} />}
          </button>
          <button className="icon-btn" onClick={onClose} title="Закрыть">
            <X size={15} />
          </button>
        </div>
      </div>

      <div className="thread-parent-card">
        <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--accent)', marginBottom: 4 }}>
          {thread.parentAuthorName}
        </div>
        <MessageText text={thread.parentMessage.text} myUserId={myUserId} />
      </div>

      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        <ChatView
          dialogId={thread.threadInfo.dialogId}
          title="Комментарии"
          myUserId={myUserId}
          portalOrigin={portalOrigin}
          counters={counters}
          refreshSignal={refreshSignal}
          hideHeader
          supportsThreads={false}
          onNavigateInternal={onNavigateInternal}
          onOpenUserProfile={onOpenUserProfile}
          onOpenTask={onOpenTask}
          onMarkedRead={onMarkedRead}
        />
      </div>
    </aside>
  );
};
