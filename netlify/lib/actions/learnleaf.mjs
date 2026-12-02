/*
 * LearnLeaf through the chatbot: the person's school work (subjects, projects
 * and tasks, with due dates, priorities, statuses and notes), read and changed
 * through LearnLeaf's own personal API (LearnLeaf-Organizer
 * netlify/functions/api.mjs), which checks every field.
 *
 * Every call carries a Hive pass for the person, so LearnLeaf finds their own
 * account by their confirmed email and touches nothing else. There is no
 * fallback to the old site-wide LEARNLEAF_TOKEN here: that token is one
 * person's, and a tool must never show or change someone else's school work.
 *
 * Changes are drafts first (./index.mjs). A create sends an id made from the
 * draft's key, so a retried confirm finds its own record (409) instead of
 * adding a second one. Subjects and projects are archived, never deleted;
 * tasks can be deleted.
 */
import { clip, isDate, isTime, listOf } from './util.mjs';

const TASK_STATUS = ['Not Started', 'In Progress', 'Completed'];
const PRIORITY = ['High', 'Medium', 'Low'];
const SUBJECT_STATUS = ['Active', 'Archived', 'Blocked'];
const PROJECT_STATUS = ['Active', 'Archived'];
const OPEN = new Set(['Not Started', 'In Progress']);

const refusal = (r) =>
  r.status === 401 || r.status === 403
    ? "LearnLeaf didn't let Hive in for you. Sign in to LearnLeaf once with the same email as your Hive account (and confirm it in Hive)."
    : r.body?.error || `LearnLeaf didn't answer (${r.status})`;

async function get(ctx, path) {
  const r = await ctx.fetchApp('learnleaf', `/api/${path}`);
  if (r.status !== 200) throw new Error(refusal(r));
  return r.body || {};
}

const getSubjects = async (ctx) => (await get(ctx, 'subjects')).subjects || [];
const getProjects = async (ctx) => (await get(ctx, 'projects')).projects || [];
const getTasks = async (ctx, q = '') => (await get(ctx, `tasks${q}`)).tasks || [];

/** LearnLeaf's ids are timestamps or hive-…: nothing that could step out of a URL path. */
const ID_OK = /^[A-Za-z0-9_-]{1,100}$/;
const badIds = (ids) => ids.filter((id) => !ID_OK.test(id));

async function getTask(ctx, id) {
  if (!ID_OK.test(id)) return null;
  const r = await ctx.fetchApp('learnleaf', `/api/tasks/${encodeURIComponent(id)}`);
  if (r.status === 404) return null;
  if (r.status !== 200) throw new Error(refusal(r));
  return r.body?.task || null;
}

/* ---------------------------------------------------------------- words */

const names = (subjects, projects) => ({
  subject: new Map(subjects.map((s) => [s.subjectId, s.subjectName || 'Untitled subject'])),
  project: new Map(projects.map((p) => [p.projectId, p.projectName || 'Untitled project'])),
});

const due = (date, time) => (date ? `due ${date}${time ? ` ${time}` : ''}` : 'no due date');

/** One task on one line, with its id. */
export function taskLine(t, n) {
  if (t._error) return `- (unreadable task ${t.taskId}: ${t._error})`;
  const where = [n.subject.get(t.taskSubject), n.project.get(t.taskProject)].filter(Boolean);
  const notes = t.taskDescription ? ` · notes: ${t.taskDescription.replace(/\s+/g, ' ').slice(0, 80)}${t.taskDescription.length > 80 ? '…' : ''}` : '';
  return `- ${t.taskName || 'Untitled'}${where.length ? ` [${where.join(' / ')}]` : ''}: ${t.taskStatus}, ${t.taskPriority} priority, ${due(t.taskDueDate, t.taskDueTime)}${notes} · id ${t.taskId}`;
}

/** The overview: what's overdue, due today and coming up. */
export function summaryText(s, n) {
  const c = s.counts || {};
  const out = [`LearnLeaf on ${s.today} (${s.timezone}): ${c.open ?? 0} open, ${c.overdue ?? 0} overdue, ${c.dueToday ?? 0} due today, ${c.dueNext7Days ?? 0} due in the next 7 days, ${c.noDueDate ?? 0} with no due date.`];
  for (const [label, list] of [['Overdue', s.overdue], ['Due today', s.dueToday], ['Coming up', s.upcoming]]) {
    if (!list?.length) continue;
    out.push('', `${label}:`, ...list.map((t) => taskLine(t, n)));
  }
  if (!c.open) out.push('', 'Nothing open. All caught up.');
  return out.join('\n');
}

