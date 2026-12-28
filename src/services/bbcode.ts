export interface ListItemNode {
  level: number;
  ordered: boolean;
  children: BbNode[];
}

export type BbNode =
  | { type: 'text'; text: string }
  | { type: 'bold'; children: BbNode[] }
  | { type: 'italic'; children: BbNode[] }
  | { type: 'underline'; children: BbNode[] }
  | { type: 'strike'; children: BbNode[] }
  | { type: 'inlineCode'; text: string }
  | { type: 'codeblock'; text: string; lang?: string }
  | { type: 'link'; url: string; label: string }
  | { type: 'contextLink'; dialogId: string; messageId?: number; label: string }
  | { type: 'mention'; userId: string; label: string }
  | { type: 'quote'; children: BbNode[] }
  | { type: 'heading'; level: 1 | 2 | 3; children: BbNode[] }
  | { type: 'list'; ordered: boolean; items: ListItemNode[] }
  | { type: 'linebreak' };

function normalizeBitrixMarkdownLinks(text: string): string {
  return text
    .replace(/\[([^\]\n]+)\]\(\s*\[URL=([^\]]+)\][\s\S]*?\[\/URL\]\s*\)/gi, '[$1]($2)')
    .replace(/\[([^\]\n]+)\]\(\s*\[URL\]([\s\S]*?)\[\/URL\]\s*\)/gi, '[$1]($2)');
}

/**
 * Strips Bitrix24 BBCode and Markdown markers into clean readable plain text
 * (for sidebar previews and desktop notifications).
 */
