import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { openUrl } from '@tauri-apps/plugin-opener';

const isTauriEnv = (): boolean =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export interface NotificationTarget {
  kind: 'dialog' | 'task' | 'comment' | 'notify';
  dialogId?: string;
  taskId?: string;
  title?: string;
  messageId?: number;
}

let activeClickHandler: ((target: NotificationTarget) => void) | null = null;

function parseTargetFromExtra(extra: unknown): NotificationTarget | null {
  if (!extra || typeof extra !== 'object') return null;
  const obj = extra as Record<string, unknown>;
  const kind = obj.kind;
  if (kind !== 'dialog' && kind !== 'task' && kind !== 'comment' && kind !== 'notify') {
    return null;
  }
  return {
    kind,
    dialogId: typeof obj.dialogId === 'string' && obj.dialogId ? obj.dialogId : undefined,
    taskId: typeof obj.taskId === 'string' && obj.taskId ? obj.taskId : undefined,
    title: typeof obj.title === 'string' && obj.title ? obj.title : undefined,
    messageId: typeof obj.messageId === 'number' && obj.messageId > 0 ? obj.messageId : undefined,
  };
}

export async function subscribeNotificationClicks(
  handler: (target: NotificationTarget) => void
): Promise<() => void> {
  activeClickHandler = handler;

  if (!isTauriEnv()) {
    return () => {
      if (activeClickHandler === handler) activeClickHandler = null;
    };
  }

  try {
    const unlisten = await listen<unknown>('toast-activated', (event) => {
      const target = parseTargetFromExtra(event.payload) || { kind: 'notify' };
      activeClickHandler?.(target);
    });
    return () => {
      if (activeClickHandler === handler) activeClickHandler = null;
      unlisten();
    };
  } catch {
    return () => {
      if (activeClickHandler === handler) activeClickHandler = null;
    };
  }
}

let audioCtx: AudioContext | null = null;

export function playNotificationSound(): void {
  try {
    if (!audioCtx) {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      audioCtx = new Ctx();
    }
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume();
    }
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.exponentialRampToValueAtTime(880, now + 0.09);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.11, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);

    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.25);
  } catch {
    // ignore audio restrictions
  }
}

export async function ensureNotificationPermission(): Promise<boolean> {
  if (isTauriEnv()) {
    // Built-in Telegram-style popup window needs no OS toast permission
    return true;
  }
  try {
    if ('Notification' in window) {
      if (Notification.permission === 'granted') return true;
      const perm = await Notification.requestPermission();
      return perm === 'granted';
    }
  } catch {
    // ignore
  }
  return false;
}

export async function dispatchDesktopNotification(
  title: string,
  body: string,
  withSound: boolean,
  target?: NotificationTarget
): Promise<void> {
  if (withSound) {
    playNotificationSound();
  }

  try {
    if (isTauriEnv()) {
      const now = new Date();
      const timeText = now.toLocaleTimeString('ru-RU', {
        hour: '2-digit',
        minute: '2-digit',
      });
      await invoke('push_toast_notification', {
        title,
        body,
        timeText,
        target: target ?? null,
      });
      return;
    }
    if ('Notification' in window && Notification.permission === 'granted') {
      const notif = new Notification(title, { body });
      if (target) {
        notif.onclick = () => {
          window.focus();
          activeClickHandler?.(target);
        };
      }
    }
  } catch {
    // non-fatal
  }
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!url) return;
  try {
    if (isTauriEnv()) {
      await openUrl(url);
      return;
    }
  } catch {
    // fallback
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}