/** One task in full. */
export function taskText(t, n) {
  const lines = [
    `${t.taskName || 'Untitled'} · id ${t.taskId}`,
    `Status: ${t.taskStatus}. Priority: ${t.taskPriority}.`,
    `Subject: ${n.subject.get(t.taskSubject) || 'none'}${t.taskSubject !== 'None' ? ` (id ${t.taskSubject})` : ''}. Project: ${n.project.get(t.taskProject) || 'none'}${t.taskProject !== 'None' ? ` (id ${t.taskProject})` : ''}.`,
    `${due(t.taskDueDate, t.taskDueTime).replace(/^./, (x) => x.toUpperCase())}.${t.taskStartDate ? ` Starts ${t.taskStartDate}.` : ''}`,
    `Notes: ${t.taskDescription ? `\n${t.taskDescription}` : 'none'}`,
  ];
  const lms = t.taskLMSDetails && Object.keys(t.taskLMSDetails).length ? JSON.stringify(t.taskLMSDetails).slice(0, 1500) : '';
  if (lms) lines.push(`From the school's learning system: ${lms}`);
  return lines.join('\n');
}

const blank = () => ({ open: 0, done: 0, overdue: 0, next: null });

function tally(tasks, key, today) {
  const by = new Map();
  for (const t of tasks) {
    if (t._error) continue;
    const c = by.get(t[key]) || blank();
    if (OPEN.has(t.taskStatus)) {
      c.open += 1;
      if (t.taskDueDate && t.taskDueDate < today) c.overdue += 1;
      if (t.taskDueDate && (!c.next || t.taskDueDate < c.next.taskDueDate)) c.next = t;
    } else c.done += 1;
    by.set(t[key], c);
  }
  return by;
}

const tallyText = (c) => (c ? `${c.open} open${c.overdue ? ` (${c.overdue} overdue)` : ''}, ${c.done} done${c.next ? `; next: ${c.next.taskName} ${due(c.next.taskDueDate, c.next.taskDueTime)}` : ''}` : 'no tasks');

export function subjectsText(subjects, tasks, today, { includeArchived = true } = {}) {
  const list = subjects.filter((s) => includeArchived || s.subjectStatus !== 'Archived');
  if (!list.length) return subjects.length ? 'No active subjects (all are archived).' : 'No subjects in LearnLeaf yet. learnleaf_add_subject adds one.';
  const by = tally(tasks, 'taskSubject', today);
  const order = (s) => SUBJECT_STATUS.indexOf(s.subjectStatus || 'Active');
  return [...list].sort((a, b) => order(a) - order(b) || (a.subjectName || '').localeCompare(b.subjectName || '')).map((s) => {
    const bits = [s.subjectStatus || 'Active', s.subjectSemester, s.subjectColor].filter(Boolean).join(', ');
    return `- ${s.subjectName || 'Untitled subject'} (${bits}): ${tallyText(by.get(s.subjectId))}${s.subjectDescription ? ` · ${s.subjectDescription.replace(/\s+/g, ' ').slice(0, 120)}` : ''} · id ${s.subjectId}`;
  }).join('\n');
}

export function projectsText(projects, subjects, tasks, today, { includeArchived = true } = {}) {
  const list = projects.filter((p) => includeArchived || p.projectStatus !== 'Archived');
  if (!list.length) return projects.length ? 'No active projects (all are archived).' : 'No projects in LearnLeaf yet. learnleaf_add_project adds one.';
  const n = names(subjects, projects);
  const by = tally(tasks, 'taskProject', today);
  const order = (p) => PROJECT_STATUS.indexOf(p.projectStatus || 'Active');
  return [...list].sort((a, b) => order(a) - order(b) || (a.projectDueDate || '9999').localeCompare(b.projectDueDate || '9999')).map((p) => {
    const subj = (p.projectSubjects || []).map((id) => n.subject.get(id)).filter(Boolean);
    return `- ${p.projectName || 'Untitled project'} (${p.projectStatus || 'Active'}, ${due(p.projectDueDate, p.projectDueTime)}${subj.length ? `, ${subj.join(' / ')}` : ''}): ${tallyText(by.get(p.projectId))}${p.projectDescription ? ` · ${p.projectDescription.replace(/\s+/g, ' ').slice(0, 120)}` : ''} · id ${p.projectId}`;
  }).join('\n');
}

/* -------------------------------------------------------------- finding */

/**
 * A subject or project the person named: by id, by exact name, else by a
 * name that contains it. An active one wins over an archived one of the same
 * name. { item } or { error }.
 */
export function find(list, want, { id, name, status, what }) {
  const w = clip(String(want ?? ''), 200);
  if (!w) return { error: `Say which ${what}.` };
  const byId = list.find((x) => x[id] === w);
  if (byId) return { item: byId };
  const lower = w.toLowerCase();
  const pickOne = (hits) => {
    if (hits.length <= 1) return hits[0];
    const active = hits.filter((x) => (x[status] || 'Active') === 'Active');
    return active.length === 1 ? active[0] : null;
  };
  const exact = list.filter((x) => (x[name] || '').toLowerCase() === lower);
  const loose = exact.length ? exact : list.filter((x) => (x[name] || '').toLowerCase().includes(lower));
  const one = pickOne(loose);
  if (one) return { item: one };
  if (!loose.length) return { error: `No ${what} matches "${w}". ${what[0].toUpperCase()}${what.slice(1)}s: ${list.map((x) => x[name]).filter(Boolean).join(', ') || 'none yet'}.` };
  return { error: `More than one ${what} matches "${w}": ${loose.map((x) => `${x[name]} (${x[status] || 'Active'}, id ${x[id]})`).join(', ')}. Say which, by id.` };
}

