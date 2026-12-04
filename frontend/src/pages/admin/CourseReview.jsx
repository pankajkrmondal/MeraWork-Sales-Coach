import { useEffect, useState } from 'react';
import {
  Alert, App, Button, Card, Collapse, Descriptions, Drawer, Empty, Form, Input, List, Modal, Popconfirm, Select, Space, Spin,
  Table, Tabs, Tag, Tooltip, Typography,
} from 'antd';
import { MinusCircleOutlined, PlusOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import api, { errorMessage } from '../../services/api.js';
import Markdown from '../../components/Markdown.jsx';
import SourceLink from '../../components/SourceLink.jsx';
import { useAdminProduct } from './AdminProduct.jsx';
import AcademyCard from './AcademyCard.jsx';

const MODULE_STATUS = {
  draft: { color: 'gold', label: 'outline draft' },
  outline_approved: { color: 'blue', label: 'outline approved' },
  published: { color: 'green', label: 'published' },
};
const LESSON_STATUS = { planned: 'default', draft: 'gold', approved: 'green' };

/** Polls a queued generation job until it finishes, then refreshes the course. */
function useJobWatcher(productId) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [job, setJob] = useState(null); // { id, label }
  const { data } = useQuery({
    queryKey: ['job', job?.id],
    queryFn: () => api.get(`/admin/jobs/${job.id}`).then((r) => r.data.job),
    enabled: !!job,
    refetchInterval: 4000,
  });
  useEffect(() => {
    if (!job || !data) return;
    if (data.state === 'completed') {
      message.success(`${job.label}: done`);
      setJob(null);
      queryClient.invalidateQueries({ queryKey: ['course', productId] });
    } else if (data.state === 'failed') {
      message.error(`${job.label} failed: ${data.error}`);
      setJob(null);
      queryClient.invalidateQueries({ queryKey: ['course', productId] });
    }
  }, [data, job, message, productId, queryClient]);
  return { job, state: data?.state, watch: (id, label) => setJob({ id, label }) };
}

// ── Lesson revisions (published modules) ──────────────────────────────