export function stripBbCode(raw: string): string {
  if (!raw) return '';
  return normalizeBitrixMarkdownLinks(raw)
    .replace(/```[\w-]*\r?\n?([\s\S]*?)```/g, '[Код]')
    .replace(/\[CODE\][\s\S]*?\[\/CODE\]/gi, '[Код]')
    .replace(/\[USER=\d+(?:\s+[^\]]*)?\](.*?)\[\/USER\]/gi, '$1')
    .replace(/\[CHAT=\d+(?:\s+[^\]]*)?\](.*?)\[\/CHAT\]/gi, '#$1')
    .replace(/\[CONTEXT=[^\]]+\](.*?)\[\/CONTEXT\]/gi, '$1')
    .replace(/\[URL=([^\]]+)\](.*?)\[\/URL\]/gi, '$2')
    .replace(/\[URL\](.*?)\[\/URL\]/gi, '$1')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1')
    .replace(/\[DISK FILE ID=[^\]]+\]/gi, '[Файл]')
    .replace(/\[PUT=[^\]]+\](.*?)\[\/PUT\]/gi, '$1')
    .replace(/\[SEND=[^\]]+\](.*?)\[\/SEND\]/gi, '$1')
    .replace(/\[\/?(?:B|I|U|S|QUOTE|SIZE(?:=[^\]]+)?|COLOR(?:=[^\]]+)?|ICON(?:=[^\]]+)?)\]/gi, '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/~~([^~\n]+)~~/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/^#{1,3}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/#[a-zA-Z0-9_]+\/\d+/g, '')
    .replace(/-{20,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const BLOCK_SPLIT_RE =
  /(-{20,}\r?\n[\s\S]*?\r?\n-{20,}|```([\w+-]*)\r?\n?([\s\S]*?)```|\[CODE\]([\s\S]*?)\[\/CODE\])/gi;

/**
 * Parses Bitrix24 BBCode + Markdown into structured safe React AST nodes (zero innerHTML).
 */
export function parseBitrixMessage(raw: string): BbNode[] {
  if (!raw) return [];
  const normalized = normalizeBitrixMarkdownLinks(raw);

  const nodes: BbNode[] = [];
  let lastIdx = 0;

  for (const m of normalized.matchAll(BLOCK_SPLIT_RE)) {
    const idx = m.index ?? 0;
    if (idx > lastIdx) {
      nodes.push(...parseMarkdownBlocks(normalized.slice(lastIdx, idx)));
    }

    const full = m[0];
    if (full.startsWith('```')) {
      const lang = (m[2] || '').trim() || undefined;
      const codeText = (m[3] || '').replace(/^\r?\n/, '').replace(/\r?\n$/, '');
      nodes.push({ type: 'codeblock', lang, text: codeText });
    } else if (/^\[CODE\]/i.test(full)) {
      const codeText = (m[4] || '').replace(/^\r?\n/, '').replace(/\r?\n$/, '');
      nodes.push({ type: 'codeblock', text: codeText });
    } else {
      // Bitrix quote block bounded by ------------------------------------------------------
      const inner = full.replace(/^-{20,}\r?\n/, '').replace(/\r?\n-{20,}$/, '').trim();
      nodes.push({ type: 'quote', children: parseMarkdownBlocks(inner) });
    }

    lastIdx = idx + full.length;
  }

  if (lastIdx < normalized.length) {
    nodes.push(...parseMarkdownBlocks(normalized.slice(lastIdx)));
  }

  return nodes;
}

function parseMarkdownBlocks(chunk: string): BbNode[] {
  if (!chunk) return [];
  const lines = chunk.split(/\r?\n/);
  const out: BbNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Markdown Heading (#, ##, ###)
    const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length as 1 | 2 | 3;
      out.push({ type: 'heading', level, children: parseInline(headingMatch[2].trim()) });
      i++;
      continue;
    }

    // Markdown Blockquote (> text)
    if (/^>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^>\s?/, ''));
        i++;
      }
      out.push({
        type: 'quote',
        children: parseMarkdownBlocks(quoteLines.join('\n')),
      });
      continue;
    }

    // Markdown Lists (unordered or ordered, preserving nested indentation levels)
    const listLineMatch = (s: string) =>
      s.match(/^([ \t]*)(?:([-*•])|(\d+)\.)\s+(.*)$/);

    if (listLineMatch(line)) {
      const rawItems: Array<{ indent: number; ordered: boolean; text: string }> = [];
      while (i < lines.length) {
        const lm = listLineMatch(lines[i]);
        if (!lm) break;
        const indentSpaces = lm[1].replace(/\t/g, '  ').length;
        const isOrdered = Boolean(lm[3]);
        rawItems.push({ indent: indentSpaces, ordered: isOrdered, text: lm[4] });
        i++;
      }
      const minIndent = Math.min(...rawItems.map((it) => it.indent));
      const items: ListItemNode[] = rawItems.map((it) => ({
        level: Math.min(5, Math.floor((it.indent - minIndent) / 2)),
        ordered: it.ordered,
        children: parseInline(it.text),
      }));
      out.push({ type: 'list', ordered: items[0]?.ordered ?? false, items });
      continue;
    }

    // Regular text line
    if (line.length > 0) {
      out.push(...parseInline(line));
    }
    if (i < lines.length - 1) {
      // Avoid extra trailing linebreak directly before/after block elements
      const nextLine = lines[i + 1];
      const nextIsBlock =
        /^(#{1,3})\s+/.test(nextLine) ||
        /^>\s?/.test(nextLine) ||
        /^\s*[-*•]\s+/.test(nextLine) ||
        /^\s*\d+\.\s+/.test(nextLine);
      if (!nextIsBlock || line.length === 0) {
        out.push({ type: 'linebreak' });
      }
    }
    i++;
  }

  // Trim leading/trailing empty linebreaks caused by block boundaries
  while (out.length > 0 && out[0].type === 'linebreak') out.shift();
  while (out.length > 0 && out[out.length - 1].type === 'linebreak') out.pop();

  return out;
}