const NONE = /^(none|no subject|no project|-)?$/i;
const findSubject = (list, want) => find(list, want, { id: 'subjectId', name: 'subjectName', status: 'subjectStatus', what: 'subject' });
const findProject = (list, want) => find(list, want, { id: 'projectId', name: 'projectName', status: 'projectStatus', what: 'project' });

/** A date or "" (clear), else an error string. */
const dateOrClear = (v, field) => (v === '' || isDate(v) ? null : `${field} is YYYY-MM-DD, or "" to clear it.`);
const timeOrClear = (v, field) => (v === '' || isTime(v) ? null : `${field} is HH:mm (24-hour), or "" to clear it.`);

const HEX = /^#[0-9a-fA-F]{6}$/;

/* -------------------------------------------------------------- schemas */

const s = (description, extra = {}) => ({ type: 'string', description, ...extra });
const taskProps = {
  name: s('Task title.', { maxLength: 300 }),
  notes: s('Notes or details for the task (replaces what is there). To add to the notes instead, use add_note.', { maxLength: 10000 }),
  priority: s('Priority.', { enum: PRIORITY }),
  status: s('Status.', { enum: TASK_STATUS }),
  subject: s('The subject (class), by name or id from learnleaf_subjects; "None" for no subject.', { maxLength: 200 }),
  project: s('The project, by name or id from learnleaf_projects; "None" for no project.', { maxLength: 300 }),
  due_date: s('Due date, YYYY-MM-DD, in the person\'s own LearnLeaf time zone; "" clears it.'),
  due_time: s('Due time, HH:mm (24-hour); "" clears it. Needs a due date.'),
  start_date: s('Start date, YYYY-MM-DD; "" clears it.'),
};
const subjectProps = {
  name: s('Subject (class) name.', { maxLength: 200 }),
  semester: s('Semester, like "Spring 2027".', { maxLength: 100 }),
  description: s('Description.', { maxLength: 5000 }),
  color: s('Hex color like "#355147".', { maxLength: 7 }),
  status: s('Active, Blocked, or Archived (subjects are archived, never deleted).', { enum: SUBJECT_STATUS }),
};
const projectProps = {
  name: s('Project name.', { maxLength: 300 }),
  description: s('Description.', { maxLength: 5000 }),
  subjects: { type: 'array', items: { type: 'string', maxLength: 200 }, maxItems: 20, description: 'The subjects it belongs to, by name or id (replaces the list).' },
  due_date: s('Due date, YYYY-MM-DD; "" clears it.'),
  due_time: s('Due time, HH:mm (24-hour); "" clears it. Needs a due date.'),
  status: s('Active or Archived (projects are archived, never deleted).', { enum: PROJECT_STATUS }),
};

/* ------------------------------------------------------------- building */

/** The task fields to send, from the tool's arguments, plus lines saying what changes. */
async function taskBody(ctx, a, { before = null, subjects, projects }) {
  const body = {};
  const said = [];
  const n = names(subjects, projects);
  const change = (label, from, to) => said.push(before ? `- ${label}: ${from || 'none'} → ${to || 'none'}` : `- ${label}: ${to}`);
  if (a.name !== undefined) {
    const v = clip(a.name, 300);
    if (!v) return { error: 'A task needs a name.' };
    body.taskName = v;
    if (before) change('Name', before.taskName, v);
  }
  if (a.notes !== undefined) {
    if (typeof a.notes !== 'string') return { error: 'notes is text.' };
    body.taskDescription = a.notes.trim().slice(0, 10000);
    change('Notes', before ? (before.taskDescription ? `"${before.taskDescription.slice(0, 60)}${before.taskDescription.length > 60 ? '…' : ''}"` : '') : null, body.taskDescription ? `"${body.taskDescription.slice(0, 200)}${body.taskDescription.length > 200 ? '…' : ''}"` : (before ? '' : 'none'));
  }
  if (a.priority !== undefined) {
    if (!PRIORITY.includes(a.priority)) return { error: `priority is one of ${PRIORITY.join(', ')}.` };
    body.taskPriority = a.priority;
    change('Priority', before?.taskPriority, a.priority);
  }
  if (a.status !== undefined) {
    if (!TASK_STATUS.includes(a.status)) return { error: `status is one of ${TASK_STATUS.join(', ')}.` };
    body.taskStatus = a.status;
    change('Status', before?.taskStatus, a.status);
  }
  const warnings = [];
  if (a.subject !== undefined) {
    if (NONE.test(String(a.subject).trim())) body.taskSubject = 'None';
    else {
      const f = findSubject(subjects, a.subject);
      if (f.error) return f;
      body.taskSubject = f.item.subjectId;
      if ((f.item.subjectStatus || 'Active') !== 'Active') warnings.push(`${f.item.subjectName} is ${f.item.subjectStatus}.`);
    }
    change('Subject', n.subject.get(before?.taskSubject), n.subject.get(body.taskSubject) || 'none');
  }
  if (a.project !== undefined) {
    if (NONE.test(String(a.project).trim())) body.taskProject = 'None';
    else {
      const f = findProject(projects, a.project);
      if (f.error) return f;
      body.taskProject = f.item.projectId;
      if ((f.item.projectStatus || 'Active') !== 'Active') warnings.push(`${f.item.projectName} is archived.`);
    }
    change('Project', n.project.get(before?.taskProject), n.project.get(body.taskProject) || 'none');
  }
  for (const [arg, field, label, check] of [['due_date', 'taskDueDate', 'Due date', dateOrClear], ['due_time', 'taskDueTime', 'Due time', timeOrClear], ['start_date', 'taskStartDate', 'Start date', dateOrClear]]) {
    if (a[arg] === undefined) continue;
    const bad = check(a[arg], arg);
    if (bad) return { error: bad };
    body[field] = a[arg];
    change(label, before?.[field], a[arg] || (before ? '' : 'none'));
  }
  const dueDate = body.taskDueDate !== undefined ? body.taskDueDate : before?.taskDueDate;
  if (body.taskDueTime && !dueDate) return { error: 'A due time needs a due date.' };
  return { body, said, warnings };
}

