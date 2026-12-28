import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  Bell,
  CheckCheck,
  CheckSquare,
  Hash,
  Inbox,
  MessageCircle,
  Moon,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sun,
  Table2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { Avatar } from './components/Avatar';
import { ChatView, type ActiveThreadTarget } from './components/ChatView';
import { CreateTaskModal } from './components/CreateTaskModal';
import { NotificationsView } from './components/NotificationsView';
import { SettingsView } from './components/SettingsView';
import { SetupScreen } from './components/SetupScreen';
import { getTaskStatusInfo, isTaskOverdue, TaskWorkspace } from './components/TaskWorkspace';
import { TasksTableView } from './components/TasksTableView';
import { ThreadDrawer } from './components/ThreadDrawer';
import { UpdateModal } from './components/UpdateModal';
import { UserProfileModal } from './components/UserProfileModal';
import {
  checkGithubUpdate,
  extractPortalOrigin,
  getChatReactionsV2,
  getDialogMessages,
  getProfile,
  getRecentChatsAndChannels,
  getTaskChatInfoByChatId,
  getTasksList,
  loadConfig,
  loadCustomWallpaper,
  markDialogRead,
  muteChat,
  pinDialog,
  saveConfig,
  updateTrayTooltip,
} from './services/bitrixApi';
import { formatListDate, stripBbCode } from './services/bbcode';
import {
  clearChatMemorySnapshots,
  getChatSnapshotSync,
  setChatSnapshotSync,
} from './services/chatMemoryStore';
import { cacheGet, cacheSet } from './services/localCache';
import {
  dispatchDesktopNotification,
  ensureNotificationPermission,
  subscribeNotificationClicks,
  type NotificationTarget,
} from './services/notifier';
import type {
  AppConfig,
  AppUpdateInfo,
  BitrixCounters,
  BitrixProfile,
  BitrixTask,
  NavSection,
  RecentItem,
  TaskFilterMode,
} from './types/bitrix';

function isChannelItem(item: RecentItem): boolean {
  const t = item.chat?.type || '';
  return t === 'channel' || t === 'openChannel' || t === 'generalChannel';
}

function getChatKindLabel(item: RecentItem): string {
  const t = item.chat?.type || '';
  if (t === 'channel' || t === 'openChannel' || t === 'generalChannel') return 'Канал';
  if (t === 'collab') return 'Коллаб';
  if (t === 'general') return 'Общий';
  if (item.chat?.entity_type === 'TASKS_TASK') return 'Задача';
  return '';
}

function toNumericRecord(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const n = Number(v);
    if (!Number.isNaN(n)) out[k] = n;
  }
  return out;
}

function extractMutedChatIds(raw: unknown): Set<number> {
  if (!raw) return new Set<number>();
  if (Array.isArray(raw)) {
    return new Set(raw.map((v) => Number(v)).filter((n) => !Number.isNaN(n) && n > 0));
  }
  if (typeof raw === 'object') {
    return new Set(
      Object.keys(raw as Record<string, unknown>)
        .map((k) => Number(k))
        .filter((n) => !Number.isNaN(n) && n > 0)
    );
  }
  return new Set<number>();
}

function sumValues(obj?: unknown): number {
  const rec = toNumericRecord(obj);
  return Object.values(rec).reduce((acc, v) => acc + v, 0);
}

function sumChannelComments(cc?: unknown): number {
  if (!cc || typeof cc !== 'object' || Array.isArray(cc)) return 0;
  let total = 0;
  for (const val of Object.values(cc as Record<string, unknown>)) {
    if (typeof val === 'number') total += val;
    else if (val && typeof val === 'object') total += sumValues(val);
  }
  return total;
}

function flattenChannelCommentMap(cc?: unknown): Record<string, number> {
  const flat: Record<string, number> = {};
  if (!cc || typeof cc !== 'object' || Array.isArray(cc)) return flat;
  for (const [k, v] of Object.entries(cc as Record<string, unknown>)) {
    if (typeof v === 'number') {
      flat[k] = v;
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [subId, count] of Object.entries(v as Record<string, unknown>)) {
        if (typeof count === 'number') flat[subId] = count;
      }
    }
  }
  return flat;
}

