import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  Camera,
  Check,
  CheckCheck,
  Copy,
  ExternalLink,
  Eye,
  FileText,
  Loader2,
  MessageSquare,
  Pencil,
  Quote,
  RefreshCw,
  Reply,
  Search,
  SmilePlus,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  addMessageReaction,
  deleteMessage,
  deleteMessageReaction,
  getBitrixFileDownloadUrl,
  getChatDialogInfo,
  getChatMembers,
  getChatReactionsV2,
  getCommentInfoForMessages,
  getDialogMessages,
  getImUser,
  getMessageViewers,
  markDialogRead,
  openOrCreateCommentChat,
  resolveBitrixUrl,
  sendChatFiles,
  sendMessage,
  updateChatAvatar,
  updateChatTitle,
  updateMessage,
  type ChatDialogInfo,
  type ChatMemberItem,
  type MessageViewerItem,
  type OutgoingChatFile,
} from '../services/bitrixApi';
import { formatFileSize, formatListDate, formatMessageTime, stripBbCode } from '../services/bbcode';
import {
  getChatSnapshotSync,
  setChatSnapshotSync,
  type ChatSnapshot,
} from '../services/chatMemoryStore';
import { cacheGet, cacheSet } from '../services/localCache';
import { openExternalUrl } from '../services/notifier';
import { useSmoothWheelScroll } from '../hooks/useSmoothWheelScroll';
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
import { ChatComposer } from './ChatComposer';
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

function formatQuoteTimestamp(isoDate: string): string {
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return '';
  const datePart = d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  const timePart = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  return `${datePart}, ${timePart}`;
}

function buildBitrixQuoteBlock(
  authorName: string,
  isoDate: string,
  dialogId: string,
  messageId: number,
  quotedText: string
): string {
  const ts = formatQuoteTimestamp(isoDate);
  const header = `${authorName}${ts ? ` [${ts}]` : ''} #${dialogId}/${messageId}`;
  return `------------------------------------------------------\n${header}\n${quotedText.trim()}\n------------------------------------------------------\n`;
}

interface CachedV2Meta {
  reactions: Record<number, MessageReactions>;
  commentInfo: Record<number, CommentThreadInfo>;
  additionalMessages: Record<number, ChatMessage>;
  replyIdByMessage: Record<number, number>;
  forwardByMessage: Record<number, { userId?: number }>;
  viewedByOthersByMessage: Record<number, boolean>;
}

function extractNumericChatId(dialogId: string): number {
  if (dialogId.startsWith('chat')) {
    const n = Number(dialogId.slice(4));
    return !Number.isNaN(n) && n > 0 ? n : 0;
  }
  return 0;
}