/** Subject fields, checked. */
function subjectBody(a, before = null) {
  const body = {};
  const said = [];
  const change = (label, from, to) => said.push(before ? `- ${label}: ${from || 'none'} → ${to || 'none'}` : `- ${label}: ${to}`);
  if (a.name !== undefined) {
    const v = clip(a.name, 200);
    if (!v) return { error: 'A subject needs a name.' };
    body.subjectName = v;
    if (before) change('Name', before.subjectName, v);
  }
  for (const [arg, field, label, max] of [['semester', 'subjectSemester', 'Semester', 100], ['description', 'subjectDescription', 'Description', 5000]]) {
    if (a[arg] === undefined) continue;
    if (typeof a[arg] !== 'string') return { error: `${arg} is text.` };
    body[field] = a[arg].trim().slice(0, max);
    change(label, before?.[field], body[field]);
  }
  if (a.color !== undefined) {
    if (!HEX.test(a.color)) return { error: 'color is a hex color like #355147.' };
    body.subjectColor = a.color;
    change('Color', before?.subjectColor, a.color);
  }
  if (a.status !== undefined) {
    if (!SUBJECT_STATUS.includes(a.status)) return { error: `status is one of ${SUBJECT_STATUS.join(', ')}.` };
    body.subjectStatus = a.status;
    change('Status', before?.subjectStatus || 'Active', a.status);
  }
  return { body, said };
}

/** Project fields, checked; subjects by name or id. */
function projectBody(a, subjects, before = null) {
  const body = {};
  const said = [];
  const n = names(subjects, []);
  const change = (label, from, to) => said.push(before ? `- ${label}: ${from || 'none'} → ${to || 'none'}` : `- ${label}: ${to}`);
  if (a.name !== undefined) {
    const v = clip(a.name, 300);
    if (!v) return { error: 'A project needs a name.' };
    body.projectName = v;
    if (before) change('Name', before.projectName, v);
  }
  if (a.description !== undefined) {
    if (typeof a.description !== 'string') return { error: 'description is text.' };
    body.projectDescription = a.description.trim().slice(0, 5000);
    change('Description', before?.projectDescription, body.projectDescription);
  }
  if (a.subjects !== undefined) {
    const ids = [];
    for (const want of listOf(a.subjects).slice(0, 20)) {
      const f = findSubject(subjects, want);
      if (f.error) return f;
      if (!ids.includes(f.item.subjectId)) ids.push(f.item.subjectId);
    }
    body.projectSubjects = ids;
    const show = (list) => (list || []).map((id) => n.subject.get(id) || id).join(', ');
    change('Subjects', show(before?.projectSubjects), show(ids) || 'none');
  }
  for (const [arg, field, label, check] of [['due_date', 'projectDueDate', 'Due date', dateOrClear], ['due_time', 'projectDueTime', 'Due time', timeOrClear]]) {
    if (a[arg] === undefined) continue;
    const bad = check(a[arg], arg);
    if (bad) return { error: bad };
    body[field] = a[arg];
    change(label, before?.[field], a[arg] || (before ? '' : 'none'));
  }
  const dueDate = body.projectDueDate !== undefined ? body.projectDueDate : before?.projectDueDate;
  if (body.projectDueTime && !dueDate) return { error: 'A due time needs a due date.' };
  if (a.status !== undefined) {
    if (!PROJECT_STATUS.includes(a.status)) return { error: `status is one of ${PROJECT_STATUS.join(', ')}.` };
    body.projectStatus = a.status;
    change('Status', before?.projectStatus || 'Active', a.status);
  }
  return { body, said };
}

const plan = (ops, done) => ({ kind: 'learnleaf', ops, done });

/* ---------------------------------------------------------------- tools */