export const App: React.FC = () => {
  const [booting, setBooting] = useState(true);
  const [config, setConfig] = useState<AppConfig>({
    webhookUrl: '',
    theme: 'dark',
    pollIntervalSec: 4,
    notificationsEnabled: true,
    soundEnabled: true,
    notifyMutedOnMention: true,
    minimizeToTray: true,
    chatBackground: 'doodle',
    chatBackgroundOpacity: 85,
    glassMode: false,
    glassTransparency: 35,
    glassBlur: 12,
  });
  const [profile, setProfile] = useState<BitrixProfile | null>(null);

  const [navSection, setNavSection] = useState<NavSection>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [taskFilter, setTaskFilter] = useState<TaskFilterMode>('my_active');

  const [recentItems, setRecentItems] = useState<RecentItem[]>([]);
  const [channelItems, setChannelItems] = useState<RecentItem[]>([]);
  const [counters, setCounters] = useState<BitrixCounters>({});
  const [tasks, setTasks] = useState<BitrixTask[]>([]);
  const [tasksLoading, setTasksLoading] = useState(false);

  const [selectedDialogId, setSelectedDialogId] = useState<string | null>(null);
  const [adHocDialogMeta, setAdHocDialogMeta] = useState<{ id: string; title: string } | null>(null);
  const [targetMessageId, setTargetMessageId] = useState<number | null>(null);
  const [selectedTask, setSelectedTask] = useState<BitrixTask | null>(null);
  const [activeThread, setActiveThread] = useState<ActiveThreadTarget | null>(null);
  const [profileModalUserId, setProfileModalUserId] = useState<number | null>(null);
  const [createTaskOpen, setCreateTaskOpen] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<AppUpdateInfo | null>(null);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    item: RecentItem;
    isMuted: boolean;
    unreadCount: number;
  } | null>(null);

  const [syncState, setSyncState] = useState<'ok' | 'syncing' | 'error'>('ok');
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [customWallpaperUrl, setCustomWallpaperUrl] = useState<string | null>(null);

  // Refs for reliable diff-based notification engine
  const initializedSnapshotRef = useRef(false);
  const lastSeenMsgByDialogRef = useRef<Map<string, number>>(new Map());
  const prevTaskCountersRef = useRef<Record<string, number>>({});
  const prevCommentCountersRef = useRef<Record<string, number>>({});
  const prevNotifyCountRef = useRef<number>(0);
  const selectedDialogRef = useRef<string | null>(null);
  const prefetchedRef = useRef(false);
  const syncInFlightRef = useRef(false);
  const syncQueuedRef = useRef(false);

  selectedDialogRef.current = selectedDialogId;

  const portalOrigin = useMemo(
    () => extractPortalOrigin(config.webhookUrl),
    [config.webhookUrl]
  );

  // Load saved custom wallpaper on boot
  useEffect(() => {
    void loadCustomWallpaper().then((url) => {
      if (url) setCustomWallpaperUrl(url);
    });
  }, []);

  // Periodic background check for new GitHub Releases (3s after launch, then every 30 min)
  useEffect(() => {
    let cancelled = false;
    const runCheck = () => {
      void checkGithubUpdate()
        .then((info) => {
          if (!cancelled) setUpdateInfo(info);
        })
        .catch(() => {
          // silent if offline or rate-limited
        });
    };
    const startTimer = window.setTimeout(runCheck, 3000);
    const interval = window.setInterval(runCheck, 30 * 60 * 1000);
    return () => {
      cancelled = true;
      window.clearTimeout(startTimer);
      window.clearInterval(interval);
    };
  }, []);

  // Apply theme, chat wallpaper & glassmorphism CSS variables to <html>
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', config.theme || 'dark');
    const bgId = config.chatBackground || 'doodle';
    const opacity = Math.min(100, Math.max(10, config.chatBackgroundOpacity ?? 85)) / 100;
    if (bgId === 'none') {
      root.style.setProperty('--chat-bg-image', 'none');
      root.style.setProperty('--chat-bg-opacity', '0');
    } else if (bgId === 'custom') {
      if (customWallpaperUrl) {
        root.style.setProperty('--chat-bg-image', `url("${customWallpaperUrl}")`);
        root.style.setProperty('--chat-bg-opacity', String(opacity));
      } else {
        root.style.setProperty('--chat-bg-image', 'none');
        root.style.setProperty('--chat-bg-opacity', '0');
      }
    } else {
      const ext = bgId === 'aurora' ? 'png' : 'jpg';
      root.style.setProperty('--chat-bg-image', `url('/wallpapers/${bgId}.${ext}')`);
      root.style.setProperty('--chat-bg-opacity', String(opacity));
    }

    const glassOn = Boolean(config.glassMode);
    root.setAttribute('data-glass', glassOn ? 'on' : 'off');
    const transparency = Math.min(85, Math.max(0, config.glassTransparency ?? 35));
    const surfaceAlpha = Math.max(0.15, Math.min(1, (100 - transparency) / 100));
    const bubbleOutAlpha = Math.min(0.96, surfaceAlpha + 0.08);
    const blurPx = Math.min(28, Math.max(0, config.glassBlur ?? 12));
    root.style.setProperty('--glass-alpha', surfaceAlpha.toFixed(2));
    root.style.setProperty('--glass-alpha-out', bubbleOutAlpha.toFixed(2));
    root.style.setProperty('--glass-blur', `${blurPx}px`);
  }, [
    config.theme,
    config.chatBackground,
    config.chatBackgroundOpacity,
    config.glassMode,
    config.glassTransparency,
    config.glassBlur,
    customWallpaperUrl,
  ]);

  // Boot: load saved config and verify profile
  useEffect(() => {
    (async () => {
      try {
        const cfg = await loadConfig();
        setConfig(cfg);
        if (cfg.webhookUrl) {
          // Load cached profile & lists instantly for 0ms startup
          const [cachedProfile, cachedRecent, cachedChannels, cachedTasks] = await Promise.all([
            cacheGet<BitrixProfile>('profile'),
            cacheGet<RecentItem[]>('recent'),
            cacheGet<RecentItem[]>('channels'),
            cacheGet<BitrixTask[]>('tasks:my_active'),
          ]);
          if (cachedProfile) setProfile(cachedProfile);
          if (cachedRecent) setRecentItems(cachedRecent);
          if (cachedChannels) setChannelItems(cachedChannels);
          if (cachedTasks) setTasks(cachedTasks);

          // Verify fresh profile in background
          const freshProfile = await getProfile();
          setProfile(freshProfile);
          void cacheSet('profile', freshProfile);
          void ensureNotificationPermission();
        }
      } catch {
        // Keep setup screen if webhook invalid
        setProfile(null);
      } finally {
        setBooting(false);
      }
    })();
  }, []);

  // Merge recent items + channels uniquely for "All" list
  const mergedDialogs = useMemo(() => {
    const byId = new Map<string, RecentItem>();
    for (const item of recentItems) {
      const sid = String(item.id);
      byId.set(sid, { ...item, id: sid });
    }
    for (const ch of channelItems) {
      const sid = String(ch.id);
      if (!byId.has(sid)) {
        byId.set(sid, { ...ch, id: sid });
      }
    }
    return [...byId.values()].sort((a, b) => {
      if (a.pinned && !b.pinned) return -1;
      if (!a.pinned && b.pinned) return 1;
      const da = new Date(a.date_last_activity || a.date_update || 0).getTime();
      const db = new Date(b.date_last_activity || b.date_update || 0).getTime();
      return db - da;
    });
  }, [recentItems, channelItems]);

  // Unread totals
  const unreadSummary = useMemo(() => {
    const chatCount = sumValues(counters.CHAT) + sumValues(counters.DIALOG) + sumValues(counters.COLLAB);
    const commentCount = sumChannelComments(counters.CHANNEL_COMMENT);
    const taskCount = sumValues(counters.TASKS_TASK);
    const notifyCount = Number(counters.TYPE?.NOTIFY || 0);
    const total = chatCount + commentCount + taskCount + notifyCount;
    return { chatCount, commentCount, taskCount, notifyCount, total };
  }, [counters]);

  useEffect(() => {
    document.title = unreadSummary.total > 0 ? `(${unreadSummary.total}) B24 Alt` : 'B24 Alt';
    void updateTrayTooltip(unreadSummary.total);
  }, [unreadSummary.total]);

  // Background poll + rock-solid notification engine
  const syncNow = useCallback(async () => {
    if (!profile) return;
    if (syncInFlightRef.current) {
      syncQueuedRef.current = true;
      return;
    }
    syncInFlightRef.current = true;
    setSyncState('syncing');
    try {
      const { recent, channels, counters: freshCounters } = await getRecentChatsAndChannels();
      const normRecent = recent.map((item) => ({ ...item, id: String(item.id) }));
      const normChannels = channels.map((ch) => ({ ...ch, id: String(ch.id) }));
      setRecentItems(normRecent);
      setChannelItems(normChannels);
      setCounters(freshCounters);
      setSyncState('ok');

      void cacheSet('recent', normRecent);
      void cacheSet('channels', normChannels);

      const myIdNum = Number(profile.ID);
      const mutedSet = extractMutedChatIds(freshCounters.CHAT_MUTED);
      const allNow = new Map<string, RecentItem>();
      for (const item of normRecent) allNow.set(item.id, item);
      for (const ch of normChannels) {
        if (!allNow.has(ch.id)) allNow.set(ch.id, ch);
      }

      if (!initializedSnapshotRef.current) {
        for (const [id, item] of allNow) {
          if (item.message?.id) lastSeenMsgByDialogRef.current.set(id, item.message.id);
        }
        prevTaskCountersRef.current = toNumericRecord(freshCounters.TASKS_TASK);
        prevCommentCountersRef.current = flattenChannelCommentMap(freshCounters.CHANNEL_COMMENT);
        prevNotifyCountRef.current = Number(freshCounters.TYPE?.NOTIFY || 0);
        initializedSnapshotRef.current = true;

        // Gently prefetch top 8 recent dialogs into L1 RAM cache in the background for 0ms opening
        if (!prefetchedRef.current) {
          prefetchedRef.current = true;
          const topItems = [...allNow.values()].slice(0, 8);
          void (async () => {
            for (const item of topItems) {
              if (getChatSnapshotSync(item.id)) continue;
              try {
                const cid = item.chat_id > 0 ? item.chat_id : 0;
                const [v1, v2] = await Promise.all([
                  getDialogMessages(item.id, { limit: 40 }),
                  cid > 0 ? getChatReactionsV2(cid, { limit: 40 }) : Promise.resolve(null),
                ]);
                const mergedUsers = { ...v1.users, ...(v2?.users || {}) };
                setChatSnapshotSync(item.id, {
                  chatId: v1.chatId || cid,
                  messages: v1.messages,
                  users: mergedUsers,
                  files: v1.files,
                  reactions: v2?.reactions || {},
                  commentInfo: v2?.commentInfo || {},
                  additionalMessages: v2?.additionalMessages || {},
                  replyIdByMessage: v2?.replyIdByMessage || {},
                  forwardByMessage: v2?.forwardByMessage || {},
                  viewedByOthersByMessage: v2?.viewedByOthersByMessage || {},
                  hasMoreOlder: v1.messages.length >= 40,
                  updatedAt: Date.now(),
                });
                void cacheSet(`msgs:${item.id}`, { ...v1, users: mergedUsers });
                if (v2) {
                  void cacheSet(`v2meta:${item.id}`, {
                    reactions: v2.reactions,
                    commentInfo: v2.commentInfo,
                    additionalMessages: v2.additionalMessages,
                    replyIdByMessage: v2.replyIdByMessage,
                    forwardByMessage: v2.forwardByMessage,
                    viewedByOthersByMessage: v2.viewedByOthersByMessage,
                  });
                }
              } catch {
                // non-fatal background prefetch
              }
            }
          })();
        }
        return;
      }

      let somethingChangedInActive = false;

      // 1. Detect new messages in personal dialogs, group chats, collabs, and channels
      for (const [dialogId, item] of allNow) {
        const msgId = item.message?.id || 0;
        const prevMsgId = lastSeenMsgByDialogRef.current.get(dialogId) || 0;
        if (msgId > prevMsgId) {
          lastSeenMsgByDialogRef.current.set(dialogId, msgId);

          if (dialogId === selectedDialogRef.current) {
            somethingChangedInActive = true;
          }

          const fromOther = item.message && item.message.author_id !== myIdNum;
          const isMuted = mutedSet.has(item.chat_id);
          const rawText = item.message?.text || '';
          const mentionsMe = rawText.includes(`[USER=${profile.ID}]`);
          const isFocusedActive = document.hasFocus() && dialogId === selectedDialogRef.current;

          if (
            config.notificationsEnabled &&
            fromOther &&
            !isFocusedActive &&
            (!isMuted || (config.notifyMutedOnMention && mentionsMe))
          ) {
            const preview = stripBbCode(rawText) || (item.message?.file ? '📎 Файл' : 'Новое сообщение');
            const titlePrefix = mentionsMe ? '🔔 Упоминание • ' : '';
            void dispatchDesktopNotification(
              `${titlePrefix}${item.title}`,
              preview.slice(0, 160),
              config.soundEnabled,
              {
                kind: 'dialog',
                dialogId,
                title: item.title,
                messageId: msgId > 0 ? msgId : undefined,
              }
            );
          }
        }
      }

      // 2. Detect new messages in Task Chats (TASKS_TASK counters!)
      const nextTaskCounters = toNumericRecord(freshCounters.TASKS_TASK);
      for (const [chatIdStr, count] of Object.entries(nextTaskCounters)) {
        const prevCount = prevTaskCountersRef.current[chatIdStr] || 0;
        if (count > prevCount) {
          const taskDialogId = `chat${chatIdStr}`;
          if (taskDialogId === selectedDialogRef.current) {
            somethingChangedInActive = true;
          }
          if (config.notificationsEnabled && !(document.hasFocus() && taskDialogId === selectedDialogRef.current)) {
            const cid = Number(chatIdStr);
            void (async () => {
              const [chatInfo, msgs] = await Promise.all([
                getTaskChatInfoByChatId(cid),
                getDialogMessages(taskDialogId, { limit: 1 }).catch(() => null),
              ]);
              const latest = msgs?.messages[msgs.messages.length - 1];
              if (latest && latest.author_id === myIdNum) return;
              const author = latest ? msgs?.users[latest.author_id]?.name : '';
              const bodyText = latest ? stripBbCode(latest.text) : 'Новое сообщение в чате задачи';
              void dispatchDesktopNotification(
                `Задача: ${chatInfo?.name || `#${cid}`}`,
                author ? `${author}: ${bodyText.slice(0, 140)}` : bodyText.slice(0, 150),
                config.soundEnabled,
                {
                  kind: 'task',
                  dialogId: taskDialogId,
                  taskId: chatInfo?.entity_id || undefined,
                  title: chatInfo?.name || `Задача #${cid}`,
                }
              );
            })();
          }
        }
      }
      prevTaskCountersRef.current = { ...nextTaskCounters };

      // 3. Detect new messages in Channel/Group Message Comment Threads (CHANNEL_COMMENT counters!)
      const nextCommentCounters = flattenChannelCommentMap(freshCounters.CHANNEL_COMMENT);
      for (const [commentChatIdStr, count] of Object.entries(nextCommentCounters)) {
        const prevCount = prevCommentCountersRef.current[commentChatIdStr] || 0;
        if (count > prevCount) {
          const commentDialogId = `chat${commentChatIdStr}`;
          somethingChangedInActive = true;
          if (config.notificationsEnabled) {
            void (async () => {
              const msgs = await getDialogMessages(commentDialogId, { limit: 1 }).catch(() => null);
              const latest = msgs?.messages[msgs.messages.length - 1];
              if (latest && latest.author_id === myIdNum) return;
              const author = latest ? msgs?.users[latest.author_id]?.name : 'Комментарий';
              const bodyText = latest ? stripBbCode(latest.text) : 'Новый комментарий к сообщению';
              void dispatchDesktopNotification(
                `💬 Комментарий — ${author}`,
                bodyText.slice(0, 160),
                config.soundEnabled,
                {
                  kind: 'comment',
                  dialogId: commentDialogId,
                  title: `Комментарии — ${author}`,
                }
              );
            })();
          }
        }
      }
      prevCommentCountersRef.current = { ...nextCommentCounters };

      // 4. Detect new Portal Notifications (TYPE.NOTIFY)
      const nextNotifyCount = Number(freshCounters.TYPE?.NOTIFY || 0);
      if (nextNotifyCount > prevNotifyCountRef.current) {
        somethingChangedInActive = true;
        if (config.notificationsEnabled) {
          void dispatchDesktopNotification(
            'Новое уведомление Bitrix24',
            `Непрочитанных уведомлений: ${nextNotifyCount}`,
            config.soundEnabled,
            { kind: 'notify' }
          );
        }
      }
      prevNotifyCountRef.current = nextNotifyCount;

      if (somethingChangedInActive) {
        setRefreshSignal((s) => s + 1);
      }
    } catch {
      setSyncState('error');
    } finally {
      syncInFlightRef.current = false;
      if (syncQueuedRef.current) {
        syncQueuedRef.current = false;
        void syncNow();
      }
    }
  }, [profile, config.notificationsEnabled, config.soundEnabled, config.notifyMutedOnMention]);

  // Polling timer
  useEffect(() => {
    if (!profile) return;
    void syncNow();
    const intervalMs = Math.max(2, config.pollIntervalSec || 4) * 1000;
    const timer = window.setInterval(() => {
      void syncNow();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [profile, config.pollIntervalSec, syncNow]);

  // Load tasks when entering Tasks tab or changing filter
  const loadTasks = useCallback(async () => {
    if (!profile) return;
    setTasksLoading(true);
    try {
      const cached = await cacheGet<BitrixTask[]>(`tasks:${taskFilter}`);
      if (cached && cached.length > 0 && tasks.length === 0) {
        setTasks(cached);
      }
      const list = await getTasksList(taskFilter, profile.ID);
      setTasks(list);
      void cacheSet(`tasks:${taskFilter}`, list);
    } finally {
      setTasksLoading(false);
    }
  }, [profile, taskFilter]);

  useEffect(() => {
    if (profile && navSection === 'tasks') {
      void loadTasks();
    }
  }, [profile, navSection, taskFilter, loadTasks]);

  // Close sidebar context menu on click outside, Escape, or resize
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
    };
  }, [contextMenu]);

  const handleTogglePin = async (item: RecentItem) => {
    const nextPinned = !item.pinned;
    setContextMenu(null);
    // Optimistic update
    setRecentItems((prev) =>
      prev.map((it) => (it.id === item.id ? { ...it, pinned: nextPinned } : it))
    );
    setChannelItems((prev) =>
      prev.map((it) => (it.id === item.id ? { ...it, pinned: nextPinned } : it))
    );
    try {
      await pinDialog(item.id, nextPinned);
      void syncNow();
    } catch {
      void syncNow();
    }
  };

  const handleToggleMute = async (item: RecentItem, currentlyMuted: boolean) => {
    const nextMuted = !currentlyMuted;
    setContextMenu(null);
    // Optimistic update of CHAT_MUTED
    setCounters((prev) => {
      const nextSet = extractMutedChatIds(prev.CHAT_MUTED);
      if (nextMuted) nextSet.add(item.chat_id);
      else nextSet.delete(item.chat_id);
      return { ...prev, CHAT_MUTED: [...nextSet] };
    });
    try {
      await muteChat(item.chat_id, item.id, nextMuted);
      void syncNow();
    } catch {
      void syncNow();
    }
  };

  const handleContextMarkRead = async (item: RecentItem) => {
    setContextMenu(null);
    try {
      await markDialogRead(item.id, item.message?.id);
      void syncNow();
    } catch {
      // ignore
    }
  };

  const toggleThemeQuick = async () => {
    const nextTheme = config.theme === 'dark' ? 'light' : 'dark';
    const saved = await saveConfig({ ...config, theme: nextTheme });
    setConfig(saved);
  };

  // Filtered sidebar lists
  const visibleDialogs = useMemo(() => {
    let base = mergedDialogs;
    if (navSection === 'chats') {
      base = mergedDialogs.filter((i) => !isChannelItem(i));
    } else if (navSection === 'channels') {
      base = mergedDialogs.filter((i) => isChannelItem(i));
    }
    const q = searchQuery.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (i) =>
        i.title.toLowerCase().includes(q) ||
        stripBbCode(i.message?.text || '').toLowerCase().includes(q)
    );
  }, [mergedDialogs, navSection, searchQuery]);

  const visibleTasks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return tasks;
    return tasks.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        String(t.id).includes(q) ||
        (t.responsible?.name || '').toLowerCase().includes(q)
    );
  }, [tasks, searchQuery]);

  const selectedDialogItem = useMemo(() => {
    if (!selectedDialogId) return null;
    const found = mergedDialogs.find((i) => i.id === selectedDialogId);
    if (found) return found;
    if (adHocDialogMeta && adHocDialogMeta.id === selectedDialogId) {
      return {
        id: adHocDialogMeta.id,
        chat_id: adHocDialogMeta.id.startsWith('chat') ? Number(adHocDialogMeta.id.slice(4)) || 0 : 0,
        type: adHocDialogMeta.id.startsWith('chat') ? 'chat' : 'user',
        title: adHocDialogMeta.title,
        counter: 0,
      } as RecentItem;
    }
    return {
      id: selectedDialogId,
      chat_id: selectedDialogId.startsWith('chat') ? Number(selectedDialogId.slice(4)) || 0 : 0,
      type: selectedDialogId.startsWith('chat') ? 'chat' : 'user',
      title: selectedDialogId.startsWith('chat') ? `Чат ${selectedDialogId}` : `Диалог #${selectedDialogId}`,
      counter: 0,
    } as RecentItem;
  }, [mergedDialogs, selectedDialogId, adHocDialogMeta]);

  const handleOpenTaskById = useCallback(
    (taskId: string) => {
      const existing = tasks.find((t) => String(t.id) === String(taskId));
      setSelectedDialogId(null);
      setActiveThread(null);
      setNavSection('tasks');
      setSelectedTask(
        existing || {
          id: String(taskId),
          title: `Задача #${taskId}`,
          status: '2',
        }
      );
    },
    [tasks]
  );

  const handleNavigateInternal = useCallback(
    (targetDialogId: string, msgId?: number, fallbackTitle?: string) => {
      setSelectedTask(null);
      setActiveThread(null);
      setNavSection((cur) =>
        cur === 'settings' ||
        cur === 'tasks' ||
        cur === 'tasks_table' ||
        cur === 'notifications'
          ? 'all'
          : cur
      );
      if (fallbackTitle) {
        setAdHocDialogMeta({ id: targetDialogId, title: fallbackTitle });
      }
      setSelectedDialogId(targetDialogId);
      setTargetMessageId(msgId ?? null);
    },
    []
  );

  const handleOpenTaskByIdRef = useRef(handleOpenTaskById);
  const handleNavigateInternalRef = useRef(handleNavigateInternal);
  handleOpenTaskByIdRef.current = handleOpenTaskById;
  handleNavigateInternalRef.current = handleNavigateInternal;

  // Open the originating chat / task / notifications tab when user clicks a desktop toast
  useEffect(() => {
    let disposed = false;
    let cleanup: (() => void) | null = null;
    void subscribeNotificationClicks((target: NotificationTarget) => {
      if (target.kind === 'task' && target.taskId) {
        handleOpenTaskByIdRef.current(target.taskId);
      } else if (target.dialogId) {
        handleNavigateInternalRef.current(target.dialogId, target.messageId, target.title);
      } else if (target.kind === 'notify') {
        setSelectedTask(null);
        setActiveThread(null);
        setNavSection('notifications');
      }
    }).then((unsub) => {
      if (disposed) unsub();
      else cleanup = unsub;
    });
    return () => {
      disposed = true;
      cleanup?.();
    };
  }, []);

  const mutedSet = useMemo(
    () => extractMutedChatIds(counters.CHAT_MUTED),
    [counters.CHAT_MUTED]
  );

  const taskCounterMap = useMemo(
    () => toNumericRecord(counters.TASKS_TASK),
    [counters.TASKS_TASK]
  );

  if (booting) {
    return (
      <div className="setup-page">
        <div style={{ color: 'var(--text-secondary)' }}>Запуск B24 Alt...</div>
      </div>
    );
  }

  if (!config.webhookUrl || !profile) {
    return (
      <SetupScreen
        initialConfig={config}
        onConnected={(savedCfg, prof) => {
          setConfig(savedCfg);
          setProfile(prof);
          initializedSnapshotRef.current = false;
          void cacheSet('profile', prof);
          void ensureNotificationPermission();
        }}
      />
    );
  }

  return (
    <div className="app-shell">
      {/* Left Navigation Rail */}
      <nav className="nav-rail">
        <div className="rail-brand" title="B24 Alt">
          B24
        </div>

        <button
          className={`rail-btn${navSection === 'all' ? ' active' : ''}`}
          title="Все чаты и каналы"
          onClick={() => setNavSection('all')}
        >
          <Inbox size={20} />
          {unreadSummary.chatCount + unreadSummary.commentCount > 0 && (
            <span className="rail-badge">
              {unreadSummary.chatCount + unreadSummary.commentCount > 99
                ? '99+'
                : unreadSummary.chatCount + unreadSummary.commentCount}
            </span>
          )}
        </button>

        <button
          className={`rail-btn${navSection === 'chats' ? ' active' : ''}`}
          title="Личные и групповые чаты"
          onClick={() => setNavSection('chats')}
        >
          <MessageCircle size={20} />
          {unreadSummary.chatCount > 0 && (
            <span className="rail-badge">
              {unreadSummary.chatCount > 99 ? '99+' : unreadSummary.chatCount}
            </span>
          )}
        </button>

        <button
          className={`rail-btn${navSection === 'channels' ? ' active' : ''}`}
          title="Каналы и ветки комментариев"
          onClick={() => setNavSection('channels')}
        >
          <Hash size={20} />
          {unreadSummary.commentCount > 0 && (
            <span className="rail-badge">{unreadSummary.commentCount}</span>
          )}
        </button>

        <button
          className={`rail-btn${navSection === 'tasks' ? ' active' : ''}`}
          title="Задачи и чаты задач"
          onClick={() => setNavSection('tasks')}
        >
          <CheckSquare size={20} />
          {unreadSummary.taskCount > 0 && (
            <span className="rail-badge">
              {unreadSummary.taskCount > 99 ? '99+' : unreadSummary.taskCount}
            </span>
          )}
        </button>

        <button
          className={`rail-btn${navSection === 'tasks_table' ? ' active' : ''}`}
          title="Таблица задач"
          onClick={() => setNavSection('tasks_table')}
        >
          <Table2 size={20} />
        </button>

        <button
          className={`rail-btn${navSection === 'notifications' ? ' active' : ''}`}
          title="Уведомления"
          onClick={() => setNavSection('notifications')}
        >
          <Bell size={20} />
          {unreadSummary.notifyCount > 0 && (
            <span className="rail-badge notify">
              {unreadSummary.notifyCount > 99 ? '99+' : unreadSummary.notifyCount}
            </span>
          )}
        </button>

        <div className="rail-spacer" />

        {updateInfo?.available && (
          <button
            className="rail-btn update-available"
            title={`Доступно обновление v${updateInfo.latestVersion} — нажмите для установки`}
            onClick={() => setUpdateModalOpen(true)}
          >
            <ArrowUpCircle size={20} />
            <span className="update-dot" />
          </button>
        )}

        <div
          className={`sync-dot${syncState === 'syncing' ? ' syncing' : syncState === 'error' ? ' error' : ''}`}
          title={
            syncState === 'ok'
              ? 'Синхронизация активна'
              : syncState === 'syncing'
                ? 'Обновление...'
                : 'Ошибка связи с Bitrix24'
          }
        />

        <button
          className="rail-btn"
          title={config.theme === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему'}
          onClick={() => void toggleThemeQuick()}
        >
          {config.theme === 'dark' ? <Sun size={19} /> : <Moon size={19} />}
        </button>

        <button
          className={`rail-btn${navSection === 'settings' ? ' active' : ''}`}
          title="Настройки"
          onClick={() => setNavSection('settings')}
        >
          <Settings size={20} />
        </button>

        <div
          style={{ marginTop: 4 }}
          className="clickable-user"
          title="Мой профиль"
          onClick={() => setProfileModalUserId(Number(profile.ID))}
        >
          <Avatar
            name={`${profile.NAME} ${profile.LAST_NAME}`}
            url={profile.PERSONAL_PHOTO}
            size={34}
            portalOrigin={portalOrigin}
          />
        </div>
      </nav>

      {/* Full-Width Views (Tasks Table / Notifications / Settings) OR Sidebar + Workspace */}
      {navSection === 'tasks_table' ? (
        <TasksTableView
          myUserId={profile.ID}
          portalOrigin={portalOrigin}
          onOpenTask={(task) => {
            setSelectedDialogId(null);
            setActiveThread(null);
            setSelectedTask(task);
            setNavSection('tasks');
          }}
          onOpenUserProfile={(uid) => setProfileModalUserId(uid)}
          onCreateTask={() => setCreateTaskOpen(true)}
        />
      ) : navSection === 'notifications' ? (
        <NotificationsView
          myUserId={profile.ID}
          portalOrigin={portalOrigin}
          refreshSignal={refreshSignal}
          onUnreadChanged={() => void syncNow()}
          onOpenUserProfile={(uid) => setProfileModalUserId(uid)}
          onNavigateInternal={handleNavigateInternal}
          onOpenTask={handleOpenTaskById}
        />
      ) : navSection === 'settings' ? (
        <SettingsView
          config={config}
          profile={profile}
          portalOrigin={portalOrigin}
          customWallpaperUrl={customWallpaperUrl}
          updateInfo={updateInfo}
          onUpdateInfoChange={setUpdateInfo}
          onOpenUpdateModal={() => setUpdateModalOpen(true)}
          onCustomWallpaperChange={setCustomWallpaperUrl}
          onConfigChange={setConfig}
          onDisconnect={() => {
            clearChatMemorySnapshots();
            prefetchedRef.current = false;
            setProfile(null);
            setConfig((c) => ({ ...c, webhookUrl: '' }));
            setRecentItems([]);
            setChannelItems([]);
            setTasks([]);
            setSelectedDialogId(null);
            setSelectedTask(null);
            setActiveThread(null);
          }}
        />
      ) : (
        <>
          {/* List Column */}
          <aside className="list-panel">
            <div className="list-header">
              <div className="list-header-top">
                <h2 className="list-title">
                  {navSection === 'all' && 'Все диалоги'}
                  {navSection === 'chats' && 'Чаты'}
                  {navSection === 'channels' && 'Каналы'}
                  {navSection === 'tasks' && 'Задачи'}
                </h2>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {navSection === 'tasks' && (
                    <button
                      className="icon-btn primary"
                      style={{ height: 28, padding: '0 9px', fontSize: 12.5 }}
                      title="Создать новую задачу"
                      onClick={() => setCreateTaskOpen(true)}
                    >
                      <Plus size={15} />
                    </button>
                  )}
                  <button
                    className="msg-mini-btn"
                    title="Обновить"
                    onClick={() => (navSection === 'tasks' ? void loadTasks() : void syncNow())}
                  >
                    <RefreshCw size={14} />
                  </button>
                </div>
              </div>

              <div className="search-box">
                <Search size={14} />
                <input
                  className="search-input"
                  placeholder={
                    navSection === 'tasks' ? 'Поиск задачи...' : 'Поиск по чатам...'
                  }
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </div>

              {navSection === 'tasks' && (
                <div className="filter-pills">
                  {(
                    [
                      ['my_active', 'Мои'],
                      ['created_by_me', 'Поставил'],
                      ['participating', 'Участвую'],
                      ['all_active', 'Все активные'],
                      ['completed', 'Завершённые'],
                    ] as Array<[TaskFilterMode, string]>
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      className={`filter-pill${taskFilter === mode ? ' active' : ''}`}
                      onClick={() => setTaskFilter(mode)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="list-scroll">
              {navSection === 'tasks' ? (
                tasksLoading && visibleTasks.length === 0 ? (
                  <div className="list-empty">Загружаю задачи...</div>
                ) : visibleTasks.length === 0 ? (
                  <div className="list-empty">Задач не найдено.</div>
                ) : (
                  visibleTasks.map((task) => {
                    const st = getTaskStatusInfo(task.status);
                    const overdue = isTaskOverdue(task);
                    const isSelected = selectedTask?.id === task.id;
                    const unreadForTask = task.chatId
                      ? taskCounterMap[String(task.chatId)] || 0
                      : 0;

                    return (
                      <button
                        key={task.id}
                        className={`task-row${isSelected ? ' active' : ''}`}
                        onClick={() => {
                          setSelectedTask(task);
                          setSelectedDialogId(null);
                          setActiveThread(null);
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                          <div className="task-row-title">{task.title}</div>
                          {unreadForTask > 0 && (
                            <span className="unread-pill">{unreadForTask}</span>
                          )}
                        </div>
                        <div className="task-row-meta">
                          <span className={`status-badge ${st.cls}`}>{st.label}</span>
                          {overdue && <span className="status-badge overdue">Просрочена</span>}
                          {task.deadline && <span>до {formatListDate(task.deadline)}</span>}
                          {task.responsible?.name && (
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              • {task.responsible.name}
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })
                )
              ) : visibleDialogs.length === 0 ? (
                <div className="list-empty">Нет диалогов по вашему запросу.</div>
              ) : (
                visibleDialogs.map((item) => {
                  const isMuted = mutedSet.has(item.chat_id);
                  const isActive = selectedDialogId === item.id;
                  const kindTag = getChatKindLabel(item);
                  const preview = stripBbCode(item.message?.text || '') || (item.message?.file ? '📎 Файл' : 'Нет сообщений');
                  const ccMap =
                    counters.CHANNEL_COMMENT &&
                    typeof counters.CHANNEL_COMMENT === 'object' &&
                    !Array.isArray(counters.CHANNEL_COMMENT)
                      ? (counters.CHANNEL_COMMENT as Record<string, unknown>)
                      : null;
                  const commentUnreadObj = ccMap ? ccMap[String(item.chat_id)] : undefined;
                  const commentUnread =
                    typeof commentUnreadObj === 'number'
                      ? commentUnreadObj
                      : commentUnreadObj && typeof commentUnreadObj === 'object'
                        ? sumValues(commentUnreadObj)
                        : 0;
                  const totalCounter = (item.counter || 0) + commentUnread;

                  return (
                    <button
                      key={item.id}
                      className={`chat-row${isActive ? ' active' : ''}`}
                      onClick={() => {
                        setSelectedDialogId(item.id);
                        setSelectedTask(null);
                        setActiveThread(null);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        const menuW = 225;
                        const menuH = totalCounter > 0 ? 132 : 92;
                        const x = Math.min(e.clientX, window.innerWidth - menuW - 8);
                        const y = Math.min(e.clientY, window.innerHeight - menuH - 8);
                        setContextMenu({
                          x: Math.max(8, x),
                          y: Math.max(8, y),
                          item,
                          isMuted,
                          unreadCount: totalCounter,
                        });
                      }}
                    >
                      <Avatar
                        name={item.title}
                        url={item.avatar?.url}
                        color={item.avatar?.color}
                        size={40}
                        portalOrigin={portalOrigin}
                      />
                      <div className="chat-row-body">
                        <div className="chat-row-top">
                          <div className="chat-row-title">
                            {item.pinned && <Pin size={12} style={{ flexShrink: 0, color: 'var(--text-muted)' }} />}
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {item.title}
                            </span>
                            {isMuted && <VolumeX size={12} style={{ flexShrink: 0, color: 'var(--text-muted)' }} />}
                          </div>
                          <span className="chat-row-time">
                            {formatListDate(item.date_last_activity || item.message?.date)}
                          </span>
                        </div>
                        <div className="chat-row-bottom">
                          <div className="chat-row-preview">
                            {kindTag && (
                              <span className="kind-tag" style={{ marginRight: 5 }}>
                                {kindTag}
                              </span>
                            )}
                            {preview}
                          </div>
                          {totalCounter > 0 && (
                            <span className={`unread-pill${isMuted ? ' muted' : ''}`}>
                              {totalCounter > 99 ? '99+' : totalCounter}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </aside>

          {/* Main Workspace + Optional Comment Thread Drawer */}
          <main className="main-workspace">
            {selectedTask ? (
              <TaskWorkspace
                taskSummary={selectedTask}
                myUserId={profile.ID}
                portalOrigin={portalOrigin}
                counters={counters}
                refreshSignal={refreshSignal}
                onTaskUpdated={() => void loadTasks()}
                onMarkedRead={() => void syncNow()}
                onOpenUserProfile={(uid) => setProfileModalUserId(uid)}
                onOpenTask={handleOpenTaskById}
              />
            ) : selectedDialogItem ? (
              <>
                <ChatView
                  key={selectedDialogItem.id}
                  dialogId={selectedDialogItem.id}
                  title={selectedDialogItem.title}
                  subtitle={
                    selectedDialogItem.type === 'user'
                      ? selectedDialogItem.user?.work_position || 'Личный диалог'
                      : `${getChatKindLabel(selectedDialogItem) || 'Групповой чат'}${
                          selectedDialogItem.chat?.user_counter
                            ? ` • ${selectedDialogItem.chat.user_counter} уч.`
                            : ''
                        }`
                  }
                  avatarUrl={
                    selectedDialogItem.type === 'user'
                      ? selectedDialogItem.avatar?.url || selectedDialogItem.user?.avatar
                      : selectedDialogItem.avatar?.url
                  }
                  avatarColor={
                    selectedDialogItem.type === 'user'
                      ? selectedDialogItem.avatar?.color || selectedDialogItem.user?.color
                      : selectedDialogItem.avatar?.color
                  }
                  myUserId={profile.ID}
                  portalOrigin={portalOrigin}
                  counters={counters}
                  refreshSignal={refreshSignal}
                  supportsThreads={selectedDialogItem.type === 'chat'}
                  externalLinkUrl={
                    portalOrigin
                      ? `${portalOrigin}/online/?IM_DIALOG=${encodeURIComponent(selectedDialogItem.id)}`
                      : undefined
                  }
                  targetMessageId={targetMessageId}
                  onTargetMessageHandled={() => setTargetMessageId(null)}
                  onNavigateInternal={handleNavigateInternal}
                  onOpenUserProfile={(uid) => setProfileModalUserId(uid)}
                  onOpenTask={handleOpenTaskById}
                  onOpenThread={(target) => setActiveThread(target)}
                  onMarkedRead={() => void syncNow()}
                  onMessageSent={() => void syncNow()}
                />

                {activeThread && (
                  <ThreadDrawer
                    thread={activeThread}
                    myUserId={profile.ID}
                    portalOrigin={portalOrigin}
                    counters={counters}
                    refreshSignal={refreshSignal}
                    onNavigateInternal={handleNavigateInternal}
                    onOpenUserProfile={(uid) => setProfileModalUserId(uid)}
                    onOpenTask={handleOpenTaskById}
                    onClose={() => setActiveThread(null)}
                    onMarkedRead={() => void syncNow()}
                  />
                )}
              </>
            ) : (
              <div className="empty-stage">
                <MessageCircle size={42} strokeWidth={1.5} />
                <h3>Выберите чат, канал или задачу</h3>
                <div style={{ maxWidth: 380, fontSize: 13 }}>
                  Сообщения кэшируются локально для мгновенного открытия. При сворачивании окна клиент продолжит отслеживать новые сообщения в трее Windows.
                </div>
              </div>
            )}
          </main>
        </>
      )}
      {contextMenu && (
        <div
          className="context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            className="context-menu-item"
            onClick={() => void handleTogglePin(contextMenu.item)}
          >
            {contextMenu.item.pinned ? <PinOff size={15} /> : <Pin size={15} />}
            <span>{contextMenu.item.pinned ? 'Открепить' : 'Закрепить'}</span>
          </button>

          <button
            className="context-menu-item"
            onClick={() => void handleToggleMute(contextMenu.item, contextMenu.isMuted)}
          >
            {contextMenu.isMuted ? <Volume2 size={15} /> : <VolumeX size={15} />}
            <span>{contextMenu.isMuted ? 'Включить звук' : 'Выключить звук'}</span>
          </button>

          {contextMenu.unreadCount > 0 && (
            <>
              <div className="context-menu-sep" />
              <button
                className="context-menu-item"
                onClick={() => void handleContextMarkRead(contextMenu.item)}
              >
                <CheckCheck size={15} />
                <span>Отметить прочитанным</span>
              </button>
            </>
          )}
        </div>
      )}

      {profileModalUserId !== null && (
        <UserProfileModal
          userId={profileModalUserId}
          myUserId={profile.ID}
          portalOrigin={portalOrigin}
          onClose={() => setProfileModalUserId(null)}
          onOpenChat={(uid, name) => handleNavigateInternal(String(uid), undefined, name)}
          onOwnProfileUpdated={() => {
            void getProfile().then((fresh) => {
              setProfile(fresh);
              void cacheSet('profile', fresh);
            });
          }}
        />
      )}

      {createTaskOpen && (
        <CreateTaskModal
          profile={profile}
          portalOrigin={portalOrigin}
          recentDialogs={mergedDialogs}
          onClose={() => setCreateTaskOpen(false)}
          onCreated={(newTaskId) => {
            void loadTasks();
            handleOpenTaskById(newTaskId);
          }}
        />
      )}

      {updateModalOpen && updateInfo && (
        <UpdateModal info={updateInfo} onClose={() => setUpdateModalOpen(false)} />
      )}
    </div>
  );
};
