export type ChatBackgroundId = 'none' | 'doodle' | 'aurora' | 'topo' | 'custom';

export interface AppConfig {
  webhookUrl: string;
  theme: 'dark' | 'light';
  pollIntervalSec: number;
  notificationsEnabled: boolean;
  soundEnabled: boolean;
  notifyMutedOnMention: boolean;
  minimizeToTray: boolean;
  chatBackground?: ChatBackgroundId;
  chatBackgroundOpacity?: number;
  glassMode?: boolean;
  glassTransparency?: number; // 0..85 (% transparency: higher = more transparent)
  glassBlur?: number; // 0..28 px
}

export interface BitrixProfile {
  ID: string;
  ADMIN: boolean;
  NAME: string;
  LAST_NAME: string;
  PERSONAL_GENDER?: string;
  TIME_ZONE?: string;
  PERSONAL_PHOTO?: string;
}

export type BitrixCounterMap = Record<string, number> | number[];

export interface BitrixCounters {
  TYPE?: Record<string, number>;
  CHAT?: BitrixCounterMap;
  DIALOG?: BitrixCounterMap;
  COLLAB?: BitrixCounterMap;
  CHAT_MUTED?: BitrixCounterMap;
  CHAT_UNREAD?: BitrixCounterMap;
  DIALOG_UNREAD?: BitrixCounterMap;
  COLLAB_UNREAD?: BitrixCounterMap;
  CHANNEL_COMMENT?: Record<string, Record<string, number> | number> | unknown[];
  TASKS_TASK?: BitrixCounterMap;
  TASKS_TASK_UNREAD?: BitrixCounterMap;
}

export interface RecentChatMeta {
  id: number;
  parent_chat_id?: number;
  parent_message_id?: number;
  name?: string;
  owner?: number;
  avatar?: string;
  color?: string;
  type?: string; // 'chat' | 'channel' | 'openChannel' | 'generalChannel' | 'collab' | 'general' | 'open' | 'tasksTask' | 'comment'
  entity_type?: string; // 'SONET_GROUP' | 'TASKS_TASK' | 'GENERAL' | 'GENERAL_CHANNEL' | ''
  entity_id?: string;
  mute_list?: number[];
  user_counter?: number;
  role?: string;
  text_field_enabled?: boolean;
}

export interface RecentUserMeta {
  id: number;
  name?: string;
  first_name?: string;
  last_name?: string;
  work_position?: string;
  color?: string;
  avatar?: string;
  status?: string;
  bot?: boolean;
}

export interface RecentMessagePreview {
  id: number;
  text: string;
  file?: boolean;
  author_id: number;
  attach?: boolean;
  date: string;
  status?: string;
  uuid?: string;
}

export interface RecentItem {
  id: string; // dialogId: 'chat123' or '42'
  chat_id: number;
  type: 'chat' | 'user' | string;
  avatar?: { url?: string; color?: string };
  title: string;
  message?: RecentMessagePreview;
  last_id?: number;
  pinned?: boolean;
  unread?: boolean;
  date_update?: string;
  date_last_activity?: string;
  counter: number;
  chat?: RecentChatMeta;
  user?: RecentUserMeta;
}

export interface ChatUser {
  id: number;
  name: string;
  first_name?: string;
  last_name?: string;
  avatar?: string;
  avatar_hr?: string;
  color?: string;
  work_position?: string;
  status?: string;
  idle?: string | boolean;
  absent?: string | boolean;
  last_activity_date?: string | false;
  mobile_last_date?: string | false;
  desktop_last_date?: string | false;
  departments?: number[];
  phones?: {
    work_phone?: string;
    personal_mobile?: string;
    personal_phone?: string;
    inner_phone?: string;
  };
  email?: string;
  birthday?: string;
  bot?: boolean;
}

export interface ImDepartment {
  id: number;
  name: string;
  full_name?: string;
  manager_user_id?: number;
}

export interface EmployeeCardData {
  id: number;
  name: string;
  firstName: string;
  lastName: string;
  secondName: string;
  avatar?: string;
  color?: string;
  workPosition: string;
  email: string;
  innerPhone: string;
  workPhone: string;
  mobilePhone: string;
  birthday: string;
  status?: string;
  idle?: string | boolean;
  absent?: string | boolean;
  lastActivityDate?: string | false;
  mobileLastDate?: string | false;
  desktopLastDate?: string | false;
  departments: ImDepartment[];
  managers: ChatUser[];
  subordinates: ChatUser[];
  isHeadOfDepartment: boolean;
}

export interface ChatFile {
  id: number;
  chatId?: number;
  name: string;
  type?: string;
  extension?: string;
  size?: number;
  duration?: number;
  isVideoNote?: boolean;
  isVoiceNote?: boolean;
  urlPreview?: string;
  urlShow?: string;
  urlDownload?: string;
  image?: { width: number; height: number } | false;
}

export interface BitrixAttachLinkItem {
  NAME?: string;
  LINK?: string;
  DESC?: string;
  DESCRIPTION?: string;
  PREVIEW?: string;
  IMAGE?: string;
  WIDTH?: number;
  HEIGHT?: number;
  HTML?: string;
}

export interface BitrixAttachImageItem {
  NAME?: string;
  LINK?: string;
  PREVIEW?: string;
  WIDTH?: number;
  HEIGHT?: number;
}

export interface BitrixAttachFileItem {
  NAME?: string;
  LINK?: string;
  SIZE?: number;
}

