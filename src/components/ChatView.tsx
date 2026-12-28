import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  CheckCheck,
  ExternalLink,
  FileText,
  Loader2,
  MessageSquare,
  Paperclip,
  Pencil,
  RefreshCw,
  Reply,
  Send,
  SmilePlus,
  Trash2,
  X,
} from 'lucide-react';
import {
  addMessageReaction,
  deleteMessage,
  deleteMessageReaction,
  getBitrixFileDownloadUrl,
  getChatReactionsV2,
  getCommentInfoForMessages,
  getDialogMessages,
  getImUser,
  markDialogRead,
  openOrCreateCommentChat,
  resolveBitrixUrl,
  sendChatFiles,
  sendMessage,
  updateMessage,
} from '../services/bitrixApi';
import { formatFileSize, formatListDate, formatMessageTime, stripBbCode } from '../services/bbcode';
import { cacheGet, cacheSet } from '../services/localCache';
import { openExternalUrl } from '../services/notifier';
import { getReactionEmoji, QUICK_REACTIONS } from '../services/reactions';
import type {
  BitrixCounters,
  ChatFile,
  ChatMessage,
  ChatUser,
  CommentThreadInfo,
  DialogMessagesPayload,
  MessageReactions,
} from '../types/bitrix';
import { AttachCard } from './AttachCard';
import { Avatar } from './Avatar';
import { BitrixImage, ImageLightbox } from './BitrixImage';
import { BitrixVideo, VideoLightbox } from './BitrixVideo';
import { MessageText } from './MessageText';

export interface ActiveThreadTarget {
  parentMessage: ChatMessage;
  parentAuthorName: string;
  threadInfo: CommentThreadInfo;
}

interface ChatViewProps {
  dialogId: string;
  title: string;
  subtitle?: string;
  avatarUrl?: string;
  avatarColor?: string;
  myUserId: string;
  portalOrigin: string;
  counters?: BitrixCounters;
  refreshSignal?: number;
  supportsThreads?: boolean;
  hideHeader?: boolean;
  externalLinkUrl?: string;
  targetMessageId?: number | null;
  onTargetMessageHandled?: () => void;
  onNavigateInternal?: (dialogId: string, messageId?: number, fallbackTitle?: string) => void;
  onOpenUserProfile?: (userId: number) => void;
  onOpenTask?: (taskId: string) => void;
  onOpenThread?: (target: ActiveThreadTarget) => void;
  onMarkedRead?: (dialogId: string) => void;
  onMessageSent?: () => void;
}

function getDayLabel(isoDate: string): string {
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return 'Сегодня';
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate()
  ) {
    return 'Вчера';
  }
  return d.toLocaleDateString('ru-RU', {
    day: 'numeric',
    month: 'long',
    year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
  });
}

function findThreadUnread(counters: BitrixCounters | undefined, commentChatId: number): number {
  if (
    !counters?.CHANNEL_COMMENT ||
    Array.isArray(counters.CHANNEL_COMMENT) ||
    typeof counters.CHANNEL_COMMENT !== 'object' ||
    !commentChatId
  ) {
    return 0;
  }
  const cc = counters.CHANNEL_COMMENT as Record<string, unknown>;
  const direct = cc[String(commentChatId)];
  if (typeof direct === 'number') return direct;
  for (const val of Object.values(cc)) {
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const nested = (val as Record<string, unknown>)[String(commentChatId)];
      if (typeof nested === 'number') return nested;
    }
  }
  return 0;
}

interface StagedAttachment {
  localId: string;
  file: File;
  name: string;
  size: number;
  mime: string;
  isImage: boolean;
  previewUrl?: string;
}

function makeClipboardFilename(mime: string): string {
  const extMap: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/bmp': 'bmp',
  };
  const ext = extMap[mime.toLowerCase()] || 'png';
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(
    now.getHours()
  )}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  return `screenshot_${stamp}.${ext}`;
}

function formatPeerOnlineStatus(user?: ChatUser | null): { text: string; isOnline: boolean } | null {
  if (!user) return null;
  if (user.absent) return { text: 'Отсутствует', isOnline: false };
  if (user.last_activity_date && typeof user.last_activity_date === 'string') {
    const lastMs = new Date(user.last_activity_date).getTime();
    if (!Number.isNaN(lastMs)) {
      const diffMin = (Date.now() - lastMs) / 60000;
      if (diffMin <= 15 && !user.idle) {
        return { text: 'Онлайн', isOnline: true };
      }
      if (diffMin <= 15 && user.idle) {
        return { text: 'Отошёл', isOnline: false };
      }
      return { text: `Был(а) ${formatListDate(user.last_activity_date)}`, isOnline: false };
    }
  }
  if (user.status === 'online' && !user.idle) {
    return { text: 'Онлайн', isOnline: true };
  }
  return null;
}

