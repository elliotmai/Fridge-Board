import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actions, commitLearnleaf, find } from './actions/learnleaf.mjs';
import { ACTION_TOOLS } from './actions/index.mjs';

const tool = (name) => actions.find((a) => a.name === name);

function fakeLearnleaf() {
  const db = {
    subjects: [
      { subjectId: '1700000000001', subjectName: 'Biology', subjectStatus: 'Active', subjectSemester: 'Spring 2027', subjectColor: '#355147' },
      { subjectId: '1700000000002', subjectName: 'English 101', subjectStatus: 'Active' },
      { subjectId: '1700000000003', subjectName: 'Biology', subjectStatus: 'Archived', subjectSemester: 'Fall 2026' },
    ],
    projects: [{ projectId: '1700000000010', projectName: 'Science fair', projectStatus: 'Active', projectSubjects: ['1700000000001'], projectDueDate: '2027-01-20', projectDueTime: '' }],
    tasks: [
      { taskId: '1700000000100', taskName: 'Lab report', taskDescription: 'Cells unit', taskPriority: 'High', taskStatus: 'In Progress', taskSubject: '1700000000001', taskProject: '1700000000010', taskDueDate: '2026-12-01', taskDueTime: '', taskStartDate: '', taskLMSDetails: {} },
      { taskId: '1700000000101', taskName: 'Essay draft', taskDescription: '', taskPriority: 'Medium', taskStatus: 'Not Started', taskSubject: '1700000000002', taskProject: 'None', taskDueDate: '2026-12-04', taskDueTime: '09:00', taskStartDate: '', taskLMSDetails: {} },
      { taskId: '1700000000102', taskName: 'Old quiz', taskDescription: '', taskPriority: 'Low', taskStatus: 'Completed', taskSubject: '1700000000001', taskProject: 'None', taskDueDate: '2026-11-01', taskDueTime: '', taskStartDate: '', taskLMSDetails: {} },
    ],
  };
  const calls = [];
  const ctx = {
    tz: 'America/Chicago',
    now: () => Date.parse('2026-12-02T18:00:00Z'),
    async fetchApp(app, path, { method = 'GET', body } = {}) {
      assert.equal(app, 'learnleaf');
      calls.push({ path, method, body });
      const url = new URL(`https://ll.test${path}`);
      const [, , res, id] = url.pathname.split('/');
      if (res === 'summary') {
        const open = db.tasks.filter((t) => t.taskStatus !== 'Completed');
        return { status: 200, body: { today: '2026-12-02', timezone: 'America/Chicago', counts: { open: open.length, overdue: 1, dueToday: 0, dueNext7Days: 1, noDueDate: 0 }, overdue: [open[0]], dueToday: [], upcoming: [open[1]] } };
      }
      const list = db[res];
      const key = { tasks: 'taskId', subjects: 'subjectId', projects: 'projectId' }[res];
      if (method === 'GET' && !id) {
        let out = list;
        if (url.searchParams.get('subject')) out = out.filter((t) => t.taskSubject === url.searchParams.get('subject'));
        return { status: 200, body: { [res]: out } };
      }
      const item = list.find((x) => x[key] === id);
      if (method === 'GET') return item ? { status: 200, body: { [res.slice(0, -1)]: item } } : { status: 404, body: { error: 'nope' } };
      if (method === 'POST') {
        if (list.some((x) => x[key] === body[key])) return { status: 409, body: { error: 'exists' } };
        list.push({ ...body });
        return { status: 201, body: {} };
      }
      if (!item) return { status: 404, body: { error: 'nope' } };
      if (method === 'PATCH') { Object.assign(item, body); return { status: 200, body: {} }; }
      if (method === 'DELETE') { list.splice(list.indexOf(item), 1); return { status: 200, body: { deleted: id } }; }
      return { status: 405, body: {} };
    },
  };
  return { db, calls, ctx };
}

test('the LearnLeaf tools are offered, writes as drafts', () => {
  const names = ACTION_TOOLS.map((t) => t.name);
  for (const a of actions) assert.ok(names.includes(a.name), a.name);
  assert.match(ACTION_TOOLS.find((t) => t.name === 'learnleaf_add_task').description, /only a draft/);
});

