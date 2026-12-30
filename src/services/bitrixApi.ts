import { invoke } from '@tauri-apps/api/core';
import type {
  AppConfig,
  AppUpdateInfo,
  BitrixCounters,
  BitrixNotification,
  BitrixProfile,
  BitrixTask,
  ChatFile,
  ChatMessage,
  ChatUser,
  ChecklistItem,
  CommentThreadInfo,
  DialogMessagesPayload,
  EmployeeCardData,
  ImDepartment,
  LegacyTaskComment,
  MessageReactions,
  NotificationsPayload,
  RecentItem,
  TaskAttachedFile,
  TaskFilterMode,
  TaskStage,
} from '../types/bitrix';

const isTauriEnv = (): boolean =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

let browserConfigMemory: AppConfig = {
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
};

export function extractPortalOrigin(webhookUrl: string): string {
  try {
    const u = new URL(webhookUrl.trim());
    return u.origin;
  } catch {
    return '';
  }
}

export function resolveBitrixUrl(rawUrl: string | undefined, portalOrigin: string): string {
  if (!rawUrl) return '';
  if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) return rawUrl;
  if (rawUrl.startsWith('//')) return `https:${rawUrl}`;
  if (rawUrl.startsWith('/') && portalOrigin) return `${portalOrigin}${rawUrl}`;
  return rawUrl;
}

export async function loadConfig(): Promise<AppConfig> {
  if (!isTauriEnv()) {
    const saved = localStorage.getItem('b24alt_dev_config');
    if (saved) {
      try {
        browserConfigMemory = { ...browserConfigMemory, ...JSON.parse(saved) };
      } catch {
        // ignore
      }
    }
    return browserConfigMemory;
  }
  return invoke<AppConfig>('load_config');
}

export async function saveConfig(config: AppConfig): Promise<AppConfig> {
  if (!isTauriEnv()) {
    browserConfigMemory = { ...config };
    localStorage.setItem('b24alt_dev_config', JSON.stringify(browserConfigMemory));
    return browserConfigMemory;
  }
  return invoke<AppConfig>('save_config', { config });
}

export async function clearConfig(): Promise<void> {
  if (!isTauriEnv()) {
    browserConfigMemory = { ...browserConfigMemory, webhookUrl: '' };
    localStorage.removeItem('b24alt_dev_config');
    return;
  }
  return invoke<void>('clear_config');
}

export async function updateTrayTooltip(unreadTotal: number): Promise<void> {
  if (!isTauriEnv()) return;
  try {
    await invoke<void>('update_tray_tooltip', { unreadTotal });
  } catch {
    // non-fatal
  }
}

export async function focusMainWindow(): Promise<void> {
  if (!isTauriEnv()) {
    window.focus();
    return;
  }
  try {
    await invoke<void>('focus_main_window');
  } catch {
    // non-fatal
  }
}

interface RawBitrixEnvelope<T = unknown> {
  result: T;
  total?: number;
  next?: number;
}

