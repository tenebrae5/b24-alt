import React from 'react';
import { CheckSquare, ExternalLink, FileText, User } from 'lucide-react';
import { formatFileSize } from '../services/bbcode';
import { resolveBitrixUrl } from '../services/bitrixApi';
import { openExternalUrl } from '../services/notifier';
import type {
  BitrixAttach,
  BitrixAttachFileItem,
  BitrixAttachImageItem,
  BitrixAttachLinkItem,
} from '../types/bitrix';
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

function toArray<T>(val: T | T[] | undefined | null): T[] {
  if (!val) return [];
  return Array.isArray(val) ? val : [val];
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

  const renderLinkItems = (items: BitrixAttachLinkItem[], keyPrefix: string) => {
    const valid = items.filter((item) => item && (item.NAME || item.LINK || item.DESC || item.DESCRIPTION || item.PREVIEW || item.IMAGE));
    if (valid.length === 0) return null;

    return (
      <div key={keyPrefix} className="attach-link-list">
        {valid.map((item, idx) => {
          const titleText = (item.NAME || '').trim() || (item.LINK || '').trim();
          const descText = (item.DESC || item.DESCRIPTION || '').trim();
          const rawPreview = (item.PREVIEW || item.IMAGE || '').trim();
          const previewSrc = rawPreview ? resolveBitrixUrl(rawPreview, portalOrigin) : '';

          return (
            <div key={idx} className="attach-link-block">
              {item.LINK ? (
                <button
                  type="button"
                  className="attach-user-title clickable"
                  onClick={() => openAttachLink(item.LINK)}
                  title={item.LINK}
                >
                  <span>{titleText}</span>
                  <ExternalLink size={12} style={{ marginLeft: 5, verticalAlign: 'middle', opacity: 0.75 }} />
                </button>
              ) : titleText ? (
                <div className="attach-user-title">{titleText}</div>
              ) : null}

              {descText && <div className="attach-link-desc">{descText}</div>}

              {previewSrc && (
                <img
                  src={previewSrc}
                  alt={titleText || 'Превью ссылки'}
                  className="attach-rich-img"
                  loading="lazy"
                  onClick={() => openAttachLink(item.LINK || rawPreview)}
                  onError={(e) => {
                    e.currentTarget.style.display = 'none';
                  }}
                />
              )}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div className="attach-list">
      {attaches.map((att, attIdx) => {
        const blocks = Array.isArray(att?.BLOCKS) ? att.BLOCKS : [];
        if (blocks.length === 0) return null;

        const accentColor =
          att.COLOR && att.COLOR.startsWith('#') ? att.COLOR : 'var(--accent)';

        const renderedBlocks = blocks
          .map((blk, bIdx) => {
            if (!blk || typeof blk !== 'object') return null;

            // 1. USER header block (used by Bitrix24 for Task / Entity preview header)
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

            // 4. RICH_LINK or LINK block (handles both Bitrix Array and single Object formats!)
            if (blk.RICH_LINK) {
              return renderLinkItems(toArray(blk.RICH_LINK), `rich-${bIdx}`);
            }
            if (blk.LINK) {
              return renderLinkItems(toArray(blk.LINK), `link-${bIdx}`);
            }

            // 5. IMAGE block (link preview thumbnails / attached images)
            if (blk.IMAGE) {
              const imgs: BitrixAttachImageItem[] = toArray(blk.IMAGE).filter(
                (im) => im && (im.PREVIEW || im.LINK)
              );
              if (imgs.length > 0) {
                return (
                  <div key={bIdx} className="attach-image-list">
                    {imgs.map((im, imIdx) => {
                      const rawSrc = (im.PREVIEW || im.LINK || '').trim();
                      const src = resolveBitrixUrl(rawSrc, portalOrigin);
                      if (!src) return null;
                      return (
                        <img
                          key={imIdx}
                          src={src}
                          alt={im.NAME || 'Превью'}
                          className="attach-rich-img"
                          loading="lazy"
                          onClick={() => openAttachLink(im.LINK || rawSrc)}
                          onError={(e) => {
                            e.currentTarget.style.display = 'none';
                          }}
                        />
                      );
                    })}
                  </div>
                );
              }
            }

            // 6. FILE block
            if (blk.FILE) {
              const fileItems: BitrixAttachFileItem[] = toArray(blk.FILE).filter(
                (f) => f && (f.NAME || f.LINK)
              );
              if (fileItems.length > 0) {
                return (
                  <div key={bIdx} className="attach-file-list">
                    {fileItems.map((f, fIdx) => (
                      <button
                        key={fIdx}
                        type="button"
                        className="file-chip"
                        onClick={() => openAttachLink(f.LINK)}
                      >
                        <FileText size={15} />
                        <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {f.NAME || f.LINK}
                        </span>
                        {f.SIZE ? (
                          <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>
                            {formatFileSize(f.SIZE)}
                          </span>
                        ) : null}
                      </button>
                    ))}
                  </div>
                );
              }
            }

            // 7. MESSAGE block
            if (typeof blk.MESSAGE === 'string' && blk.MESSAGE.trim()) {
              return (
                <div key={bIdx} className="attach-message-block">
                  <MessageText
                    text={blk.MESSAGE.trim()}
                    myUserId={myUserId}
                    onNavigateContext={onNavigateContext}
                    onNavigateUser={onNavigateUser}
                    onOpenTask={onOpenTask}
                  />
                </div>
              );
            }

            return null;
          })
          .filter(Boolean);

        if (renderedBlocks.length === 0) return null;

        return (
          <div
            key={att.ID ?? attIdx}
            className="attach-card-rich"
            style={{ borderLeftColor: accentColor }}
          >
            {renderedBlocks}
          </div>
        );
      })}
    </div>
  );
};
