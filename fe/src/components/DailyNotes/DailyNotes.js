import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Calendar, CheckSquare, NotebookPen, Pencil, Plus, Redo2, Trash2 } from 'lucide-react';
import { dailyNotesAPI, dailyTasksAPI, expensesAPI, incomeAPI, pendingChangesAPI, transfersAPI } from '../../services/api';
import { useListOrdering } from '../../hooks/useListOrdering';
import { sortRecords, withListOrdering } from '../../utils/listOrdering';
import { ListSortBar } from '../page/ListSortBar';
import { DEFAULT_PAGE_SIZE } from '../../config/pagination';
import { toast } from '../../utils/toast';
import { getPersonaFromStorage, getStoredAuth } from '../../utils/roleAccess';
import { useModuleSettings } from '../../hooks/useModuleSettings';
import { userMayViewAllDailyNotes } from '../../utils/dailyNotesAccess';
import {
  canEditDailyTask,
  canToggleDailyTask,
} from '../../utils/dailyNotesTaskAccess';
import { dispatchNavBadgesRefresh } from '../../utils/navBadges';
import {
  countOpenTasks,
  formatDisplayDate,
  formatTaskCompletedAt,
  sortDailyTasks,
  taskStatusLabel,
  carriedOverLabel,
} from '../../utils/dailyNotesTasks';
import {
  canToggleDailyNote,
  sortDailyNotes,
} from '../../utils/dailyNotesSticky';
import {
  canResubmitRejection,
  isApprovalRejectionTask,
  noticeRequiresDebtCollectionFix,
  noticeRequiresSaleFix,
  parseApprovalRejectionNotice,
  rejectionFixPath,
  resubmitSuccessMessage,
} from '../../utils/approvalReturn';
import DailyNoteForm from './DailyNoteForm';
import DailyTaskForm from './DailyTaskForm';
import DailyNotesBoard from './DailyNotesBoard';
import PriorityBadge from './PriorityBadge';
import { isModuleFeatureEnabled } from '../../utils/moduleFeatures';
import ConfirmDialog from '../ConfirmDialog/ConfirmDialog';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import {
  PageShell,
  PageHeader,
  PageLoading,
  EmptyState,
} from '../page';

const todayIso = () => new Date().toISOString().slice(0, 10);