export async function bitrixCall<T = unknown>(
  method: string,
  params: Record<string, unknown> | unknown[] = {},
  webhookOverride?: string
): Promise<RawBitrixEnvelope<T>> {
  if (!isTauriEnv()) {
    const base = (webhookOverride || browserConfigMemory.webhookUrl).replace(/\/+$/, '');
    const res = await fetch(`${base}/${method}.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(params),
    });
    const json = await res.json();
    if (json.error) {
      throw new Error(`${json.error}: ${json.error_description || ''}`);
    }
    return json as RawBitrixEnvelope<T>;
  }

  return invoke<RawBitrixEnvelope<T>>('bitrix_call', {
    method,
    params,
    webhookOverride: webhookOverride || null,
  });
}

export async function getProfile(webhookOverride?: string): Promise<BitrixProfile> {
  const res = await bitrixCall<BitrixProfile>('profile', {}, webhookOverride);
  return res.result;
}

const imUserCache = new Map<number, { user: ChatUser; ts: number }>();
const IM_USER_TTL_MS = 3 * 60 * 1000;

export async function getImUser(userId: number): Promise<ChatUser | null> {
  if (!userId || userId <= 0) return null;
  const cached = imUserCache.get(userId);
  if (cached && Date.now() - cached.ts < IM_USER_TTL_MS) {
    return cached.user;
  }
  try {
    const res = await bitrixCall<ChatUser>('im.user.get', { ID: userId });
    if (res.result && res.result.id) {
      imUserCache.set(userId, { user: res.result, ts: Date.now() });
      return res.result;
    }
    return null;
  } catch {
    return null;
  }
}

const employeeCardCache = new Map<number, { data: EmployeeCardData; ts: number }>();

export async function getEmployeeCardData(userId: number): Promise<EmployeeCardData> {
  const cached = employeeCardCache.get(userId);
  if (cached && Date.now() - cached.ts < IM_USER_TTL_MS) {
    return cached.data;
  }

  const [imUserRes, userGetRes] = await Promise.all([
    bitrixCall<ChatUser>('im.user.get', { ID: userId }).catch(() => null),
    bitrixCall<Array<Record<string, unknown>>>('user.get', { ID: userId }).catch(() => null),
  ]);

  const imU = imUserRes?.result || null;
  const rawU = Array.isArray(userGetRes?.result) ? userGetRes.result[0] : null;

  if (!imU && !rawU) {
    throw new Error(`Не удалось загрузить профиль сотрудника #${userId}`);
  }

  const deptIdsRaw =
    (Array.isArray(imU?.departments) && imU.departments.length > 0
      ? imU.departments
      : Array.isArray(rawU?.UF_DEPARTMENT)
        ? (rawU.UF_DEPARTMENT as number[])
        : []) as number[];
  const deptIds = deptIdsRaw.map(Number).filter((n) => !Number.isNaN(n) && n > 0);

  let departments: ImDepartment[] = [];
  const managersById = new Map<number, ChatUser>();
  const colleaguesById = new Map<number, ChatUser>();

  if (deptIds.length > 0) {
    const qs = deptIds.map((id, idx) => `ID[${idx}]=${id}`).join('&');
    try {
      const deptBatch = await bitrixCall<{
        result: {
          depts?: ImDepartment[];
          managers?: Record<string, ChatUser[]>;
          employees?: Record<string, ChatUser[]>;
        };
      }>('batch', {
        halt: 0,
        cmd: {
          depts: `im.department.get?${qs}`,
          managers: `im.department.managers.get?${qs}&USER_DATA=Y`,
          employees: `im.department.employees.get?${qs}&USER_DATA=Y`,
        },
      });

      const r = deptBatch.result?.result || {};
      if (Array.isArray(r.depts)) {
        departments = r.depts;
      }
      if (r.managers && typeof r.managers === 'object' && !Array.isArray(r.managers)) {
        for (const list of Object.values(r.managers)) {
          if (Array.isArray(list)) {
            for (const m of list) {
              if (m?.id && Number(m.id) !== userId) {
                managersById.set(Number(m.id), m);
              }
            }
          }
        }
      }
      if (r.employees && typeof r.employees === 'object' && !Array.isArray(r.employees)) {
        for (const list of Object.values(r.employees)) {
          if (Array.isArray(list)) {
            for (const emp of list) {
              if (emp?.id && Number(emp.id) !== userId && !managersById.has(Number(emp.id))) {
                colleaguesById.set(Number(emp.id), emp);
              }
            }
          }
        }
      }
    } catch {
      // non-fatal if department metadata unavailable
    }
  }

  const isHeadOfDepartment = departments.some((d) => Number(d.manager_user_id) === userId);
  const firstName = String(rawU?.NAME || imU?.first_name || '').trim();
  const lastName = String(rawU?.LAST_NAME || imU?.last_name || '').trim();
  const secondName = String(rawU?.SECOND_NAME || '').trim();
  const fullName =
    imU?.name || [firstName, lastName].filter(Boolean).join(' ') || `Сотрудник #${userId}`;

  const phonesObj = imU?.phones && !Array.isArray(imU.phones) ? imU.phones : {};

  const data: EmployeeCardData = {
    id: userId,
    name: fullName,
    firstName,
    lastName,
    secondName,
    avatar: imU?.avatar_hr || imU?.avatar || (typeof rawU?.PERSONAL_PHOTO === 'string' ? rawU.PERSONAL_PHOTO : ''),
    color: imU?.color,
    workPosition: String(imU?.work_position || rawU?.WORK_POSITION || '').trim(),
    email: String(imU?.email || rawU?.EMAIL || '').trim(),
    innerPhone: String(phonesObj.inner_phone || rawU?.UF_PHONE_INNER || '').trim(),
    workPhone: String(phonesObj.work_phone || rawU?.WORK_PHONE || '').trim(),
    mobilePhone: String(
      phonesObj.personal_mobile || phonesObj.personal_phone || rawU?.PERSONAL_MOBILE || ''
    ).trim(),
    birthday: String(rawU?.PERSONAL_BIRTHDAY || imU?.birthday || '').trim(),
    status: imU?.status,
    idle: imU?.idle,
    absent: imU?.absent,
    lastActivityDate:
      imU?.last_activity_date ||
      (typeof rawU?.LAST_ACTIVITY_DATE === 'string' ? rawU.LAST_ACTIVITY_DATE : false),
    mobileLastDate: imU?.mobile_last_date,
    desktopLastDate: imU?.desktop_last_date,
    departments,
    managers: [...managersById.values()],
    subordinates: [...colleaguesById.values()],
    isHeadOfDepartment,
  };

  employeeCardCache.set(userId, { data, ts: Date.now() });
  return data;
}

export async function updateOwnUserAvatar(
  userId: number,
  filename: string,
  base64Content: string
): Promise<void> {
  await bitrixCall('user.update', {
    ID: userId,
    PERSONAL_PHOTO: [filename, base64Content],
  });
  imUserCache.delete(userId);
  employeeCardCache.delete(userId);
}

export async function checkGithubUpdate(): Promise<AppUpdateInfo> {
  if (isTauriEnv()) {
    return invoke<AppUpdateInfo>('check_github_update');
  }
  return {
    available: false,
    currentVersion: '0.2.9',
    latestVersion: '0.2.9',
    releaseUrl: 'https://github.com/tenebrae5/b24-alt/releases',
    releaseNotes: '',
    installerUrl: null,
    portableUrl: null,
    isInstalledMode: false,
    publishedAt: '',
  };
}

export async function applyGithubUpdate(info: AppUpdateInfo): Promise<string> {
  if (!isTauriEnv()) {
    throw new Error('Автообновление работает только в десктоп-приложении');
  }
  return invoke<string>('apply_github_update', {
    installerUrl: info.installerUrl || null,
    portableUrl: info.portableUrl || null,
  });
}

export async function getCounters(): Promise<BitrixCounters> {
  const res = await bitrixCall<BitrixCounters>('im.counters.get', {});
  return res.result || {};
}

function normalizeChannelTailToRecent(raw: Record<string, unknown>): RecentItem[] {
  const recentItems = Array.isArray(raw.recentItems) ? (raw.recentItems as Array<Record<string, unknown>>) : [];
  const chats = Array.isArray(raw.chats) ? (raw.chats as Array<Record<string, unknown>>) : [];
  const messages = Array.isArray(raw.messages) ? (raw.messages as Array<Record<string, unknown>>) : [];

  const chatById = new Map<number, Record<string, unknown>>();
  for (const c of chats) {
    const cid = Number(c.id ?? c.chatId);
    if (cid) chatById.set(cid, c);
  }
  const msgById = new Map<number, Record<string, unknown>>();
  for (const m of messages) {
    const mid = Number(m.id);
    if (mid) msgById.set(mid, m);
  }

  const out: RecentItem[] = [];
  for (const r of recentItems) {
    const dialogId = String(r.dialogId || '');
    const chatId = Number(r.chatId || (dialogId.startsWith('chat') ? dialogId.slice(4) : 0));
    if (!dialogId || !chatId) continue;

    const chat = chatById.get(chatId) || {};
    const msgId = Number(r.messageId || 0);
    const msg = msgId ? msgById.get(msgId) : undefined;

    out.push({
      id: dialogId,
      chat_id: chatId,
      type: 'chat',
      title: String(chat.name || `Канал #${chatId}`),
      avatar: {
        url: typeof chat.avatar === 'string' ? chat.avatar : '',
        color: typeof chat.color === 'string' ? chat.color : '#2563eb',
      },
      message: msg
        ? {
            id: Number(msg.id || 0),
            text: String(msg.text || ''),
            author_id: Number(msg.authorId ?? msg.author_id ?? 0),
            date: String(msg.date || r.dateUpdate || ''),
          }
        : undefined,
      last_id: msgId || undefined,
      pinned: Boolean(r.pinned),
      unread: Boolean(r.unread),
      date_update: String(r.dateUpdate || msg?.date || ''),
      date_last_activity: String(r.dateLastActivity || r.dateUpdate || msg?.date || ''),
      counter: Number(chat.counter || 0),
      chat: {
        id: chatId,
        name: String(chat.name || ''),
        type: String(chat.type || 'channel'),
        entity_type: String(chat.entityType || chat.entity_type || ''),
        entity_id: String(chat.entityId || chat.entity_id || ''),
        avatar: typeof chat.avatar === 'string' ? chat.avatar : '',
        color: typeof chat.color === 'string' ? chat.color : undefined,
        mute_list: Array.isArray(chat.muteList) ? (chat.muteList as number[]) : [],
        user_counter: Number(chat.userCounter || 0),
        text_field_enabled: chat.textFieldEnabled !== false,
      },
    });
  }
  return out;
}

export async function getNotifications(options?: {
  lastId?: number;
  limit?: number;
}): Promise<NotificationsPayload> {
  const params: Record<string, unknown> = {
    LIMIT: options?.limit ?? 30,
    CONVERT_TEXT: 'N',
  };
  if (options?.lastId) {
    params.LAST_ID = options.lastId;
  }

  const res = await bitrixCall<{
    total_count?: number;
    total_unread_count?: number;
    notifications?: BitrixNotification[];
    users?: ChatUser[] | Record<string, ChatUser>;
  }>('im.notify.get', params);

  const rawUsers = res.result?.users;
  const userList: ChatUser[] = Array.isArray(rawUsers)
    ? rawUsers
    : rawUsers && typeof rawUsers === 'object'
      ? Object.values(rawUsers)
      : [];
  const usersMap: Record<number, ChatUser> = {};
  for (const u of userList) {
    if (u && u.id !== undefined) usersMap[Number(u.id)] = u;
  }

  const notifications = Array.isArray(res.result?.notifications) ? res.result.notifications : [];
  return {
    totalCount: Number(res.result?.total_count || notifications.length),
    totalUnreadCount: Number(res.result?.total_unread_count || 0),
    notifications,
    users: usersMap,
  };
}

export async function markNotificationRead(id: number): Promise<void> {
  await bitrixCall('im.notify.read', { ID: id, ONLY_CURRENT: 'Y' });
}

export async function markAllNotificationsRead(): Promise<void> {
  try {
    await bitrixCall('im.notify.read.all', {});
  } catch {
    await bitrixCall('im.notify.read', { ID: 0 });
  }
}

export async function deleteNotification(id: number): Promise<void> {
  await bitrixCall('im.notify.delete', { ID: id });
}

export async function getRecentChatsAndChannels(): Promise<{
  recent: RecentItem[];
  channels: RecentItem[];
  counters: BitrixCounters;
}> {
  const batchRes = await bitrixCall<{
    result: {
      counters?: BitrixCounters;
      recent?: { items?: RecentItem[] };
      channels?: Record<string, unknown>;
    };
  }>('batch', {
    halt: 0,
    cmd: {
      counters: 'im.counters.get',
      recent: 'im.recent.list?SKIP_OPENLINES=Y',
      channels: 'im.v2.Recent.Channel.tail?limit=50',
    },
  });

  const payload = batchRes.result?.result || {};
  const counters = payload.counters || {};
  const recent = Array.isArray(payload.recent?.items) ? payload.recent.items : [];
  const channels = payload.channels ? normalizeChannelTailToRecent(payload.channels) : [];

  return { recent, channels, counters };
}

export async function getDialogMessages(
  dialogId: string,
  options?: { lastId?: number; firstId?: number; limit?: number }
): Promise<DialogMessagesPayload> {
  const params: Record<string, unknown> = {
    DIALOG_ID: dialogId,
    LIMIT: options?.limit ?? 40,
  };
  if (options?.lastId) params.LAST_ID = options.lastId;
  if (options?.firstId) params.FIRST_ID = options.firstId;

  const res = await bitrixCall<{
    chat_id: number;
    messages: ChatMessage[];
    users: ChatUser[];
    files: ChatFile[];
  }>('im.dialog.messages.get', params);

  const rawUsers = res.result?.users as unknown;
  const usersList: ChatUser[] = Array.isArray(rawUsers)
    ? (rawUsers as ChatUser[])
    : rawUsers && typeof rawUsers === 'object'
      ? (Object.values(rawUsers as Record<string, ChatUser>) as ChatUser[])
      : [];
  const usersMap: Record<number, ChatUser> = {};
  for (const u of usersList) {
    if (u && u.id !== undefined) usersMap[Number(u.id)] = u;
  }

  const rawFiles = res.result?.files as unknown;
  const filesList: ChatFile[] = Array.isArray(rawFiles)
    ? (rawFiles as ChatFile[])
    : rawFiles && typeof rawFiles === 'object'
      ? (Object.values(rawFiles as Record<string, ChatFile>) as ChatFile[])
      : [];
  const filesMap: Record<number, ChatFile> = {};
  for (const f of filesList) {
    if (f && f.id !== undefined) filesMap[Number(f.id)] = f;
  }

  const rawMsgs = res.result?.messages as unknown;
  const msgsList: ChatMessage[] = Array.isArray(rawMsgs)
    ? (rawMsgs as ChatMessage[])
    : rawMsgs && typeof rawMsgs === 'object'
      ? (Object.values(rawMsgs as Record<string, ChatMessage>) as ChatMessage[])
      : [];

  // Bitrix returns newest first; sort chronologically ascending for UI
  const messages = [...msgsList].sort((a, b) => a.id - b.id);

  return {
    chatId: res.result?.chat_id || 0,
    messages,
    users: usersMap,
    files: filesMap,
  };
}

export async function getCommentInfoForMessages(
  messageIds: number[]
): Promise<Record<number, CommentThreadInfo>> {
  if (!messageIds.length) return {};
  try {
    const res = await bitrixCall<{
      commentInfo?: CommentThreadInfo[];
    }>('im.v2.Chat.Message.CommentInfo.list', {
      messageIds: messageIds.slice(0, 50),
    });
    const map: Record<number, CommentThreadInfo> = {};
    for (const info of res.result?.commentInfo || []) {
      if (info && info.messageId) {
        map[info.messageId] = info;
      }
    }
    return map;
  } catch {
    return {};
  }
}

export async function getChatReactionsV2(
  chatId: number,
  options?: { limit?: number; lastId?: number }
): Promise<{
  reactions: Record<number, MessageReactions>;
  users: Record<number, ChatUser>;
  commentInfo: Record<number, CommentThreadInfo>;
  additionalMessages: Record<number, ChatMessage>;
  replyIdByMessage: Record<number, number>;
  forwardByMessage: Record<number, { userId?: number }>;
  viewedByOthersByMessage: Record<number, boolean>;
  messageIds: number[];
}> {
  if (!chatId || chatId <= 0) {
    return {
      reactions: {},
      users: {},
      commentInfo: {},
      additionalMessages: {},
      replyIdByMessage: {},
      forwardByMessage: {},
      viewedByOthersByMessage: {},
      messageIds: [],
    };
  }
  try {
    const params: Record<string, unknown> = {
      chatId,
      limit: options?.limit ?? 40,
    };
    if (options?.lastId) {
      params.filter = { lastId: options.lastId };
    }
    const res = await bitrixCall<{
      messages?: Array<Record<string, unknown>>;
      reactions?: MessageReactions[];
      users?: ChatUser[];
      usersShort?: ChatUser[];
      commentInfo?: CommentThreadInfo[];
      additionalMessages?: Array<Record<string, unknown>>;
    }>('im.v2.Chat.Message.list', params);

    const reactionsMap: Record<number, MessageReactions> = {};
    for (const r of res.result?.reactions || []) {
      if (r && r.messageId) {
        reactionsMap[Number(r.messageId)] = {
          messageId: Number(r.messageId),
          reactionCounters:
            r.reactionCounters && !Array.isArray(r.reactionCounters)
              ? r.reactionCounters
              : {},
          reactionUsers:
            r.reactionUsers && !Array.isArray(r.reactionUsers) ? r.reactionUsers : {},
          ownReactions: Array.isArray(r.ownReactions) ? r.ownReactions : [],
        };
      }
    }

    const usersMap: Record<number, ChatUser> = {};
    for (const u of [...(res.result?.users || []), ...(res.result?.usersShort || [])]) {
      if (u && u.id !== undefined) {
        usersMap[Number(u.id)] = u;
      }
    }

    const commentMap: Record<number, CommentThreadInfo> = {};
    for (const c of res.result?.commentInfo || []) {
      if (c && c.messageId) {
        commentMap[Number(c.messageId)] = c;
      }
    }

    const additionalMap: Record<number, ChatMessage> = {};
    for (const rawM of res.result?.additionalMessages || []) {
      const id = Number(rawM?.id || 0);
      if (!id) continue;
      additionalMap[id] = {
        id,
        chat_id: Number(rawM.chat_id ?? rawM.chatId ?? chatId),
        author_id: Number(rawM.author_id ?? rawM.authorId ?? 0),
        date: String(rawM.date || ''),
        text: String(rawM.text || ''),
        params: rawM.params as ChatMessage['params'],
      };
    }

    const replyIdByMessage: Record<number, number> = {};
    const forwardByMessage: Record<number, { userId?: number }> = {};
    const viewedByOthersByMessage: Record<number, boolean> = {};
    const messageIds: number[] = [];
    for (const rawM of res.result?.messages || []) {
      const id = Number(rawM?.id || 0);
      if (!id) continue;
      messageIds.push(id);
      if (typeof rawM.viewedByOthers === 'boolean') {
        viewedByOthersByMessage[id] = rawM.viewedByOthers;
      }
      const rawParams =
        rawM.params && typeof rawM.params === 'object' && !Array.isArray(rawM.params)
          ? (rawM.params as Record<string, unknown>)
          : null;
      const rid = Number(rawM.replyId ?? rawParams?.REPLY_ID ?? 0);
      if (rid > 0) {
        replyIdByMessage[id] = rid;
      }
      if (rawM.forward && typeof rawM.forward === 'object' && !Array.isArray(rawM.forward)) {
        const fwd = rawM.forward as Record<string, unknown>;
        const fuid = Number(fwd.userId ?? fwd.user_id ?? 0);
        forwardByMessage[id] = { userId: fuid > 0 ? fuid : undefined };
      }
    }

    return {
      reactions: reactionsMap,
      users: usersMap,
      commentInfo: commentMap,
      additionalMessages: additionalMap,
      replyIdByMessage,
      forwardByMessage,
      viewedByOthersByMessage,
      messageIds,
    };
  } catch {
    return {
      reactions: {},
      users: {},
      commentInfo: {},
      additionalMessages: {},
      replyIdByMessage: {},
      forwardByMessage: {},
      viewedByOthersByMessage: {},
      messageIds: [],
    };
  }
}

export interface MessageViewerItem {
  viewId: number;
  userId: number;
  name: string;
  workPosition: string;
  avatar?: string;
  color?: string;
  dateView: string;
}

export async function getMessageViewers(
  messageId: number
): Promise<{ viewers: MessageViewerItem[]; hasNextPage: boolean }> {
  const res = await bitrixCall<{
    views?: Array<{ id?: number; userId?: number; dateView?: string }>;
    users?: Array<Record<string, unknown>>;
    hasNextPage?: boolean;
  }>('im.v2.Chat.Message.tailViewers', {
    id: messageId,
    limit: 50,
  });

  const usersById = new Map<number, Record<string, unknown>>();
  for (const u of res.result?.users || []) {
    const uid = Number(u?.id || 0);
    if (uid > 0) usersById.set(uid, u);
  }

  const viewers: MessageViewerItem[] = [];
  for (const v of res.result?.views || []) {
    const uid = Number(v?.userId || 0);
    if (!uid) continue;
    const u = usersById.get(uid);
    viewers.push({
      viewId: Number(v.id || uid),
      userId: uid,
      name: String(u?.name || `Пользователь #${uid}`),
      workPosition: String(u?.workPosition || u?.work_position || ''),
      avatar: typeof u?.avatar === 'string' ? u.avatar : undefined,
      color: typeof u?.color === 'string' ? u.color : undefined,
      dateView: String(v.dateView || ''),
    });
  }

  return {
    viewers,
    hasNextPage: Boolean(res.result?.hasNextPage),
  };
}

export interface ChatDialogInfo {
  id: number;
  name: string;
  avatar?: string;
  color?: string;
  ownerId: number;
  managerIds: number[];
  userCounter: number;
  entityType: string;
  canManageUi: boolean;
}

export async function getChatDialogInfo(
  dialogId: string,
  myUserId: string
): Promise<ChatDialogInfo | null> {
  if (!dialogId || !dialogId.startsWith('chat')) return null;
  try {
    const res = await bitrixCall<{
      id?: number | string;
      name?: string;
      title?: string;
      avatar?: string;
      color?: string;
      owner?: number | string;
      manager_list?: Array<number | string>;
      user_counter?: number | string;
      entity_type?: string;
      role?: string;
      permissions?: Record<string, unknown>;
    }>('im.dialog.get', { DIALOG_ID: dialogId });

    const d = res.result;
    if (!d) return null;

    const id = Number(d.id || dialogId.slice(4) || 0);
    const ownerId = Number(d.owner || 0);
    const managerIds = Array.isArray(d.manager_list)
      ? d.manager_list.map((v) => Number(v)).filter((n) => !Number.isNaN(n) && n > 0)
      : [];
    const entityType = String(d.entity_type || '').toUpperCase();
    const myIdNum = Number(myUserId || 0);
    const role = String(d.role || '').toLowerCase();
    const isOwner = (ownerId > 0 && ownerId === myIdNum) || role === 'owner';
    const isManager = isOwner || managerIds.includes(myIdNum) || role === 'manager';

    const perms = d.permissions && typeof d.permissions === 'object' ? d.permissions : null;
    const manageUi = String(perms?.manage_ui || perms?.manageUi || '').toLowerCase();

    const blockedEntityTypes = new Set([
      'TASKS_TASK',
      'COMMENT',
      'LINES',
      'LIVECHAT',
      'SUPPORT24_QUESTION',
      'CRM',
    ]);
    let canManageUi = false;
    if (!blockedEntityTypes.has(entityType) && id > 0) {
      if (manageUi === 'all' || manageUi === 'member') {
        canManageUi = true;
      } else if (manageUi === 'manager') {
        canManageUi = isManager;
      } else if (manageUi === 'owner') {
        canManageUi = isOwner;
      } else if (manageUi === 'none') {
        canManageUi = false;
      } else {
        canManageUi = isManager;
      }
    }

    return {
      id,
      name: String(d.name || d.title || ''),
      avatar: typeof d.avatar === 'string' && d.avatar ? d.avatar : undefined,
      color: typeof d.color === 'string' && d.color ? d.color : undefined,
      ownerId,
      managerIds,
      userCounter: Number(d.user_counter || 0),
      entityType,
      canManageUi,
    };
  } catch {
    return null;
  }
}

export async function updateChatTitle(
  chatId: number,
  dialogId: string,
  title: string
): Promise<void> {
  const cleanTitle = title.trim();
  if (!cleanTitle) throw new Error('Название чата не может быть пустым');
  const params: Record<string, unknown> = { TITLE: cleanTitle };
  if (chatId > 0) params.CHAT_ID = chatId;
  else params.DIALOG_ID = dialogId;
  await bitrixCall('im.chat.updateTitle', params);
}

export async function updateChatAvatar(
  chatId: number,
  dialogId: string,
  base64: string
): Promise<void> {
  if (!base64) throw new Error('Не удалось подготовить изображение');
  const params: Record<string, unknown> = { AVATAR: base64 };
  if (chatId > 0) params.CHAT_ID = chatId;
  else params.DIALOG_ID = dialogId;
  await bitrixCall('im.chat.updateAvatar', params);
}

export interface ChatMemberItem {
  id: number;
  name: string;
  workPosition: string;
  avatar?: string;
  color?: string;
  status?: string;
  lastActivityDate?: string;
  role: 'owner' | 'manager' | 'member';
}

function normalizeRawChatMember(
  u: Record<string, unknown>,
  ownerId: number,
  managerSet: Set<number>
): ChatMemberItem | null {
  const id = Number(u?.id || u?.ID || 0);
  if (!id || Number.isNaN(id)) return null;
  const rawName = String(
    u?.name ||
      `${String(u?.first_name || u?.NAME || '')} ${String(u?.last_name || u?.LAST_NAME || '')}`.trim() ||
      `Пользователь #${id}`
  ).trim();
  const role: ChatMemberItem['role'] =
    id === ownerId ? 'owner' : managerSet.has(id) ? 'manager' : 'member';
  return {
    id,
    name: rawName,
    workPosition: String(u?.work_position || u?.workPosition || u?.WORK_POSITION || ''),
    avatar: typeof u?.avatar === 'string' && u.avatar ? u.avatar : undefined,
    color: typeof u?.color === 'string' && u.color ? u.color : undefined,
    status: typeof u?.status === 'string' ? u.status : undefined,
    lastActivityDate: String(u?.last_activity_date || u?.lastActivityDate || ''),
    role,
  };
}

export async function getChatMembers(
  dialogId: string,
  chatId?: number,
  offset = 0,
  limit = 50
): Promise<{
  members: ChatMemberItem[];
  totalCount: number;
  hasMore: boolean;
  ownerId: number;
  managerIds: number[];
}> {
  const resolvedChatId =
    chatId && chatId > 0
      ? chatId
      : dialogId.startsWith('chat')
        ? Number(dialogId.slice(4)) || 0
        : 0;

  let ownerId = 0;
  let managerIds: number[] = [];
  let totalCount = 0;

  const chatInfoPromise =
    offset === 0 && dialogId.startsWith('chat')
      ? bitrixCall<{
          owner?: number | string;
          manager_list?: Array<number | string>;
          user_counter?: number | string;
        }>('im.dialog.get', { DIALOG_ID: dialogId }).catch(() =>
          resolvedChatId > 0
            ? bitrixCall<{
                owner?: number | string;
                manager_list?: Array<number | string>;
                user_counter?: number | string;
              }>('im.chat.get', { CHAT_ID: resolvedChatId }).catch(() => null)
            : null
        )
      : Promise.resolve(null);

  const usersPromise = bitrixCall<unknown>('im.dialog.users.list', {
    DIALOG_ID: dialogId,
    LIMIT: limit,
    OFFSET: offset,
  }).catch(() => null);

  const [chatInfoRes, usersRes] = await Promise.all([chatInfoPromise, usersPromise]);

  if (chatInfoRes?.result) {
    ownerId = Number(chatInfoRes.result.owner || 0);
    if (Array.isArray(chatInfoRes.result.manager_list)) {
      managerIds = chatInfoRes.result.manager_list
        .map((v) => Number(v))
        .filter((n) => !Number.isNaN(n) && n > 0);
    }
    totalCount = Number(chatInfoRes.result.user_counter || 0);
  }

  const managerSet = new Set(managerIds);
  let rawList: Array<Record<string, unknown>> = [];

  if (usersRes?.result) {
    if (Array.isArray(usersRes.result)) {
      rawList = usersRes.result as Array<Record<string, unknown>>;
    } else if (typeof usersRes.result === 'object') {
      rawList = Object.values(usersRes.result as Record<string, unknown>).filter(
        (v): v is Record<string, unknown> => Boolean(v && typeof v === 'object')
      );
    }
  }

  // Fallback to im.chat.user.list + im.user.list.get if im.dialog.users.list returned nothing
  if (rawList.length === 0 && offset === 0 && resolvedChatId > 0) {
    try {
      const idsRes = await bitrixCall<Array<number | string>>('im.chat.user.list', {
        CHAT_ID: resolvedChatId,
      });
      const allIds = Array.isArray(idsRes.result)
        ? idsRes.result.map((v) => Number(v)).filter((n) => !Number.isNaN(n) && n > 0)
        : [];
      if (allIds.length > 0) {
        if (!totalCount) totalCount = allIds.length;
        const detailsRes = await bitrixCall<Record<string, Record<string, unknown>>>(
          'im.user.list.get',
          { ID: allIds.slice(0, limit) }
        );
        if (detailsRes.result && typeof detailsRes.result === 'object') {
          rawList = Object.values(detailsRes.result);
        }
      }
    } catch {
      // ignore fallback failure
    }
  }

  const members: ChatMemberItem[] = [];
  for (const item of rawList) {
    const parsed = normalizeRawChatMember(item, ownerId, managerSet);
    if (parsed) members.push(parsed);
  }

  if (offset === 0) {
    const roleRank = (r: ChatMemberItem['role']) => (r === 'owner' ? 0 : r === 'manager' ? 1 : 2);
    members.sort((a, b) => {
      const rd = roleRank(a.role) - roleRank(b.role);
      if (rd !== 0) return rd;
      return a.name.localeCompare(b.name, 'ru');
    });
  }

  const effectiveTotal = Math.max(totalCount, offset + members.length);
  const hasMore = rawList.length >= limit && offset + members.length < effectiveTotal;

  return {
    members,
    totalCount: effectiveTotal,
    hasMore,
    ownerId,
    managerIds,
  };
}

export async function addMessageReaction(messageId: number, reaction: string): Promise<void> {
  await bitrixCall('im.v2.Chat.Message.Reaction.add', {
    messageId,
    reaction,
  });
}

export async function deleteMessageReaction(messageId: number, reaction: string): Promise<void> {
  await bitrixCall('im.v2.Chat.Message.Reaction.delete', {
    messageId,
    reaction,
  });
}

export async function openOrCreateCommentChat(messageId: number): Promise<CommentThreadInfo | null> {
  try {
    // First check existing info
    const infoMap = await getCommentInfoForMessages([messageId]);
    if (infoMap[messageId]?.chatId) {
      return infoMap[messageId];
    }
    // Try loading/creating comment chat via im.v2.Chat.Comment.load or im.v2.Chat.load
    const res = await bitrixCall<Record<string, unknown>>('im.v2.Chat.load', {
      dialogId: `comment${messageId}`,
    });
    const chatId = Number(res.result?.chatId || res.result?.id || 0);
    if (chatId) {
      return {
        chatId,
        dialogId: `chat${chatId}`,
        messageId,
        messageCount: 0,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function subscribeCommentThread(messageId: number, subscribe: boolean): Promise<void> {
  const method = subscribe ? 'im.v2.Chat.Comment.subscribe' : 'im.v2.Chat.Comment.unsubscribe';
  await bitrixCall(method, { postId: messageId, messageId });
}

export async function sendMessage(dialogId: string, message: string): Promise<number> {
  const res = await bitrixCall<number>('im.message.add', {
    DIALOG_ID: dialogId,
    MESSAGE: message,
  });
  return Number(res.result || 0);
}

export async function updateMessage(messageId: number, message: string): Promise<boolean> {
  const res = await bitrixCall<boolean>('im.message.update', {
    MESSAGE_ID: messageId,
    MESSAGE: message,
  });
  return Boolean(res.result);
}

export async function deleteMessage(messageId: number): Promise<boolean> {
  const res = await bitrixCall<boolean>('im.message.delete', {
    MESSAGE_ID: messageId,
  });
  return Boolean(res.result);
}

export async function markDialogRead(dialogId: string, messageId?: number): Promise<void> {
  const params: Record<string, unknown> = { DIALOG_ID: dialogId };
  if (messageId) params.MESSAGE_ID = messageId;
  await bitrixCall('im.dialog.read', params);
}

export async function pinDialog(dialogId: string, pin: boolean): Promise<void> {
  const flag = pin ? 'Y' : 'N';
  await bitrixCall('im.recent.pin', {
    DIALOG_ID: dialogId,
    PIN: flag,
    ACTION: flag,
  });
}

export async function muteChat(chatId: number, dialogId: string, mute: boolean): Promise<void> {
  const flag = mute ? 'Y' : 'N';
  const params: Record<string, unknown> = {
    MUTE: flag,
    ACTION: flag,
  };
  if (chatId > 0) {
    params.CHAT_ID = chatId;
  } else {
    params.DIALOG_ID = dialogId;
  }
  await bitrixCall('im.chat.mute', params);
}

export async function getTasksList(
  filterMode: TaskFilterMode,
  myUserId: string,
  searchQuery?: string
): Promise<BitrixTask[]> {
  const page = await getTasksTablePage(filterMode, myUserId, { searchQuery, start: 0 });
  return page.tasks;
}

export async function getTasksTablePage(
  filterMode: TaskFilterMode,
  myUserId: string,
  options?: { searchQuery?: string; start?: number; order?: Record<string, 'asc' | 'desc'> }
): Promise<{ tasks: BitrixTask[]; total: number; next: number | null }> {
  const filter: Record<string, unknown> = {};

  switch (filterMode) {
    case 'my_active':
      filter.RESPONSIBLE_ID = myUserId;
      filter['!REAL_STATUS'] = 5;
      break;
    case 'created_by_me':
      filter.CREATED_BY = myUserId;
      filter['!REAL_STATUS'] = 5;
      break;
    case 'participating':
      filter.MEMBER = myUserId;
      filter['!REAL_STATUS'] = 5;
      break;
    case 'all_active':
      filter['!REAL_STATUS'] = 5;
      break;
    case 'completed':
      filter.REAL_STATUS = 5;
      break;
  }

  if (options?.searchQuery && options.searchQuery.trim()) {
    filter['%TITLE'] = options.searchQuery.trim();
  }

  const res = await bitrixCall<{ tasks: Array<Record<string, unknown>> }>('tasks.task.list', {
    filter,
    order: options?.order || { ACTIVITY_DATE: 'desc' },
    select: [
      'ID',
      'TITLE',
      'DEADLINE',
      'CREATED_DATE',
      'PRIORITY',
      'IS_PINNED',
      'IS_MUTED',
      'RESPONSIBLE_ID',
      'CREATED_BY',
      'COMMENTS_COUNT',
      'ACTIVITY_DATE',
      'STATUS',
      'GROUP_ID',
      'TAGS',
      'UF_TASK_WEBDAV_FILES',
    ],
    start: options?.start ?? 0,
  });

  const tasks: BitrixTask[] = (res.result?.tasks || []).map((raw) => {
    const t = raw as unknown as BitrixTask;
    const rawTags = raw.tags;
    if (Array.isArray(rawTags)) {
      t.tags = rawTags
        .map((x) => (typeof x === 'string' ? x : String((x as Record<string, unknown>)?.title || '')))
        .filter(Boolean);
    } else if (rawTags && typeof rawTags === 'object') {
      t.tags = Object.values(rawTags as Record<string, unknown>)
        .map((x) => (typeof x === 'string' ? x : String((x as Record<string, unknown>)?.title || '')))
        .filter(Boolean);
    } else {
      t.tags = [];
    }
    const rawFiles = raw.ufTaskWebdavFiles;
    if (Array.isArray(rawFiles)) {
      t.ufTaskWebdavFiles = rawFiles.map(Number).filter((n) => !Number.isNaN(n) && n > 0);
    } else if (rawFiles && typeof rawFiles === 'object') {
      t.ufTaskWebdavFiles = Object.values(rawFiles as Record<string, unknown>)
        .map(Number)
        .filter((n) => !Number.isNaN(n) && n > 0);
    } else {
      t.ufTaskWebdavFiles = [];
    }
    return t;
  });

  return {
    tasks,
    total: Number(res.total ?? tasks.length),
    next: typeof res.next === 'number' ? res.next : null,
  };
}

export async function getTaskDetail(taskId: string): Promise<BitrixTask | null> {
  const res = await bitrixCall<{ task: Record<string, unknown> }>('tasks.task.get', {
    taskId: Number(taskId),
    select: ['*', 'UF_*', 'TAGS', 'CHECKLIST'],
  });
  const raw = res.result?.task;
  if (!raw) return null;

  const task = raw as unknown as BitrixTask;

  // Normalize checklist (PHP returns object map)
  if (raw.checklist && !Array.isArray(raw.checklist) && typeof raw.checklist === 'object') {
    const rawMap = raw.checklist as Record<string, Record<string, unknown>>;
    task.checklist = Object.values(rawMap)
      .map((item) => ({
        id: String(item.id ?? item.ID ?? ''),
        title: String(item.title ?? item.TITLE ?? ''),
        isComplete:
          item.isComplete === 'Y' || item.isComplete === true || item.IS_COMPLETE === 'Y',
        parentId: item.parentId !== undefined ? Number(item.parentId) : undefined,
        sortIndex: Number(item.sortIndex ?? 0),
      }))
      .filter((it) => it.title && it.title !== 'BX_CHECKLIST_1');
  } else if (!Array.isArray(raw.checklist)) {
    task.checklist = [];
  }

  // Normalize tags (can be array of strings, object map of { id, title }, or empty object)
  const rawTags = raw.tags;
  if (Array.isArray(rawTags)) {
    task.tags = rawTags
      .map((t) => (typeof t === 'string' ? t : String((t as Record<string, unknown>)?.title || '')))
      .filter(Boolean);
  } else if (rawTags && typeof rawTags === 'object') {
    task.tags = Object.values(rawTags as Record<string, unknown>)
      .map((t) => (typeof t === 'string' ? t : String((t as Record<string, unknown>)?.title || '')))
      .filter(Boolean);
  } else {
    task.tags = [];
  }

  // Normalize ufTaskWebdavFiles (array of attached object IDs or false/object)
  const rawFiles = raw.ufTaskWebdavFiles;
  if (Array.isArray(rawFiles)) {
    task.ufTaskWebdavFiles = rawFiles.map(Number).filter((n) => !Number.isNaN(n) && n > 0);
  } else if (rawFiles && typeof rawFiles === 'object') {
    task.ufTaskWebdavFiles = Object.values(rawFiles as Record<string, unknown>)
      .map(Number)
      .filter((n) => !Number.isNaN(n) && n > 0);
  } else {
    task.ufTaskWebdavFiles = [];
  }

  return task;
}

export async function updateTaskFields(
  taskId: string,
  fields: Record<string, unknown>
): Promise<void> {
  await bitrixCall('tasks.task.update', {
    taskId: Number(taskId),
    fields,
  });
}

const taskStagesCache = new Map<number, TaskStage[]>();

export async function getTaskStages(groupId: number): Promise<TaskStage[]> {
  if (taskStagesCache.has(groupId)) {
    return taskStagesCache.get(groupId)!;
  }
  try {
    const res = await bitrixCall<Record<string, Record<string, unknown>>>('task.stages.get', {
      entityId: groupId,
    });
    const raw = res.result;
    if (!raw || typeof raw !== 'object') return [];
    const list: TaskStage[] = Object.values(raw)
      .map((s) => ({
        id: String(s.ID ?? s.id ?? ''),
        title: String(s.TITLE ?? s.title ?? ''),
        color: s.COLOR ? `#${String(s.COLOR).replace(/^#/, '')}` : undefined,
        sort: Number(s.SORT ?? s.sort ?? 0),
      }))
      .filter((s) => s.id && s.title)
      .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
    taskStagesCache.set(groupId, list);
    return list;
  } catch {
    return [];
  }
}

export async function getTaskAttachedFiles(attachedIds: number[]): Promise<TaskAttachedFile[]> {
  if (!attachedIds.length) return [];
  const cmd: Record<string, string> = {};
  for (const id of attachedIds.slice(0, 30)) {
    cmd[`f_${id}`] = `disk.attachedObject.get?id=${id}`;
  }
  try {
    const res = await bitrixCall<{
      result?: { result?: Record<string, Record<string, unknown>> };
    }>('batch', { halt: 0, cmd });
    const map = res.result?.result || {};
    const out: TaskAttachedFile[] = [];
    for (const val of Object.values(map)) {
      if (!val || typeof val !== 'object') continue;
      const id = Number(val.ID || 0);
      if (!id) continue;
      out.push({
        id,
        objectId: Number(val.OBJECT_ID || 0) || undefined,
        name: String(val.NAME || `Файл #${id}`),
        size: Number(val.SIZE || 0),
        downloadUrl: String(val.DOWNLOAD_URL || ''),
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function addTaskChecklistItem(taskId: string, title: string): Promise<void> {
  await bitrixCall('task.checklistitem.add', [Number(taskId), { TITLE: title }]);
}

export async function deleteTaskChecklistItem(
  taskId: string,
  itemId: string | number
): Promise<void> {
  await bitrixCall('task.checklistitem.delete', [Number(taskId), Number(itemId)]);
}

export async function getSubtasks(parentTaskId: string): Promise<BitrixTask[]> {
  try {
    const res = await bitrixCall<{ tasks: BitrixTask[] }>('tasks.task.list', {
      filter: { PARENT_ID: Number(parentTaskId) },
      order: { ID: 'asc' },
      select: ['ID', 'TITLE', 'STATUS', 'DEADLINE', 'RESPONSIBLE_ID'],
      start: 0,
    });
    return res.result?.tasks || [];
  } catch {
    return [];
  }
}

export async function getRelatedTasks(taskId: string): Promise<BitrixTask[]> {
  try {
    const depRes = await bitrixCall<Array<Record<string, unknown>>>('task.item.getdependson', [
      Number(taskId),
    ]).catch(() => null);
    const rawIds = Array.isArray(depRes?.result)
      ? depRes.result.map((x) => Number(typeof x === 'object' ? x?.ID ?? x : x)).filter((n) => n > 0)
      : [];
    if (rawIds.length === 0) return [];
    const res = await bitrixCall<{ tasks: BitrixTask[] }>('tasks.task.list', {
      filter: { ID: rawIds },
      select: ['ID', 'TITLE', 'STATUS', 'DEADLINE', 'RESPONSIBLE_ID'],
      start: 0,
    });
    return res.result?.tasks || [];
  } catch {
    return [];
  }
}

export async function createSubtask(
  parentTask: BitrixTask,
  title: string,
  myUserId: string
): Promise<void> {
  const fields: Record<string, unknown> = {
    TITLE: title,
    PARENT_ID: Number(parentTask.id),
    RESPONSIBLE_ID: Number(parentTask.responsibleId || myUserId),
  };
  if (Number(parentTask.groupId) > 0) {
    fields.GROUP_ID = Number(parentTask.groupId);
  }
  await bitrixCall('tasks.task.add', { fields });
}

export interface UserWorkgroup {
  id: number;
  name: string;
}

let workgroupsCache: UserWorkgroup[] | null = null;

export async function getUserWorkgroups(): Promise<UserWorkgroup[]> {
  if (workgroupsCache) return workgroupsCache;
  try {
    const res = await bitrixCall<Array<Record<string, unknown>>>('sonet_group.user.groups', {});
    const list = (Array.isArray(res.result) ? res.result : [])
      .map((g) => ({
        id: Number(g.GROUP_ID ?? g.ID ?? 0),
        name: String(g.GROUP_NAME ?? g.NAME ?? ''),
      }))
      .filter((g) => g.id > 0 && g.name);
    workgroupsCache = list;
    return list;
  } catch {
    return [];
  }
}

export async function searchEmployees(query: string): Promise<ChatUser[]> {
  const q = query.trim();
  try {
    const res = await bitrixCall<Array<Record<string, unknown>>>(
      q ? 'user.search' : 'user.get',
      q
        ? { FIND: q, ACTIVE: 'Y', USER_TYPE: 'employee' }
        : { FILTER: { ACTIVE: 'Y', USER_TYPE: 'employee' }, start: 0 }
    );
    return (Array.isArray(res.result) ? res.result : [])
      .slice(0, 20)
      .map((u) => {
        const name = [u.NAME, u.LAST_NAME].filter(Boolean).join(' ').trim() || `#${u.ID}`;
        return {
          id: Number(u.ID),
          name,
          first_name: String(u.NAME || ''),
          last_name: String(u.LAST_NAME || ''),
          avatar: typeof u.PERSONAL_PHOTO === 'string' ? u.PERSONAL_PHOTO : '',
          work_position: String(u.WORK_POSITION || ''),
        };
      })
      .filter((u) => u.id > 0);
  } catch {
    return [];
  }
}

export interface CreateTaskInput {
  title: string;
  description?: string;
  responsibleId: number;
  createdBy: number;
  deadline?: string; // ISO string
  priority?: '1' | '2';
  groupId?: number;
  accomplices?: number[];
  auditors?: number[];
  tags?: string[];
  taskControl?: boolean;
  allowChangeDeadline?: boolean;
  checklist?: string[];
}

export async function createNewTask(input: CreateTaskInput): Promise<string> {
  const fields: Record<string, unknown> = {
    TITLE: input.title.trim(),
    DESCRIPTION: input.description || '',
    RESPONSIBLE_ID: input.responsibleId,
    CREATED_BY: input.createdBy,
    PRIORITY: input.priority || '1',
    TASK_CONTROL: input.taskControl ? 'Y' : 'N',
    ALLOW_CHANGE_DEADLINE: input.allowChangeDeadline !== false ? 'Y' : 'N',
  };
  if (input.deadline) fields.DEADLINE = input.deadline;
  if (input.groupId && input.groupId > 0) fields.GROUP_ID = input.groupId;
  if (input.accomplices && input.accomplices.length > 0) fields.ACCOMPLICES = input.accomplices;
  if (input.auditors && input.auditors.length > 0) fields.AUDITORS = input.auditors;
  if (input.tags && input.tags.length > 0) fields.TAGS = input.tags;

  const res = await bitrixCall<{ task?: { id?: string | number } }>('tasks.task.add', { fields });
  const newId = String(res.result?.task?.id || '');
  if (!newId) {
    throw new Error('Bitrix24 не вернул ID созданной задачи');
  }

  if (input.checklist && input.checklist.length > 0) {
    for (const itemTitle of input.checklist) {
      if (itemTitle.trim()) {
        await addTaskChecklistItem(newId, itemTitle.trim()).catch(() => {});
      }
    }
  }

  return newId;
}

export async function resolveTaskChatId(taskId: string, knownChatId?: string | number): Promise<number | null> {
  if (knownChatId && Number(knownChatId) > 0) {
    return Number(knownChatId);
  }
  try {
    const res = await bitrixCall<{ ID?: number }>('im.chat.get', {
      ENTITY_TYPE: 'TASKS_TASK',
      ENTITY_ID: String(taskId),
    });
    const id = Number(res.result?.ID || 0);
    return id > 0 ? id : null;
  } catch {
    return null;
  }
}

export async function getLegacyTaskComments(taskId: string): Promise<LegacyTaskComment[]> {
  try {
    const res = await bitrixCall<LegacyTaskComment[]>('task.commentitem.getlist', [Number(taskId)]);
    return Array.isArray(res.result) ? res.result : [];
  } catch {
    return [];
  }
}

export async function addLegacyTaskComment(taskId: string, message: string): Promise<number> {
  const res = await bitrixCall<number>('task.commentitem.add', [
    Number(taskId),
    { POST_MESSAGE: message },
  ]);
  return Number(res.result || 0);
}

export async function runTaskAction(
  taskId: string,
  action: 'start' | 'complete' | 'renew' | 'pause' | 'defer' | 'approve' | 'disapprove'
): Promise<void> {
  await bitrixCall(`tasks.task.${action}`, { taskId: Number(taskId) });
}

export async function toggleTaskChecklistItem(
  taskId: string,
  itemId: string | number,
  complete: boolean
): Promise<void> {
  const method = complete ? 'task.checklistitem.complete' : 'task.checklistitem.renew';
  await bitrixCall(method, [Number(taskId), Number(itemId)]);
}

export async function getTaskChatInfoByChatId(chatId: number): Promise<{
  id: number;
  name?: string;
  entity_type?: string;
  entity_id?: string;
} | null> {
  try {
    const res = await bitrixCall<{
      id?: number;
      name?: string;
      entity_type?: string;
      entity_id?: string;
    }>('im.chat.get', { CHAT_ID: chatId });
    if (res.result?.id) return res.result as { id: number; name?: string; entity_type?: string; entity_id?: string };
    return null;
  } catch {
    return null;
  }
}

const imageMemoryCache = new Map<number, string>();
const imageInflight = new Map<number, Promise<string>>();

export function getCachedImageDataUrlSync(fileId: number): string | null {
  return imageMemoryCache.get(fileId) ?? null;
}

export async function fetchBitrixImageDataUrl(fileId: number): Promise<string> {
  const cached = imageMemoryCache.get(fileId);
  if (cached) return cached;

  const existing = imageInflight.get(fileId);
  if (existing) return existing;

  const task = (async () => {
    try {
      if (isTauriEnv()) {
        const dataUrl = await invoke<string>('fetch_bitrix_file_data_url', { fileId });
        imageMemoryCache.set(fileId, dataUrl);
        return dataUrl;
      }
      // Browser dev fallback
      const df = await bitrixCall<{ DOWNLOAD_URL?: string }>('disk.file.get', { id: fileId });
      const dl = df.result?.DOWNLOAD_URL;
      if (!dl) throw new Error('Нет DOWNLOAD_URL');
      imageMemoryCache.set(fileId, dl);
      return dl;
    } finally {
      imageInflight.delete(fileId);
    }
  })();

  imageInflight.set(fileId, task);
  return task;
}

const downloadUrlCache = new Map<number, { url: string; ts: number }>();
const DOWNLOAD_URL_TTL_MS = 15 * 60 * 1000;

export function getCachedDownloadUrlSync(fileId: number): string | null {
  const cached = downloadUrlCache.get(fileId);
  if (cached && Date.now() - cached.ts < DOWNLOAD_URL_TTL_MS) {
    return cached.url;
  }
  return null;
}

export async function getBitrixFileDownloadUrl(fileId: number): Promise<string> {
  const cached = downloadUrlCache.get(fileId);
  if (cached && Date.now() - cached.ts < DOWNLOAD_URL_TTL_MS) {
    return cached.url;
  }

  let url = '';
  if (isTauriEnv()) {
    url = await invoke<string>('get_bitrix_file_download_url', { fileId });
  } else {
    const df = await bitrixCall<{ DOWNLOAD_URL?: string }>('disk.file.get', { id: fileId });
    if (!df.result?.DOWNLOAD_URL) throw new Error('Нет DOWNLOAD_URL');
    url = df.result.DOWNLOAD_URL;
  }

  downloadUrlCache.set(fileId, { url, ts: Date.now() });
  return url;
}

export interface MediaCacheStats {
  filesCount: number;
  totalBytes: number;
}

export async function getMediaCacheStats(): Promise<MediaCacheStats> {
  if (!isTauriEnv()) return { filesCount: 0, totalBytes: 0 };
  try {
    return await invoke<MediaCacheStats>('get_media_cache_stats');
  } catch {
    return { filesCount: 0, totalBytes: 0 };
  }
}

export async function clearMediaCache(): Promise<void> {
  imageMemoryCache.clear();
  if (!isTauriEnv()) return;
  try {
    await invoke<void>('clear_media_cache');
  } catch {
    // ignore
  }
}

let activeWallpaperBlobUrl: string | null = null;

function setWallpaperBlobFromBytes(bytes: Uint8Array, mime: string): string {
  if (activeWallpaperBlobUrl) {
    URL.revokeObjectURL(activeWallpaperBlobUrl);
    activeWallpaperBlobUrl = null;
  }
  const blob = new Blob([new Uint8Array(bytes)], { type: mime || 'image/webp' });
  activeWallpaperBlobUrl = URL.createObjectURL(blob);
  return activeWallpaperBlobUrl;
}

function dataUrlToWallpaperBlobUrl(dataUrl: string): string {
  if (!dataUrl.startsWith('data:')) return dataUrl;
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return dataUrl;
  const header = dataUrl.slice(5, commaIdx);
  const mime = header.split(';')[0] || 'image/jpeg';
  const b64 = dataUrl.slice(commaIdx + 1);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return setWallpaperBlobFromBytes(bytes, mime);
}

export async function saveCustomWallpaper(bytes: Uint8Array, mime: string): Promise<string> {
  if (isTauriEnv()) {
    await invoke<string>('save_custom_wallpaper', {
      bytes: Array.from(bytes),
      mime,
    });
    return setWallpaperBlobFromBytes(bytes, mime);
  }
  const blob = new Blob([new Uint8Array(bytes)], { type: mime || 'image/jpeg' });
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
    reader.readAsDataURL(blob);
  });
  localStorage.setItem('b24alt_custom_wallpaper', dataUrl);
  return setWallpaperBlobFromBytes(bytes, mime);
}

export async function loadCustomWallpaper(): Promise<string | null> {
  if (isTauriEnv()) {
    try {
      const dataUrl = await invoke<string | null>('load_custom_wallpaper');
      return dataUrl ? dataUrlToWallpaperBlobUrl(dataUrl) : null;
    } catch {
      return null;
    }
  }
  const saved = localStorage.getItem('b24alt_custom_wallpaper');
  return saved ? dataUrlToWallpaperBlobUrl(saved) : null;
}

export async function clearCustomWallpaper(): Promise<void> {
  if (activeWallpaperBlobUrl) {
    URL.revokeObjectURL(activeWallpaperBlobUrl);
    activeWallpaperBlobUrl = null;
  }
  if (isTauriEnv()) {
    try {
      await invoke<void>('clear_custom_wallpaper');
    } catch {
      // ignore
    }
    return;
  }
  localStorage.removeItem('b24alt_custom_wallpaper');
}

export interface OutgoingChatFile {
  name: string;
  mime: string;
  bytes: Uint8Array;
}

export async function sendChatFiles(
  chatId: number,
  dialogId: string,
  files: OutgoingChatFile[],
  message: string
): Promise<void> {
  if (isTauriEnv()) {
    await invoke('upload_chat_files', {
      chatId,
      dialogId,
      files: files.map((f) => ({
        name: f.name,
        mime: f.mime || 'application/octet-stream',
        bytes: Array.from(f.bytes),
      })),
      message,
    });
    return;
  }
  throw new Error('Отправка файлов поддерживается в десктоп-приложении Tauri');
}