export const actions = [
  {
    name: 'learnleaf_summary',
    title: 'School work at a glance',
    description: "The person's LearnLeaf overview: how many tasks are open, overdue, due today and due this week, with the overdue, due-today and next upcoming tasks (subject, project, status, priority, due date, notes, ids). Start here for \"what homework do I have?\".",
    inputSchema: { type: 'object', properties: {} },
    async run(ctx) {
      const [summary, subjects, projects] = await Promise.all([get(ctx, 'summary'), getSubjects(ctx), getProjects(ctx)]);
      return summaryText(summary, names(subjects, projects));
    },
  },
  {
    name: 'learnleaf_tasks',
    title: 'LearnLeaf tasks',
    description: "The person's LearnLeaf tasks (assignments, homework, to-dos), soonest due first, with subject, project, status, priority, due date and time, the start of the notes, and ids. Open tasks only unless status or include_completed says otherwise.",
    inputSchema: {
      type: 'object',
      properties: {
        status: s('Only tasks with this status.', { enum: TASK_STATUS }),
        include_completed: { type: 'boolean', description: 'Also list completed tasks.' },
        subject: s('Only this subject, by name or id.', { maxLength: 200 }),
        project: s('Only this project, by name or id.', { maxLength: 300 }),
        due_after: s('Only tasks due on or after this YYYY-MM-DD.'),
        due_before: s('Only tasks due on or before this YYYY-MM-DD.'),
        search: s('Only tasks whose name or notes contain this.', { maxLength: 200 }),
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 60 },
      },
    },
    async run(ctx, a) {
      for (const d of [a.due_after, a.due_before]) if (d !== undefined && !isDate(d)) return { error: 'Give dates as YYYY-MM-DD.' };
      if (a.status !== undefined && !TASK_STATUS.includes(a.status)) return { error: `status is one of ${TASK_STATUS.join(', ')}.` };
      const [subjects, projects] = await Promise.all([getSubjects(ctx), getProjects(ctx)]);
      const q = new URLSearchParams();
      if (a.status) q.set('status', a.status);
      if (a.subject) {
        const f = findSubject(subjects, a.subject);
        if (f.error) return f;
        q.set('subject', f.item.subjectId);
      }
      if (a.project) {
        const f = findProject(projects, a.project);
        if (f.error) return f;
        q.set('project', f.item.projectId);
      }
      if (a.due_after) q.set('due_after', a.due_after);
      if (a.due_before) q.set('due_before', a.due_before);
      let tasks = await getTasks(ctx, q.size ? `?${q}` : '');
      if (!a.status && a.include_completed !== true) tasks = tasks.filter((t) => t._error || OPEN.has(t.taskStatus));
      const term = clip(a.search, 200).toLowerCase();
      if (term) tasks = tasks.filter((t) => `${t.taskName} ${t.taskDescription}`.toLowerCase().includes(term));
      if (!tasks.length) return 'No LearnLeaf tasks match.';
      const limit = Math.min(Math.max(Number(a.limit) || 60, 1), 200);
      const n = names(subjects, projects);
      const out = [`${tasks.length} task${tasks.length === 1 ? '' : 's'}:`, ...tasks.slice(0, limit).map((t) => taskLine(t, n))];
      if (tasks.length > limit) out.push(`…and ${tasks.length - limit} more. Narrow it down or raise limit.`);
      return out.join('\n');
    },
  },
  {
    name: 'learnleaf_task',
    title: 'One LearnLeaf task in full',
    description: 'One LearnLeaf task with everything on it: full notes, subject, project, status, priority, due and start dates, and any details from the school\'s learning system. Id from learnleaf_tasks or learnleaf_summary.',
    inputSchema: { type: 'object', properties: { id: s('The task id.', { maxLength: 100 }) }, required: ['id'] },
    async run(ctx, a) {
      const id = clip(a.id, 100);
      if (!id) return { error: 'Give the task id.' };
      const [t, subjects, projects] = await Promise.all([getTask(ctx, id), getSubjects(ctx), getProjects(ctx)]);
      if (!t) return { error: `No LearnLeaf task with id ${id}. Read learnleaf_tasks for the ids.` };
      return taskText(t, names(subjects, projects));
    },
  },
  {
    name: 'learnleaf_subjects',
    title: 'LearnLeaf subjects',
    description: "The person's LearnLeaf subjects (classes): status, semester, color, description, how many tasks are open, overdue and done in each, the next one due, and ids.",
    inputSchema: { type: 'object', properties: { include_archived: { type: 'boolean', default: true } } },
    async run(ctx, a) {
      const [subjects, tasks, summary] = await Promise.all([getSubjects(ctx), getTasks(ctx), get(ctx, 'summary')]);
      return subjectsText(subjects, tasks, summary.today, { includeArchived: a.include_archived !== false });
    },
  },
  {
    name: 'learnleaf_projects',
    title: 'LearnLeaf projects',
    description: "The person's LearnLeaf projects: status, due date, subjects, description, progress (open, overdue and done tasks), the next task due, and ids.",
    inputSchema: { type: 'object', properties: { include_archived: { type: 'boolean', default: true } } },
    async run(ctx, a) {
      const [projects, subjects, tasks, summary] = await Promise.all([getProjects(ctx), getSubjects(ctx), getTasks(ctx), get(ctx, 'summary')]);
      return projectsText(projects, subjects, tasks, summary.today, { includeArchived: a.include_archived !== false });
    },
  },

  {
    name: 'learnleaf_add_task',
    title: 'Add a LearnLeaf task',
    description: 'Draft adding a task (an assignment, homework, reading, exam prep) to LearnLeaf. Only name is needed; it starts Not Started, Medium priority, with no subject or project unless given. Subject and project can be named; check learnleaf_subjects when unsure.',
    write: true,
    inputSchema: { type: 'object', properties: taskProps, required: ['name'] },
    async prepare(ctx, a) {
      if (!clip(a.name, 300)) return { error: 'Name the task.' };
      const [subjects, projects, open] = await Promise.all([getSubjects(ctx), getProjects(ctx), getTasks(ctx)]);
      const b = await taskBody(ctx, a, { subjects, projects });
      if (b.error) return b;
      const warnings = [...b.warnings];
      const same = open.filter((t) => OPEN.has(t.taskStatus) && (t.taskName || '').toLowerCase() === b.body.taskName.toLowerCase() && (b.body.taskSubject === undefined || t.taskSubject === b.body.taskSubject));
      if (same.length) warnings.push(`An open task with this name is already there: ${same.map((t) => `${due(t.taskDueDate, t.taskDueTime)}, id ${t.taskId}`).join('; ')}.`);
      return {
        plan: plan([{ method: 'POST', path: '/api/tasks', body: b.body, create: 'taskId' }], `Added "${b.body.taskName}" to LearnLeaf.`),
        summary: [`Add to LearnLeaf: "${b.body.taskName}"`, ...b.said].join('\n'),
        warnings,
      };
    },
  },
  {
    name: 'learnleaf_change_task',
    title: 'Change a LearnLeaf task',
    description: 'Draft changing one LearnLeaf task: name, notes (replace them, or add_note to add a dated line), status (Completed to finish it), priority, subject, project, due date and time, start date. Only what is given changes; "" clears a date, "None" clears a subject or project. Id from learnleaf_tasks.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: { id: s('The task id.', { maxLength: 100 }), ...taskProps, add_note: s('A line to add to the end of the notes, dated today.', { maxLength: 2000 }) },
      required: ['id'],
    },
    async prepare(ctx, a) {
      const id = clip(a.id, 100);
      if (!id) return { error: 'Give the task id.' };
      if (a.notes !== undefined && a.add_note !== undefined) return { error: 'Give notes (to replace them) or add_note (to add to them), not both.' };
      const [before, subjects, projects] = await Promise.all([getTask(ctx, id), getSubjects(ctx), getProjects(ctx)]);
      if (!before) return { error: `No LearnLeaf task with id ${id}. Read learnleaf_tasks for the ids.` };
      const b = await taskBody(ctx, a, { before, subjects, projects });
      if (b.error) return b;
      const note = clip(a.add_note, 2000);
      if (a.add_note !== undefined && !note) return { error: 'add_note is empty.' };
      if (note) b.said.push(`- Add to the notes: "${note}"`);
      if (!Object.keys(b.body).length && !note) return { error: 'Say what to change.' };
      return {
        plan: plan([{ method: 'PATCH', path: `/api/tasks/${encodeURIComponent(id)}`, body: b.body, ...(note ? { appendNote: note } : {}) }], `Changed "${b.body.taskName || before.taskName}" in LearnLeaf.`),
        summary: [`Change the LearnLeaf task "${before.taskName}":`, ...b.said].join('\n'),
        warnings: b.warnings,
      };
    },
  },
  {
    name: 'learnleaf_set_task_status',
    title: 'Mark LearnLeaf tasks done (or not)',
    description: 'Draft setting the status of one or more LearnLeaf tasks at once: Completed to tick them done, In Progress, or Not Started to reopen them. Ids from learnleaf_tasks.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string', maxLength: 100 }, minItems: 1, maxItems: 50 },
        status: s('The new status.', { enum: TASK_STATUS, default: 'Completed' }),
      },
      required: ['ids'],
    },
    async prepare(ctx, a) {
      const status = a.status ?? 'Completed';
      if (!TASK_STATUS.includes(status)) return { error: `status is one of ${TASK_STATUS.join(', ')}.` };
      const ids = [...new Set(listOf(a.ids).map((x) => clip(String(x), 100)).filter(Boolean))].slice(0, 50);
      if (!ids.length) return { error: 'Give the task ids.' };
      if (badIds(ids).length) return { error: `Not a LearnLeaf task id: ${badIds(ids).join(', ')}.` };
      const byId = new Map((await getTasks(ctx)).map((t) => [t.taskId, t]));
      const missing = ids.filter((id) => !byId.has(id));
      if (missing.length) return { error: `No LearnLeaf task with id ${missing.join(', ')}. Read learnleaf_tasks for the ids.` };
      const change = ids.filter((id) => byId.get(id).taskStatus !== status);
      const already = ids.filter((id) => byId.get(id).taskStatus === status);
      if (!change.length) return { error: `Already ${status}: ${already.map((id) => byId.get(id).taskName).join(', ')}.` };
      return {
        plan: plan(change.map((id) => ({ method: 'PATCH', path: `/api/tasks/${encodeURIComponent(id)}`, body: { taskStatus: status }, label: byId.get(id).taskName })), `Marked ${status} in LearnLeaf:`),
        summary: `Mark ${status} in LearnLeaf:\n${change.map((id) => `- ${byId.get(id).taskName} (was ${byId.get(id).taskStatus})`).join('\n')}`,
        warnings: already.length ? [`Already ${status}, left alone: ${already.map((id) => byId.get(id).taskName).join(', ')}.`] : [],
      };
    },
  },
  {
    name: 'learnleaf_delete_tasks',
    title: 'Delete LearnLeaf tasks',
    description: 'Draft deleting LearnLeaf tasks for good. This cannot be undone: to finish a task, use learnleaf_set_task_status with Completed instead. Ids from learnleaf_tasks.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: { ids: { type: 'array', items: { type: 'string', maxLength: 100 }, minItems: 1, maxItems: 50 } },
      required: ['ids'],
    },
    async prepare(ctx, a) {
      const ids = [...new Set(listOf(a.ids).map((x) => clip(String(x), 100)).filter(Boolean))].slice(0, 50);
      if (!ids.length) return { error: 'Give the task ids.' };
      if (badIds(ids).length) return { error: `Not a LearnLeaf task id: ${badIds(ids).join(', ')}.` };
      const byId = new Map((await getTasks(ctx)).map((t) => [t.taskId, t]));
      const missing = ids.filter((id) => !byId.has(id));
      if (missing.length) return { error: `No LearnLeaf task with id ${missing.join(', ')}. Read learnleaf_tasks for the ids.` };
      const open = ids.filter((id) => OPEN.has(byId.get(id).taskStatus));
      return {
        plan: plan(ids.map((id) => ({ method: 'DELETE', path: `/api/tasks/${encodeURIComponent(id)}`, label: byId.get(id).taskName })), 'Deleted from LearnLeaf:'),
        summary: `Delete from LearnLeaf for good (this can't be undone):\n${ids.map((id) => `- ${byId.get(id).taskName} (${byId.get(id).taskStatus}, ${due(byId.get(id).taskDueDate, byId.get(id).taskDueTime)})`).join('\n')}`,
        warnings: open.length ? [`Not finished yet: ${open.map((id) => byId.get(id).taskName).join(', ')}. Marking them Completed keeps them in the archive instead.`] : [],
      };
    },
  },

  {
    name: 'learnleaf_add_subject',
    title: 'Add a LearnLeaf subject',
    description: 'Draft adding a subject (a class) to LearnLeaf, with its semester, description and color.',
    write: true,
    inputSchema: { type: 'object', properties: subjectProps, required: ['name'] },
    async prepare(ctx, a) {
      if (!clip(a.name, 200)) return { error: 'Name the subject.' };
      const b = subjectBody(a);
      if (b.error) return b;
      const subjects = await getSubjects(ctx);
      const same = subjects.filter((x) => (x.subjectName || '').toLowerCase() === b.body.subjectName.toLowerCase());
      return {
        plan: plan([{ method: 'POST', path: '/api/subjects', body: b.body, create: 'subjectId' }], `Added the subject "${b.body.subjectName}" to LearnLeaf.`),
        summary: [`Add the subject "${b.body.subjectName}" to LearnLeaf`, ...b.said].join('\n'),
        warnings: same.length ? [`A subject with this name is already there (${same.map((x) => `${x.subjectStatus || 'Active'}${x.subjectSemester ? `, ${x.subjectSemester}` : ''}, id ${x.subjectId}`).join('; ')}).`] : [],
      };
    },
  },
  {
    name: 'learnleaf_change_subject',
    title: 'Change a LearnLeaf subject',
    description: 'Draft changing a LearnLeaf subject: name, semester, description, color, or status (Archived to archive it, Active to bring it back; subjects are never deleted). Only what is given changes.',
    write: true,
    inputSchema: { type: 'object', properties: { subject: s('The subject, by name or id.', { maxLength: 200 }), ...subjectProps }, required: ['subject'] },
    async prepare(ctx, a) {
      const f = findSubject(await getSubjects(ctx), a.subject);
      if (f.error) return f;
      if (!ID_OK.test(f.item.subjectId)) return { error: `Hive can't change that subject (its id ${f.item.subjectId} is unusual); change it in LearnLeaf.` };
      const b = subjectBody(a, f.item);
      if (b.error) return b;
      if (!Object.keys(b.body).length) return { error: 'Say what to change.' };
      return {
        plan: plan([{ method: 'PATCH', path: `/api/subjects/${encodeURIComponent(f.item.subjectId)}`, body: b.body }], `Changed the subject "${b.body.subjectName || f.item.subjectName}" in LearnLeaf.`),
        summary: [`Change the LearnLeaf subject "${f.item.subjectName}":`, ...b.said].join('\n'),
        warnings: [],
      };
    },
  },
  {
    name: 'learnleaf_add_project',
    title: 'Add a LearnLeaf project',
    description: 'Draft adding a project to LearnLeaf (a bigger piece of work that groups tasks), with its subjects, description and due date.',
    write: true,
    inputSchema: { type: 'object', properties: projectProps, required: ['name'] },
    async prepare(ctx, a) {
      if (!clip(a.name, 300)) return { error: 'Name the project.' };
      const [subjects, projects] = await Promise.all([getSubjects(ctx), getProjects(ctx)]);
      const b = projectBody(a, subjects);
      if (b.error) return b;
      const same = projects.filter((x) => (x.projectName || '').toLowerCase() === b.body.projectName.toLowerCase());
      return {
        plan: plan([{ method: 'POST', path: '/api/projects', body: b.body, create: 'projectId' }], `Added the project "${b.body.projectName}" to LearnLeaf.`),
        summary: [`Add the project "${b.body.projectName}" to LearnLeaf`, ...b.said].join('\n'),
        warnings: same.length ? [`A project with this name is already there (${same.map((x) => `${x.projectStatus || 'Active'}, id ${x.projectId}`).join('; ')}).`] : [],
      };
    },
  },
  {
    name: 'learnleaf_change_project',
    title: 'Change a LearnLeaf project',
    description: 'Draft changing a LearnLeaf project: name, description, subjects, due date and time, or status (Archived to archive it, Active to bring it back; projects are never deleted). Only what is given changes.',
    write: true,
    inputSchema: { type: 'object', properties: { project: s('The project, by name or id.', { maxLength: 300 }), ...projectProps }, required: ['project'] },
    async prepare(ctx, a) {
      const [subjects, projects] = await Promise.all([getSubjects(ctx), getProjects(ctx)]);
      const f = findProject(projects, a.project);
      if (f.error) return f;
      if (!ID_OK.test(f.item.projectId)) return { error: `Hive can't change that project (its id ${f.item.projectId} is unusual); change it in LearnLeaf.` };
      const b = projectBody(a, subjects, f.item);
      if (b.error) return b;
      if (!Object.keys(b.body).length) return { error: 'Say what to change.' };
      return {
        plan: plan([{ method: 'PATCH', path: `/api/projects/${encodeURIComponent(f.item.projectId)}`, body: b.body }], `Changed the project "${b.body.projectName || f.item.projectName}" in LearnLeaf.`),
        summary: [`Change the LearnLeaf project "${f.item.projectName}":`, ...b.said].join('\n'),
        warnings: [],
      };
    },
  },
];

