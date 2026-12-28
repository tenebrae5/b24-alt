import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { parseBitrixMessage, type BbNode } from '../services/bbcode';
import { openExternalUrl } from '../services/notifier';

interface MessageTextProps {
  text: string;
  myUserId?: string;
  onNavigateContext?: (dialogId: string, messageId?: number) => void;
  onNavigateUser?: (userId: string, label: string) => void;
  onOpenTask?: (taskId: string) => void;
  inlineMeta?: React.ReactNode;
  inlineMetaWidth?: number;
}

const CodeBlock: React.FC<{ text: string; lang?: string }> = ({ text, lang }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="md-codeblock">
      <div className="md-codeblock-bar">
        <span>{lang || 'code'}</span>
        <button className="md-copy-btn" onClick={handleCopy} title="Копировать код">
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{copied ? 'Скопировано' : 'Копировать'}</span>
        </button>
      </div>
      <pre className="bb-code">
        <code>{text}</code>
      </pre>
    </div>
  );
};

function renderNodes(
  nodes: BbNode[],
  myUserId?: string,
  keyPrefix = '',
  onNavigateContext?: (dialogId: string, messageId?: number) => void,
  onNavigateUser?: (userId: string, label: string) => void,
  onOpenTask?: (taskId: string) => void,
  trailingSpacer?: React.ReactNode
): React.ReactNode {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    const isLastTopNode = Boolean(trailingSpacer) && idx === nodes.length - 1;
    switch (node.type) {
      case 'text':
        return <React.Fragment key={key}>{node.text}</React.Fragment>;
      case 'linebreak':
        return <br key={key} />;
      case 'bold':
        return (
          <strong key={key}>
            {renderNodes(node.children, myUserId, key, onNavigateContext, onNavigateUser, onOpenTask)}
          </strong>
        );
      case 'italic':
        return (
          <em key={key}>
            {renderNodes(node.children, myUserId, key, onNavigateContext, onNavigateUser, onOpenTask)}
          </em>
        );
      case 'underline':
        return (
          <u key={key}>
            {renderNodes(node.children, myUserId, key, onNavigateContext, onNavigateUser, onOpenTask)}
          </u>
        );
      case 'strike':
        return (
          <s key={key}>
            {renderNodes(node.children, myUserId, key, onNavigateContext, onNavigateUser, onOpenTask)}
          </s>
        );
      case 'inlineCode':
        return (
          <code key={key} className="md-inline-code">
            {node.text}
          </code>
        );
      case 'codeblock':
        return <CodeBlock key={key} text={node.text} lang={node.lang} />;
      case 'heading': {
        const Tag = node.level === 1 ? 'h3' : node.level === 2 ? 'h4' : 'h5';
        return (
          <Tag key={key} className={`md-heading md-h${node.level}`}>
            {renderNodes(node.children, myUserId, key, onNavigateContext, onNavigateUser, onOpenTask)}
          </Tag>
        );
      }
      case 'list': {
        const ListTag = node.ordered ? 'ol' : 'ul';
        return (
          <ListTag key={key} className="md-list">
            {node.items.map((item, itemIdx) => (
              <li
                key={`${key}-li-${itemIdx}`}
                className={`md-li level-${item.level}`}
                style={item.level > 0 ? { marginLeft: item.level * 18 } : undefined}
              >
                {renderNodes(
                  item.children,
                  myUserId,
                  `${key}-li-${itemIdx}`,
                  onNavigateContext,
                  onNavigateUser,
                  onOpenTask
                )}
                {isLastTopNode && itemIdx === node.items.length - 1 ? trailingSpacer : null}
              </li>
            ))}
          </ListTag>
        );
      }
      case 'quote':
        return (
          <blockquote key={key} className="bb-quote">
            {renderNodes(node.children, myUserId, key, onNavigateContext, onNavigateUser, onOpenTask)}
          </blockquote>
        );
      case 'mention': {
        const isSelf = myUserId && String(node.userId) === String(myUserId);
        if (onNavigateUser) {
          return (
            <button
              key={key}
              type="button"
              className={`bb-mention clickable${isSelf ? ' self' : ''}`}
              title={`Открыть карточку: ${node.label}`}
              onClick={() => onNavigateUser(node.userId, node.label)}
            >
              {node.label}
            </button>
          );
        }
        return (
          <span key={key} className={`bb-mention${isSelf ? ' self' : ''}`}>
            {node.label}
          </span>
        );
      }
      case 'contextLink':
        return (
          <button
            key={key}
            type="button"
            className="bb-context-link"
            title={
              node.messageId
                ? `Перейти к сообщению #${node.messageId}`
                : `Перейти к чату ${node.dialogId}`
            }
            onClick={() => onNavigateContext?.(node.dialogId, node.messageId)}
          >
            {node.label}
          </button>
        );
      case 'link': {
        const taskMatch = node.url.match(/\/tasks\/task\/view\/(\d+)/i);
        return (
          <a
            key={key}
            className="bb-link"
            href={node.url}
            title={taskMatch && onOpenTask ? `Открыть задачу #${taskMatch[1]}` : node.url}
            onClick={(e) => {
              e.preventDefault();
              if (taskMatch && onOpenTask) {
                onOpenTask(taskMatch[1]);
              } else {
                void openExternalUrl(node.url);
              }
            }}
          >
            {node.label}
          </a>
        );
      }
    }
  });
}

export const MessageText: React.FC<MessageTextProps> = ({
  text,
  myUserId,
  onNavigateContext,
  onNavigateUser,
  onOpenTask,
  inlineMeta,
  inlineMetaWidth,
}) => {
  const nodes = React.useMemo(() => parseBitrixMessage(text), [text]);
  const lastNode = nodes[nodes.length - 1];
  const canInlineTail = Boolean(
    inlineMeta &&
      inlineMetaWidth &&
      lastNode &&
      lastNode.type !== 'codeblock' &&
      lastNode.type !== 'quote' &&
      lastNode.type !== 'heading'
  );
  const trailingSpacer = canInlineTail ? (
    <span
      className="msg-meta-spacer"
      style={{ width: inlineMetaWidth }}
      aria-hidden="true"
    />
  ) : null;
  const spacerInList = canInlineTail && lastNode?.type === 'list';

  return (
    <>
      <div className="msg-body">
        {renderNodes(
          nodes,
          myUserId,
          '',
          onNavigateContext,
          onNavigateUser,
          onOpenTask,
          spacerInList ? trailingSpacer : undefined
        )}
        {!spacerInList ? trailingSpacer : null}
      </div>
      {inlineMeta &&
        (canInlineTail ? (
          <div className="msg-meta tail">{inlineMeta}</div>
        ) : (
          <div className="msg-meta">{inlineMeta}</div>
        ))}
    </>
  );
};