/** Lines only in the live text (removed) and only in the revision (added). */
function lineChanges(live, next) {
  const a = String(live || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const b = String(next || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const inA = new Set(a);
  const inB = new Set(b);
  return { removed: a.filter((l) => !inB.has(l)), added: b.filter((l) => !inA.has(l)) };
}

const REVISION_COST_NOTE = 'One Opus lesson call, about $0.10';

/**
 * A published lesson stays live for learners while its revision is drafted.
 * Approving puts the revision live and sends the lesson's questions back for a re-check.
 */
function RevisionPanel({ lesson, productId, onJob, busy }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm();
  const [note, setNote] = useState('');
  const revision = lesson.revisions?.[0] || null;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['course', productId] });
  const fail = (err) => { message.error(errorMessage(err)); refresh(); };

  const start = useMutation({
    mutationFn: (origin) => api.post(`/admin/lessons/${lesson.id}/revisions`, { origin, note: note || undefined }),
    onSuccess: (r, origin) => {
      if (origin === 'ai' && r.data.jobId) onJob(r.data.jobId, `Rewriting "${lesson.title}"`);
      else message.success('Draft revision started from the live text');
      refresh();
    },
    onError: fail,
  });
  const save = useMutation({
    mutationFn: (values) => api.patch(`/admin/lesson-revisions/${revision.id}`, values),
    onSuccess: () => { message.success('Revision saved (learners still see the live lesson)'); refresh(); },
    onError: fail,
  });
  const approve = useMutation({
    mutationFn: () => api.post(`/admin/lesson-revisions/${revision.id}/approve`),
    onSuccess: (r) => {
      const n = r.data.questionsToRecheck;
      message.success(`Revision is live.${n ? ` ${n} question(s) of this lesson left the quiz for a re-check.` : ''}`);
      refresh();
      queryClient.invalidateQueries({ queryKey: ['questions'] });
    },
    onError: fail,
  });
  const reject = useMutation({
    mutationFn: () => api.post(`/admin/lesson-revisions/${revision.id}/reject`),
    onSuccess: () => { message.success('Revision rejected; the live lesson is unchanged'); refresh(); },
    onError: fail,
  });
  const recheck = useMutation({
    mutationFn: () => api.post(`/admin/lessons/${lesson.id}/questions/recheck`),
    onSuccess: (r) => {
      message.success(`${r.data.checked} checked, ${r.data.flagged} flagged. Approve the checked ones under "Quiz questions".`);
      queryClient.invalidateQueries({ queryKey: ['questions'] });
    },
    onError: (err) => message.error(errorMessage(err)),
  });

  const recheckButton = (
    <Popconfirm title="Check this lesson's waiting questions against its live text? (Tier 1, about $0.001)" onConfirm={() => recheck.mutate()}>
      <Button size="small" loading={recheck.isPending}>Re-check this lesson&apos;s questions</Button>
    </Popconfirm>
  );

  if (!revision) {
    return (
      <Space direction="vertical" style={{ width: '100%' }}>
        <Alert
          type="info"
          showIcon
          message="This module is published. Changes go into a draft revision; learners keep the live text until a SuperAdmin approves it."
        />
        <Input.TextArea
          autoSize={{ minRows: 2 }}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Why it changes, e.g. 'the price page changed', 'add the new Linux agent'. Used as the writer's note for an AI rewrite."
        />
        <Space wrap>
          <Button loading={start.isPending && start.variables === 'copy'} onClick={() => start.mutate('copy')}>Start a hand edit</Button>
          <Popconfirm title={`Rewrite from the lesson's pages as they are now? ${REVISION_COST_NOTE}.`} onConfirm={() => start.mutate('ai')}>
            <Button disabled={busy} loading={start.isPending && start.variables === 'ai'}>Rewrite with AI</Button>
          </Popconfirm>
          {recheckButton}
        </Space>
      </Space>
    );
  }

  const running = revision.ai_status === 'running';
  const changes = lineChanges(lesson.content_md, revision.content_md);
  return (
    <Space direction="vertical" style={{ width: '100%' }} size="middle">
      {running && <Alert type="info" showIcon message="The AI is rewriting this lesson. This takes one to two minutes." />}
      {revision.ai_status === 'failed' && (
        <Alert type="error" showIcon message="The AI rewrite did not finish" description={`${revision.error || ''} The draft keeps the live text; edit it by hand or try again.`} />
      )}
      {(revision.warnings || []).map((w) => <Alert key={w} type="warning" showIcon message={w} />)}
      <Descriptions size="small" column={1} bordered>
        <Descriptions.Item label="Started">{new Date(revision.created_at).toLocaleString()} · {revision.origin === 'ai' ? 'AI rewrite' : 'hand edit'}</Descriptions.Item>
        {revision.note && <Descriptions.Item label="Note">{revision.note}</Descriptions.Item>}
        {revision.model && revision.origin === 'ai' && <Descriptions.Item label="Generated by">{revision.model} · {revision.prompt_version}</Descriptions.Item>}
        <Descriptions.Item label="Changes">
          {changes.added.length + changes.removed.length === 0
            ? <Typography.Text type="secondary">No text changes yet{JSON.stringify(revision.key_points) !== JSON.stringify(lesson.key_points) ? ' (key points changed)' : ''}.</Typography.Text>
            : (
              <div style={{ maxHeight: 220, overflow: 'auto', fontSize: 12 }}>
                {changes.removed.map((l) => <div key={`-${l}`} style={{ color: '#cf1322' }}>− {l}</div>)}
                {changes.added.map((l) => <div key={`+${l}`} style={{ color: '#389e0d' }}>+ {l}</div>)}
              </div>
            )}
        </Descriptions.Item>
      </Descriptions>
      <Form
        key={`${revision.id}-${revision.updated_at}`}
        form={form}
        layout="vertical"
        disabled={running}
        initialValues={{ content_md: revision.content_md, key_points: revision.key_points }}
        onFinish={(values) => save.mutate(values)}
      >
        <Form.Item name="content_md" label="Revised content (Markdown)" rules={[{ required: true, min: 20 }]}>
          <Input.TextArea autoSize={{ minRows: 12, maxRows: 26 }} style={{ fontFamily: 'monospace' }} />
        </Form.Item>
        <Form.Item name="key_points" label="Key points"><Select mode="tags" /></Form.Item>
        <Space wrap>
          <Button htmlType="submit" loading={save.isPending}>Save draft</Button>
          <Popconfirm
            title="Put this revision live?"
            description="Learners see the new text at once. This lesson's quiz questions leave the quiz until they are re-checked and approved again."
            onConfirm={() => approve.mutate()}
          >
            <Button type="primary" disabled={running} loading={approve.isPending}>Approve and publish</Button>
          </Popconfirm>
          <Popconfirm title={`Rewrite this draft with AI? ${REVISION_COST_NOTE}. Hand edits in the draft are replaced.`} onConfirm={() => start.mutate('ai')}>
            <Button disabled={busy || running}>Rewrite with AI</Button>
          </Popconfirm>
          <Popconfirm title="Reject this revision? The live lesson stays as it is." onConfirm={() => reject.mutate()}>
            <Button danger disabled={running} loading={reject.isPending}>Reject</Button>
          </Popconfirm>
          {recheckButton}
        </Space>
      </Form>
      <Card size="small" title="Preview of the revision">
        <Markdown>{revision.content_md}</Markdown>
      </Card>
    </Space>
  );
}

