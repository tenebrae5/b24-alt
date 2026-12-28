import React from 'react';
import { CheckSquare, ExternalLink, User } from 'lucide-react';
import { resolveBitrixUrl } from '../services/bitrixApi';
import { openExternalUrl } from '../services/notifier';
import type { BitrixAttach } from '../types/bitrix';
import { Avatar } from './Avatar';
import { MessageText } from './MessageText';

interface AttachCardProps {
  attaches: BitrixAttach[];
  myUserId?: string;
  portalOrigin: string;
  onNavigateContext?: (dialogId: string, messageId?: number) => void;
  onNavigateUser?: (userId: string, label: string) => void;
  onOpenTask?: (taskId: string) => void;
}

function extractTaskIdFromUrl(rawUrl?: string): string | null {
  if (!rawUrl) return null;
  const m = rawUrl.match(/\/tasks\/task\/view\/(\d+)/i);
  return m ? m[1] : null;
}

function normalizeGridLabel(raw?: string): string {
  const clean = (raw || '').trim().replace(/:+\s*$/, '');
  return clean ? `${clean}:` : '';
}

export const AttachCard: React.FC<AttachCardProps> = ({
  attaches,
  myUserId,
  portalOrigin,
  onNavigateContext,
  onNavigateUser,
  onOpenTask,
}) => {
  if (!Array.isArray(attaches) || attaches.length === 0) return null;

  const openAttachLink = (rawLink?: string) => {
    if (!rawLink) return;
    const taskId = extractTaskIdFromUrl(rawLink);
    if (taskId && onOpenTask) {
      onOpenTask(taskId);
      return;
    }
    const resolved = resolveBitrixUrl(rawLink, portalOrigin);
    if (resolved) void openExternalUrl(resolved);
  };

  return (
    <div className="attach-list">
      {attaches.map((att, attIdx) => {
        const blocks = Array.isArray(att?.BLOCKS) ? att.BLOCKS : [];
        if (blocks.length === 0) return null;

        const accentColor =
          att.COLOR && att.COLOR.startsWith('#') ? att.COLOR : 'var(--accent)';

        return (
          <div
            key={att.ID ?? attIdx}
            className="attach-card-rich"
            style={{ borderLeftColor: accentColor }}
          >
            {blocks.map((blk, bIdx) => {
              // 1. USER header block (used by Bitrix24 for Task / Entity preview header!)
              if (Array.isArray(blk.USER) && blk.USER.length > 0) {
                return (
                  <div key={bIdx} className="attach-user-list">
                    {blk.USER.map((u, uIdx) => {
                      const isTaskLink = Boolean(extractTaskIdFromUrl(u.LINK));
                      const hasAvatarImg = Boolean(u.AVATAR && u.AVATAR.trim());
                      return (
                        <div key={uIdx} className="attach-user-row">
                          {hasAvatarImg ? (
                            <Avatar
                              name={u.NAME || ''}
                              url={u.AVATAR}
                              size={26}
                              portalOrigin={portalOrigin}
                            />
                          ) : (
                            <span
                              className="attach-user-badge"
                              style={{ backgroundColor: accentColor }}
                            >
                              {isTaskLink ? <CheckSquare size={14} /> : <User size={14} />}
                            </span>
                          )}

                          {u.LINK ? (
                            <button
                              type="button"
                              className="attach-user-title clickable"
                              onClick={() => openAttachLink(u.LINK)}
                              title={isTaskLink ? 'Открыть задачу' : 'Открыть ссылку'}
                            >
                              {u.NAME || 'Открыть'}
                            </button>
                          ) : (
                            <span className="attach-user-title">{u.NAME}</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              }

              // 2. DELIMITER block
              if (blk.DELIMITER) {
                return <hr key={bIdx} className="attach-delimiter" />;
              }

              // 3. GRID block (2-column key-value table like Status / Creator / Responsible / Deadline / Project)
              if (Array.isArray(blk.GRID) && blk.GRID.length > 0) {
                return (
                  <div key={bIdx} className="attach-grid">
                    {blk.GRID.map((row, rIdx) => {
                      const label = normalizeGridLabel(row.NAME);
                      const val = (row.VALUE || '').trim();
                      if (!label && !val) return null;
                      return (
                        <React.Fragment key={rIdx}>
                          <div className="attach-grid-key">{label}</div>
                          <div className="attach-grid-val">
                            {row.LINK ? (
                              <button
                                type="button"
                                className="bb-context-link"
                                onClick={() => openAttachLink(row.LINK)}
                              >
                                {val || row.LINK}
                              </button>
                            ) : (
                              <MessageText
                                text={val}
                                myUserId={myUserId}
                                onNavigateContext={onNavigateContext}
                                onNavigateUser={onNavigateUser}
                                onOpenTask={onOpenTask}
                              />
                            )}
                          </div>
                        </React.Fragment>
                      );
                    })}
                  </div>
                );
              }

              // 4. LINK block
              if (blk.LINK && typeof blk.LINK === 'object') {
                return (
                  <div key={bIdx} className="attach-link-block">
                    <button
                      type="button"
                      className="attach-user-title clickable"
                      onClick={() => openAttachLink(blk.LINK?.LINK)}
                    >
                      <span>{blk.LINK.NAME || blk.LINK.LINK}</span>
                      <ExternalLink size={12} style={{ marginLeft: 4, verticalAlign: 'middle' }} />
                    </button>
                    {blk.LINK.DESC && (
                      <div className="attach-link-desc">{blk.LINK.DESC}</div>
                    )}
                  </div>
                );
              }

              // 5. MESSAGE block
              if (typeof blk.MESSAGE === 'string' && blk.MESSAGE.trim()) {
                return (
                  <div key={bIdx} className="attach-message-block">
                    <MessageText
                      text={blk.MESSAGE.trim()}
                      myUserId={myUserId}
                      onNavigateContext={onNavigateContext}
                      onNavigateUser={onNavigateUser}
                    />
                  </div>
                );
              }

              return null;
            })}
          </div>
        );
      })}
    </div>
  );
};
