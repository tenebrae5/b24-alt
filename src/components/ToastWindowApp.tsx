import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Bell, CheckSquare, MessageCircle, MessageSquare, X } from 'lucide-react';
import type { NotificationTarget } from '../services/notifier';

interface ToastPopupItem {
  id: number;
  title: string;
  body: string;
  timeText: string;
  arrivalInputTick: number;
  target?: NotificationTarget | null;
}

interface ToastQueueSnapshot {
  items: ToastPopupItem[];
  theme: string;
}

interface SystemIdleInfo {
  idleMs: number;
  lastInputTick: number;
}

const AUTO_DISMISS_MS = 6500;
const TICK_MS = 250;
const ACTIVE_IDLE_THRESHOLD_MS = 8000;

function getBadgeStyle(kind?: NotificationTarget['kind']): {
  bg: string;
  icon: React.ReactNode;
} {
  switch (kind) {
    case 'task':
      return {
        bg: 'linear-gradient(135deg, #0ea5e9, #2563eb)',
        icon: <CheckSquare size={17} />,
      };
    case 'comment':
      return {
        bg: 'linear-gradient(135deg, #8b5cf6, #6366f1)',
        icon: <MessageSquare size={17} />,
      };
    case 'notify':
      return {
        bg: 'linear-gradient(135deg, #f59e0b, #ef4444)',
        icon: <Bell size={17} />,
      };
    default:
      return {
        bg: 'linear-gradient(135deg, #2563eb, #06b6d4)',
        icon: <MessageCircle size={17} />,
      };
  }
}

export const ToastWindowApp: React.FC = () => {
  const [items, setItems] = useState<ToastPopupItem[]>([]);
  const [theme, setTheme] = useState<string>('dark');
  const [hoveredId, setHoveredId] = useState<number | null>(null);
  const [progressById, setProgressById] = useState<Record<number, number>>({});

  // Remaining auto-dismiss milliseconds per toast id
  const remainingRef = useRef<Map<number, number>>(new Map());
  // Whether user has moved mouse/keyboard at least once since toast arrived
  const awakenedRef = useRef<Set<number>>(new Set());
  const hoveredIdRef = useRef<number | null>(null);
  const itemsRef = useRef<ToastPopupItem[]>([]);

  hoveredIdRef.current = hoveredId;
  itemsRef.current = items;

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme || 'dark');
  }, [theme]);

  useEffect(() => {
    const applySnapshot = (snap: ToastQueueSnapshot) => {
      setTheme(snap.theme || 'dark');
      const nextItems = Array.isArray(snap.items) ? snap.items : [];
      const activeIds = new Set(nextItems.map((i) => i.id));
      for (const id of [...remainingRef.current.keys()]) {
        if (!activeIds.has(id)) {
          remainingRef.current.delete(id);
          awakenedRef.current.delete(id);
        }
      }
      for (const item of nextItems) {
        if (!remainingRef.current.has(item.id)) {
          remainingRef.current.set(item.id, AUTO_DISMISS_MS);
        }
      }
      setItems(nextItems);
    };

    void invoke<ToastQueueSnapshot>('get_toast_queue')
      .then(applySnapshot)
      .catch(() => {});

    let unlisten: (() => void) | null = null;
    void listen<ToastQueueSnapshot>('toast-queue-updated', (event) => {
      if (event.payload) applySnapshot(event.payload);
    }).then((fn) => {
      unlisten = fn;
    });

    return () => {
      unlisten?.();
    };
  }, []);

  // Telegram-style idle-aware auto-dismiss loop:
  // Timer ONLY counts down once user actually moves mouse / presses a key AFTER notification arrived,
  // and pauses while hovering or if user steps away again!
  useEffect(() => {
    if (items.length === 0) return;
    let cancelled = false;
    let busy = false;

    const timer = window.setInterval(() => {
      if (cancelled || busy || itemsRef.current.length === 0) return;
      busy = true;
      void invoke<SystemIdleInfo>('get_system_idle_info')
        .then((idle) => {
          if (cancelled) return;
          const nextProgress: Record<number, number> = {};
          const toDismiss: number[] = [];

          for (const item of itemsRef.current) {
            // Did the user move mouse / press any key after this toast arrived?
            if (idle.lastInputTick !== item.arrivalInputTick) {
              awakenedRef.current.add(item.id);
            }

            const isAwakened = awakenedRef.current.has(item.id);
            const isHovered = hoveredIdRef.current === item.id;
            const userActiveNow = idle.idleMs < ACTIVE_IDLE_THRESHOLD_MS;

            let rem = remainingRef.current.get(item.id) ?? AUTO_DISMISS_MS;
            if (isAwakened && userActiveNow && !isHovered) {
              rem = Math.max(0, rem - TICK_MS);
              remainingRef.current.set(item.id, rem);
              if (rem <= 0) {
                toDismiss.push(item.id);
              }
            }
            nextProgress[item.id] = isAwakened ? rem / AUTO_DISMISS_MS : 1;
          }

          setProgressById(nextProgress);

          for (const id of toDismiss) {
            remainingRef.current.delete(id);
            awakenedRef.current.delete(id);
            void invoke('dismiss_toast', { id }).catch(() => {});
          }
        })
        .catch(() => {})
        .finally(() => {
          busy = false;
        });
    }, TICK_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [items.length]);

  const handleActivate = (id: number) => {
    void invoke('activate_toast', { id }).catch(() => {});
  };

  const handleDismiss = (e: React.MouseEvent, id: number) => {
    e.stopPropagation();
    void invoke('dismiss_toast', { id }).catch(() => {});
  };

  const handleDismissAll = () => {
    void invoke('dismiss_all_toasts').catch(() => {});
  };

  if (items.length === 0) return null;

  return (
    <div className="toast-overlay-root">
      {items.length >= 2 && (
        <div className="toast-overlay-top-actions">
          <button
            type="button"
            className="toast-clear-all-btn"
            onClick={handleDismissAll}
          >
            Закрыть все ({items.length})
          </button>
        </div>
      )}

      <div className="toast-stack">
        {items.map((item) => {
          const badge = getBadgeStyle(item.target?.kind);
          const ratio = progressById[item.id] ?? 1;
          const waitingForMouse = !awakenedRef.current.has(item.id);

          return (
            <div
              key={item.id}
              className="toast-card"
              onClick={() => handleActivate(item.id)}
              onMouseEnter={() => setHoveredId(item.id)}
              onMouseLeave={() => setHoveredId((cur) => (cur === item.id ? null : cur))}
            >
              <div className="toast-card-icon" style={{ background: badge.bg }}>
                {badge.icon}
              </div>

              <div className="toast-card-content">
                <div className="toast-card-header">
                  <span className="toast-card-title">{item.title}</span>
                  <span className="toast-card-time">{item.timeText}</span>
                </div>
                <div className="toast-card-body">{item.body}</div>
              </div>

              <button
                type="button"
                className="toast-close-btn"
                title="Закрыть"
                onClick={(e) => handleDismiss(e, item.id)}
              >
                <X size={14} />
              </button>

              <div className="toast-progress-track">
                <div
                  className={`toast-progress-bar${waitingForMouse ? ' paused' : ''}`}
                  style={{ transform: `scaleX(${Math.max(0, Math.min(1, ratio))})` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