// ── Lesson drawer: preview and edit ───────────────────────────────────

function LessonDrawer({ lesson, moduleStatus, onClose, productId, onJob, busy, initialTab = 'preview' }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm();
  const save = useMutation({
    mutationFn: (values) => api.patch(`/admin/lessons/${lesson.id}`, values),
    onSuccess: () => {
      message.success('Lesson saved as draft');
      queryClient.invalidateQueries({ queryKey: ['course', productId] });
      onClose();
    },
    onError: (err) => message.error(errorMessage(err)),
  });
  if (!lesson) return null;
  const editable = moduleStatus !== 'published';
  const warnings = lesson.plan?.warnings || [];

  return (
    <Drawer open width={860} title={`${lesson.sort_order}. ${lesson.title}`} onClose={onClose} destroyOnHidden>
      <Tabs
        defaultActiveKey={initialTab}
        items={[
          {
            key: 'preview',
            label: 'Preview',
            children: (
              <Space direction="vertical" style={{ width: '100%' }} size="middle">
                {warnings.map((w) => <Alert key={w} type="warning" showIcon message={w} />)}
                <Typography.Text type="secondary">Focus: {lesson.focus}</Typography.Text>
                {lesson.content_md ? <Markdown>{lesson.content_md}</Markdown> : <Empty description="Not written yet" />}
                {lesson.key_points?.length > 0 && (
                  <List size="small" bordered header={<b>Key points</b>} dataSource={lesson.key_points} renderItem={(k) => <List.Item>{k}</List.Item>} />
                )}
                <Descriptions size="small" column={1} bordered>
                  <Descriptions.Item label="Sources">
                    {(lesson.source_refs?.length ? lesson.source_refs.map((r) => r.url) : lesson.plan?.source_urls || []).map((u) => (
                      <div key={u}><SourceLink url={u} /></div>
                    ))}
                    {lesson.plan?.objection_categories?.length > 0 && <div>Objection library: {lesson.plan.objection_categories.join(', ')}</div>}
                  </Descriptions.Item>
                  {lesson.model && <Descriptions.Item label="Generated by">{lesson.model} · {lesson.prompt_version}</Descriptions.Item>}
                </Descriptions>
              </Space>
            ),
          },
          {
            key: 'edit',
            label: 'Edit',
            disabled: !editable,
            children: (
              <Form
                form={form}
                layout="vertical"
                initialValues={{ title: lesson.title, focus: lesson.focus, content_md: lesson.content_md, key_points: lesson.key_points }}
                onFinish={(values) => {
                  // Send only what changed, so a plan edit does not touch the content
                  const changed = Object.fromEntries(
                    Object.entries(values).filter(([k, v]) => JSON.stringify(v ?? '') !== JSON.stringify(lesson[k] ?? '') && !(k === 'content_md' && !v)),
                  );
                  if (!Object.keys(changed).length) return onClose();
                  save.mutate(changed);
                }}
              >
                <Form.Item name="title" label="Title" rules={[{ required: true, min: 2 }]}><Input /></Form.Item>
                <Form.Item name="focus" label="Focus (used when the lesson is written or regenerated)"><Input.TextArea autoSize={{ minRows: 2 }} /></Form.Item>
                <Form.Item name="content_md" label="Content (Markdown)"><Input.TextArea autoSize={{ minRows: 14, maxRows: 30 }} style={{ fontFamily: 'monospace' }} /></Form.Item>
                <Form.Item name="key_points" label="Key points"><Select mode="tags" /></Form.Item>
                <Button type="primary" htmlType="submit" loading={save.isPending}>Save</Button>
              </Form>
            ),
          },
          ...(!editable && lesson.status === 'approved'
            ? [{
                key: 'revision',
                label: lesson.revisions?.length ? 'Revision (draft)' : 'Revise',
                children: <RevisionPanel lesson={lesson} productId={productId} onJob={onJob} busy={busy} />,
              }]
            : []),
        ]}
      />
    </Drawer>
  );
}