const DailyNotes = () => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const persona = getPersonaFromStorage();
  const { user } = getStoredAuth();
  const currentUserId = user?.id;
  const { settings: moduleSettings } = useModuleSettings('daily_notes');
  const viewAll = userMayViewAllDailyNotes(persona, moduleSettings);

  const canModifyEntry = (entry) =>
    entry.author === currentUserId || entry.author_id === currentUserId;

  const canToggleTask = (task) => canToggleDailyTask(task, currentUserId);
  const canEditTask = (task) => canEditDailyTask(task, currentUserId, viewAll);
  const canToggleNote = (note) => canToggleDailyNote(note, currentUserId, viewAll);

  const [selectedDate, setSelectedDate] = useState(() => searchParams.get('date') || todayIso());
  const [personId, setPersonId] = useState(() => searchParams.get('person') || '');
  const [staffOptions, setStaffOptions] = useState([]);
  const [reviewers, setReviewers] = useState([]);
  const [recentDates, setRecentDates] = useState([]);
  const [notes, setNotes] = useState([]);
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [togglingChecklistKey, setTogglingChecklistKey] = useState(null);
  const [showNoteForm, setShowNoteForm] = useState(false);
  const [showTaskForm, setShowTaskForm] = useState(false);
  const [editingNote, setEditingNote] = useState(null);
  const [noteAssignMode, setNoteAssignMode] = useState('person');
  const [editingTask, setEditingTask] = useState(null);
  const [confirmDeleteNote, setConfirmDeleteNote] = useState(null);
  const [confirmDeleteTask, setConfirmDeleteTask] = useState(null);
  const [togglingTaskId, setTogglingTaskId] = useState(null);
  const [togglingNoteId, setTogglingNoteId] = useState(null);
  const [resubmittingKey, setResubmittingKey] = useState(null);
  const { ordering, setOrdering } = useListOrdering();

  const sortedTasks = useMemo(
    () => (ordering ? sortRecords(tasks, ordering, { nameKey: 'title' }) : sortDailyTasks(tasks)),
    [tasks, ordering]
  );
  const sortedNotes = useMemo(
    () => (ordering ? sortRecords(notes, ordering, { nameKey: 'title' }) : sortDailyNotes(notes)),
    [notes, ordering]
  );
  const openTaskCount = useMemo(() => countOpenTasks(tasks), [tasks]);

  const loadRecentDates = useCallback(async () => {
    try {
      const res = await dailyNotesAPI.recentDates();
      setRecentDates(res.data?.dates || []);
    } catch {
      setRecentDates([]);
    }
  }, []);

  const loadDay = useCallback(async () => {
    setLoading(true);
    try {
      const params = withListOrdering({ page_size: DEFAULT_PAGE_SIZE }, ordering);
      const noteParams = { ...params, note_date: selectedDate };
      const taskParams = { ...params, task_date: selectedDate };
      if (viewAll && personId) {
        noteParams.person = personId;
        taskParams.person = personId;
      }
      const [notesRes, tasksRes] = await Promise.all([
        dailyNotesAPI.list(noteParams),
        dailyTasksAPI.list(taskParams),
      ]);
      const noteRows = notesRes.data?.results || notesRes.data || [];
      const taskRows = tasksRes.data?.results || tasksRes.data || [];
      setNotes(Array.isArray(noteRows) ? noteRows : []);
      setTasks(Array.isArray(taskRows) ? taskRows : []);
    } catch (error) {
      setNotes([]);
      setTasks([]);
      toast.error('Could not load this day');
    } finally {
      setLoading(false);
    }
  }, [selectedDate, ordering, viewAll, personId]);

  useEffect(() => {
    const fromUrl = searchParams.get('date');
    if (fromUrl) {
      setSelectedDate(fromUrl);
    }
    const personFromUrl = searchParams.get('person');
    if (personFromUrl != null) {
      setPersonId(personFromUrl);
    }
  }, [searchParams]);

  useEffect(() => {
    loadRecentDates();
  }, [loadRecentDates]);

  useEffect(() => {
    loadDay();
  }, [loadDay]);

  useEffect(() => {
    if (!viewAll) {
      setStaffOptions([]);
      return undefined;
    }
    let cancelled = false;
    dailyNotesAPI
      .staff()
      .then((res) => {
        if (!cancelled) {
          setStaffOptions(Array.isArray(res.data) ? res.data : []);
        }
      })
      .catch(() => {
        if (!cancelled) setStaffOptions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [viewAll]);

  useEffect(() => {
    if (!isModuleFeatureEnabled('daily_notes', 'note_review', true)) {
      setReviewers([]);
      return undefined;
    }
    let cancelled = false;
    dailyNotesAPI
      .reviewers()
      .then((res) => {
        if (!cancelled) setReviewers(Array.isArray(res.data) ? res.data : []);
      })
      .catch(() => {
        if (!cancelled) setReviewers([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const dateOptions = useMemo(() => {
    const set = new Set([selectedDate, todayIso(), ...recentDates]);
    return Array.from(set).sort((a, b) => (a < b ? 1 : -1));
  }, [recentDates, selectedDate]);

  const refreshAll = () => {
    loadDay();
    loadRecentDates();
  };

  const handleToggleTask = async (task) => {
    if (!canToggleTask(task)) return;
    setTogglingTaskId(task.id);
    try {
      const res = await dailyTasksAPI.toggleDone(task.id);
      setTasks((prev) => prev.map((t) => (t.id === task.id ? res.data : t)));
      dispatchNavBadgesRefresh();
    } catch (error) {
      toast.error(error.response?.data?.error || 'Could not update task');
    } finally {
      setTogglingTaskId(null);
    }
  };

  const handleToggleNote = async (note) => {
    if (!canToggleNote(note)) return;
    setTogglingNoteId(note.id);
    try {
      const res = await dailyNotesAPI.toggleDone(note.id);
      setNotes((prev) => prev.map((n) => (n.id === note.id ? res.data : n)));
    } catch (error) {
      toast.error(error.response?.data?.error || 'Could not update note');
    } finally {
      setTogglingNoteId(null);
    }
  };

  const handleToggleChecklistItem = async (note, item) => {
    if (!canToggleNote(note) || !item?.id) return;
    const key = `${note.id}:${item.id}`;
    setTogglingChecklistKey(key);
    try {
      const res = await dailyNotesAPI.toggleChecklistItem(note.id, item.id);
      setNotes((prev) =>
        prev.map((n) => {
          if (n.id !== note.id) return n;
          const items = Array.isArray(n.checklist_items) ? n.checklist_items : [];
          return {
            ...n,
            checklist_items: items.map((row) =>
              row.id === item.id ? { ...row, ...res.data } : row
            ),
          };
        })
      );
    } catch (error) {
      toast.error(error.response?.data?.error || 'Could not update checklist item');
    } finally {
      setTogglingChecklistKey(null);
    }
  };

  const handleRequestReview = async (note, userIds) => {
    try {
      const res = await dailyNotesAPI.requestReview(note.id, { user_ids: userIds });
      setNotes((prev) => prev.map((n) => (n.id === note.id ? res.data : n)));
      toast.success('Asked them to review this note');
    } catch (error) {
      toast.error(error.response?.data?.error || 'Could not ask for a review');
    }
  };

  const handleCompleteReview = async (note, reviewId, comment) => {
    try {
      const res = await dailyNotesAPI.completeReview(note.id, reviewId, { comment });
      setNotes((prev) => prev.map((n) => (n.id === note.id ? res.data : n)));
      toast.success('Review saved');
    } catch (error) {
      toast.error(error.response?.data?.error || 'Could not save the review');
    }
  };

  const handleMoveNote = async (note, column) => {
    try {
      const res = await dailyNotesAPI.patch(note.id, { board_column: column });
      setNotes((prev) => prev.map((n) => (n.id === note.id ? res.data : n)));
    } catch (error) {
      toast.error(error.response?.data?.error || 'Could not move this note');
    }
  };

  const handleResubmitRejection = async (entry, kind) => {
    const parsed = parseApprovalRejectionNotice(entry.description || entry.content);
    if (!canResubmitRejection(parsed, entry.description || entry.content, entry.title)) {
      toast.warning('Open this sale, update it, then send it back from POS.');
      return;
    }
    const key = `${kind}-${entry.id}`;
    setResubmittingKey(key);
    try {
      if (parsed.source === 'pending_change') {
        await pendingChangesAPI.resubmit(parsed.id);
      } else if (parsed.source === 'expense') {
        await expensesAPI.resubmit(parsed.id);
      } else if (parsed.source === 'income') {
        await incomeAPI.resubmit(parsed.id);
      } else if (parsed.source === 'transfer') {
        await transfersAPI.resubmit(parsed.id);
      }
      toast.success(resubmitSuccessMessage());
      await loadDay();
      dispatchNavBadgesRefresh();
    } catch (error) {
      toast.error(error.response?.data?.error || 'Could not send this back for approval');
    } finally {
      setResubmittingKey(null);
    }
  };

  const handleFixRejectedSale = (entry) => {
    const parsed = parseApprovalRejectionNotice(entry.description || entry.content);
    const path = rejectionFixPath(parsed, entry.title);
    if (!path) {
      toast.warning('Open the form to fix this item.');
      return;
    }
    navigate(path);
  };

  const handleDeleteNote = async () => {
    if (!confirmDeleteNote) return;
    try {
      await dailyNotesAPI.delete(confirmDeleteNote);
      toast.success('Note deleted');
      setConfirmDeleteNote(null);
      refreshAll();
    } catch (error) {
      toast.error(error.response?.data?.error || 'Could not delete note');
    }
  };

  const handleDeleteTask = async () => {
    if (!confirmDeleteTask) return;
    try {
      await dailyTasksAPI.delete(confirmDeleteTask);
      toast.success('Task deleted');
      setConfirmDeleteTask(null);
      refreshAll();
    } catch (error) {
      toast.error(error.response?.data?.error || 'Could not delete task');
    }
  };

  const isEmpty = !loading && notes.length === 0 && tasks.length === 0;

  return (
    <PageShell>
      <PageHeader
        title="Daily notes"
        description={
          viewAll
            ? 'Tasks and journal entries for your team. Pick a date to see what was planned and logged.'
            : 'Track tasks and log shift notes. If an approval is returned, it appears here so you can send it back.'
        }
      >
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            onClick={() => {
              setEditingTask(null);
              setShowTaskForm(true);
            }}
          >
            <Plus className="h-4 w-4" />
            Add task
          </Button>
          {viewAll ? (
            <Button
              variant="outline"
              data-testid="daily-note-everyone"
              onClick={() => {
                setEditingNote(null);
                setNoteAssignMode('everyone');
                setShowNoteForm(true);
              }}
            >
              <NotebookPen className="h-4 w-4" />
              Note for everyone
            </Button>
          ) : null}
          <Button
            onClick={() => {
              setEditingNote(null);
              setNoteAssignMode('person');
              setShowNoteForm(true);
            }}
          >
            <Plus className="h-4 w-4" />
            Add note
          </Button>
        </div>
      </PageHeader>

      <div className="mb-4 flex flex-col gap-3 rounded-lg border bg-card p-4 sm:flex-row sm:flex-wrap sm:items-end">
        <div className="form-group flex-1">
          <label className="mb-1 flex items-center gap-2 text-sm font-medium">
            <Calendar className="h-4 w-4" />
            Date
          </label>
          <input
            type="date"
            className="w-full max-w-xs"
            value={selectedDate}
            onChange={(e) => setSelectedDate(e.target.value)}
            data-testid="daily-notes-date"
          />
        </div>
        {viewAll ? (
          <div className="form-group flex-1">
            <label className="mb-1 block text-sm font-medium">Person</label>
            <select
              className="w-full max-w-xs"
              value={personId}
              onChange={(e) => setPersonId(e.target.value)}
              data-testid="daily-notes-person"
            >
              <option value="">Everyone</option>
              {staffOptions.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.display_name || u.username}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <ListSortBar value={ordering} onChange={setOrdering} />
        <div className="form-group flex-1">
          <label className="mb-1 block text-sm font-medium">Recent days with activity</label>
          <select
            className="w-full max-w-xs"
            value={selectedDate}
            onChange={(e) => setSelectedDate(e.target.value)}
          >
            {dateOptions.map((d) => (
              <option key={d} value={d}>
                {formatDisplayDate(d)}
                {d === todayIso() ? ' (today)' : ''}
              </option>
            ))}
          </select>
        </div>
      </div>

      {loading ? (
        <PageLoading rows={5} />
      ) : isEmpty ? (
        <EmptyState
          icon={NotebookPen}
          title="Nothing for this day yet"
          description="Add tasks to track what should be done, and notes to record what happened."
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  setEditingTask(null);
                  setShowTaskForm(true);
                }}
              >
                <Plus className="h-4 w-4" />
                Add task
              </Button>
              <Button
              onClick={() => {
                setEditingNote(null);
                setNoteAssignMode('person');
                setShowNoteForm(true);
              }}
              >
                <Plus className="h-4 w-4" />
                Add note
              </Button>
            </div>
          }
        />
      ) : (
        <div className="space-y-8">
          <section>
              <div className="mb-3 flex items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-sm font-medium uppercase tracking-wide text-muted-foreground">
                  <CheckSquare className="h-4 w-4" />
                  Tasks
                  {openTaskCount > 0 && (
                    <Badge variant="secondary">{openTaskCount} open</Badge>
                  )}
                </h2>
              </div>
              {tasks.length === 0 ? (
                <p className="text-sm text-muted-foreground">No tasks for this date.</p>
              ) : (
                <ul className="divide-y rounded-lg border bg-card">
                  {sortedTasks.map((task) => (
                    <li
                      key={task.id}
                      className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:justify-between"
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-3">
                          {noticeRequiresSaleFix(task) ? null : (
                            <input
                              type="checkbox"
                              className="mt-1 h-4 w-4 shrink-0"
                              checked={Boolean(task.is_done)}
                              disabled={!canToggleTask(task) || togglingTaskId === task.id}
                              onChange={() => handleToggleTask(task)}
                              aria-label={`Mark "${task.title}" done`}
                            />
                          )}
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <p
                              className={`font-medium ${task.is_done ? 'text-muted-foreground line-through' : ''}`}
                            >
                              {task.title}
                            </p>
                            {isModuleFeatureEnabled('daily_notes', 'note_priority', true) ? (
                              <PriorityBadge priority={task.priority} />
                            ) : null}
                          </div>
                          {task.description ? (
                            <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">
                              {task.description}
                            </p>
                          ) : null}
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                            {viewAll && (
                              <span>
                                Assigned to {task.assigned_to_name || task.assigned_to_username}
                              </span>
                            )}
                            {viewAll && task.author_name && task.author_id !== task.assigned_to && (
                              <span>· by {task.author_name || task.author_username}</span>
                            )}
                            <span>{taskStatusLabel(task)}</span>
                            {carriedOverLabel(task) ? (
                              <Badge
                                variant="outline"
                                data-testid={`task-carried-over-${task.id}`}
                              >
                                {carriedOverLabel(task)}
                              </Badge>
                            ) : null}
                            {task.is_done && task.completed_at && (
                              <span title={formatTaskCompletedAt(task.completed_at)}>
                                ✓
                              </span>
                            )}
                            {isApprovalRejectionTask(task) &&
                            canResubmitRejection(
                              parseApprovalRejectionNotice(task.description),
                              task.description,
                              task.title
                            ) ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="mt-1"
                                disabled={resubmittingKey === `task-${task.id}`}
                                onClick={() => handleResubmitRejection(task, 'task')}
                              >
                                <Redo2 className="h-3.5 w-3.5" />
                                {resubmittingKey === `task-${task.id}`
                                  ? 'Sending…'
                                  : 'Send back for approval'}
                              </Button>
                            ) : null}
                            {isApprovalRejectionTask(task) &&
                            rejectionFixPath(
                              parseApprovalRejectionNotice(task.description),
                              task.title
                            ) ? (
                              <Button
                                type="button"
                                size="sm"
                                className="mt-1"
                                onClick={() => handleFixRejectedSale(task)}
                              >
                                {noticeRequiresDebtCollectionFix(task)
                                  ? 'Fix collection'
                                  : 'Open sale'}
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      </div>
                      {canEditTask(task) && (
                        <div className="flex shrink-0 justify-end gap-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            title="Edit"
                            onClick={() => {
                              setEditingTask(task);
                              setShowTaskForm(true);
                            }}
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            title="Delete"
                            onClick={() => setConfirmDeleteTask(task.id)}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>

          {notes.length > 0 && (
            <section>
              <h2 className="mb-3 flex items-center gap-2 text-sm font-medium uppercase tracking-wide text-muted-foreground">
                <NotebookPen className="h-4 w-4" />
                Notes
              </h2>
              <DailyNotesBoard
                notes={sortedNotes}
                viewAll={viewAll}
                currentUserId={currentUserId}
                togglingNoteId={togglingNoteId}
                togglingChecklistKey={togglingChecklistKey}
                resubmittingKey={resubmittingKey}
                onToggle={handleToggleNote}
                onToggleChecklistItem={handleToggleChecklistItem}
                onMove={handleMoveNote}
                onEdit={(note) => {
                  setEditingNote(note);
                  setNoteAssignMode('person');
                  setShowNoteForm(true);
                }}
                onDelete={(noteId) => setConfirmDeleteNote(noteId)}
                onResubmit={(note, kind) => handleResubmitRejection(note, kind)}
                onFixSale={handleFixRejectedSale}
                canModifyEntry={canModifyEntry}
                reviewers={reviewers}
                onRequestReview={handleRequestReview}
                onCompleteReview={handleCompleteReview}
              />
            </section>
          )}
        </div>
      )}

      {showNoteForm && (
        <DailyNoteForm
          note={editingNote}
          defaultDate={selectedDate}
          canAssignToOthers={viewAll}
          defaultAssignMode={noteAssignMode}
          onClose={() => {
            setShowNoteForm(false);
            setEditingNote(null);
            setNoteAssignMode('person');
          }}
          onSave={() => {
            setShowNoteForm(false);
            setEditingNote(null);
            setNoteAssignMode('person');
            refreshAll();
          }}
        />
      )}

      {showTaskForm && (
        <DailyTaskForm
          task={editingTask}
          defaultDate={selectedDate}
          canAssignToOthers={viewAll}
          onClose={() => {
            setShowTaskForm(false);
            setEditingTask(null);
          }}
          onSave={() => {
            setShowTaskForm(false);
            setEditingTask(null);
            refreshAll();
          }}
        />
      )}

      <ConfirmDialog
        isOpen={Boolean(confirmDeleteNote)}
        title="Delete note?"
        message="This cannot be undone."
        onConfirm={handleDeleteNote}
        onCancel={() => setConfirmDeleteNote(null)}
      />

      <ConfirmDialog
        isOpen={Boolean(confirmDeleteTask)}
        title="Delete task?"
        message="This cannot be undone."
        onConfirm={handleDeleteTask}
        onCancel={() => setConfirmDeleteTask(null)}
      />
    </PageShell>
  );
};

export default DailyNotes;
