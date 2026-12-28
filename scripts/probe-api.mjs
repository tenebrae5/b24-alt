/**
 * Read-only диагностика Bitrix24 REST API для вашего портала.
 *
 * - НЕ изменяет никакие данные и НЕ отправляет сообщения.
 * - НЕ выводит секреты, тексты сообщений, названия задач или ФИО сотрудников.
 * - Выводит только доступность методов, типы чатов и структуру полей (схему),
 *   чтобы точно спроектировать архитектуру клиента под ваш Bitrix24.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function loadWebhookUrl() {
  if (process.env.BITRIX_WEBHOOK_URL) {
    return process.env.BITRIX_WEBHOOK_URL.trim();
  }
  const envPath = path.join(rootDir, '.env.local');
  if (!fs.existsSync(envPath)) {
    return '';
  }
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    const value = line.slice(eqIdx + 1).trim().replace(/^['"]|['"]$/g, '');
    if (key === 'BITRIX_WEBHOOK_URL') return value;
  }
  return '';
}

const rawWebhook = loadWebhookUrl();
if (!rawWebhook) {
  console.error(
    'Ошибка: не найден BITRIX_WEBHOOK_URL.\n' +
      '1. Скопируйте .env.example в .env.local\n' +
      '2. Вставьте ваш URL входящего вебхука в BITRIX_WEBHOOK_URL=...\n' +
      '3. Запустите снова: node scripts/probe-api.mjs'
  );
  process.exit(1);
}

const webhookBase = rawWebhook.endsWith('/') ? rawWebhook : `${rawWebhook}/`;

async function callBitrix(method, params = {}) {
  const url = `${webhookBase}${method}.json`;
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(params),
    });
    const elapsedMs = Date.now() - started;
    let json = null;
    try {
      json = await res.json();
    } catch {
      return { ok: false, httpStatus: res.status, elapsedMs, error: 'NON_JSON_RESPONSE' };
    }
    if (!res.ok || json.error) {
      return {
        ok: false,
        httpStatus: res.status,
        elapsedMs,
        error: json.error || `HTTP_${res.status}`,
        errorDescription: json.error_description || '',
      };
    }
    return {
      ok: true,
      httpStatus: res.status,
      elapsedMs,
      result: json.result,
      total: json.total ?? null,
      next: json.next ?? null,
    };
  } catch (err) {
    return {
      ok: false,
      httpStatus: 0,
      elapsedMs: Date.now() - started,
      error: 'NETWORK_ERROR',
      errorDescription: err instanceof Error ? err.message : String(err),
    };
  }
}

function summarizeShape(value, depth = 0) {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) {
    if (value.length === 0) return 'Array(0)';
    return depth >= 2
      ? `Array(${value.length})`
      : { _arrayLength: value.length, _firstItem: summarizeShape(value[0], depth + 1) };
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value);
    if (depth >= 2) return `Object(${keys.slice(0, 15).join(', ')}${keys.length > 15 ? ', ...' : ''})`;
    const out = {};
    for (const k of keys.slice(0, 25)) {
      out[k] = summarizeShape(value[k], depth + 1);
    }
    if (keys.length > 25) out._moreKeys = keys.length - 25;
    return out;
  }
  return typeof value;
}

async function main() {
  const report = {
    timestamp: new Date().toISOString(),
    checks: {},
  };

  console.log('Запускаю read-only проверку Bitrix24 REST API...\n');

  // 1. profile
  const profile = await callBitrix('profile');
  report.checks.profile = {
    ok: profile.ok,
    elapsedMs: profile.elapsedMs,
    error: profile.error,
    errorDescription: profile.errorDescription,
    isAdmin: profile.ok ? Boolean(profile.result?.ADMIN) : null,
    keys: profile.ok && profile.result ? Object.keys(profile.result) : [],
  };

  // 2. im.counters.get
  const counters = await callBitrix('im.counters.get');
  report.checks.im_counters_get = {
    ok: counters.ok,
    elapsedMs: counters.elapsedMs,
    error: counters.error,
    errorDescription: counters.errorDescription,
    topKeys: counters.ok && counters.result ? Object.keys(counters.result) : [],
    typeCounts: counters.ok && counters.result?.type ? Object.keys(counters.result.type) : [],
  };

  // 3. im.recent.list
  const recent = await callBitrix('im.recent.list', { SKIP_OPENLINES: 'Y' });
  const recentItems = recent.ok && Array.isArray(recent.result?.items) ? recent.result.items : [];
  const chatTypeStats = {};
  let sampleGroupDialogId = null;
  let sampleChannelDialogId = null;
  let sampleTaskDialogId = null;

  for (const item of recentItems) {
    const itemType = item.type || 'unknown';
    const chatType = item.chat?.type || 'none';
    const entityType = item.chat?.entity_type || 'none';
    const key = `item:${itemType} | chat:${chatType} | entity:${entityType}`;
    chatTypeStats[key] = (chatTypeStats[key] || 0) + 1;

    if (!sampleChannelDialogId && (chatType === 'channel' || chatType === 'openChannel')) {
      sampleChannelDialogId = item.id;
    }
    if (!sampleTaskDialogId && (entityType === 'TASKS_TASK' || chatType === 'tasksTask')) {
      sampleTaskDialogId = item.id;
    }
    if (!sampleGroupDialogId && itemType === 'chat' && !['channel', 'openChannel'].includes(chatType) && entityType === 'none') {
      sampleGroupDialogId = item.id;
    }
  }

  report.checks.im_recent_list = {
    ok: recent.ok,
    elapsedMs: recent.elapsedMs,
    error: recent.error,
    errorDescription: recent.errorDescription,
    itemsCount: recentItems.length,
    chatTypeStats,
    sampleItemShape: recentItems[0] ? summarizeShape(recentItems[0]) : null,
  };

  // 4. im.dialog.messages.get on a group chat and/or channel
  const targetDialog = sampleChannelDialogId || sampleGroupDialogId || recentItems[0]?.id;
  let sampleMessageId = null;
  if (targetDialog) {
    const msgs = await callBitrix('im.dialog.messages.get', {
      DIALOG_ID: String(targetDialog),
      LIMIT: 15,
    });
    const list = msgs.ok && Array.isArray(msgs.result?.messages) ? msgs.result.messages : [];
    const paramKeys = new Set();
    let hasCommentInfo = false;
    let hasReply = false;
    for (const m of list) {
      if (m.params && typeof m.params === 'object') {
        for (const pk of Object.keys(m.params)) paramKeys.add(pk);
        if (m.params.COMMENT_CHAT_ID || m.params.REPLY_ID) {
          if (m.params.COMMENT_CHAT_ID) hasCommentInfo = true;
          if (m.params.REPLY_ID) hasReply = true;
        }
      }
      if (m.commentInfo) hasCommentInfo = true;
      if (!sampleMessageId && m.id) sampleMessageId = m.id;
    }

    report.checks.im_dialog_messages_get = {
      ok: msgs.ok,
      elapsedMs: msgs.elapsedMs,
      error: msgs.error,
      errorDescription: msgs.errorDescription,
      messagesCount: list.length,
      resultTopKeys: msgs.ok && msgs.result ? Object.keys(msgs.result) : [],
      messageKeys: list[0] ? Object.keys(list[0]) : [],
      observedParamKeys: [...paramKeys],
      hasCommentInfoInSample: hasCommentInfo,
      hasReplyInSample: hasReply,
    };
  } else {
    report.checks.im_dialog_messages_get = { skipped: true, reason: 'NO_RECENT_DIALOG' };
  }

  // 5. Probe im.v2 methods (channels / comments / threads)
  const v2Recent = await callBitrix('im.v2.Recent.Channel.tail', { limit: 5 });
  report.checks.im_v2_recent_channel_tail = {
    ok: v2Recent.ok,
    elapsedMs: v2Recent.elapsedMs,
    error: v2Recent.error,
    errorDescription: v2Recent.errorDescription,
    resultKeys: v2Recent.ok && v2Recent.result ? Object.keys(v2Recent.result) : [],
  };

  if (sampleMessageId) {
    const v2CommentInfo = await callBitrix('im.v2.Chat.Message.CommentInfo.list', {
      messageIds: [sampleMessageId],
    });
    report.checks.im_v2_comment_info_list = {
      ok: v2CommentInfo.ok,
      elapsedMs: v2CommentInfo.elapsedMs,
      error: v2CommentInfo.error,
      errorDescription: v2CommentInfo.errorDescription,
      resultShape: v2CommentInfo.ok ? summarizeShape(v2CommentInfo.result) : null,
    };
  }

  // 6. tasks.task.list + tasks.task.get + im.chat.get (TASKS_TASK) + task.commentitem.getlist
  const tasksList = await callBitrix('tasks.task.list', {
    order: { ACTIVITY_DATE: 'desc' },
    select: ['ID', 'TITLE', 'STATUS', 'DEADLINE', 'RESPONSIBLE_ID', 'CREATED_BY', 'GROUP_ID', 'COMMENTS_COUNT'],
    start: 0,
  });
  const tasks = tasksList.ok && Array.isArray(tasksList.result?.tasks) ? tasksList.result.tasks : [];
  const sampleTaskId = tasks[0]?.id ? Number(tasks[0].id) : null;

  report.checks.tasks_task_list = {
    ok: tasksList.ok,
    elapsedMs: tasksList.elapsedMs,
    error: tasksList.error,
    errorDescription: tasksList.errorDescription,
    tasksCount: tasks.length,
    total: tasksList.total,
    taskKeys: tasks[0] ? Object.keys(tasks[0]) : [],
  };

  if (sampleTaskId) {
    const taskGet = await callBitrix('tasks.task.get', {
      taskId: sampleTaskId,
      select: ['ID', 'TITLE', 'STATUS', 'CHAT_ID', 'COMMENTS_COUNT', 'CHECKLIST', 'AUDITORS', 'ACCOMPLICES'],
    });
    const taskObj = taskGet.ok ? taskGet.result?.task : null;
    const chatIdFromTask = taskObj?.chatId ?? taskObj?.CHAT_ID ?? null;

    report.checks.tasks_task_get = {
      ok: taskGet.ok,
      elapsedMs: taskGet.elapsedMs,
      error: taskGet.error,
      errorDescription: taskGet.errorDescription,
      hasChatIdField: chatIdFromTask !== null && chatIdFromTask !== undefined && String(chatIdFromTask) !== '0',
      taskKeys: taskObj ? Object.keys(taskObj) : [],
    };

    const taskChat = await callBitrix('im.chat.get', {
      ENTITY_TYPE: 'TASKS_TASK',
      ENTITY_ID: String(sampleTaskId),
    });
    report.checks.im_chat_get_tasks_task = {
      ok: taskChat.ok,
      elapsedMs: taskChat.elapsedMs,
      error: taskChat.error,
      errorDescription: taskChat.errorDescription,
      hasChatId: Boolean(taskChat.ok && taskChat.result?.ID),
      resultKeys: taskChat.ok && taskChat.result ? Object.keys(taskChat.result) : [],
    };

    const legacyComments = await callBitrix('task.commentitem.getlist', [sampleTaskId]);
    report.checks.task_commentitem_getlist = {
      ok: legacyComments.ok,
      elapsedMs: legacyComments.elapsedMs,
      error: legacyComments.error,
      errorDescription: legacyComments.errorDescription,
      commentsCount: legacyComments.ok && Array.isArray(legacyComments.result) ? legacyComments.result.length : null,
    };
  }

  // 7. user.get + disk.storage.getlist + sonet_group.user.groups + batch
  const batchRes = await callBitrix('batch', {
    halt: 0,
    cmd: {
      counters: 'im.counters.get',
      groups: 'sonet_group.user.groups',
      storages: 'disk.storage.getlist?filter[ENTITY_TYPE]=user',
    },
  });
  report.checks.batch = {
    ok: batchRes.ok,
    elapsedMs: batchRes.elapsedMs,
    error: batchRes.error,
    errorDescription: batchRes.errorDescription,
    subResultsOk: batchRes.ok && batchRes.result?.result ? Object.keys(batchRes.result.result) : [],
    subErrors: batchRes.ok && batchRes.result?.result_error ? batchRes.result.result_error : {},
  };

  const outPath = path.join(rootDir, 'probe-report.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');

  console.log('=== Результат диагностики (без приватных данных) ===\n');
  for (const [name, info] of Object.entries(report.checks)) {
    const status = info.skipped ? 'SKIP' : info.ok ? 'OK  ' : 'FAIL';
    const extra = info.ok
      ? `${info.elapsedMs} ms`
      : info.error
        ? `${info.error}${info.errorDescription ? ` (${info.errorDescription})` : ''}`
        : info.reason || '';
    console.log(`[${status}] ${name.padEnd(28)} ${extra}`);
  }
  console.log(`\nПодробный обезличенный отчёт сохранён в: ${outPath}`);
}

main();