// ── Module outline editor ─────────────────────────────────────────────

function ModuleEditModal({ module, onClose, productId }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm();
  const save = useMutation({
    mutationFn: (values) => api.patch(`/admin/modules/${module.id}`, values),
    onSuccess: () => {
      message.success('Module saved');
      queryClient.invalidateQueries({ queryKey: ['course', productId] });
      onClose();
    },
    onError: (err) => message.error(errorMessage(err)),
  });
  if (!module) return null;
  return (
    <Modal open title={`Edit module ${module.sort_order}`} width={760} onCancel={onClose} onOk={() => form.submit()} okText="Save" confirmLoading={save.isPending} destroyOnHidden>
      <Form
        form={form}
        layout="vertical"
        initialValues={{ title: module.title, summary: module.outline?.summary, objectives: module.outline?.objectives, concepts: module.outline?.concepts }}
        onFinish={(v) => save.mutate(v)}
      >
        <Form.Item name="title" label="Title" rules={[{ required: true, min: 2 }]}><Input /></Form.Item>
        <Form.Item name="summary" label="Summary"><Input.TextArea autoSize={{ minRows: 2 }} /></Form.Item>
        <Form.Item name="objectives" label="Objectives"><Select mode="tags" /></Form.Item>
        <Typography.Text strong>Concepts (quiz questions are written per concept)</Typography.Text>
        <Form.List name="concepts">
          {(fields, { add, remove }) => (
            <>
              {fields.map(({ key, name }) => (
                <Space key={key} align="start" style={{ display: 'flex', marginTop: 8 }}>
                  <Form.Item name={[name, 'id']} hidden><Input /></Form.Item>
                  <Form.Item name={[name, 'name']} rules={[{ required: true, min: 2 }]} style={{ width: 220, marginBottom: 0 }}><Input placeholder="Name" /></Form.Item>
                  <Form.Item name={[name, 'description']} style={{ width: 420, marginBottom: 0 }}><Input placeholder="One sentence" /></Form.Item>
                  <MinusCircleOutlined onClick={() => remove(name)} style={{ marginTop: 8 }} />
                </Space>
              ))}
              <Button type="dashed" onClick={() => add()} icon={<PlusOutlined />} style={{ marginTop: 8 }}>Add concept</Button>
            </>
          )}
        </Form.List>
      </Form>
    </Modal>
  );
}

// ── Question pool (doc 09 steps 4.1–4.2) ──────────────────────────────

const QUESTION_STATUS = { unverified: 'default', checked: 'blue', flagged: 'orange', verified: 'green', retired: 'default' };