export interface BitrixAttachBlock {
  USER?: Array<{
    NAME?: string;
    AVATAR?: string;
    AVATAR_TYPE?: string;
    LINK?: string;
  }>;
  DELIMITER?: { SIZE?: number; COLOR?: string };
  GRID?: Array<{
    DISPLAY?: string;
    NAME?: string;
    VALUE?: string;
    WIDTH?: number;
    COLOR_TOKEN?: string;
    LINK?: string;
  }>;
  MESSAGE?: string;
  LINK?: BitrixAttachLinkItem | BitrixAttachLinkItem[];
  RICH_LINK?: BitrixAttachLinkItem | BitrixAttachLinkItem[];
  IMAGE?: BitrixAttachImageItem | BitrixAttachImageItem[];
  FILE?: BitrixAttachFileItem | BitrixAttachFileItem[];
  HTML?: string;
}

export interface BitrixAttach {
  ID?: number | string;
  COLOR?: string;
  DESCRIPTION?: string;
  BLOCKS?: BitrixAttachBlock[];
}

export interface ChatMessage {
  id: number;
  chat_id: number;
  author_id: number;
  date: string;
  text: string;
  unread?: boolean;
  uuid?: string;
  params?: {
    FILE_ID?: number[];
    IS_EDITED?: 'Y' | 'N';
    IS_DELETED?: 'Y' | 'N';
    REPLY_ID?: number;
    ATTACH?: BitrixAttach[];
    [key: string]: unknown;
  };
  pending?: boolean;
  failed?: boolean;
}

export interface BitrixNotification {
  id: number;
  chat_id: number;
  author_id: number;
  date: string;
  notify_type?: number;
  notify_module?: string;
  notify_event?: string;
  notify_tag?: string;
  notify_title?: string;
  text: string;
  notify_read: 'Y' | 'N';
  params?: {
    ATTACH?: BitrixAttach[];
    [key: string]: unknown;
  };
}

export interface NotificationsPayload {
  totalCount: number;
  totalUnreadCount: number;
  notifications: BitrixNotification[];
  users: Record<number, ChatUser>;
}

export interface CommentThreadInfo {
  chatId: number;
  dialogId: string;
  messageId: number;
  lastUserIds?: number[];
  messageCount: number;
  replyCount?: number;
  isUserSubscribed?: boolean;
}

export interface MessageReactions {
  messageId: number;
  reactionCounters: Record<string, number>;
  reactionUsers: Record<string, number[]>;
  ownReactions: string[];
}

export interface DialogMessagesPayload {
  chatId: number;
  messages: ChatMessage[];
  users: Record<number, ChatUser>;
  files: Record<number, ChatFile>;
}

export interface TaskActionPermissions {
  accept?: boolean;
  decline?: boolean;
  complete?: boolean;
  approve?: boolean;
  disapprove?: boolean;
  start?: boolean;
  pause?: boolean;
  delegate?: boolean;
  remove?: boolean;
  edit?: boolean;
  defer?: boolean;
  renew?: boolean;
  changeDeadline?: boolean;
  checklistAddItems?: boolean;
  [key: string]: boolean | undefined;
}

export interface TaskStage {
  id: string;
  title: string;
  color?: string;
  sort?: number;
}

export interface TaskAttachedFile {
  id: number;
  objectId?: number;
  name: string;
  size: number;
  downloadUrl: string;
}

export interface BitrixTask {
  id: string;
  parentId?: string | number;
  title: string;
  description?: string;
  priority?: string; // '2' high (flame), '1' normal, '0' low
  createdDate?: string;
  isPinned?: string;
  isMuted?: string;
  deadline?: string | null;
  stageId?: string | number;
  responsibleId?: string;
  createdBy?: string;
  commentsCount?: string | number;
  activityDate?: string;
  status: string; // '2' pending, '3' in progress, '4' supposed completed, '5' completed, '6' deferred
  subStatus?: string;
  groupId?: string;
  chatId?: string | number;
  group?: { id?: string; name?: string } | [];
  creator?: { id?: string; name?: string; icon?: string };
  responsible?: { id?: string; name?: string; icon?: string };
  accomplices?: string[];
  auditors?: string[];
  accomplicesData?: Record<string, { id: string; name: string; icon?: string }>;
  auditorsData?: Record<string, { id: string; name: string; icon?: string }>;
  checklist?: ChecklistItem[];
  checkListCanAdd?: boolean;
  ufTaskWebdavFiles?: number[];
  tags?: string[];
  action?: TaskActionPermissions;
}

export interface ChecklistItem {
  id: string | number;
  title: string;
  isComplete: boolean;
  parentId?: string | number;
  sortIndex?: number;
}

export interface LegacyTaskComment {
  ID: string;
  AUTHOR_ID: string;
  AUTHOR_NAME: string;
  POST_DATE: string;
  POST_MESSAGE: string;
}

export type NavSection =
  | 'all'
  | 'chats'
  | 'channels'
  | 'tasks'
  | 'tasks_table'
  | 'notifications'
  | 'settings';

export type TaskFilterMode = 'my_active' | 'created_by_me' | 'participating' | 'all_active' | 'completed';

export interface AppUpdateInfo {
  available: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseUrl: string;
  releaseNotes: string;
  installerUrl?: string | null;
  portableUrl?: string | null;
  isInstalledMode: boolean;
  publishedAt: string;
}