/* --------------------------------------------------------------- saving */

const OP_PATH = /^\/api\/(tasks|subjects|projects)(\/[A-Za-z0-9_-]{1,100})?$/;
const OP_OK = { POST: (m) => !m[2], PATCH: (m) => Boolean(m[2]), DELETE: (m) => m[1] === 'tasks' && Boolean(m[2]) };
const CREATE_FIELD = { tasks: 'taskId', subjects: 'subjectId', projects: 'projectId' };

/**
 * Save a LearnLeaf draft: its calls in order, as the person. A create is
 * keyed by the draft (409 means an earlier try already made it); a delete
 * that finds nothing was already done. Only LearnLeaf's own task, subject and
 * project routes can run, whatever the stored plan says.
 */
export async function commitLearnleaf(ctx, p, key) {
  const done = [];
  const ops = Array.isArray(p?.ops) ? p.ops : [];
  if (!ops.length || ops.length > 50) throw new Error('That draft has nothing to save');
  for (const [i, op] of ops.entries()) {
    const m = OP_PATH.exec(String(op.path || ''));
    if (!m || !OP_OK[op.method]?.(m) || (op.body !== undefined && (typeof op.body !== 'object' || op.body === null || Array.isArray(op.body)))) {
      throw new Error('That draft asks for something Hive does not do in LearnLeaf');
    }
    let body = op.body;
    if (op.method === 'POST') body = { ...body, [CREATE_FIELD[m[1]]]: `hive-${key}${ops.length > 1 ? `-${i}` : ''}` };
    if (op.appendNote) {
      const r = await ctx.fetchApp('learnleaf', op.path);
      if (r.status !== 200) throw new Error(refusal(r));
      const now = r.body?.task?.taskDescription || '';
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: ctx.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ctx.now());
      const line = `${day}: ${String(op.appendNote).slice(0, 2000)}`;
      body = { ...body, taskDescription: (now.includes(line) ? now : `${now}${now ? '\n\n' : ''}${line}`).slice(0, 10000) };
    }
    const r = await ctx.fetchApp('learnleaf', op.path, { method: op.method, ...(body === undefined ? {} : { body }) });
    const fine = r.status === 200 || r.status === 201 || (op.method === 'POST' && r.status === 409) || (op.method === 'DELETE' && r.status === 404);
    if (!fine) {
      const why = r.status === 404 ? "it isn't in LearnLeaf any more" : refusal(r);
      throw new Error(`${op.label ? `Stopped at "${op.label}": ` : ''}${why}${done.length ? `. Done before it: ${done.join(', ')}` : ''}`);
    }
    if (op.label) done.push(op.label);
  }
  return done.length ? `${p.done} ${done.join(', ')}.` : p.done;
}