function QuestionEditModal({ question, concepts, onClose, onSaved }) {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const save = useMutation({
    mutationFn: (v) => api.patch(`/admin/questions/${question.id}`, v),
    onSuccess: () => { message.success('Saved as checked. Approve it when ready.'); onSaved(); onClose(); },
    onError: (err) => message.error(errorMessage(err)),
  });
  return (
    <Modal open title="Edit question" width={720} onCancel={onClose} onOk={() => form.submit()} okText="Save" confirmLoading={save.isPending} destroyOnHidden>
      {question.check_notes && <Alert type="warning" showIcon message={question.check_notes} style={{ marginBottom: 12 }} />}
      <Form form={form} layout="vertical" initialValues={question} onFinish={(v) => save.mutate(v)}>
        <Form.Item name="stem" label="Question" rules={[{ required: true, min: 15 }]}><Input.TextArea autoSize={{ minRows: 2 }} /></Form.Item>
        <Form.List name="options">
          {(fields) => fields.map(({ key, name }) => (
            <Form.Item key={key} name={name} label={`Option ${String.fromCharCode(65 + name)}`} rules={[{ required: true }]}><Input /></Form.Item>
          ))}
        </Form.List>
        <Form.Item name="correct_option_text" label="Correct answer (must match one option exactly)" rules={[{ required: true }]}><Input /></Form.Item>
        <Form.Item name="explanation" label="Explanation" rules={[{ required: true, min: 5 }]}><Input.TextArea autoSize={{ minRows: 2 }} /></Form.Item>
        <Space>
          <Form.Item name="concept_id" label="Concept"><Select style={{ width: 320 }} options={concepts.map((c) => ({ value: c.id, label: `${c.id} ${c.name}` }))} /></Form.Item>
          <Form.Item name="difficulty" label="Difficulty"><Select style={{ width: 120 }} options={['easy', 'medium', 'hard'].map((d) => ({ value: d, label: d }))} /></Form.Item>
        </Space>
      </Form>
    </Modal>
  );
}

