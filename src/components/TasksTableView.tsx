import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Flame,
  Loader2,
  MessageSquare,
  Paperclip,
  Pin,
  Play,
  Plus,
  RefreshCw,
  Search,
  Table2,
  VolumeX,
} from 'lucide-react';
import { getTasksTablePage, runTaskAction } from '../services/bitrixApi';
import { cacheGet, cacheSet } from '../services/localCache';
import { useSmoothWheelScroll } from '../hooks/useSmoothWheelScroll';
import type { BitrixTask, TaskFilterMode } from '../types/bitrix';
import { Avatar } from './Avatar';
import { getTaskStatusInfo, isTaskOverdue } from './TaskWorkspace';

interface TasksTableViewProps {
  myUserId: string;
  portalOrigin: string;
  onOpenTask: (task: BitrixTask) => void;
  onOpenUserProfile: (userId: number) => void;
  onCreateTask: () => void;
}

type SortKey = 'ACTIVITY_DATE' | 'TITLE' | 'DEADLINE' | 'STATUS' | 'CREATED_DATE';

function formatTableDate(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const datePart = d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  const timePart = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  return `${datePart}, ${timePart}`;
}

export const TasksTableView: React.FC<TasksTableViewProps> = ({
  myUserId,
  portalOrigin,
  onOpenTask,
  onOpenUserProfile,
  onCreateTask,
}) => {
  const [filterMode, setFilterMode] = useState<TaskFilterMode>('my_active');
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('ACTIVITY_DATE');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const [tasks, setTasks] = useState<BitrixTask[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [nextStart, setNextStart] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [error, setError] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);

  useSmoothWheelScroll(scrollRef, { resetKey: filterMode });

  const fetchFirstPage = useCallback(async () => {
    setError('');
    const cacheKey = `tasks_tbl:${filterMode}`;
    const cached = await cacheGet<{ tasks: BitrixTask[]; total: number }>(cacheKey);
    if (cached && cached.tasks.length > 0 && tasks.length === 0) {
      setTasks(cached.tasks);
      setTotal(cached.total);
      setLoading(false);
    } else {
      setLoading(true);
    }

    try {
      const page = await getTasksTablePage(filterMode, myUserId, {
        start: 0,
        order: { [sortKey]: sortDir },
      });
      setTasks(page.tasks);
      setTotal(page.total);
      setNextStart(page.next);
      setSelectedIds(new Set());
      void cacheSet(cacheKey, { tasks: page.tasks, total: page.total });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [filterMode, myUserId, sortKey, sortDir]);

  useEffect(() => {
    void fetchFirstPage();
  }, [fetchFirstPage]);

  const handleLoadMore = async () => {
    if (nextStart === null || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await getTasksTablePage(filterMode, myUserId, {
        start: nextStart,
        order: { [sortKey]: sortDir },
      });
      setTotal(page.total);
      setNextStart(page.next);
      setTasks((prev) => {
        const seen = new Set(prev.map((t) => t.id));
        return [...prev, ...page.tasks.filter((t) => !seen.has(t.id))];
      });
    } finally {
      setLoadingMore(false);
    }
  };

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'TITLE' ? 'asc' : 'desc');
    }
  };

  const visibleTasks = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return tasks;
    return tasks.filter((t) => {
      const groupName =
        t.group && !Array.isArray(t.group) && t.group.name ? t.group.name : '';
      const tagsText = (t.tags || []).join(' ');
      return (
        t.title.toLowerCase().includes(q) ||
        String(t.id).includes(q) ||
        (t.responsible?.name || '').toLowerCase().includes(q) ||
        (t.creator?.name || '').toLowerCase().includes(q) ||
        groupName.toLowerCase().includes(q) ||
        tagsText.toLowerCase().includes(q)
      );
    });
  }, [tasks, search]);

  const allChecked =
    visibleTasks.length > 0 && visibleTasks.every((t) => selectedIds.has(t.id));

  const toggleSelectAll = () => {
    if (allChecked) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(visibleTasks.map((t) => t.id)));
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const runBulkAction = async (action: 'start' | 'complete') => {
    if (selectedIds.size === 0 || bulkBusy) return;
    setBulkBusy(true);
    try {
      for (const id of selectedIds) {
        await runTaskAction(id, action).catch(() => {});
      }
      await fetchFirstPage();
    } finally {
      setBulkBusy(false);
    }
  };

  const renderSortIcon = (key: SortKey) => {
    if (sortKey !== key) return null;
    return sortDir === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />;
  };

  return (
    <div className="tasks-table-page">
      {/* Top Header Toolbar */}
      <div className="tasks-table-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <Table2 size={20} style={{ color: 'var(--accent)' }} />
          <h2 style={{ margin: 0, fontSize: 18 }}>Таблица задач</h2>
          <span className="kind-tag">Всего: {total}</span>

          <div className="filter-pills" style={{ paddingBottom: 0, marginLeft: 8 }}>
            {(
              [
                ['my_active', 'Мои'],
                ['created_by_me', 'Поставил'],
                ['participating', 'Участвую'],
                ['all_active', 'Все активные'],
                ['completed', 'Завершённые'],
              ] as Array<[TaskFilterMode, string]>
            ).map(([mode, label]) => (
              <button
                key={mode}
                className={`filter-pill${filterMode === mode ? ' active' : ''}`}
                onClick={() => setFilterMode(mode)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="chat-header-actions">
          <div className="search-box" style={{ width: 250 }}>
            <Search size={14} />
            <input
              className="search-input"
              placeholder="Поиск по задачам, людям, тегам..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <button className="icon-btn primary" onClick={onCreateTask}>
            <Plus size={15} /> Новая задача
          </button>

          <button
            className="icon-btn"
            onClick={() => void fetchFirstPage()}
            title="Обновить таблицу"
          >
            <RefreshCw size={14} className={loading ? 'spin' : undefined} />
          </button>
        </div>
      </div>

      {error && (
        <div className="alert-error" style={{ margin: '10px 20px 0' }}>
          {error}
        </div>
      )}

      {/* Table Scroll Container */}
      <div className="tasks-table-scroll" ref={scrollRef}>
        {loading && visibleTasks.length === 0 ? (
          <div className="list-empty" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
            <Loader2 size={16} className="spin" /> Загружаю задачи...
          </div>
        ) : visibleTasks.length === 0 ? (
          <div className="list-empty">Задач по выбранному фильтру не найдено.</div>
        ) : (
          <div className="b24-tasks-grid" role="table">
            <div className="b24-tasks-grid-head" role="row">
              <div className="tbl-cell col-check" role="columnheader">
                <input type="checkbox" checked={allChecked} onChange={toggleSelectAll} />
              </div>
              <div className="tbl-cell col-title sortable" role="columnheader" onClick={() => toggleSort('TITLE')}>
                <span>Название</span> {renderSortIcon('TITLE')}
              </div>
              <div className="tbl-cell col-deadline sortable" role="columnheader" onClick={() => toggleSort('DEADLINE')}>
                <span>Крайний срок</span> {renderSortIcon('DEADLINE')}
              </div>
              <div className="tbl-cell col-person" role="columnheader">Постановщик</div>
              <div className="tbl-cell col-person" role="columnheader">Исполнитель</div>
              <div className="tbl-cell col-status sortable" role="columnheader" onClick={() => toggleSort('STATUS')}>
                <span>Статус</span> {renderSortIcon('STATUS')}
              </div>
              <div className="tbl-cell col-created sortable" role="columnheader" onClick={() => toggleSort('CREATED_DATE')}>
                <span>Дата создания</span> {renderSortIcon('CREATED_DATE')}
              </div>
              <div className="tbl-cell col-tags" role="columnheader">Теги / Проект</div>
            </div>

            <div className="b24-tasks-body" role="rowgroup">
            {visibleTasks.map((task) => {
              const statusInfo = getTaskStatusInfo(task.status);
              const overdue = isTaskOverdue(task);
              const isDeferredOrDone = String(task.status) === '5' || String(task.status) === '6';
              const isHighPriority = String(task.priority) === '2';
              const filesCount = task.ufTaskWebdavFiles?.length || 0;
              const commentsCount = Number(task.commentsCount || 0);
              const groupName =
                task.group && !Array.isArray(task.group) && task.group.name
                  ? task.group.name
                  : '';

              const deadlinePill =
                String(task.status) === '6'
                  ? { text: 'Отложена', cls: '' }
                  : String(task.status) === '5'
                    ? { text: 'Завершена', cls: 'completed' }
                    : task.deadline
                      ? { text: formatTableDate(task.deadline), cls: overdue ? 'overdue' : '' }
                      : { text: 'Без срока', cls: '' };

              return (
                <div
                  key={task.id}
                  role="row"
                  className={`b24-task-row${isDeferredOrDone ? ' dimmed' : ''}${
                    selectedIds.has(task.id) ? ' selected' : ''
                  }`}
                >
                  <div className="tbl-cell col-check" role="cell">
                    <input
                      type="checkbox"
                      checked={selectedIds.has(task.id)}
                      onChange={() => toggleSelectOne(task.id)}
                    />
                  </div>

                  <div className="tbl-cell col-title" role="cell">
                    <div className="tbl-title-cell">
                      <button
                        type="button"
                        className="tbl-title-link"
                        onClick={() => onOpenTask(task)}
                      >
                        {isHighPriority && (
                          <Flame
                            size={13}
                            style={{ color: '#f97316', flexShrink: 0, marginRight: 5 }}
                          />
                        )}
                        <span>{task.title}</span>
                      </button>

                      <div className="tbl-title-badges">
                        {filesCount > 0 && (
                          <span className="tbl-mini-chip" title={`Файлов: ${filesCount}`}>
                            <Paperclip size={11} /> {filesCount}
                          </span>
                        )}
                        {commentsCount > 0 && (
                          <span className="tbl-mini-chip" title={`Комментариев: ${commentsCount}`}>
                            <MessageSquare size={11} /> {commentsCount}
                          </span>
                        )}
                        {task.isPinned === 'Y' && (
                          <Pin size={12} style={{ color: 'var(--text-muted)' }} />
                        )}
                        {task.isMuted === 'Y' && (
                          <VolumeX size={12} style={{ color: 'var(--text-muted)' }} />
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="tbl-cell col-deadline" role="cell">
                    <span className={`tbl-deadline-pill ${deadlinePill.cls}`}>
                      {deadlinePill.text}
                    </span>
                  </div>

                  <div className="tbl-cell col-person" role="cell">
                    {task.creator?.name ? (
                      <button
                        type="button"
                        className="tc-person-inline"
                        onClick={() => {
                          const id = Number(task.creator?.id || task.createdBy);
                          if (id > 0) onOpenUserProfile(id);
                        }}
                      >
                        <Avatar
                          name={task.creator.name}
                          url={task.creator.icon}
                          size={24}
                          portalOrigin={portalOrigin}
                        />
                        <span className="tbl-person-name">{task.creator.name}</span>
                      </button>
                    ) : (
                      '—'
                    )}
                  </div>

                  <div className="tbl-cell col-person" role="cell">
                    {task.responsible?.name ? (
                      <button
                        type="button"
                        className="tc-person-inline"
                        onClick={() => {
                          const id = Number(task.responsible?.id || task.responsibleId);
                          if (id > 0) onOpenUserProfile(id);
                        }}
                      >
                        <Avatar
                          name={task.responsible.name}
                          url={task.responsible.icon}
                          size={24}
                          portalOrigin={portalOrigin}
                        />
                        <span className="tbl-person-name">{task.responsible.name}</span>
                      </button>
                    ) : (
                      '—'
                    )}
                  </div>

                  <div className="tbl-cell col-status" role="cell">
                    <span className={`status-badge ${statusInfo.cls}`}>{statusInfo.label}</span>
                  </div>

                  <div className="tbl-cell col-created" role="cell">
                    {task.createdDate ? formatTableDate(task.createdDate) : '—'}
                  </div>

                  <div className="tbl-cell col-tags" role="cell">
                    <div className="tbl-tags-wrap">
                      {groupName && <span className="kind-tag">{groupName}</span>}
                      {(task.tags || []).map((tag) => (
                        <span key={tag} className="tc-tag-pill" style={{ fontSize: 11, padding: '2px 7px' }}>
                          {tag}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              );
            })}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Footer Bar (Selection Summary + Bulk Actions + Load More) */}
      <div className="tasks-table-footer">
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
            ОТМЕЧЕНО: <strong>{selectedIds.size}</strong> / {visibleTasks.length}
          </span>
          <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
            ПОКАЗАНО: {visibleTasks.length} из {total}
          </span>

          {selectedIds.size > 0 && (
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                className="icon-btn"
                style={{ height: 28, fontSize: 12 }}
                disabled={bulkBusy}
                onClick={() => void runBulkAction('start')}
              >
                <Play size={12} /> В работу
              </button>
              <button
                className="icon-btn primary"
                style={{ height: 28, fontSize: 12 }}
                disabled={bulkBusy}
                onClick={() => void runBulkAction('complete')}
              >
                <CheckCircle2 size={12} /> Завершить
              </button>
            </div>
          )}
        </div>

        {nextStart !== null && (
          <button
            className="icon-btn"
            style={{ height: 28, fontSize: 12 }}
            disabled={loadingMore}
            onClick={() => void handleLoadMore()}
          >
            {loadingMore ? 'Загрузка...' : 'Загрузить ещё 50'}
          </button>
        )}
      </div>
    </div>
  );
};
