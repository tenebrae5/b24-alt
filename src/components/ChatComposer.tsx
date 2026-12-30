import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FileText, Loader2, Paperclip, Send, X } from 'lucide-react';
import { formatFileSize, stripBbCode } from '../services/bbcode';
import type { OutgoingChatFile } from '../services/bitrixApi';
import type { ChatMessage } from '../types/bitrix';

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

interface ChatComposerProps {
  dialogId: string;
  replyTarget: { author: string; text: string } | null;
  editTarget: ChatMessage | null;
  quoteInsert: { seq: number; text: string } | null;
  sending: boolean;
  onCancelContext: () => void;
  onSendText: (text: string) => Promise<boolean>;
  onSendFiles: (files: OutgoingChatFile[], caption: string) => Promise<boolean>;
  onError: (msg: string) => void;
}

export const ChatComposer: React.FC<ChatComposerProps> = React.memo(
  ({
    dialogId,
    replyTarget,
    editTarget,
    quoteInsert,
    sending,
    onCancelContext,
    onSendText,
    onSendFiles,
    onError,
  }) => {
    const [draft, setDraft] = useState('');
    const [stagedFiles, setStagedFiles] = useState<StagedAttachment[]>([]);
    const [dragOver, setDragOver] = useState(false);

    const textareaRef = useRef<HTMLTextAreaElement | null>(null);
    const filePickerRef = useRef<HTMLInputElement | null>(null);
    const resizeRafRef = useRef<number>(0);
    const lastHeightRef = useRef<number>(40);

    const scheduleResize = useCallback(() => {
      if (resizeRafRef.current) {
        cancelAnimationFrame(resizeRafRef.current);
      }
      resizeRafRef.current = requestAnimationFrame(() => {
        resizeRafRef.current = 0;
        const el = textareaRef.current;
        if (!el) return;
        const maxHeight = 220;
        el.style.height = 'auto';
        const scrollH = el.scrollHeight;
        const nextHeight = Math.min(maxHeight, Math.max(40, scrollH));
        if (nextHeight !== lastHeightRef.current) {
          lastHeightRef.current = nextHeight;
        }
        el.style.height = `${nextHeight}px`;
        el.style.overflowY = scrollH > maxHeight ? 'auto' : 'hidden';
      });
    }, []);

    useEffect(() => {
      return () => {
        if (resizeRafRef.current) cancelAnimationFrame(resizeRafRef.current);
      };
    }, []);

    // Automatically resize textarea after React commits any change to draft (typing, edit, or quote insert)
    useEffect(() => {
      scheduleResize();
    }, [draft, scheduleResize]);

    // Clear staged attachments when switching dialogs
    useEffect(() => {
      setStagedFiles((prev) => {
        for (const f of prev) {
          if (f.previewUrl) URL.revokeObjectURL(f.previewUrl);
        }
        return [];
      });
    }, [dialogId]);

    // Populate and focus textarea immediately when entering Edit mode
    useEffect(() => {
      if (editTarget) {
        setDraft(editTarget.text);
        scheduleResize();
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (el) {
            el.focus();
            el.selectionStart = el.value.length;
            el.selectionEnd = el.value.length;
          }
        });
      }
    }, [editTarget, scheduleResize]);

    // Focus textarea when starting a reply
    useEffect(() => {
      if (replyTarget) {
        textareaRef.current?.focus();
      }
    }, [replyTarget]);

    // Insert formatted Bitrix24 quote block into composer and place cursor below it
    useEffect(() => {
      if (!quoteInsert) return;
      setDraft((prev) => {
        const prefix = prev.trim().length > 0 ? `${prev.replace(/\s+$/, '')}\n` : '';
        return `${prefix}${quoteInsert.text}`;
      });
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (el) {
            el.focus();
            el.selectionStart = el.value.length;
            el.selectionEnd = el.value.length;
            el.scrollTop = el.scrollHeight;
          }
        });
      });
    }, [quoteInsert]);

    const stageIncomingFiles = useCallback(
      (incoming: File[], fromClipboard = false) => {
        if (!incoming.length) return;
        const added: StagedAttachment[] = [];
        for (const file of incoming) {
          if (file.size > 50 * 1024 * 1024) {
            onError(`Файл «${file.name}» больше 50 МБ.`);
            continue;
          }
          const mime = file.type || 'application/octet-stream';
          const isImage = mime.startsWith('image/');
          const hasGenericName = !file.name || file.name === 'image.png' || file.name === 'blob';
          const name =
            fromClipboard && isImage && hasGenericName
              ? makeClipboardFilename(mime)
              : file.name || makeClipboardFilename(mime);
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
          onError('');
          setStagedFiles((prev) => [...prev, ...added]);
        }
      },
      [onError]
    );

    const removeStagedFile = useCallback((localId: string) => {
      setStagedFiles((prev) => {
        const target = prev.find((f) => f.localId === localId);
        if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
        return prev.filter((f) => f.localId !== localId);
      });
    }, []);

    const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      // 1. Smart URL wrap: if user selected text and pastes a URL, wrap selection into a Bitrix24 link
      const el = e.currentTarget;
      const start = el.selectionStart ?? 0;
      const end = el.selectionEnd ?? 0;
      const plainText = (e.clipboardData?.getData('text/plain') || '').trim();

      if (end > start && /^https?:\/\/[^\s<>"]+$/i.test(plainText)) {
        const selected = el.value.slice(start, end);
        const core = selected.trim();
        const isAlreadyUrl = /^https?:\/\/\S+$/i.test(core);
        const alreadyWrapped = /\[\/?URL(?:=|\])/i.test(core);

        if (core.length > 0 && !isAlreadyUrl && !alreadyWrapped) {
          e.preventDefault();
          const leadingWs = selected.match(/^\s*/)?.[0] || '';
          const trailingWs = selected.match(/\s*$/)?.[0] || '';
          const wrapped = `${leadingWs}[URL=${plainText}]${core}[/URL]${trailingWs}`;
          const nextCursor = start + wrapped.length;

          // Try execCommand first so native Ctrl+Z undo keeps working
          let inserted = false;
          try {
            inserted = document.execCommand('insertText', false, wrapped);
          } catch {
            inserted = false;
          }

          if (!inserted) {
            const nextDraft = el.value.slice(0, start) + wrapped + el.value.slice(end);
            setDraft(nextDraft);
            requestAnimationFrame(() => {
              const ta = textareaRef.current;
              if (ta) {
                ta.focus();
                ta.setSelectionRange(nextCursor, nextCursor);
              }
            });
          }
          return;
        }
      }

      // 2. Image / file paste from clipboard (only when composing a new message)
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

    const handleSubmit = async () => {
      const text = draft.trim();
      const hasFiles = stagedFiles.length > 0;
      if ((!text && !hasFiles) || sending) return;

      if (!editTarget && hasFiles) {
        const filesToSend = [...stagedFiles];
        const payloads = await Promise.all(
          filesToSend.map(async (item) => ({
            name: item.name,
            mime: item.mime,
            bytes: new Uint8Array(await item.file.arrayBuffer()),
          }))
        );
        const ok = await onSendFiles(payloads, text);
        if (ok) {
          for (const item of filesToSend) {
            if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
          }
          setStagedFiles([]);
          setDraft('');
          scheduleResize();
        }
        return;
      }

      if (!text) return;
      const prevDraft = draft;
      setDraft('');
      scheduleResize();
      const ok = await onSendText(text);
      if (!ok) {
        setDraft(prevDraft);
        scheduleResize();
      }
    };

    return (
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
                if (editTarget) {
                  setDraft('');
                  scheduleResize();
                }
                onCancelContext();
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
                void handleSubmit();
              }
            }}
          />
          <button
            className="send-btn"
            disabled={sending || (!draft.trim() && stagedFiles.length === 0)}
            onClick={() => void handleSubmit()}
            title="Отправить"
          >
            {sending ? <Loader2 size={15} className="spin" /> : <Send size={15} />}
          </button>
        </div>
      </div>
    );
  }
);