function QuestionsPanel({ module, onJob, busy }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState('flagged');
  const [editing, setEditing] = useState(null);
  const key = ['questions', module.id, status];
  const { data, isLoading } = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/admin/modules/${module.id}/questions`, { params: status ? { status } : {} }).then((r) => r.data),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['questions', module.id] });
  const fail = (err) => message.error(errorMessage(err));
  const build = useMutation({ mutationFn: () => api.post(`/admin/modules/${module.id}/questions/build`), onSuccess: (r) => onJob(r.data.jobId, `Writing questions for "${module.title}"`), onError: fail });
  const approveAll = useMutation({
    mutationFn: () => api.post(`/admin/modules/${module.id}/questions/approve`),
    onSuccess: (r) => { message.success(`${r.data.approved} questions approved and live`); refresh(); queryClient.invalidateQueries({ queryKey: ['course'] }); },
    onError: fail,
  });
  const setOne = useMutation({ mutationFn: ({ id, s }) => api.post(`/admin/questions/${id}/status`, { status: s }), onSuccess: refresh, onError: fail });
  const counts = data?.counts || {};
  const concepts = module.outline?.concepts || [];
  const conceptName = (id) => concepts.find((c) => c.id === id)?.name || id;

  return (
    <Card size="small" title="Quiz questions" style={{ marginTop: 8 }}>
      <Space wrap style={{ marginBottom: 8 }}>
        {['flagged', 'checked', 'verified', 'unverified', 'retired'].map((s) => (
          <Tag key={s} color={QUESTION_STATUS[s]} style={{ cursor: 'pointer', fontWeight: status === s ? 700 : 400 }} onClick={() => setStatus(s)}>
            {s} {counts[s] || 0}
          </Tag>
        ))}
        <Tag style={{ cursor: 'pointer', fontWeight: status ? 400 : 700 }} onClick={() => setStatus(undefined)}>all</Tag>
        <Popconfirm title="Write questions for lessons that do not have enough yet (about $0.20 per module)?" onConfirm={() => build.mutate()}>
          <Button size="small" disabled={busy} loading={build.isPending}>Write questions</Button>
        </Popconfirm>
        {(counts.checked || 0) > 0 && (
          <Popconfirm title={`Approve all ${counts.checked} checked questions? They go live in the quiz.`} onConfirm={() => approveAll.mutate()}>
            <Button size="small" type="primary" loading={approveAll.isPending}>Approve {counts.checked} checked</Button>
          </Popconfirm>
        )}
      </Space>
      <Table
        rowKey="id"
        size="small"
        loading={isLoading}
        dataSource={data?.questions || []}
        pagination={{ pageSize: 10, showSizeChanger: false }}
        expandable={{
          expandedRowRender: (q) => (
            <Space direction="vertical" size={2}>
              {q.options.map((o) => <Typography.Text key={o} type={o === q.correct_option_text ? 'success' : undefined} strong={o === q.correct_option_text}>{o === q.correct_option_text ? '✓ ' : '• '}{o}</Typography.Text>)}
              <Typography.Text type="secondary">{q.explanation}</Typography.Text>
            </Space>
          ),
        }}
        columns={[
          { title: 'Question', dataIndex: 'stem', render: (s, q) => <>{s}{q.check_notes && <div><Typography.Text type="warning" style={{ fontSize: 12 }}>{q.check_notes}</Typography.Text></div>}</> },
          { title: 'Concept', dataIndex: 'concept_id', width: 170, render: (c) => <Tooltip title={conceptName(c)}><Tag>{c}</Tag></Tooltip> },
          { title: 'Type', dataIndex: 'type', width: 110, render: (t, q) => <>{t.replace('_', ' ')}<div><Typography.Text type="secondary" style={{ fontSize: 12 }}>{q.difficulty}</Typography.Text></div></> },
          { title: 'Status', dataIndex: 'status', width: 90, render: (s) => <Tag color={QUESTION_STATUS[s]}>{s}</Tag> },
          {
            title: '',
            width: 190,
            render: (_, q) => q.status !== 'retired' && (
              <Space size={4}>
                {q.status === 'checked' && <Button size="small" type="primary" onClick={() => setOne.mutate({ id: q.id, s: 'verified' })}>Approve</Button>}
                <Button size="small" onClick={() => setEditing(q)}>Edit</Button>
                <Popconfirm title="Retire this question?" onConfirm={() => setOne.mutate({ id: q.id, s: 'retired' })}><Button size="small" danger>Retire</Button></Popconfirm>
              </Space>
            ),
          },
        ]}
      />
      {editing && <QuestionEditModal question={editing} concepts={concepts} onClose={() => setEditing(null)} onSaved={refresh} />}
    </Card>
  );
}

// ── One module panel ──────────────────────────────────────────────────

function RevisionTag({ revision }) {
  if (revision.ai_status === 'running') return <Tag color="processing">rewriting…</Tag>;
  if (revision.ai_status === 'failed') return <Tooltip title={revision.error}><Tag color="red">rewrite failed</Tag></Tooltip>;
  return <Tooltip title={revision.note || 'Learners still see the live lesson'}><Tag color="purple">revision draft</Tag></Tooltip>;
}

function ModulePanel({ module, productId, onJob, busy, onOpenLesson, onEditModule }) {
  const { message, modal } = App.useApp();
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['course', productId] });
  const fail = (err) => message.error(errorMessage(err));

  const writeLessons = useMutation({
    mutationFn: () => api.post(`/admin/modules/${module.id}/write-lessons`),
    onSuccess: (r) => onJob(r.data.jobId, `Writing lessons for "${module.title}"`),
    onError: fail,
  });
  const publish = useMutation({
    mutationFn: () => api.post(`/admin/modules/${module.id}/publish`),
    onSuccess: (r) => { message.success(`Published (${r.data.chunksPublished} source chunks published)`); refresh(); },
    onError: fail,
  });
  const remove = useMutation({ mutationFn: () => api.delete(`/admin/modules/${module.id}`), onSuccess: refresh, onError: fail });
  const approve = useMutation({
    mutationFn: (id) => api.post(`/admin/lessons/${id}/approve`),
    onSuccess: () => { message.success('Lesson approved'); refresh(); },
    onError: fail,
  });
  const regenerate = useMutation({
    mutationFn: ({ id, note }) => api.post(`/admin/lessons/${id}/regenerate`, { note }),
    onSuccess: (r, { title }) => onJob(r.data.jobId, `Regenerating "${title}"`),
    onError: fail,
  });

  const askRegenerate = (lesson) => {
    let note = '';
    modal.confirm({
      title: `Regenerate "${lesson.title}"?`,
      content: (
        <Input.TextArea autoSize={{ minRows: 3 }} placeholder="Optional note for the writer, e.g. 'shorter', 'add the Linux install facts'" onChange={(e) => { note = e.target.value; }} />
      ),
      okText: 'Regenerate',
      onOk: () => regenerate.mutate({ id: lesson.id, note, title: lesson.title }),
    });
  };

  const o = module.outline || {};
  const editable = module.status !== 'published';
  const canWrite = module.status === 'outline_approved';

  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      {(o.warnings || []).map((w) => <Alert key={w} type="warning" showIcon message={w} />)}
      <Typography.Paragraph style={{ marginBottom: 4 }}>{o.summary}</Typography.Paragraph>
      <Descriptions size="small" column={1} bordered>
        <Descriptions.Item label="Objectives">{(o.objectives || []).map((x) => <div key={x}>• {x}</div>)}</Descriptions.Item>
        <Descriptions.Item label="Concepts">
          {(o.concepts || []).map((c) => <div key={c.id}><Tag>{c.id}</Tag><b>{c.name}</b> — {c.description}</div>)}
        </Descriptions.Item>
        {o.segment_tags?.length > 0 && <Descriptions.Item label="Segments">{o.segment_tags.map((t) => <Tag key={t}>{t}</Tag>)}</Descriptions.Item>}
      </Descriptions>
      <Table
        rowKey="id"
        size="small"
        pagination={false}
        dataSource={module.lessons}
        columns={[
          { title: '#', dataIndex: 'sort_order', width: 40 },
          { title: 'Lesson', dataIndex: 'title', render: (t, l) => <a onClick={() => onOpenLesson(l, module.status)}>{t}</a> },
          { title: 'Focus', dataIndex: 'focus', ellipsis: true },
          {
            title: 'Material',
            width: 140,
            render: (_, l) => (
              <Tooltip title={[...(l.plan?.source_urls || []), ...(l.plan?.objection_categories || []).map((c) => `objections: ${c}`)].join('\n')}>
                {l.plan?.source_urls?.length || 0} pages{l.plan?.objection_categories?.length ? ' + objections' : ''}
              </Tooltip>
            ),
          },
          {
            title: 'Status',
            width: 110,
            render: (_, l) => (
              <Space size={4} wrap>
                <Tag color={LESSON_STATUS[l.status]}>{l.status}</Tag>
                {l.plan?.warnings?.length > 0 && <Tooltip title={l.plan.warnings.join('\n')}><Tag color="orange">!</Tag></Tooltip>}
                {l.revisions?.[0] && <RevisionTag revision={l.revisions[0]} />}
              </Space>
            ),
          },
          {
            title: '',
            width: 200,
            render: (_, l) => (
              <Space size={4}>
                {l.status === 'draft' && editable && (
                  <Button size="small" type="primary" loading={approve.isPending && approve.variables === l.id} onClick={() => approve.mutate(l.id)}>Approve</Button>
                )}
                {canWrite && l.status !== 'planned' && (
                  <Button size="small" disabled={busy} onClick={() => askRegenerate(l)}>Regenerate</Button>
                )}
                {module.status === 'published' && l.status === 'approved' && (
                  <Button size="small" onClick={() => onOpenLesson(l, module.status, 'revision')}>{l.revisions?.length ? 'Open revision' : 'Revise'}</Button>
                )}
              </Space>
            ),
          },
        ]}
      />
      <Space>
        {editable && <Button onClick={() => onEditModule(module)}>Edit module</Button>}
        {module.status === 'draft' && (
          <Popconfirm title="Delete this module and its lessons?" onConfirm={() => remove.mutate()}>
            <Button danger>Delete module</Button>
          </Popconfirm>
        )}
        {canWrite && (
          <Button disabled={busy || module.lessons.every((l) => l.status === 'approved')} loading={writeLessons.isPending} onClick={() => writeLessons.mutate()}>
            Write unapproved lessons
          </Button>
        )}
        {canWrite && (
          <Button type="primary" disabled={!module.lessons.length || module.lessons.some((l) => l.status !== 'approved')} loading={publish.isPending} onClick={() => publish.mutate()}>
            Publish module
          </Button>
        )}
      </Space>
      {module.status === 'published' && <QuestionsPanel module={module} onJob={onJob} busy={busy} />}
    </Space>
  );
}

// ── Course screen ─────────────────────────────────────────────────────

/** Course authoring review (doc 09 phase 2). Learners see only published modules. */
export default function CourseReview() {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const { productId } = useAdminProduct();
  const { data: program, isLoading } = useQuery({
    queryKey: ['course', productId],
    queryFn: () => api.get(`/admin/products/${productId}/course`).then((r) => r.data.program),
    enabled: !!productId,
  });
  const { job, state, watch } = useJobWatcher(productId);
  const [lesson, setLesson] = useState(null); // { lesson, moduleStatus }
  const [editModule, setEditModule] = useState(null);
  const [academyRunning, setAcademyRunning] = useState(false);

  const generate = useMutation({
    mutationFn: () => api.post(`/admin/programs/${program.id}/outline/generate`),
    onSuccess: (r) => watch(r.data.jobId, 'Course outline'),
    onError: (err) => message.error(errorMessage(err)),
  });
  const approveOutline = useMutation({
    mutationFn: () => api.post(`/admin/programs/${program.id}/outline/approve`),
    onSuccess: (r) => {
      message.success(`Outline approved: ${r.data.modules} modules, ${r.data.chunks} source chunks mapped`);
      queryClient.invalidateQueries({ queryKey: ['course', productId] });
    },
    onError: (err) => message.error(errorMessage(err)),
  });

  if (isLoading || !program) return <Spin />;
  const modules = program.modules;
  const drafts = modules.filter((m) => m.status === 'draft').length;
  const lessons = modules.flatMap((m) => m.lessons);
  const count = (s) => lessons.filter((l) => l.status === s).length;
  const busy = !!job || academyRunning;

  // Keep the open drawer in sync with refreshed data
  const openLesson = lesson && modules.flatMap((m) => m.lessons).find((l) => l.id === lesson.lesson.id);

  return (
    <>
      <AcademyCard programId={program.id} productId={productId} busy={!!job} onRunningChange={setAcademyRunning} />
      <Space direction="vertical" style={{ width: '100%', marginBottom: 12 }}>
        <Space wrap>
          <Typography.Title level={5} style={{ margin: 0 }}>{program.name}</Typography.Title>
          <Tag>{modules.length} modules</Tag>
          <Tag>{lessons.length} lessons: {count('planned')} planned, {count('draft')} draft, {count('approved')} approved</Tag>
          <Tag color="green">{modules.filter((m) => m.status === 'published').length} published</Tag>
        </Space>
        <Space wrap>
          {(modules.length === 0 || drafts === modules.length) && (
            <Popconfirm
              title={modules.length ? 'Replace the draft outline with a new one? (about $0.30)' : 'Generate the outline? (about $0.30)'}
              onConfirm={() => generate.mutate()}
            >
              <Button disabled={busy} loading={generate.isPending}>{modules.length ? 'Regenerate outline' : 'Generate outline'}</Button>
            </Popconfirm>
          )}
          {drafts > 0 && (
            <Popconfirm title={`Approve the outline (${drafts} modules)? Lessons can then be written.`} onConfirm={() => approveOutline.mutate()}>
              <Button type="primary" loading={approveOutline.isPending}>Approve outline</Button>
            </Popconfirm>
          )}
          {job && <Alert type="info" showIcon message={`${job.label}: ${state || 'queued'}…`} style={{ padding: '2px 12px' }} />}
        </Space>
      </Space>

      {modules.length === 0 ? (
        <Empty description="No outline yet" />
      ) : (
        <Collapse
          items={modules.map((m) => ({
            key: m.id,
            label: (
              <Space wrap>
                <b>{m.sort_order}. {m.title}</b>
                <Tag>{m.kind}</Tag>
                <Tag color={MODULE_STATUS[m.status]?.color}>{MODULE_STATUS[m.status]?.label || m.status}</Tag>
                <Typography.Text type="secondary">
                  {m.lessons.filter((l) => l.status === 'approved').length}/{m.lessons.length} lessons approved
                </Typography.Text>
                {m.outline?.warnings?.length > 0 && <Tag color="orange">{m.outline.warnings.length} warning(s)</Tag>}
              </Space>
            ),
            children: (
              <ModulePanel
                module={m}
                productId={productId}
                busy={busy}
                onJob={watch}
                onOpenLesson={(l, moduleStatus, tab = 'preview') => setLesson({ lesson: l, moduleStatus, tab })}
                onEditModule={setEditModule}
              />
            ),
          }))}
        />
      )}

      {openLesson && (
        <LessonDrawer
          lesson={openLesson}
          moduleStatus={lesson.moduleStatus}
          initialTab={lesson.tab}
          productId={productId}
          onJob={watch}
          busy={busy}
          onClose={() => setLesson(null)}
        />
      )}
      {editModule && <ModuleEditModal module={editModule} productId={productId} onClose={() => setEditModule(null)} />}
    </>
  );
}