test('summary, tasks, one task, subjects and projects read as the person sees them', async () => {
  const { ctx } = fakeLearnleaf();
  const sum = await tool('learnleaf_summary').run(ctx, {});
  assert.match(sum, /2 open, 1 overdue/);
  assert.match(sum, /Overdue:\n- Lab report \[Biology \/ Science fair\]: In Progress, High priority, due 2026-12-01 · notes: Cells unit · id 1700000000100/);

  const open = await tool('learnleaf_tasks').run(ctx, {});
  assert.match(open, /^2 tasks:/);
  assert.doesNotMatch(open, /Old quiz/);
  assert.match(await tool('learnleaf_tasks').run(ctx, { include_completed: true }), /Old quiz/);
  // "Biology" names two subjects; the active one wins.
  const bio = await tool('learnleaf_tasks').run(ctx, { subject: 'biology', include_completed: true });
  assert.match(bio, /Lab report/);
  assert.doesNotMatch(bio, /Essay/);
  assert.match(await tool('learnleaf_tasks').run(ctx, { search: 'cells' }), /^1 task:/);
  assert.match((await tool('learnleaf_tasks').run(ctx, { subject: 'Chemistry' })).error, /No subject matches "Chemistry"/);

  const one = await tool('learnleaf_task').run(ctx, { id: '1700000000101' });
  assert.match(one, /Essay draft · id 1700000000101[\s\S]*Subject: English 101[\s\S]*Due 2026-12-04 09:00/);
  assert.match((await tool('learnleaf_task').run(ctx, { id: '../summary' })).error, /No LearnLeaf task/);

  const subj = await tool('learnleaf_subjects').run(ctx, {});
  assert.match(subj, /- Biology \(Active, Spring 2027, #355147\): 1 open \(1 overdue\), 1 done; next: Lab report due 2026-12-01 · id 1700000000001/);
  assert.match(subj, /Biology \(Archived, Fall 2026\): no tasks/);
  assert.doesNotMatch(await tool('learnleaf_subjects').run(ctx, { include_archived: false }), /Archived/);

  assert.match(await tool('learnleaf_projects').run(ctx, {}), /Science fair \(Active, due 2027-01-20, Biology\): 1 open \(1 overdue\), 0 done/);
});

test('adding a task drafts it, saves it keyed by the draft, and a retry adds nothing', async () => {
  const { db, ctx, calls } = fakeLearnleaf();
  const out = await tool('learnleaf_add_task').prepare(ctx, { name: 'Read chapter 4', subject: 'English', due_date: '2026-12-05', due_time: '08:00', notes: 'pp. 40-62', priority: 'High' });
  assert.match(out.summary, /Add to LearnLeaf: "Read chapter 4"\n- Notes: "pp. 40-62"\n- Priority: High\n- Subject: English 101\n- Due date: 2026-12-05\n- Due time: 08:00/);
  assert.equal(calls.filter((c) => c.method !== 'GET').length, 0, 'a draft writes nothing');
  assert.equal(await commitLearnleaf(ctx, out.plan, 'abc123'), 'Added "Read chapter 4" to LearnLeaf.');
  assert.equal(await commitLearnleaf(ctx, out.plan, 'abc123'), 'Added "Read chapter 4" to LearnLeaf.');
  const made = db.tasks.filter((t) => t.taskName === 'Read chapter 4');
  assert.equal(made.length, 1);
  assert.deepEqual(made[0], { taskName: 'Read chapter 4', taskDescription: 'pp. 40-62', taskPriority: 'High', taskSubject: '1700000000002', taskDueDate: '2026-12-05', taskDueTime: '08:00', taskId: 'hive-abc123' });

  const dup = await tool('learnleaf_add_task').prepare(ctx, { name: 'essay draft' });
  assert.match(dup.warnings.join(), /already there: due 2026-12-04 09:00, id 1700000000101/);
  assert.match((await tool('learnleaf_add_task').prepare(ctx, { name: 'X', due_time: '09:00' })).error, /needs a due date/);
  assert.match((await tool('learnleaf_add_task').prepare(ctx, { name: 'X', due_date: '12/05' })).error, /YYYY-MM-DD/);
});

test('changing a task says from and to, and add_note adds a dated line once', async () => {
  const { db, ctx } = fakeLearnleaf();
  const out = await tool('learnleaf_change_task').prepare(ctx, { id: '1700000000100', status: 'Completed', due_date: '', project: 'None', add_note: 'Handed in' });
  assert.match(out.summary, /Change the LearnLeaf task "Lab report":\n- Status: In Progress → Completed\n- Project: Science fair → none\n- Due date: 2026-12-01 → none\n- Add to the notes: "Handed in"/);
  await commitLearnleaf(ctx, out.plan, 'k1');
  await commitLearnleaf(ctx, out.plan, 'k1');
  const t = db.tasks.find((x) => x.taskId === '1700000000100');
  assert.equal(t.taskDescription, 'Cells unit\n\n2026-12-02: Handed in');
  assert.equal(t.taskStatus, 'Completed');
  assert.equal(t.taskProject, 'None');
  assert.equal(t.taskDueDate, '');
  assert.match((await tool('learnleaf_change_task').prepare(ctx, { id: '1700000000100' })).error, /what to change/);
  assert.match((await tool('learnleaf_change_task').prepare(ctx, { id: 'nope' })).error, /No LearnLeaf task/);
});

test('ticking several done, and deleting, name each task; a gone task on retry is fine', async () => {
  const { db, ctx } = fakeLearnleaf();
  const tick = await tool('learnleaf_set_task_status').prepare(ctx, { ids: ['1700000000100', '1700000000101', '1700000000102'] });
  assert.match(tick.summary, /Mark Completed in LearnLeaf:\n- Lab report \(was In Progress\)\n- Essay draft \(was Not Started\)/);
  assert.match(tick.warnings[0], /Already Completed, left alone: Old quiz/);
  assert.equal(await commitLearnleaf(ctx, tick.plan, 'k2'), 'Marked Completed in LearnLeaf: Lab report, Essay draft.');
  assert.ok(db.tasks.every((t) => t.taskStatus === 'Completed'));

  const del = await tool('learnleaf_delete_tasks').prepare(ctx, { ids: ['1700000000102'] });
  assert.match(del.summary, /can't be undone[\s\S]*Old quiz/);
  assert.equal(await commitLearnleaf(ctx, del.plan, 'k3'), 'Deleted from LearnLeaf: Old quiz.');
  assert.equal(await commitLearnleaf(ctx, del.plan, 'k3'), 'Deleted from LearnLeaf: Old quiz.');
  assert.match((await tool('learnleaf_delete_tasks').prepare(ctx, { ids: ['%2e%2e'] })).error, /Not a LearnLeaf task id/);
});

test('subjects and projects: add, rename, archive, link subjects by name', async () => {
  const { db, ctx } = fakeLearnleaf();
  const add = await tool('learnleaf_add_subject').prepare(ctx, { name: 'Chemistry', semester: 'Spring 2027', color: '#AA3300' });
  await commitLearnleaf(ctx, add.plan, 'k4');
  assert.equal(db.subjects.at(-1).subjectId, 'hive-k4');
  assert.match((await tool('learnleaf_add_subject').prepare(ctx, { name: 'X', color: 'red' })).error, /hex color/);

  const arch = await tool('learnleaf_change_subject').prepare(ctx, { subject: 'English 101', status: 'Archived' });
  assert.match(arch.summary, /- Status: Active → Archived/);
  await commitLearnleaf(ctx, arch.plan, 'k5');
  assert.equal(db.subjects[1].subjectStatus, 'Archived');

  const proj = await tool('learnleaf_add_project').prepare(ctx, { name: 'Term paper', subjects: ['English 101', 'Chemistry'], due_date: '2027-03-01' });
  assert.match(proj.summary, /- Subjects: English 101, Chemistry/);
  await commitLearnleaf(ctx, proj.plan, 'k6');
  assert.deepEqual(db.projects.at(-1).projectSubjects, ['1700000000002', 'hive-k4']);

  const ch = await tool('learnleaf_change_project').prepare(ctx, { project: 'science', status: 'Archived', name: 'Science fair 2027' });
  assert.match(ch.summary, /Name: Science fair → Science fair 2027[\s\S]*Status: Active → Archived/);
});

test('a stored plan can only reach LearnLeaf task, subject and project routes', async () => {
  const { ctx } = fakeLearnleaf();
  for (const op of [
    { method: 'DELETE', path: '/api/subjects/1700000000001' },
    { method: 'POST', path: '/api/connections' },
    { method: 'PATCH', path: '/api/tasks/../connections', body: {} },
    { method: 'PATCH', path: '/api/tasks/%2e%2e', body: {} },
    { method: 'GET', path: '/api/tasks' },
  ]) {
    await assert.rejects(commitLearnleaf(ctx, { kind: 'learnleaf', ops: [op], done: 'x' }, 'k'), /does not do in LearnLeaf/);
  }
  await assert.rejects(commitLearnleaf(ctx, { kind: 'learnleaf', ops: [], done: 'x' }, 'k'), /nothing to save/);
});

test('find prefers an id, then an exact name, and asks when it cannot tell', () => {
  const list = [{ id: 'a', n: 'Math', st: 'Active' }, { id: 'b', n: 'Math', st: 'Active' }, { id: 'c', n: 'Mathletes', st: 'Active' }];
  const opts = { id: 'id', name: 'n', status: 'st', what: 'subject' };
  assert.equal(find(list, 'c', opts).item.id, 'c');
  assert.match(find(list, 'math', opts).error, /More than one subject matches "math"/);
  assert.equal(find(list, 'letes', opts).item.id, 'c');
});
