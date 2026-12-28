import type {
  ChatFile,
  ChatMessage,
  ChatUser,
  CommentThreadInfo,
  MessageReactions,
} from '../types/bitrix';

export interface ChatSnapshot {
  chatId: number;
  messages: ChatMessage[];
  users: Record<number, ChatUser>;
  files: Record<number, ChatFile>;
  reactions: Record<number, MessageReactions>;
  commentInfo: Record<number, CommentThreadInfo>;
  additionalMessages: Record<number, ChatMessage>;
  replyIdByMessage: Record<number, number>;
  forwardByMessage: Record<number, { userId?: number }>;
  viewedByOthersByMessage: Record<number, boolean>;
  hasMoreOlder: boolean;
  updatedAt: number;
}

const memorySnapshots = new Map<string, ChatSnapshot>();

export function getChatSnapshotSync(dialogId: string): ChatSnapshot | null {
  return memorySnapshots.get(dialogId) ?? null;
}

export function setChatSnapshotSync(dialogId: string, snapshot: ChatSnapshot): void {
  memorySnapshots.set(dialogId, snapshot);
}

export function clearChatMemorySnapshots(): void {
  memorySnapshots.clear();
}