const INLINE_TOKEN_RE =
  /(`([^`\n]+)`|\[B\]([\s\S]*?)\[\/B\]|\[I\]([\s\S]*?)\[\/I\]|\[U\]([\s\S]*?)\[\/U\]|\[S\]([\s\S]*?)\[\/S\]|\[URL=([^\]]+)\]([\s\S]*?)\[\/URL\]|\[URL\]([\s\S]*?)\[\/URL\]|\[USER=(\d+)(?:\s+[^\]]*)?\]([\s\S]*?)\[\/USER\]|\[CHAT=(\d+)(?:\s+[^\]]*)?\]([\s\S]*?)\[\/CHAT\]|\[CONTEXT=([^\]]+)\]([\s\S]*?)\[\/CONTEXT\]|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*\n]+?)\*\*|~~([^~\n]+?)~~|(?<![*\w])\*([^*\s\n](?:[^*\n]*?[^*\s\n])?)\*(?![*\w])|#((?:chat|sg)?\d+\/\d+)|https?:\/\/[^\s<>\[\]()]+)/gi;

function parseContextTarget(rawTarget: string): { dialogId: string; messageId?: number } {
  const clean = rawTarget.trim();
  const slashIdx = clean.indexOf('/');
  if (slashIdx !== -1) {
    const dialogId = clean.slice(0, slashIdx).trim();
    const msgId = Number(clean.slice(slashIdx + 1).trim());
    return {
      dialogId,
      messageId: !Number.isNaN(msgId) && msgId > 0 ? msgId : undefined,
    };
  }
  return { dialogId: clean };
}

function parseInline(input: string): BbNode[] {
  const out: BbNode[] = [];
  let lastIndex = 0;

  for (const m of input.matchAll(INLINE_TOKEN_RE)) {
    const idx = m.index ?? 0;
    if (idx > lastIndex) {
      out.push({ type: 'text', text: input.slice(lastIndex, idx) });
    }

    const token = m[0];

    if (m[2] !== undefined) {
      // `inline code`
      out.push({ type: 'inlineCode', text: m[2] });
    } else if (m[3] !== undefined) {
      out.push({ type: 'bold', children: parseInline(m[3]) });
    } else if (m[4] !== undefined) {
      out.push({ type: 'italic', children: parseInline(m[4]) });
    } else if (m[5] !== undefined) {
      out.push({ type: 'underline', children: parseInline(m[5]) });
    } else if (m[6] !== undefined) {
      out.push({ type: 'strike', children: parseInline(m[6]) });
    } else if (m[7] !== undefined && m[8] !== undefined) {
      out.push({ type: 'link', url: m[7].trim(), label: m[8].trim() || m[7].trim() });
    } else if (m[9] !== undefined) {
      const url = m[9].trim();
      out.push({ type: 'link', url, label: url });
    } else if (m[10] !== undefined && m[11] !== undefined) {
      // [USER=1461] or [USER=1461 REPLACE]
      out.push({ type: 'mention', userId: m[10], label: m[11] });
    } else if (m[12] !== undefined && m[13] !== undefined) {
      // [CHAT=123]Name[/CHAT]
      out.push({
        type: 'contextLink',
        dialogId: `chat${m[12]}`,
        label: m[13],
      });
    } else if (m[14] !== undefined && m[15] !== undefined) {
      // [CONTEXT=chat7285/757665]публикацию[/CONTEXT]
      const target = parseContextTarget(m[14]);
      out.push({
        type: 'contextLink',
        dialogId: target.dialogId,
        messageId: target.messageId,
        label: m[15],
      });
    } else if (m[16] !== undefined && m[17] !== undefined) {
      // Markdown [label](url)
      out.push({ type: 'link', url: m[17].trim(), label: m[16].trim() });
    } else if (m[18] !== undefined) {
      // Markdown **bold**
      out.push({ type: 'bold', children: parseInline(m[18]) });
    } else if (m[19] !== undefined) {
      // Markdown ~~strike~~
      out.push({ type: 'strike', children: parseInline(m[19]) });
    } else if (m[20] !== undefined) {
      // Markdown *italic*
      out.push({ type: 'italic', children: parseInline(m[20]) });
    } else if (m[21] !== undefined) {
      // Native Bitrix24 quote jump ref: #chat15457/738821
      const target = parseContextTarget(m[21]);
      out.push({
        type: 'contextLink',
        dialogId: target.dialogId,
        messageId: target.messageId,
        label: '↗',
      });
    } else if (/^https?:\/\//i.test(token)) {
      const cleaned = token.replace(/[.,!?;:]+$/, '');
      const trailing = token.slice(cleaned.length);
      out.push({ type: 'link', url: cleaned, label: cleaned });
      if (trailing) out.push({ type: 'text', text: trailing });
    } else {
      out.push({ type: 'text', text: token });
    }

    lastIndex = idx + token.length;
  }

  if (lastIndex < input.length) {
    out.push({ type: 'text', text: input.slice(lastIndex) });
  }
  return out;
}

export function formatMessageTime(isoDate: string): string {
  if (!isoDate) return '';
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

export function formatListDate(isoDate?: string | null): string {
  if (!isoDate) return '';
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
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
  return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' });
}

export function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}