export const ChatView: React.FC<ChatViewProps> = ({
  dialogId,
  title,
  subtitle,
  avatarUrl,
  avatarColor,
  myUserId,
  portalOrigin,
  counters,
  refreshSignal = 0,
  supportsThreads = false,
  hideHeader = false,
  externalLinkUrl,
  targetMessageId = null,
  onTargetMessageHandled,
  onNavigateInternal,
  onOpenUserProfile,
  onOpenTask,
  onOpenThread,
  onMarkedRead,
  onMessageSent,
}) => {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [users, setUsers] = useState<Record<number, ChatUser>>({});
  const [files, setFiles] = useState<Record<number, ChatFile>>({});
  const [commentThreads, setCommentThreads] = useState<Record<number, CommentThreadInfo>>({});
  const [reactionsMap, setReactionsMap] = useState<Record<number, MessageReactions>>({});
  const [pickerMsgId, setPickerMsgId] = useState<number | null>(null);
  const [chatIdNum, setChatIdNum] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasMoreOlder, setHasMoreOlder] = useState(true);
  const [error, setError] = useState('');

  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [replyTarget, setReplyTarget] = useState<{ author: string; text: string } | null>(null);
  const [editTarget, setEditTarget] = useState<ChatMessage | null>(null);
  const [stagedFiles, setStagedFiles] = useState<StagedAttachment[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<{ file: ChatFile; dataUrl: string } | null>(null);
  const [lightboxVideo, setLightboxVideo] = useState<{ file: ChatFile; videoUrl: string } | null>(null);
  const [playingVideoMsgIds, setPlayingVideoMsgIds] = useState<Record<number, boolean>>({});
  const [highlightedMsgId, setHighlightedMsgId] = useState<number | null>(null);
  const [peerUser, setPeerUser] = useState<ChatUser | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const filePickerRef = useRef<HTMLInputElement | null>(null);
  const stickToBottomRef = useRef(true);
  const lastReadIdRef = useRef<number>(0);
  const lastMessageIdRef = useRef<number>(0);
  const onMarkedReadRef = useRef(onMarkedRead);
  const onMessageSentRef = useRef(onMessageSent);

  onMarkedReadRef.current = onMarkedRead;
  onMessageSentRef.current = onMessageSent;

  const scrollToBottom = useCallback((smooth = false) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto',
    });
  }, []);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distance < 120;
  };

  const fetchLatest = useCallback(
    async (silent = false) => {
      if (!dialogId) return;
      if (!silent) setError('');
      try {
        const data = await getDialogMessages(dialogId, { limit: 40 });
        setMessages((prev) => {
          // Keep optimistic pending messages not yet confirmed
          const pending = prev.filter((m) => m.pending);
          return [...data.messages, ...pending];
        });
        setUsers((prev) => ({ ...prev, ...data.users }));
        setFiles((prev) => ({ ...prev, ...data.files }));
        setHasMoreOlder(data.messages.length >= 40);
        setLoading(false);
        if (data.chatId > 0) setChatIdNum(data.chatId);

        void cacheSet<DialogMessagesPayload>(`msgs:${dialogId}`, data);

        // Fetch reactions + usersShort + commentInfo via v2 API
        if (data.chatId > 0) {
          const v2 = await getChatReactionsV2(data.chatId, { limit: 40 });
          if (Object.keys(v2.users).length > 0) {
            setUsers((prev) => ({ ...prev, ...v2.users }));
          }
          if (Object.keys(v2.reactions).length > 0) {
            setReactionsMap((prev) => ({ ...prev, ...v2.reactions }));
            void cacheSet<Record<number, MessageReactions>>(`reactions:${dialogId}`, v2.reactions);
          }
          if (supportsThreads && Object.keys(v2.commentInfo).length > 0) {
            setCommentThreads((prev) => ({ ...prev, ...v2.commentInfo }));
            void cacheSet<Record<number, CommentThreadInfo>>(`threads:${dialogId}`, v2.commentInfo);
          } else if (supportsThreads && data.messages.length > 0) {
            const ids = data.messages.map((m) => m.id).filter((id) => id > 0);
            if (ids.length > 0) {
              const threadMap = await getCommentInfoForMessages(ids);
              if (Object.keys(threadMap).length > 0) {
                setCommentThreads((prev) => ({ ...prev, ...threadMap }));
                void cacheSet<Record<number, CommentThreadInfo>>(`threads:${dialogId}`, threadMap);
              }
            }
          }
        }

        // Auto mark as read if latest message changed
        const newest = data.messages[data.messages.length - 1];
        if (newest && newest.id > lastReadIdRef.current && document.hasFocus()) {
          lastReadIdRef.current = newest.id;
          void markDialogRead(dialogId, newest.id).then(() => onMarkedReadRef.current?.(dialogId));
        }
      } catch (err) {
        if (!silent) {
          setError(err instanceof Error ? err.message : String(err));
        }
        setLoading(false);
      }
    },
    [dialogId, supportsThreads]
  );

  const fetchLatestRef = useRef(fetchLatest);
  fetchLatestRef.current = fetchLatest;

  // Instant load from local IndexedDB cache ONLY when switching dialogId
  useEffect(() => {
    let cancelled = false;
    setError('');
    setReplyTarget(null);
    setEditTarget(null);
    setPickerMsgId(null);
    setStagedFiles((prev) => {
      for (const f of prev) {
        if (f.previewUrl) URL.revokeObjectURL(f.previewUrl);
      }
      return [];
    });
    setCommentThreads({});
    setReactionsMap({});
    stickToBottomRef.current = true;
    lastReadIdRef.current = 0;
    lastMessageIdRef.current = 0;

    (async () => {
      const [cached, cachedThreads, cachedReactions] = await Promise.all([
        cacheGet<DialogMessagesPayload>(`msgs:${dialogId}`),
        supportsThreads ? cacheGet<Record<number, CommentThreadInfo>>(`threads:${dialogId}`) : Promise.resolve(null),
        cacheGet<Record<number, MessageReactions>>(`reactions:${dialogId}`),
      ]);
      if (!cancelled && cachedThreads) {
        setCommentThreads(cachedThreads);
      }
      if (!cancelled && cachedReactions) {
        setReactionsMap(cachedReactions);
      }
      if (!cancelled && cached && cached.messages.length > 0) {
        setMessages(cached.messages);
        setUsers(cached.users || {});
        setFiles(cached.files || {});
        setLoading(false);
        requestAnimationFrame(() => scrollToBottom(false));
      } else if (!cancelled) {
        setMessages([]);
        setLoading(true);
      }
      if (!cancelled) {
        await fetchLatestRef.current(false);
        requestAnimationFrame(() => scrollToBottom(false));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [dialogId, supportsThreads, scrollToBottom]);

  // Silent background refresh when poller detects updates
  useEffect(() => {
    if (refreshSignal > 0) {
      void fetchLatestRef.current(true);
    }
  }, [refreshSignal]);

  // Auto-scroll only when a genuinely new latest message arrives
  useEffect(() => {
    const newest = messages[messages.length - 1];
    if (newest && newest.id !== lastMessageIdRef.current) {
      lastMessageIdRef.current = newest.id;
      if (stickToBottomRef.current) {
        requestAnimationFrame(() => scrollToBottom(false));
      }
    }
  }, [messages, scrollToBottom]);

  // Load full user profile (avatar, work_position, online status) for personal 1-on-1 dialogs
  const isPersonalDialog = /^\d+$/.test(dialogId);
  useEffect(() => {
    if (!isPersonalDialog) {
      setPeerUser(null);
      return;
    }
    let cancelled = false;
    const peerId = Number(dialogId);
    setPeerUser(null);
    void getImUser(peerId).then((u) => {
      if (!cancelled && u) setPeerUser(u);
    });
    return () => {
      cancelled = true;
    };
  }, [dialogId, isPersonalDialog]);

  // Auto-resize composer textarea vertically for both new messages and editing existing messages
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const maxHeight = 220;
    const nextHeight = Math.min(maxHeight, Math.max(40, el.scrollHeight));
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden';
  }, [draft, editTarget]);

  const stageIncomingFiles = useCallback((incoming: File[], fromClipboard = false) => {
    if (!incoming.length) return;
    const added: StagedAttachment[] = [];
    for (const file of incoming) {
      if (file.size > 50 * 1024 * 1024) {
        setError(`Файл «${file.name}» больше 50 МБ.`);
        continue;
      }
      const mime = file.type || 'application/octet-stream';
      const isImage = mime.startsWith('image/');
      const hasGenericName = !file.name || file.name === 'image.png' || file.name === 'blob';
      const name = fromClipboard && isImage && hasGenericName ? makeClipboardFilename(mime) : file.name || makeClipboardFilename(mime);
      added.push({
        localId: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        file,
        name,
        size: file.size,
        mime,
        isImage,
        previewUrl: isImage ? URL.createObjectURL(file) : undefined,
      });
    }
    if (added.length > 0) {
      setError('');
      setStagedFiles((prev) => [...prev, ...added]);
    }
  }, []);

  const removeStagedFile = useCallback((localId: string) => {
    setStagedFiles((prev) => {
      const target = prev.find((f) => f.localId === localId);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((f) => f.localId !== localId);
    });
  }, []);

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (editTarget) return;
    const items = Array.from(e.clipboardData?.items || []);
    const pastedFiles: File[] = [];
    for (const item of items) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) pastedFiles.push(f);
      }
    }
    if (pastedFiles.length === 0 && e.clipboardData?.files?.length) {
      pastedFiles.push(...Array.from(e.clipboardData.files));
    }
    if (pastedFiles.length > 0) {
      const hasPlainText = Boolean(e.clipboardData?.getData('text/plain'));
      if (!hasPlainText) {
        e.preventDefault();
      }
      stageIncomingFiles(pastedFiles, true);
    }
  };

  const jumpToMessageInCurrentChat = useCallback(
    async (msgId: number) => {
      const tryScroll = (): boolean => {
        const el = scrollRef.current?.querySelector(`[data-msg-id="${msgId}"]`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          setHighlightedMsgId(msgId);
          window.setTimeout(() => {
            setHighlightedMsgId((cur) => (cur === msgId ? null : cur));
          }, 2200);
          return true;
        }
        return false;
      };

      if (tryScroll()) return;

      // If message isn't loaded in current slice yet, fetch messages around it via FIRST_ID / LAST_ID
      try {
        const around = await getDialogMessages(dialogId, { firstId: Math.max(1, msgId - 10), limit: 35 });
        if (around.messages.length > 0) {
          setUsers((prev) => ({ ...prev, ...around.users }));
          setFiles((prev) => ({ ...prev, ...around.files }));
          setMessages((prev) => {
            const byId = new Map<number, ChatMessage>();
            for (const m of prev) byId.set(m.id, m);
            for (const m of around.messages) byId.set(m.id, m);
            return [...byId.values()].sort((a, b) => a.id - b.id);
          });
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              tryScroll();
            });
          });
        }
      } catch {
        // non-fatal
      }
    },
    [dialogId]
  );

  useEffect(() => {
    if (!targetMessageId || loading) return;
    void jumpToMessageInCurrentChat(targetMessageId).finally(() => {
      onTargetMessageHandled?.();
    });
  }, [targetMessageId, loading, jumpToMessageInCurrentChat, onTargetMessageHandled]);

  const handleContextNavigation = useCallback(
    (targetDialogId: string, msgId?: number) => {
      if (targetDialogId === dialogId) {
        if (msgId) void jumpToMessageInCurrentChat(msgId);
        return;
      }
      if (onNavigateInternal) {
        onNavigateInternal(targetDialogId, msgId);
      } else if (portalOrigin) {
        const url = `${portalOrigin}/online/?IM_DIALOG=${encodeURIComponent(targetDialogId)}${
          msgId ? `&IM_MESSAGE=${msgId}` : ''
        }`;
        void openExternalUrl(url);
      }
    },
    [dialogId, jumpToMessageInCurrentChat, onNavigateInternal, portalOrigin]
  );

  const handleUserNavigation = useCallback(
    (userId: string, label: string) => {
      const uid = Number(userId);
      if (onOpenUserProfile && uid > 0) {
        onOpenUserProfile(uid);
      } else if (onNavigateInternal) {
        onNavigateInternal(userId, undefined, label);
      } else if (portalOrigin) {
        void openExternalUrl(`${portalOrigin}/company/personal/user/${userId}/`);
      }
    },
    [onOpenUserProfile, onNavigateInternal, portalOrigin]
  );

  // Close reaction picker on Escape
  useEffect(() => {
    if (pickerMsgId === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPickerMsgId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pickerMsgId]);

  const handleLoadOlder = async () => {
    const oldest = messages.find((m) => m.id > 0);
    if (!oldest || loadingOlder) return;
    setLoadingOlder(true);
    const el = scrollRef.current;
    const prevHeight = el?.scrollHeight || 0;

    try {
      const older = await getDialogMessages(dialogId, { lastId: oldest.id, limit: 40 });
      setHasMoreOlder(older.messages.length >= 40);
      if (older.messages.length > 0) {
        setUsers((prev) => ({ ...prev, ...older.users }));
        setFiles((prev) => ({ ...prev, ...older.files }));
        setMessages((prev) => {
          const existingIds = new Set(prev.map((m) => m.id));
          const uniqueOlder = older.messages.filter((m) => !existingIds.has(m.id));
          return [...uniqueOlder, ...prev];
        });
        if (chatIdNum > 0) {
          const v2Older = await getChatReactionsV2(chatIdNum, { limit: 40, lastId: oldest.id });
          if (Object.keys(v2Older.users).length > 0) {
            setUsers((prev) => ({ ...prev, ...v2Older.users }));
          }
          if (Object.keys(v2Older.reactions).length > 0) {
            setReactionsMap((prev) => ({ ...prev, ...v2Older.reactions }));
          }
          if (supportsThreads && Object.keys(v2Older.commentInfo).length > 0) {
            setCommentThreads((prev) => ({ ...prev, ...v2Older.commentInfo }));
          }
        } else if (supportsThreads) {
          const ids = older.messages.map((m) => m.id).filter((id) => id > 0);
          const extra = await getCommentInfoForMessages(ids);
          setCommentThreads((prev) => ({ ...prev, ...extra }));
        }
        requestAnimationFrame(() => {
          if (el) {
            el.scrollTop = el.scrollHeight - prevHeight;
          }
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingOlder(false);
    }
  };

  const handleSend = async () => {
    const text = draft.trim();
    const hasFiles = stagedFiles.length > 0;
    if ((!text && !hasFiles) || sending) return;

    // Editing an existing message
    if (editTarget) {
      if (!text) return;
      setSending(true);
      try {
        await updateMessage(editTarget.id, text);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === editTarget.id
              ? { ...m, text, params: { ...m.params, IS_EDITED: 'Y' } }
              : m
          )
        );
        setEditTarget(null);
        setDraft('');
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setSending(false);
      }
      return;
    }

    const finalBody = replyTarget
      ? `------------------------------------------------------\n${replyTarget.author}\n${replyTarget.text}\n------------------------------------------------------\n${text}`
      : text;

    // Sending message with attached files / pasted images
    if (hasFiles) {
      const filesToSend = [...stagedFiles];
      setSending(true);
      setError('');
      try {
        const payloads = await Promise.all(
          filesToSend.map(async (item) => ({
            name: item.name,
            mime: item.mime,
            bytes: new Uint8Array(await item.file.arrayBuffer()),
          }))
        );
        await sendChatFiles(chatIdNum, dialogId, payloads, finalBody);
        for (const item of filesToSend) {
          if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
        }
        setStagedFiles([]);
        setDraft('');
        setReplyTarget(null);
        stickToBottomRef.current = true;
        onMessageSentRef.current?.();
        await fetchLatestRef.current(true);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setSending(false);
      }
      return;
    }

    const tempId = -Date.now();
    const optimistic: ChatMessage = {
      id: tempId,
      chat_id: 0,
      author_id: Number(myUserId),
      date: new Date().toISOString(),
      text: finalBody,
      pending: true,
    };

    stickToBottomRef.current = true;
    setMessages((prev) => [...prev, optimistic]);
    setDraft('');
    setReplyTarget(null);
    setSending(true);

    try {
      const createdId = await sendMessage(dialogId, finalBody);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === tempId ? { ...m, id: createdId || tempId, pending: false } : m
        )
      );
      onMessageSentRef.current?.();
      void fetchLatestRef.current(true);
    } catch (err) {
      setMessages((prev) =>
        prev.map((m) => (m.id === tempId ? { ...m, pending: false, failed: true } : m))
      );
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  const handleToggleReaction = async (messageId: number, code: string) => {
    setPickerMsgId(null);
    const myNumId = Number(myUserId);
    const current: MessageReactions = reactionsMap[messageId] || {
      messageId,
      reactionCounters: {},
      reactionUsers: {},
      ownReactions: [],
    };
    const alreadyMine = current.ownReactions.includes(code);

    // Optimistic UI update
    const nextOwn = alreadyMine
      ? current.ownReactions.filter((r) => r !== code)
      : [...current.ownReactions, code];
    const nextCounters = { ...current.reactionCounters };
    const nextUsers = { ...current.reactionUsers };

    const prevCount = nextCounters[code] || 0;
    const prevList = Array.isArray(nextUsers[code]) ? [...nextUsers[code]] : [];

    if (alreadyMine) {
      const updatedCount = Math.max(0, prevCount - 1);
      if (updatedCount === 0) {
        delete nextCounters[code];
        delete nextUsers[code];
      } else {
        nextCounters[code] = updatedCount;
        nextUsers[code] = prevList.filter((uid) => Number(uid) !== myNumId);
      }
    } else {
      nextCounters[code] = prevCount + 1;
      if (!prevList.includes(myNumId)) {
        nextUsers[code] = [...prevList, myNumId];
      }
    }

    setReactionsMap((prev) => ({
      ...prev,
      [messageId]: {
        messageId,
        reactionCounters: nextCounters,
        reactionUsers: nextUsers,
        ownReactions: nextOwn,
      },
    }));

    try {
      if (alreadyMine) {
        await deleteMessageReaction(messageId, code);
      } else {
        await addMessageReaction(messageId, code);
      }
    } catch (err) {
      // Revert on failure
      setReactionsMap((prev) => ({ ...prev, [messageId]: current }));
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async (msg: ChatMessage) => {
    try {
      await deleteMessage(msg.id);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msg.id
            ? { ...m, text: 'Сообщение удалено', params: { ...m.params, IS_DELETED: 'Y' } }
            : m
        )
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTriggerThread = async (msg: ChatMessage, authorName: string) => {
    if (!onOpenThread) return;
    const existing = commentThreads[msg.id];
    if (existing && existing.dialogId) {
      onOpenThread({
        parentMessage: msg,
        parentAuthorName: authorName,
        threadInfo: existing,
      });
      return;
    }
    const opened = await openOrCreateCommentChat(msg.id);
    if (opened) {
      setCommentThreads((prev) => ({ ...prev, [msg.id]: opened }));
      onOpenThread({
        parentMessage: msg,
        parentAuthorName: authorName,
        threadInfo: opened,
      });
    } else {
      setError('У этого сообщения не поддерживается отдельная ветка комментариев.');
    }
  };

  const handleMarkReadNow = async () => {
    const newest = messages[messages.length - 1];
    try {
      await markDialogRead(dialogId, newest?.id > 0 ? newest.id : undefined);
      onMarkedReadRef.current?.(dialogId);
    } catch {
      // ignore
    }
  };

  const resolvedPeer = isPersonalDialog ? peerUser || users[Number(dialogId)] || null : null;
  const headerTitle = resolvedPeer?.name || title;
  const headerAvatarUrl = resolvedPeer?.avatar || avatarUrl;
  const headerAvatarColor = resolvedPeer?.color || avatarColor;
  const headerSubtitle = isPersonalDialog
    ? resolvedPeer?.work_position || (subtitle && subtitle !== 'Личный диалог' ? subtitle : 'Личный диалог')
    : subtitle;
  const peerStatus = isPersonalDialog ? formatPeerOnlineStatus(resolvedPeer) : null;

  return (
    <div className="chat-pane">
      {!hideHeader && (
        <div className="chat-header">
          <div
            className={`chat-header-info${isPersonalDialog && onOpenUserProfile ? ' clickable' : ''}`}
            onClick={() => {
              if (isPersonalDialog && onOpenUserProfile) {
                onOpenUserProfile(Number(dialogId));
              }
            }}
            title={isPersonalDialog ? 'Открыть карточку сотрудника' : undefined}
          >
            <Avatar
              name={headerTitle}
              url={headerAvatarUrl}
              color={headerAvatarColor}
              size={40}
              portalOrigin={portalOrigin}
            />
            <div style={{ minWidth: 0 }}>
              <div className="chat-header-title-row">
                <h2 className="chat-header-title">{headerTitle}</h2>
                {peerStatus && (
                  <span className={`peer-status${peerStatus.isOnline ? ' online' : ''}`}>
                    {peerStatus.text}
                  </span>
                )}
              </div>
              {headerSubtitle && <div className="chat-header-sub">{headerSubtitle}</div>}
            </div>
          </div>

          <div className="chat-header-actions">
            <button
              className="icon-btn"
              onClick={() => void handleMarkReadNow()}
              title="Отметить прочитанным"
            >
              <CheckCheck size={15} /> Прочитано
            </button>
            <button
              className="icon-btn"
              onClick={() => void fetchLatest(false)}
              title="Обновить сообщения"
            >
              <RefreshCw size={14} />
            </button>
            {externalLinkUrl && (
              <button
                className="icon-btn"
                onClick={() => void openExternalUrl(externalLinkUrl)}
                title="Открыть в Bitrix24"
              >
                <ExternalLink size={14} />
              </button>
            )}
          </div>
        </div>
      )}

      {error && (
        <div className="alert-error" style={{ margin: '8px 16px 0' }}>
          {error}
        </div>
      )}

      <div className="messages-scroll" ref={scrollRef} onScroll={handleScroll}>
        {hasMoreOlder && messages.length >= 20 && (
          <button
            className="load-older-btn"
            onClick={handleLoadOlder}
            disabled={loadingOlder}
          >
            {loadingOlder ? 'Загрузка...' : 'Загрузить более ранние сообщения'}
          </button>
        )}

        {loading && messages.length === 0 ? (
          <div className="list-empty">Загрузка сообщений...</div>
        ) : messages.length === 0 ? (
          <div className="list-empty">Сообщений пока нет. Напишите первым!</div>
        ) : (
          messages.map((msg, idx) => {
            const isSystem = msg.author_id === 0;
            const isOwn = String(msg.author_id) === String(myUserId);
            const author = users[msg.author_id];
            const authorName = author?.name || (isOwn ? 'Вы' : `Пользователь #${msg.author_id}`);
            const prevMsg = idx > 0 ? messages[idx - 1] : null;
            const dayLabel = getDayLabel(msg.date);
            const prevDayLabel = prevMsg ? getDayLabel(prevMsg.date) : '';
            const showDayDivider = dayLabel && dayLabel !== prevDayLabel;
            const showAuthor =
              !isSystem &&
              !isOwn &&
              (!prevMsg || prevMsg.author_id !== msg.author_id || showDayDivider);

            const msgFileIds = Array.isArray(msg.params?.FILE_ID) ? msg.params.FILE_ID : [];
            const attachedFiles = msgFileIds
              .map((fid) => files[Number(fid)])
              .filter(Boolean);
            const imageFiles = attachedFiles.filter(
              (f) =>
                f.type === 'image' ||
                ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'].includes(
                  (f.extension || '').toLowerCase()
                )
            );
            const videoFiles = attachedFiles.filter(
              (f) =>
                !imageFiles.includes(f) &&
                (f.type === 'video' ||
                  Boolean(f.isVideoNote) ||
                  ['mp4', 'webm', 'mov', 'm4v', 'ogv'].includes(
                    (f.extension || '').toLowerCase()
                  ))
            );
            const nonImageFiles = attachedFiles.filter(
              (f) => !imageFiles.includes(f) && !videoFiles.includes(f)
            );
            const hasMediaFiles = imageFiles.length > 0 || videoFiles.length > 0;

            const threadInfo = commentThreads[msg.id];
            const threadUnread = threadInfo
              ? findThreadUnread(counters, threadInfo.chatId)
              : 0;
            const threadCount = threadInfo
              ? typeof threadInfo.replyCount === 'number'
                ? threadInfo.replyCount
                : Math.max(0, (threadInfo.messageCount ?? 1) - 1)
              : 0;
            const hasThreadButton = Boolean(
              supportsThreads && onOpenThread && threadInfo && (threadCount > 0 || threadInfo.chatId > 0)
            );
            const isPureImage =
              !isSystem &&
              hasMediaFiles &&
              !msg.text &&
              nonImageFiles.length === 0 &&
              !hasThreadButton;
            const flushTopImages = hasMediaFiles && !msg.text && (!showAuthor || isPureImage);
            const hideOverlayMeta = Boolean(isPureImage && playingVideoMsgIds[msg.id]);

            const hasAttaches = Array.isArray(msg.params?.ATTACH) && msg.params.ATTACH.length > 0;

            return (
              <React.Fragment key={msg.id}>
                {showDayDivider && <div className="day-divider">{dayLabel}</div>}

                <div
                  data-msg-id={msg.id}
                  className={`msg-row${isOwn ? ' own' : ''}${isSystem ? ' system' : ''}${
                    highlightedMsgId === msg.id ? ' msg-highlight' : ''
                  }`}
                >
                  {!isSystem && !isOwn && (
                    <div
                      className={onOpenUserProfile ? 'clickable-user' : undefined}
                      onClick={() => onOpenUserProfile?.(msg.author_id)}
                      title={`Карточка: ${authorName}`}
                    >
                      <Avatar
                        name={authorName}
                        url={author?.avatar}
                        color={author?.color}
                        size={32}
                        portalOrigin={portalOrigin}
                      />
                    </div>
                  )}

                  <div className="msg-col">
                    {isPureImage && showAuthor && (
                      <div
                        className={`msg-author-outside${onOpenUserProfile ? ' clickable-user' : ''}`}
                        onClick={() => onOpenUserProfile?.(msg.author_id)}
                      >
                        {authorName}
                      </div>
                    )}

                    <div className={`msg-bubble${isPureImage ? ' image-only' : ''}`}>
                      {!isPureImage && showAuthor && (
                        <div
                          className={`msg-author${onOpenUserProfile ? ' clickable-user' : ''}`}
                          onClick={() => onOpenUserProfile?.(msg.author_id)}
                        >
                          {authorName}
                        </div>
                      )}

                      {msg.text ? (
                        <MessageText
                          text={msg.text}
                          myUserId={myUserId}
                          onNavigateContext={handleContextNavigation}
                          onNavigateUser={handleUserNavigation}
                          onOpenTask={onOpenTask}
                        />
                      ) : attachedFiles.length === 0 && !hasAttaches ? (
                        <div className="msg-body" style={{ color: 'var(--text-muted)' }}>
                          [Вложение]
                        </div>
                      ) : null}

                      {hasAttaches && msg.params?.ATTACH && (
                        <AttachCard
                          attaches={msg.params.ATTACH}
                          myUserId={myUserId}
                          portalOrigin={portalOrigin}
                          onNavigateContext={handleContextNavigation}
                          onNavigateUser={handleUserNavigation}
                          onOpenTask={onOpenTask}
                        />
                      )}

                      {hasMediaFiles && (
                        <div
                          className={`msg-images-bleed${flushTopImages ? ' flush-top' : ''}${
                            isPureImage ? ' pure-image' : ''
                          }`}
                        >
                          {imageFiles.map((f) => (
                            <BitrixImage
                              key={f.id}
                              file={f}
                              onPreviewOpen={(file, dataUrl) =>
                                setLightboxImage({ file, dataUrl })
                              }
                            />
                          ))}
                          {videoFiles.map((f) => (
                            <BitrixVideo
                              key={f.id}
                              file={f}
                              onExpand={(file, videoUrl) =>
                                setLightboxVideo({ file, videoUrl })
                              }
                              onPlayingChange={(isPlaying) =>
                                setPlayingVideoMsgIds((prev) =>
                                  prev[msg.id] === isPlaying ? prev : { ...prev, [msg.id]: isPlaying }
                                )
                              }
                            />
                          ))}
                        </div>
                      )}

                      {nonImageFiles.length > 0 && (
                        <div className="msg-files">
                          {nonImageFiles.map((f) => (
                            <button
                              key={f.id}
                              className="file-chip"
                              onClick={() => {
                                void getBitrixFileDownloadUrl(f.id)
                                  .then((dl) => openExternalUrl(dl))
                                  .catch(() => {
                                    const fallback = resolveBitrixUrl(
                                      f.urlDownload || f.urlShow,
                                      portalOrigin
                                    );
                                    if (fallback) void openExternalUrl(fallback);
                                  });
                              }}
                            >
                              <FileText size={16} />
                              <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                {f.name}
                              </span>
                              {f.size ? (
                                <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>
                                  {formatFileSize(f.size)}
                                </span>
                              ) : null}
                            </button>
                          ))}
                        </div>
                      )}

                      {hasThreadButton && threadInfo && (
                        <div>
                          <button
                            className="thread-trigger"
                            onClick={() => void handleTriggerThread(msg, authorName)}
                          >
                            <MessageSquare size={13} />
                            <span>Комментарии ({threadCount})</span>
                            {threadUnread > 0 && (
                              <span className="unread-pill" style={{ height: 17, minWidth: 17, fontSize: 10 }}>
                                {threadUnread}
                              </span>
                            )}
                          </button>
                        </div>
                      )}

                      {!hideOverlayMeta && (
                        <div className={`msg-meta${isPureImage ? ' overlay' : ''}`}>
                          {msg.params?.IS_EDITED === 'Y' && <span>изм.</span>}
                          {msg.pending && <span>отправка...</span>}
                          {msg.failed && <span style={{ color: 'var(--danger)' }}>ошибка</span>}
                          <span>{formatMessageTime(msg.date)}</span>
                        </div>
                      )}
                    </div>

                    {/* Reactions Row (below bubble, native Bitrix24 style with mini-avatars) */}
                    {(() => {
                      const rx = reactionsMap[msg.id];
                      const entries = rx
                        ? Object.entries(rx.reactionCounters).filter(([, cnt]) => cnt > 0)
                        : [];
                      if (entries.length === 0) return null;

                      return (
                        <div className={`reactions-row${isOwn ? ' own' : ''}`}>
                          {entries.map(([code, count]) => {
                            const isMine = rx.ownReactions.includes(code);
                            const userIds = rx.reactionUsers[code] || [];
                            const tooltipNames = userIds
                              .map((uid) => users[uid]?.name || `#${uid}`)
                              .join(', ');

                            return (
                              <button
                                key={code}
                                className={`reaction-pill${isMine ? ' own' : ''}`}
                                title={tooltipNames ? `${getReactionEmoji(code)} ${tooltipNames}` : code}
                                onClick={() => void handleToggleReaction(msg.id, code)}
                              >
                                <span className="reaction-emoji">{getReactionEmoji(code)}</span>
                                {userIds.length > 0 && count <= 3 ? (
                                  <span className="reaction-avatars">
                                    {userIds.slice(0, 3).map((uid) => {
                                      const u = users[uid];
                                      return (
                                        <Avatar
                                          key={uid}
                                          name={u?.name || String(uid)}
                                          url={u?.avatar}
                                          color={u?.color}
                                          size={18}
                                          portalOrigin={portalOrigin}
                                        />
                                      );
                                    })}
                                  </span>
                                ) : (
                                  <span className="reaction-count">{count}</span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      );
                    })()}
                  </div>

                  {!isSystem && msg.id > 0 && (
                    <div className={`msg-actions${pickerMsgId === msg.id ? ' visible' : ''}`}>
                      <div style={{ position: 'relative' }}>
                        <button
                          className="msg-mini-btn"
                          title="Поставить реакцию"
                          onClick={() =>
                            setPickerMsgId((cur) => (cur === msg.id ? null : msg.id))
                          }
                        >
                          <SmilePlus size={14} />
                        </button>

                        {pickerMsgId === msg.id && (
                          <div className={`reaction-picker-popover${isOwn ? ' own' : ''}`}>
                            {QUICK_REACTIONS.map((item) => {
                              const active = Boolean(
                                reactionsMap[msg.id]?.ownReactions.includes(item.code)
                              );
                              return (
                                <button
                                  key={item.code}
                                  className={`reaction-pick-btn${active ? ' active' : ''}`}
                                  title={item.label}
                                  onClick={() => void handleToggleReaction(msg.id, item.code)}
                                >
                                  {item.emoji}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      <button
                        className="msg-mini-btn"
                        title="Ответить (цитировать)"
                        onClick={() =>
                          setReplyTarget({
                            author: authorName,
                            text: stripBbCode(msg.text).slice(0, 180),
                          })
                        }
                      >
                        <Reply size={13} />
                      </button>

                      {supportsThreads && onOpenThread && (
                        <button
                          className="msg-mini-btn"
                          title="Ветка комментариев к сообщению"
                          onClick={() => void handleTriggerThread(msg, authorName)}
                        >
                          <MessageSquare size={13} />
                        </button>
                      )}

                      {isOwn && msg.params?.IS_DELETED !== 'Y' && (
                        <>
                          <button
                            className="msg-mini-btn"
                            title="Редактировать"
                            onClick={() => {
                              setEditTarget(msg);
                              setReplyTarget(null);
                              setDraft(msg.text);
                              requestAnimationFrame(() => {
                                const el = textareaRef.current;
                                if (el) {
                                  el.focus();
                                  el.selectionStart = el.value.length;
                                  el.selectionEnd = el.value.length;
                                }
                              });
                            }}
                          >
                            <Pencil size={13} />
                          </button>
                          <button
                            className="msg-mini-btn"
                            title="Удалить"
                            onClick={() => void handleDelete(msg)}
                          >
                            <Trash2 size={13} />
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </React.Fragment>
            );
          })
        )}
      </div>

      <div
        className={`composer-wrap${dragOver ? ' drag-over' : ''}`}
        onDragOver={(e) => {
          if (editTarget) return;
          e.preventDefault();
          if (!dragOver) setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (editTarget) return;
          const dropped = Array.from(e.dataTransfer?.files || []);
          if (dropped.length > 0) stageIncomingFiles(dropped, false);
        }}
      >
        {(replyTarget || editTarget) && (
          <div className="composer-context">
            <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {editTarget ? (
                <>
                  <strong>Редактирование:</strong> {stripBbCode(editTarget.text)}
                </>
              ) : (
                <>
                  <strong>Ответ {replyTarget?.author}:</strong> {replyTarget?.text}
                </>
              )}
            </div>
            <button
              className="msg-mini-btn"
              onClick={() => {
                setReplyTarget(null);
                setEditTarget(null);
                if (editTarget) setDraft('');
              }}
            >
              <X size={13} />
            </button>
          </div>
        )}

        {!editTarget && stagedFiles.length > 0 && (
          <div className="composer-attachments">
            {stagedFiles.map((item) =>
              item.isImage && item.previewUrl ? (
                <div key={item.localId} className="pending-img-tile" title={item.name}>
                  <img src={item.previewUrl} alt={item.name} />
                  <button
                    className="pending-remove-btn"
                    title="Убрать"
                    onClick={() => removeStagedFile(item.localId)}
                  >
                    <X size={12} />
                  </button>
                </div>
              ) : (
                <div key={item.localId} className="pending-file-tile" title={item.name}>
                  <FileText size={14} />
                  <span className="pending-file-name">{item.name}</span>
                  <span className="pending-file-size">{formatFileSize(item.size)}</span>
                  <button
                    className="pending-file-x"
                    title="Убрать"
                    onClick={() => removeStagedFile(item.localId)}
                  >
                    <X size={12} />
                  </button>
                </div>
              )
            )}
          </div>
        )}

        <div className="composer-bar">
          {!editTarget && (
            <>
              <input
                ref={filePickerRef}
                type="file"
                multiple
                style={{ display: 'none' }}
                onChange={(e) => {
                  const chosen = Array.from(e.target.files || []);
                  e.target.value = '';
                  if (chosen.length > 0) stageIncomingFiles(chosen, false);
                }}
              />
              <button
                className="attach-btn"
                type="button"
                disabled={sending}
                title="Прикрепить файлы (также можно вставить скриншот через Ctrl+V или перетащить сюда)"
                onClick={() => filePickerRef.current?.click()}
              >
                <Paperclip size={18} />
              </button>
            </>
          )}

          <textarea
            ref={textareaRef}
            className="composer-input"
            rows={1}
            placeholder={
              stagedFiles.length > 0
                ? 'Подпись к файлам (необязательно)... Enter — отправить'
                : 'Написать сообщение... (Enter — отправить, Shift+Enter — перенос, Ctrl+V — вставить картинку)'
            }
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
          />
          <button
            className="send-btn"
            disabled={sending || (!draft.trim() && stagedFiles.length === 0)}
            onClick={() => void handleSend()}
            title="Отправить"
          >
            {sending ? <Loader2 size={15} className="spin" /> : <Send size={15} />}
          </button>
        </div>
      </div>
      {lightboxImage && (
        <ImageLightbox
          file={lightboxImage.file}
          dataUrl={lightboxImage.dataUrl}
          onClose={() => setLightboxImage(null)}
        />
      )}

      {lightboxVideo && (
        <VideoLightbox
          file={lightboxVideo.file}
          videoUrl={lightboxVideo.videoUrl}
          onClose={() => setLightboxVideo(null)}
        />
      )}
    </div>
  );
};