async function prepareChatAvatarBase64(
  file: File
): Promise<{ previewUrl: string; base64: string }> {
  const objUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Не удалось прочитать изображение'));
      el.src = objUrl;
    });
    const maxDim = 800;
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas недоступен');
    ctx.drawImage(img, 0, 0, w, h);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
    const base64 = dataUrl.split(',')[1] || '';
    return { previewUrl: dataUrl, base64 };
  } finally {
    URL.revokeObjectURL(objUrl);
  }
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
  const initialSnap = getChatSnapshotSync(dialogId);

  const [messages, setMessages] = useState<ChatMessage[]>(() => initialSnap?.messages || []);
  const [users, setUsers] = useState<Record<number, ChatUser>>(() => initialSnap?.users || {});
  const [files, setFiles] = useState<Record<number, ChatFile>>(() => initialSnap?.files || {});
  const [commentThreads, setCommentThreads] = useState<Record<number, CommentThreadInfo>>(
    () => (supportsThreads ? initialSnap?.commentInfo || {} : {})
  );
  const [reactionsMap, setReactionsMap] = useState<Record<number, MessageReactions>>(
    () => initialSnap?.reactions || {}
  );
  const [additionalMessages, setAdditionalMessages] = useState<Record<number, ChatMessage>>(
    () => initialSnap?.additionalMessages || {}
  );
  const [replyIdByMessage, setReplyIdByMessage] = useState<Record<number, number>>(
    () => initialSnap?.replyIdByMessage || {}
  );
  const [forwardByMessage, setForwardByMessage] = useState<Record<number, { userId?: number }>>(
    () => initialSnap?.forwardByMessage || {}
  );
  const [viewedByOthers, setViewedByOthers] = useState<Record<number, boolean>>(
    () => initialSnap?.viewedByOthersByMessage || {}
  );
  const [viewersModal, setViewersModal] = useState<{
    messageId: number;
    loading: boolean;
    viewers: MessageViewerItem[];
    error?: string;
  } | null>(null);
  const [membersModal, setMembersModal] = useState<{
    loading: boolean;
    loadingMore: boolean;
    members: ChatMemberItem[];
    totalCount: number;
    hasMore: boolean;
    ownerId: number;
    managerIds: number[];
    search: string;
    error?: string;
  } | null>(null);
  const [pickerMsgId, setPickerMsgId] = useState<number | null>(null);
  const [chatIdNum, setChatIdNum] = useState<number>(
    () => initialSnap?.chatId || extractNumericChatId(dialogId)
  );
  const [loading, setLoading] = useState<boolean>(() => !(initialSnap && initialSnap.messages.length > 0));
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasMoreOlder, setHasMoreOlder] = useState<boolean>(
    () => initialSnap?.hasMoreOlder ?? true
  );
  const [error, setError] = useState('');

  const [sending, setSending] = useState(false);
  const [replyTarget, setReplyTarget] = useState<{ author: string; text: string } | null>(null);
  const [editTarget, setEditTarget] = useState<ChatMessage | null>(null);
  const [quoteInsert, setQuoteInsert] = useState<{ seq: number; text: string } | null>(null);
  const [msgContextMenu, setMsgContextMenu] = useState<{
    x: number;
    y: number;
    msg: ChatMessage;
    authorName: string;
    isOwn: boolean;
    selectedText: string;
  } | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{ file: ChatFile; dataUrl: string } | null>(null);
  const [lightboxVideo, setLightboxVideo] = useState<{ file: ChatFile; videoUrl: string } | null>(null);
  const [playingVideoMsgIds, setPlayingVideoMsgIds] = useState<Record<number, boolean>>({});
  const [highlightedMsgId, setHighlightedMsgId] = useState<number | null>(null);
  const [showScrollDown, setShowScrollDown] = useState(false);
  const [unseenBelowCount, setUnseenBelowCount] = useState(0);
  const [peerUser, setPeerUser] = useState<ChatUser | null>(null);
  const [chatDialogInfo, setChatDialogInfo] = useState<ChatDialogInfo | null>(null);
  const [editChatModal, setEditChatModal] = useState<{
    title: string;
    pendingAvatarPreview: string | null;
    pendingAvatarBase64: string | null;
    saving: boolean;
    error: string;
  } | null>(null);
  const chatAvatarInputRef = useRef<HTMLInputElement | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);

  useSmoothWheelScroll(scrollRef, {
    resetKey: dialogId,
    onWheelDirection: (dy) => {
      if (dy < 0) {
        stickToBottomRef.current = false;
      }
    },
  });
  const lastScrollTopRef = useRef(0);
  const lastScrollHeightRef = useRef(0);
  const isProgrammaticScrollRef = useRef(false);
  const lastReadIdRef = useRef<number>(0);
  const lastMessageIdRef = useRef<number>(0);
  const fetchSeqRef = useRef(0);
  const chatIdRef = useRef(chatIdNum);
  const messagesRef = useRef<ChatMessage[]>(messages);
  const onMarkedReadRef = useRef(onMarkedRead);
  const onMessageSentRef = useRef(onMessageSent);

  chatIdRef.current = chatIdNum;
  messagesRef.current = messages;
  onMarkedReadRef.current = onMarkedRead;
  onMessageSentRef.current = onMessageSent;

  const scrollToBottom = useCallback((smooth = false) => {
    const el = scrollRef.current;
    if (!el) return;
    isProgrammaticScrollRef.current = true;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto',
    });
    lastScrollTopRef.current = el.scrollTop;
    lastScrollHeightRef.current = el.scrollHeight;
    requestAnimationFrame(() => {
      isProgrammaticScrollRef.current = false;
    });
  }, []);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el || isProgrammaticScrollRef.current) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    // Ignore scroll events caused purely by content height growing (e.g. an image finishing decode)
    const heightGrew = el.scrollHeight > lastScrollHeightRef.current + 2;
    const movedUp = el.scrollTop < lastScrollTopRef.current - 2;

    if (movedUp && distance > 80) {
      stickToBottomRef.current = false;
    } else if (!heightGrew) {
      stickToBottomRef.current = distance < 100;
    }

    if (distance > 280) {
      setShowScrollDown(true);
    } else if (distance < 120) {
      setShowScrollDown(false);
      setUnseenBelowCount(0);
    }

    lastScrollTopRef.current = el.scrollTop;
    lastScrollHeightRef.current = el.scrollHeight;
  };

  const fetchLatest = useCallback(
    async (silent = false) => {
      if (!dialogId) return;
      const reqSeq = ++fetchSeqRef.current;
      if (!silent) setError('');
      try {
        const knownChatId = extractNumericChatId(dialogId) || chatIdRef.current;

        // Fetch v1 messages and v2 metadata (reactions, replies, comment threads, read ticks)
        // in parallel when chatId is already known, and commit ALL state together in one frame!
        let data: DialogMessagesPayload;
        let v2: Awaited<ReturnType<typeof getChatReactionsV2>> | null = null;

        if (knownChatId > 0) {
          const [v1Res, v2Res] = await Promise.all([
            getDialogMessages(dialogId, { limit: 40 }),
            getChatReactionsV2(knownChatId, { limit: 40 }),
          ]);
          data = v1Res;
          v2 = v2Res;
        } else {
          data = await getDialogMessages(dialogId, { limit: 40 });
          if (reqSeq !== fetchSeqRef.current) return;
          if (data.chatId > 0) {
            v2 = await getChatReactionsV2(data.chatId, { limit: 40 });
          }
        }

        // Discard stale response if a newer fetchLatest started while we were awaiting
        if (reqSeq !== fetchSeqRef.current) return;

        // Resolve fallback comment threads only if v2 didn't return any
        let resolvedCommentInfo: Record<number, CommentThreadInfo> = v2?.commentInfo || {};
        if (
          supportsThreads &&
          Object.keys(resolvedCommentInfo).length === 0 &&
          data.messages.length > 0
        ) {
          const ids = data.messages.map((m) => m.id).filter((id) => id > 0);
          if (ids.length > 0) {
            resolvedCommentInfo = await getCommentInfoForMessages(ids);
            if (reqSeq !== fetchSeqRef.current) return;
          }
        }

        const mergedUsers = { ...data.users, ...(v2?.users || {}) };
        const nextHasMore = data.messages.length >= 40;

        // Non-destructive merge: keep older loaded history AND never let a lagging response drop newer messages
        const mergeMessageList = (prev: ChatMessage[]): ChatMessage[] => {
          const pending = prev.filter((m) => m.pending && m.id < 0);
          if (data.messages.length === 0) {
            return prev.length > 0 ? prev : [];
          }
          const byId = new Map<number, ChatMessage>();
          for (const m of prev) {
            if (m.id > 0) byId.set(m.id, m);
          }
          for (const m of data.messages) {
            if (m.id > 0) byId.set(m.id, m);
          }
          const mergedReal = [...byId.values()].sort((a, b) => a.id - b.id);
          return [...mergedReal, ...pending];
        };

        const prevSnap = getChatSnapshotSync(dialogId);
        const mergedMessagesForSnap = mergeMessageList(prevSnap?.messages || []).filter(
          (m) => m.id > 0
        );
        const latestWindowForCache = mergedMessagesForSnap.slice(-40);

        const nextReactionsMerged: Record<number, MessageReactions> = {
          ...(prevSnap?.reactions || {}),
        };
        if (v2) {
          for (const mid of v2.messageIds) {
            if (v2.reactions[mid]) nextReactionsMerged[mid] = v2.reactions[mid];
            else delete nextReactionsMerged[mid];
          }
          for (const [k, rx] of Object.entries(v2.reactions)) {
            nextReactionsMerged[Number(k)] = rx;
          }
        }

        const snap: ChatSnapshot = {
          chatId: data.chatId || prevSnap?.chatId || knownChatId,
          messages: latestWindowForCache,
          users: { ...(prevSnap?.users || {}), ...mergedUsers },
          files: { ...(prevSnap?.files || {}), ...data.files },
          reactions: nextReactionsMerged,
          commentInfo: { ...(prevSnap?.commentInfo || {}), ...resolvedCommentInfo },
          additionalMessages: {
            ...(prevSnap?.additionalMessages || {}),
            ...(v2?.additionalMessages || {}),
          },
          replyIdByMessage: {
            ...(prevSnap?.replyIdByMessage || {}),
            ...(v2?.replyIdByMessage || {}),
          },
          forwardByMessage: {
            ...(prevSnap?.forwardByMessage || {}),
            ...(v2?.forwardByMessage || {}),
          },
          viewedByOthersByMessage: {
            ...(prevSnap?.viewedByOthersByMessage || {}),
            ...(v2?.viewedByOthersByMessage || {}),
          },
          hasMoreOlder: nextHasMore,
          updatedAt: Date.now(),
        };
        setChatSnapshotSync(dialogId, snap);

        // Single atomic React 19 state batch — zero secondary layout shift!
        setMessages((prev) => mergeMessageList(prev));
        setUsers((prev) => ({ ...prev, ...mergedUsers }));
        setFiles((prev) => ({ ...prev, ...data.files }));
        setHasMoreOlder(nextHasMore);
        setLoading(false);
        if (snap.chatId > 0) setChatIdNum(snap.chatId);

        if (v2) {
          if (v2.messageIds.length > 0 || Object.keys(v2.reactions).length > 0) {
            setReactionsMap((prev) => {
              const next: Record<number, MessageReactions> = { ...prev };
              for (const mid of v2!.messageIds) {
                if (v2!.reactions[mid]) next[mid] = v2!.reactions[mid];
                else delete next[mid];
              }
              for (const [k, rx] of Object.entries(v2!.reactions)) {
                next[Number(k)] = rx;
              }
              return next;
            });
          }
          if (Object.keys(v2.additionalMessages).length > 0) {
            setAdditionalMessages((prev) => ({ ...prev, ...v2!.additionalMessages }));
          }
          if (Object.keys(v2.replyIdByMessage).length > 0) {
            setReplyIdByMessage((prev) => ({ ...prev, ...v2!.replyIdByMessage }));
          }
          if (Object.keys(v2.forwardByMessage).length > 0) {
            setForwardByMessage((prev) => ({ ...prev, ...v2!.forwardByMessage }));
          }
          if (Object.keys(v2.viewedByOthersByMessage).length > 0) {
            setViewedByOthers((prev) => ({ ...prev, ...v2!.viewedByOthersByMessage }));
          }
        }
        if (supportsThreads && Object.keys(resolvedCommentInfo).length > 0) {
          setCommentThreads((prev) => ({ ...prev, ...resolvedCommentInfo }));
        }

        // Persist L2 IndexedDB cache for instant startup after app restart
        void cacheSet<DialogMessagesPayload>(`msgs:${dialogId}`, {
          ...data,
          users: mergedUsers,
        });
        if (v2) {
          void cacheSet<CachedV2Meta>(`v2meta:${dialogId}`, {
            reactions: snap.reactions,
            commentInfo: snap.commentInfo,
            additionalMessages: snap.additionalMessages,
            replyIdByMessage: snap.replyIdByMessage,
            forwardByMessage: snap.forwardByMessage,
            viewedByOthersByMessage: snap.viewedByOthersByMessage,
          });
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

  // Position scroll at bottom BEFORE first browser paint when opening a RAM-cached chat
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && messages.length > 0) {
      isProgrammaticScrollRef.current = true;
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
      lastScrollHeightRef.current = el.scrollHeight;
      lastMessageIdRef.current = messages[messages.length - 1].id;
      requestAnimationFrame(() => {
        isProgrammaticScrollRef.current = false;
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dialogId]);

  // Keep viewport locked to the bottom whenever media/images finish decoding while pinned to bottom
  useEffect(() => {
    const inner = innerRef.current;
    if (!inner || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (!stickToBottomRef.current || loadingOlder) return;
      const el = scrollRef.current;
      if (!el) return;
      isProgrammaticScrollRef.current = true;
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
      lastScrollHeightRef.current = el.scrollHeight;
      requestAnimationFrame(() => {
        isProgrammaticScrollRef.current = false;
      });
    });
    ro.observe(inner);
    return () => ro.disconnect();
  }, [loadingOlder]);

  // Hydrate from L1 RAM -> L2 IndexedDB -> quiet background sync
  useEffect(() => {
    let cancelled = false;
    setError('');
    setReplyTarget(null);
    setEditTarget(null);
    setPickerMsgId(null);
    setViewersModal(null);
    setMembersModal(null);
    setEditChatModal(null);
    setShowScrollDown(false);
    setUnseenBelowCount(0);
    stickToBottomRef.current = true;
    lastReadIdRef.current = 0;

    const memSnap = getChatSnapshotSync(dialogId);
    if (memSnap && memSnap.messages.length > 0) {
      // Already rendered synchronously on frame 0 from RAM!
      lastMessageIdRef.current = memSnap.messages[memSnap.messages.length - 1].id;
      setMessages(memSnap.messages);
      setUsers(memSnap.users);
      setFiles(memSnap.files);
      setCommentThreads(supportsThreads ? memSnap.commentInfo : {});
      setReactionsMap(memSnap.reactions);
      setAdditionalMessages(memSnap.additionalMessages);
      setReplyIdByMessage(memSnap.replyIdByMessage);
      setForwardByMessage(memSnap.forwardByMessage);
      setViewedByOthers(memSnap.viewedByOthersByMessage);
      setHasMoreOlder(memSnap.hasMoreOlder);
      setChatIdNum(memSnap.chatId);
      setLoading(false);

      // Quietly refresh from server in background without touching scroll unless new messages arrive
      void fetchLatestRef.current(true);
      return () => {
        cancelled = true;
      };
    }

    // Not in RAM yet: try L2 IndexedDB first, then sync with server
    lastMessageIdRef.current = 0;
    setCommentThreads({});
    setReactionsMap({});
    setAdditionalMessages({});
    setReplyIdByMessage({});
    setForwardByMessage({});
    setViewedByOthers({});

    (async () => {
      const [cached, cachedMeta] = await Promise.all([
        cacheGet<DialogMessagesPayload>(`msgs:${dialogId}`),
        cacheGet<CachedV2Meta>(`v2meta:${dialogId}`),
      ]);
      if (!cancelled && cached && cached.messages.length > 0) {
        const snap: ChatSnapshot = {
          chatId: cached.chatId || extractNumericChatId(dialogId),
          messages: cached.messages,
          users: cached.users || {},
          files: cached.files || {},
          reactions: cachedMeta?.reactions || {},
          commentInfo: cachedMeta?.commentInfo || {},
          additionalMessages: cachedMeta?.additionalMessages || {},
          replyIdByMessage: cachedMeta?.replyIdByMessage || {},
          forwardByMessage: cachedMeta?.forwardByMessage || {},
          viewedByOthersByMessage: cachedMeta?.viewedByOthersByMessage || {},
          hasMoreOlder: cached.messages.length >= 40,
          updatedAt: Date.now(),
        };
        setChatSnapshotSync(dialogId, snap);
        lastMessageIdRef.current = snap.messages[snap.messages.length - 1].id;
        setMessages(snap.messages);
        setUsers(snap.users);
        setFiles(snap.files);
        if (supportsThreads) setCommentThreads(snap.commentInfo);
        setReactionsMap(snap.reactions);
        setAdditionalMessages(snap.additionalMessages);
        setReplyIdByMessage(snap.replyIdByMessage);
        setForwardByMessage(snap.forwardByMessage);
        setViewedByOthers(snap.viewedByOthersByMessage);
        setHasMoreOlder(snap.hasMoreOlder);
        setChatIdNum(snap.chatId);
        setLoading(false);
        requestAnimationFrame(() => scrollToBottom(false));
        void fetchLatestRef.current(true);
      } else if (!cancelled) {
        setMessages([]);
        setLoading(true);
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

  // Live background sync for NEW messages, reactions (add & remove), read ticks (✓ -> ✓✓), and comment counts
  useEffect(() => {
    let cancelled = false;
    let tickInFlight = false;

    const runLiveTick = () => {
      if (cancelled || tickInFlight || document.visibilityState !== 'visible') return;
      const cid = chatIdRef.current || extractNumericChatId(dialogId);
      if (!cid || cid <= 0) {
        // Personal dialog whose chat_id hasn't resolved yet: self-heal via full fetchLatest
        void fetchLatestRef.current(true);
        return;
      }

      tickInFlight = true;
      void getChatReactionsV2(cid, { limit: 40 })
        .then((v2) => {
          if (cancelled) return;

          // Self-healing check: if server has any message ID not present in our displayed messages,
          // trigger fetchLatest immediately even if im.recent.list didn't report a change!
          if (v2.messageIds.length > 0) {
            const currentIds = new Set<number>();
            let currentMaxId = 0;
            for (const m of messagesRef.current) {
              if (m.id > 0) {
                currentIds.add(m.id);
                if (m.id > currentMaxId) currentMaxId = m.id;
              }
            }
            const hasNewOrMissing = v2.messageIds.some(
              (id) => id > currentMaxId || (currentIds.size > 0 && !currentIds.has(id) && id > currentMaxId - 200)
            );
            if (hasNewOrMissing) {
              void fetchLatestRef.current(true);
              return;
            }
          }

          if (Object.keys(v2.users).length > 0) {
            setUsers((prev) => {
              let hasNew = false;
              for (const k of Object.keys(v2.users)) {
                if (!prev[Number(k)]) {
                  hasNew = true;
                  break;
                }
              }
              return hasNew ? { ...prev, ...v2.users } : prev;
            });
          }

          let updatedReactionsSnapshot: Record<number, MessageReactions> | null = null;
          if (v2.messageIds.length > 0 || Object.keys(v2.reactions).length > 0) {
            setReactionsMap((prev) => {
              const next: Record<number, MessageReactions> = { ...prev };
              for (const mid of v2.messageIds) {
                if (v2.reactions[mid]) {
                  next[mid] = v2.reactions[mid];
                } else {
                  delete next[mid];
                }
              }
              for (const [k, rx] of Object.entries(v2.reactions)) {
                next[Number(k)] = rx;
              }
              if (JSON.stringify(prev) === JSON.stringify(next)) {
                return prev;
              }
              updatedReactionsSnapshot = next;
              return next;
            });
          }

          if (Object.keys(v2.viewedByOthersByMessage).length > 0) {
            setViewedByOthers((prev) => {
              let changed = false;
              for (const [k, val] of Object.entries(v2.viewedByOthersByMessage)) {
                if (prev[Number(k)] !== val) {
                  changed = true;
                  break;
                }
              }
              if (!changed) return prev;
              return { ...prev, ...v2.viewedByOthersByMessage };
            });
          }

          if (supportsThreads && Object.keys(v2.commentInfo).length > 0) {
            setCommentThreads((prev) => ({ ...prev, ...v2.commentInfo }));
          }

          const existingSnap = getChatSnapshotSync(dialogId);
          if (existingSnap) {
            const nextSnapReactions =
              updatedReactionsSnapshot || { ...existingSnap.reactions, ...v2.reactions };
            setChatSnapshotSync(dialogId, {
              ...existingSnap,
              users: { ...existingSnap.users, ...v2.users },
              viewedByOthersByMessage: {
                ...existingSnap.viewedByOthersByMessage,
                ...v2.viewedByOthersByMessage,
              },
              reactions: nextSnapReactions,
              commentInfo: supportsThreads
                ? { ...existingSnap.commentInfo, ...v2.commentInfo }
                : existingSnap.commentInfo,
              updatedAt: Date.now(),
            });
          }
        })
        .catch(() => {
          // non-fatal background tick
        })
        .finally(() => {
          tickInFlight = false;
        });
    };

    const timer = window.setInterval(runLiveTick, 4000);
    const onResume = () => {
      if (document.visibilityState === 'visible') {
        void fetchLatestRef.current(true);
      }
    };
    window.addEventListener('focus', onResume);
    document.addEventListener('visibilitychange', onResume);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', onResume);
      document.removeEventListener('visibilitychange', onResume);
    };
  }, [chatIdNum, dialogId, supportsThreads]);

  // Auto-scroll only when a genuinely new latest message arrives
  useEffect(() => {
    const newest = messages[messages.length - 1];
    if (newest && newest.id !== lastMessageIdRef.current) {
      const prevNewestId = lastMessageIdRef.current;
      lastMessageIdRef.current = newest.id;
      if (stickToBottomRef.current) {
        requestAnimationFrame(() => scrollToBottom(false));
      } else if (prevNewestId > 0 && newest.id > prevNewestId) {
        setUnseenBelowCount((c) => c + 1);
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

  // Load group chat details & edit permissions (manage_ui / owner / manager)
  useEffect(() => {
    if (isPersonalDialog || hideHeader || !dialogId.startsWith('chat')) {
      setChatDialogInfo(null);
      return;
    }
    let cancelled = false;
    void getChatDialogInfo(dialogId, myUserId).then((info) => {
      if (!cancelled) setChatDialogInfo(info);
    });
    return () => {
      cancelled = true;
    };
  }, [dialogId, isPersonalDialog, hideHeader, myUserId]);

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

  // Close reaction picker, modals & message context menu on Escape or click outside
  useEffect(() => {
    if (pickerMsgId === null && !msgContextMenu && !viewersModal && !membersModal && !editChatModal)
      return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPickerMsgId(null);
        setMsgContextMenu(null);
        setViewersModal(null);
        setMembersModal(null);
        setEditChatModal((prev) => (prev?.saving ? prev : null));
      }
    };
    const onClick = () => {
      if (msgContextMenu) setMsgContextMenu(null);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('click', onClick);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('click', onClick);
    };
  }, [pickerMsgId, msgContextMenu, viewersModal, membersModal, editChatModal]);

  const handleOpenEditChat = useCallback(() => {
    setEditChatModal({
      title: chatDialogInfo?.name || title,
      pendingAvatarPreview: null,
      pendingAvatarBase64: null,
      saving: false,
      error: '',
    });
  }, [chatDialogInfo?.name, title]);

  const handleChatAvatarFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setEditChatModal((prev) =>
        prev ? { ...prev, error: 'Выберите файл изображения (PNG, JPG, WebP)' } : null
      );
      return;
    }
    try {
      const { previewUrl, base64 } = await prepareChatAvatarBase64(file);
      setEditChatModal((prev) =>
        prev
          ? {
              ...prev,
              pendingAvatarPreview: previewUrl,
              pendingAvatarBase64: base64,
              error: '',
            }
          : null
      );
    } catch (err) {
      setEditChatModal((prev) =>
        prev
          ? { ...prev, error: err instanceof Error ? err.message : String(err) }
          : null
      );
    }
  };

  const handleSaveEditChat = async () => {
    if (!editChatModal || editChatModal.saving) return;
    const nextTitle = editChatModal.title.trim();
    const currentTitle = (chatDialogInfo?.name || title).trim();
    const titleChanged = Boolean(nextTitle && nextTitle !== currentTitle);
    const avatarChanged = Boolean(editChatModal.pendingAvatarBase64);

    if (!nextTitle) {
      setEditChatModal((prev) =>
        prev ? { ...prev, error: 'Название чата не может быть пустым' } : null
      );
      return;
    }
    if (!titleChanged && !avatarChanged) {
      setEditChatModal(null);
      return;
    }

    setEditChatModal((prev) => (prev ? { ...prev, saving: true, error: '' } : null));
    const effectiveChatId = chatDialogInfo?.id || chatIdNum;
    try {
      if (titleChanged) {
        await updateChatTitle(effectiveChatId, dialogId, nextTitle);
      }
      if (avatarChanged && editChatModal.pendingAvatarBase64) {
        await updateChatAvatar(effectiveChatId, dialogId, editChatModal.pendingAvatarBase64);
      }
      const freshInfo = await getChatDialogInfo(dialogId, myUserId);
      if (freshInfo) {
        setChatDialogInfo(freshInfo);
      } else if (titleChanged) {
        setChatDialogInfo((prev) => (prev ? { ...prev, name: nextTitle } : prev));
      }
      onMessageSentRef.current?.();
      void fetchLatestRef.current(true);
      setEditChatModal(null);
    } catch (err) {
      setEditChatModal((prev) =>
        prev
          ? {
              ...prev,
              saving: false,
              error: err instanceof Error ? err.message : String(err),
            }
          : null
      );
    }
  };

  const handleOpenMembers = useCallback(async () => {
    setMembersModal({
      loading: true,
      loadingMore: false,
      members: [],
      totalCount: 0,
      hasMore: false,
      ownerId: 0,
      managerIds: [],
      search: '',
    });
    try {
      const res = await getChatMembers(dialogId, chatIdNum, 0, 50);
      setMembersModal((prev) =>
        prev
          ? {
              ...prev,
              loading: false,
              members: res.members,
              totalCount: res.totalCount,
              hasMore: res.hasMore,
              ownerId: res.ownerId,
              managerIds: res.managerIds,
            }
          : null
      );
    } catch (err) {
      setMembersModal((prev) =>
        prev
          ? {
              ...prev,
              loading: false,
              error: err instanceof Error ? err.message : String(err),
            }
          : null
      );
    }
  }, [dialogId, chatIdNum]);

  const handleLoadMoreMembers = useCallback(async () => {
    if (!membersModal || membersModal.loadingMore || !membersModal.hasMore) return;
    const offset = membersModal.members.length;
    setMembersModal((prev) => (prev ? { ...prev, loadingMore: true } : null));
    try {
      const res = await getChatMembers(dialogId, chatIdNum, offset, 50);
      setMembersModal((prev) => {
        if (!prev) return null;
        const managerSet = new Set(prev.managerIds);
        const existing = new Set(prev.members.map((m) => m.id));
        const extra = res.members
          .filter((m) => !existing.has(m.id))
          .map((m) => ({
            ...m,
            role:
              m.id === prev.ownerId
                ? ('owner' as const)
                : managerSet.has(m.id)
                  ? ('manager' as const)
                  : m.role,
          }));
        const merged = [...prev.members, ...extra];
        return {
          ...prev,
          loadingMore: false,
          members: merged,
          totalCount: Math.max(prev.totalCount, res.totalCount, merged.length),
          hasMore: res.hasMore,
        };
      });
    } catch {
      setMembersModal((prev) => (prev ? { ...prev, loadingMore: false } : null));
    }
  }, [dialogId, chatIdNum, membersModal]);

  const handleOpenViewers = useCallback(async (messageId: number) => {
    setMsgContextMenu(null);
    setViewersModal({ messageId, loading: true, viewers: [] });
    try {
      const res = await getMessageViewers(messageId);
      setViewersModal({ messageId, loading: false, viewers: res.viewers });
    } catch (err) {
      setViewersModal({
        messageId,
        loading: false,
        viewers: [],
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }, []);

  const handleInsertQuote = useCallback(
    (msg: ChatMessage, authorName: string, selectedText: string) => {
      const body = (selectedText || stripBbCode(msg.text) || '[Вложение]').trim();
      const block = buildBitrixQuoteBlock(authorName, msg.date, dialogId, msg.id, body);
      setEditTarget(null);
      setQuoteInsert((prev) => ({ seq: (prev?.seq || 0) + 1, text: block }));
      setMsgContextMenu(null);
    },
    [dialogId]
  );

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
          if (Object.keys(v2Older.additionalMessages).length > 0) {
            setAdditionalMessages((prev) => ({ ...prev, ...v2Older.additionalMessages }));
          }
          if (Object.keys(v2Older.replyIdByMessage).length > 0) {
            setReplyIdByMessage((prev) => ({ ...prev, ...v2Older.replyIdByMessage }));
          }
          if (Object.keys(v2Older.forwardByMessage).length > 0) {
            setForwardByMessage((prev) => ({ ...prev, ...v2Older.forwardByMessage }));
          }
          if (Object.keys(v2Older.viewedByOthersByMessage).length > 0) {
            setViewedByOthers((prev) => ({ ...prev, ...v2Older.viewedByOthersByMessage }));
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

  const handleComposerSendText = useCallback(
    async (text: string): Promise<boolean> => {
      if (sending) return false;

      if (editTarget) {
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
          return true;
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
          return false;
        } finally {
          setSending(false);
        }
      }

      const finalBody = replyTarget
        ? `------------------------------------------------------\n${replyTarget.author}\n${replyTarget.text}\n------------------------------------------------------\n${text}`
        : text;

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
        return true;
      } catch (err) {
        setMessages((prev) =>
          prev.map((m) => (m.id === tempId ? { ...m, pending: false, failed: true } : m))
        );
        setError(err instanceof Error ? err.message : String(err));
        return false;
      } finally {
        setSending(false);
      }
    },
    [dialogId, editTarget, myUserId, replyTarget, sending]
  );

  const handleComposerSendFiles = useCallback(
    async (payloads: OutgoingChatFile[], caption: string): Promise<boolean> => {
      if (sending) return false;
      const finalBody = replyTarget
        ? `------------------------------------------------------\n${replyTarget.author}\n${replyTarget.text}\n------------------------------------------------------\n${caption}`
        : caption;

      setSending(true);
      setError('');
      try {
        await sendChatFiles(chatIdNum, dialogId, payloads, finalBody);
        setReplyTarget(null);
        stickToBottomRef.current = true;
        onMessageSentRef.current?.();
        await fetchLatestRef.current(true);
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return false;
      } finally {
        setSending(false);
      }
    },
    [chatIdNum, dialogId, replyTarget, sending]
  );

  const handleCancelComposerContext = useCallback(() => {
    setReplyTarget(null);
    setEditTarget(null);
  }, []);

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

  const messageByIdMap = React.useMemo(() => {
    const map = new Map<number, ChatMessage>();
    for (const [k, v] of Object.entries(additionalMessages)) {
      map.set(Number(k), v);
    }
    for (const m of messages) {
      if (m.id > 0) map.set(m.id, m);
    }
    return map;
  }, [additionalMessages, messages]);

  const resolvedPeer = isPersonalDialog ? peerUser || users[Number(dialogId)] || null : null;
  const headerTitle = isPersonalDialog
    ? resolvedPeer?.name || title
    : chatDialogInfo?.name || title;
  const headerAvatarUrl = isPersonalDialog
    ? resolvedPeer?.avatar || avatarUrl
    : chatDialogInfo?.avatar || avatarUrl;
  const headerAvatarColor = isPersonalDialog
    ? resolvedPeer?.color || avatarColor
    : chatDialogInfo?.color || avatarColor;
  const headerSubtitle = isPersonalDialog
    ? resolvedPeer?.work_position || (subtitle && subtitle !== 'Личный диалог' ? subtitle : 'Личный диалог')
    : subtitle;
  const peerStatus = isPersonalDialog ? formatPeerOnlineStatus(resolvedPeer) : null;
  const canEditChat = Boolean(!isPersonalDialog && chatDialogInfo?.canManageUi);

  return (
    <div className="chat-pane">
      {!hideHeader && (
        <div className="chat-header">
          <div
            className={`chat-header-info${
              (isPersonalDialog && onOpenUserProfile) || !isPersonalDialog ? ' clickable' : ''
            }`}
            onClick={() => {
              if (isPersonalDialog && onOpenUserProfile) {
                onOpenUserProfile(Number(dialogId));
              } else if (!isPersonalDialog) {
                void handleOpenMembers();
              }
            }}
            title={
              isPersonalDialog ? 'Открыть карточку сотрудника' : 'Показать участников чата'
            }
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
            {!isPersonalDialog && (
              <button
                className="icon-btn"
                onClick={() => void handleOpenMembers()}
                title="Список участников чата"
              >
                <Users size={15} /> Участники
              </button>
            )}
            {canEditChat && (
              <button
                className="icon-btn"
                onClick={handleOpenEditChat}
                title="Редактировать название и аватарку чата"
              >
                <Pencil size={14} />
              </button>
            )}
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

      <div className="messages-stage">
      <div className="messages-scroll" ref={scrollRef} onScroll={handleScroll}>
        <div className="messages-inner" ref={innerRef}>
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

            const replyId = Number(msg.params?.REPLY_ID || replyIdByMessage[msg.id] || 0);
            const fwdInfo = forwardByMessage[msg.id];
            const fwdUserName = fwdInfo?.userId ? users[fwdInfo.userId]?.name : '';
            const repliedMsg = replyId > 0 ? messageByIdMap.get(replyId) || null : null;
            const repliedAuthorName = repliedMsg
              ? users[repliedMsg.author_id]?.name ||
                (String(repliedMsg.author_id) === String(myUserId)
                  ? 'Вы'
                  : repliedMsg.author_id > 0
                    ? `Пользователь #${repliedMsg.author_id}`
                    : 'Bitrix24')
              : '';
            const repliedSnippet = repliedMsg
              ? stripBbCode(repliedMsg.text) || '[Вложение]'
              : '';
            const hasAttaches = Array.isArray(msg.params?.ATTACH) && msg.params.ATTACH.length > 0;
            const hasReadTick = Boolean(isOwn && msg.id > 0 && !msg.pending && !msg.failed);
            const canInlineMeta = Boolean(
              !hasThreadButton &&
                !hasMediaFiles &&
                nonImageFiles.length === 0 &&
                !hasAttaches &&
                msg.text &&
                !hideOverlayMeta
            );
            const inlineMetaWidth =
              46 +
              (hasReadTick ? 20 : 0) +
              (msg.params?.IS_EDITED === 'Y' ? 30 : 0) +
              (msg.pending ? 64 : 0) +
              (msg.failed ? 44 : 0);

            const metaInner = (
              <>
                {msg.params?.IS_EDITED === 'Y' && <span>изм.</span>}
                {msg.pending && <span>отправка...</span>}
                {msg.failed && <span style={{ color: 'var(--danger)' }}>ошибка</span>}
                <span>{formatMessageTime(msg.date)}</span>
                {hasReadTick && (
                  <button
                    type="button"
                    className={`msg-read-tick${viewedByOthers[msg.id] ? ' read' : ''}`}
                    title={
                      viewedByOthers[msg.id]
                        ? 'Прочитано (нажмите, чтобы посмотреть кем)'
                        : 'Доставлено (ещё не прочитано)'
                    }
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleOpenViewers(msg.id);
                    }}
                  >
                    {viewedByOthers[msg.id] ? <CheckCheck size={14} /> : <Check size={13} />}
                  </button>
                )}
              </>
            );

            return (
              <React.Fragment key={msg.id}>
                {showDayDivider && <div className="day-divider">{dayLabel}</div>}

                <div
                  data-msg-id={msg.id}
                  className={`msg-row${isOwn ? ' own' : ''}${isSystem ? ' system' : ''}${
                    highlightedMsgId === msg.id ? ' msg-highlight' : ''
                  }`}
                >
                  {!isSystem && (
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

                    <div
                      className={`msg-bubble${isPureImage ? ' image-only' : ''}`}
                      onContextMenu={(e) => {
                        if (isSystem || msg.id <= 0) return;
                        e.preventDefault();
                        const sel = window.getSelection();
                        let selectedText = '';
                        if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
                          const rawSel = sel.toString().trim();
                          if (rawSel && e.currentTarget.contains(sel.anchorNode)) {
                            selectedText = rawSel;
                          }
                        }
                        const menuW = 235;
                        const menuH = isOwn ? 175 : 115;
                        const x = Math.min(e.clientX, window.innerWidth - menuW - 8);
                        const y = Math.min(e.clientY, window.innerHeight - menuH - 8);
                        setMsgContextMenu({
                          x: Math.max(8, x),
                          y: Math.max(8, y),
                          msg,
                          authorName,
                          isOwn,
                          selectedText,
                        });
                      }}
                    >
                      {!isPureImage && showAuthor && (
                        <div
                          className={`msg-author${onOpenUserProfile ? ' clickable-user' : ''}`}
                          onClick={() => onOpenUserProfile?.(msg.author_id)}
                        >
                          {authorName}
                        </div>
                      )}

                      {fwdInfo && (
                        <div className="msg-forward-label">
                          ↪ Переслано{fwdUserName ? ` от ${fwdUserName}` : ''}
                        </div>
                      )}

                      {replyId > 0 && (
                        <button
                          type="button"
                          className="reply-quote-card"
                          onClick={() => void jumpToMessageInCurrentChat(replyId)}
                          title="Перейти к цитируемому сообщению"
                        >
                          {repliedAuthorName && (
                            <div className="reply-quote-author">{repliedAuthorName}</div>
                          )}
                          <div className="reply-quote-text">
                            {repliedSnippet || `Сообщение #${replyId}`}
                          </div>
                        </button>
                      )}

                      {msg.text ? (
                        <MessageText
                          text={msg.text}
                          myUserId={myUserId}
                          onNavigateContext={handleContextNavigation}
                          onNavigateUser={handleUserNavigation}
                          onOpenTask={onOpenTask}
                          inlineMeta={canInlineMeta ? metaInner : undefined}
                          inlineMetaWidth={canInlineMeta ? inlineMetaWidth : undefined}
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

                      {hasThreadButton && threadInfo ? (
                        <div className="msg-footer-row">
                          <button
                            className="thread-trigger"
                            onClick={() => void handleTriggerThread(msg, authorName)}
                          >
                            <MessageSquare size={13} />
                            <span>Комментарии ({threadCount})</span>
                            {threadUnread > 0 && (
                              <span
                                className="unread-pill"
                                style={{ height: 17, minWidth: 17, fontSize: 10 }}
                              >
                                {threadUnread}
                              </span>
                            )}
                          </button>

                          {!hideOverlayMeta && <div className="msg-meta inline">{metaInner}</div>}
                        </div>
                      ) : (
                        !hideOverlayMeta &&
                        !canInlineMeta && (
                          <div className={`msg-meta${isPureImage ? ' overlay' : ''}`}>
                            {metaInner}
                          </div>
                        )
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
      </div>

      {showScrollDown && (
        <button
          type="button"
          className="scroll-to-bottom-btn"
          title="Прокрутить в конец чата"
          onClick={() => {
            stickToBottomRef.current = true;
            setShowScrollDown(false);
            setUnseenBelowCount(0);
            scrollToBottom(true);
          }}
        >
          {unseenBelowCount > 0 && (
            <span className="scroll-down-badge">
              {unseenBelowCount > 99 ? '99+' : unseenBelowCount}
            </span>
          )}
          <ArrowDown size={19} />
        </button>
      )}
      </div>

      <ChatComposer
        dialogId={dialogId}
        replyTarget={replyTarget}
        editTarget={editTarget}
        quoteInsert={quoteInsert}
        sending={sending}
        onCancelContext={handleCancelComposerContext}
        onSendText={handleComposerSendText}
        onSendFiles={handleComposerSendFiles}
        onError={setError}
      />

      {msgContextMenu && (
        <div
          className="context-menu"
          style={{ left: msgContextMenu.x, top: msgContextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            className="context-menu-item"
            onClick={() =>
              handleInsertQuote(
                msgContextMenu.msg,
                msgContextMenu.authorName,
                msgContextMenu.selectedText
              )
            }
          >
            <Quote size={15} />
            <span>
              {msgContextMenu.selectedText ? 'Цитировать выделенное' : 'Цитировать'}
            </span>
          </button>

          <button
            className="context-menu-item"
            onClick={() => {
              const textToCopy =
                msgContextMenu.selectedText || stripBbCode(msgContextMenu.msg.text);
              if (textToCopy) void navigator.clipboard?.writeText(textToCopy);
              setMsgContextMenu(null);
            }}
          >
            <Copy size={15} />
            <span>
              {msgContextMenu.selectedText ? 'Копировать выделенное' : 'Копировать текст'}
            </span>
          </button>

          <button
            className="context-menu-item"
            onClick={() => void handleOpenViewers(msgContextMenu.msg.id)}
          >
            <Eye size={15} />
            <span>Кто прочитал</span>
          </button>

          {msgContextMenu.isOwn && msgContextMenu.msg.params?.IS_DELETED !== 'Y' && (
            <>
              <div className="context-menu-sep" />
              <button
                className="context-menu-item"
                onClick={() => {
                  setEditTarget(msgContextMenu.msg);
                  setReplyTarget(null);
                  setMsgContextMenu(null);
                }}
              >
                <Pencil size={15} />
                <span>Редактировать</span>
              </button>
              <button
                className="context-menu-item"
                style={{ color: 'var(--danger)' }}
                onClick={() => {
                  const target = msgContextMenu.msg;
                  setMsgContextMenu(null);
                  void handleDelete(target);
                }}
              >
                <Trash2 size={15} />
                <span>Удалить</span>
              </button>
            </>
          )}
        </div>
      )}
      {editChatModal && (
        <div
          className="profile-modal-overlay"
          onClick={() => {
            if (!editChatModal.saving) setEditChatModal(null);
          }}
        >
          <div className="profile-modal viewers-modal" onClick={(e) => e.stopPropagation()}>
            <div className="profile-modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Pencil size={16} style={{ color: 'var(--accent)' }} />
                <h2 className="profile-modal-title" style={{ fontSize: 15.5 }}>
                  Редактирование чата
                </h2>
              </div>
              <button
                className="icon-btn"
                disabled={editChatModal.saving}
                onClick={() => setEditChatModal(null)}
                title="Закрыть (Esc)"
              >
                <X size={15} />
              </button>
            </div>

            <div className="profile-modal-body" style={{ padding: '16px 18px 18px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 16 }}>
                <Avatar
                  name={editChatModal.title || headerTitle}
                  url={editChatModal.pendingAvatarPreview || headerAvatarUrl}
                  color={headerAvatarColor}
                  size={68}
                  portalOrigin={portalOrigin}
                />
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minWidth: 0 }}>
                  <input
                    ref={chatAvatarInputRef}
                    type="file"
                    accept="image/*"
                    style={{ display: 'none' }}
                    onChange={(e) => void handleChatAvatarFileChange(e)}
                  />
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={editChatModal.saving}
                      onClick={() => chatAvatarInputRef.current?.click()}
                    >
                      <Camera size={14} /> Выбрать аватарку
                    </button>
                    {editChatModal.pendingAvatarPreview && (
                      <button
                        type="button"
                        className="icon-btn"
                        disabled={editChatModal.saving}
                        onClick={() =>
                          setEditChatModal((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  pendingAvatarPreview: null,
                                  pendingAvatarBase64: null,
                                }
                              : null
                          )
                        }
                      >
                        Сбросить выбор
                      </button>
                    )}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    {editChatModal.pendingAvatarPreview
                      ? 'Новое фото выбрано — нажмите «Сохранить»'
                      : 'PNG, JPG или WebP (автоматически сжимается до 800px)'}
                  </div>
                </div>
              </div>

              <div className="tc-edit-field" style={{ marginBottom: 14 }}>
                <label className="tc-edit-label">Название чата</label>
                <input
                  className="tc-input"
                  value={editChatModal.title}
                  maxLength={255}
                  disabled={editChatModal.saving}
                  placeholder="Введите название чата..."
                  onChange={(e) =>
                    setEditChatModal((prev) =>
                      prev ? { ...prev, title: e.target.value, error: '' } : null
                    )
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !editChatModal.saving) {
                      e.preventDefault();
                      void handleSaveEditChat();
                    }
                  }}
                />
              </div>

              {editChatModal.error && (
                <div className="alert-error" style={{ marginBottom: 12 }}>
                  {editChatModal.error}
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button
                  type="button"
                  className="icon-btn"
                  disabled={editChatModal.saving}
                  onClick={() => setEditChatModal(null)}
                >
                  Отмена
                </button>
                <button
                  type="button"
                  className="icon-btn primary"
                  disabled={editChatModal.saving || !editChatModal.title.trim()}
                  onClick={() => void handleSaveEditChat()}
                >
                  {editChatModal.saving ? (
                    <>
                      <Loader2 size={14} className="spin" /> Сохранение...
                    </>
                  ) : (
                    'Сохранить'
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {membersModal && (
        <div className="profile-modal-overlay" onClick={() => setMembersModal(null)}>
          <div className="profile-modal viewers-modal" onClick={(e) => e.stopPropagation()}>
            <div className="profile-modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Users size={17} style={{ color: 'var(--accent)' }} />
                <h2 className="profile-modal-title" style={{ fontSize: 15.5 }}>
                  Участники чата
                  {!membersModal.loading
                    ? ` (${membersModal.totalCount || membersModal.members.length})`
                    : ''}
                </h2>
              </div>
              <button
                className="icon-btn"
                onClick={() => setMembersModal(null)}
                title="Закрыть (Esc)"
              >
                <X size={15} />
              </button>
            </div>

            <div className="profile-modal-body" style={{ padding: '12px 16px 16px' }}>
              {membersModal.loading ? (
                <div
                  className="list-empty"
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: 20 }}
                >
                  <Loader2 size={16} className="spin" /> Загружаю участников...
                </div>
              ) : membersModal.error ? (
                <div className="alert-error" style={{ marginTop: 0 }}>
                  {membersModal.error}
                </div>
              ) : membersModal.members.length === 0 ? (
                <div className="list-empty" style={{ padding: 20 }}>
                  Список участников пуст.
                </div>
              ) : (
                <>
                  {membersModal.members.length > 6 && (
                    <div className="search-box" style={{ marginBottom: 10 }}>
                      <Search size={14} />
                      <input
                        className="search-input"
                        placeholder="Поиск участника по имени или должности..."
                        value={membersModal.search}
                        onChange={(e) =>
                          setMembersModal((prev) =>
                            prev ? { ...prev, search: e.target.value } : null
                          )
                        }
                      />
                    </div>
                  )}

                  {(() => {
                    const q = membersModal.search.trim().toLowerCase();
                    const filtered = q
                      ? membersModal.members.filter(
                          (m) =>
                            m.name.toLowerCase().includes(q) ||
                            m.workPosition.toLowerCase().includes(q)
                        )
                      : membersModal.members;

                    if (filtered.length === 0) {
                      return (
                        <div className="list-empty" style={{ padding: 18 }}>
                          Никого не найдено по запросу «{membersModal.search}».
                        </div>
                      );
                    }

                    return (
                      <div className="viewers-list">
                        {filtered.map((m) => {
                          const isOnline =
                            m.status === 'online' ||
                            (m.lastActivityDate
                              ? Date.now() - new Date(m.lastActivityDate).getTime() < 5 * 60 * 1000
                              : false);
                          return (
                            <button
                              key={m.id}
                              type="button"
                              className="viewer-row"
                              onClick={() => {
                                setMembersModal(null);
                                onOpenUserProfile?.(m.id);
                              }}
                            >
                              <Avatar
                                name={m.name}
                                url={m.avatar}
                                color={m.color}
                                size={34}
                                portalOrigin={portalOrigin}
                              />
                              <div className="org-person-text" style={{ flex: 1 }}>
                                <div
                                  className="org-person-name"
                                  style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                                >
                                  <span>{m.name}</span>
                                  {m.role === 'owner' && (
                                    <span className="kind-tag" style={{ color: 'var(--accent)' }}>
                                      Владелец
                                    </span>
                                  )}
                                  {m.role === 'manager' && (
                                    <span className="kind-tag">Админ</span>
                                  )}
                                </div>
                                {m.workPosition && (
                                  <div className="org-person-pos">{m.workPosition}</div>
                                )}
                              </div>
                              {isOnline && (
                                <span className="peer-status online" style={{ flexShrink: 0 }}>
                                  в сети
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    );
                  })()}

                  {membersModal.hasMore && (
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ width: '100%', justifyContent: 'center', marginTop: 10 }}
                      disabled={membersModal.loadingMore}
                      onClick={() => void handleLoadMoreMembers()}
                    >
                      {membersModal.loadingMore ? (
                        <>
                          <Loader2 size={14} className="spin" /> Загрузка...
                        </>
                      ) : (
                        `Загрузить ещё (показано ${membersModal.members.length} из ${membersModal.totalCount})`
                      )}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {viewersModal && (
        <div className="profile-modal-overlay" onClick={() => setViewersModal(null)}>
          <div className="profile-modal viewers-modal" onClick={(e) => e.stopPropagation()}>
            <div className="profile-modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Eye size={17} style={{ color: 'var(--accent)' }} />
                <h2 className="profile-modal-title" style={{ fontSize: 15.5 }}>
                  Прочитали сообщение
                  {!viewersModal.loading ? ` (${viewersModal.viewers.length})` : ''}
                </h2>
              </div>
              <button className="icon-btn" onClick={() => setViewersModal(null)} title="Закрыть (Esc)">
                <X size={15} />
              </button>
            </div>

            <div className="profile-modal-body" style={{ padding: '12px 16px 16px' }}>
              {viewersModal.loading ? (
                <div className="list-empty" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: 20 }}>
                  <Loader2 size={16} className="spin" /> Загружаю список...
                </div>
              ) : viewersModal.error ? (
                <div className="alert-error" style={{ marginTop: 0 }}>{viewersModal.error}</div>
              ) : viewersModal.viewers.length === 0 ? (
                <div className="list-empty" style={{ padding: 20 }}>
                  Пока никто не прочитал это сообщение.
                </div>
              ) : (
                <div className="viewers-list">
                  {viewersModal.viewers.map((v) => (
                    <button
                      key={v.viewId}
                      type="button"
                      className="viewer-row"
                      onClick={() => {
                        setViewersModal(null);
                        onOpenUserProfile?.(v.userId);
                      }}
                    >
                      <Avatar
                        name={v.name}
                        url={v.avatar}
                        color={v.color}
                        size={34}
                        portalOrigin={portalOrigin}
                      />
                      <div className="org-person-text" style={{ flex: 1 }}>
                        <div className="org-person-name">{v.name}</div>
                        {v.workPosition && (
                          <div className="org-person-pos">{v.workPosition}</div>
                        )}
                      </div>
                      {v.dateView && (
                        <span className="viewer-time">
                          {formatListDate(v.dateView)} {formatMessageTime(v.dateView)}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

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
