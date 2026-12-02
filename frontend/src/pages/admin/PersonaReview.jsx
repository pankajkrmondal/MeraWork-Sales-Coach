import { useEffect, useState } from 'react';
import {
  Alert, App, Button, Card, Descriptions, Form, Input, InputNumber, List, Modal, Popconfirm, Select, Space, Switch, Table, Tabs, Tag, Typography,
} from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import dayjs from 'dayjs';
import api, { errorMessage } from '../../services/api.js';

const STATUS_COLOR = { draft: 'gold', approved: 'green', retired: 'default', auto: 'blue' };
const STATUS_HELP = { auto: 'learner practice buyer' };
const DIMENSIONS = [
  ['role', 'Role'], ['industry', 'Industry'], ['size', 'Company size'], ['team', 'Team setup'], ['need', 'Main need'],
];

/** Everything the AI buyer works from, for the reviewer. */
function CardDetail({ persona }) {
  const c = persona.card || {};
  const list = (title, items) => (items?.length ? (
    <List size="small" header={<b>{title}</b>} dataSource={items} renderItem={(x) => <List.Item>{x}</List.Item>} />
  ) : null);
  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      <Descriptions size="small" column={1} bordered>
        <Descriptions.Item label="Shown to the learner">{c.scenario_brief}</Descriptions.Item>
        <Descriptions.Item label="Company">{c.company?.name}: {c.company?.about} ({c.company?.employees} employees; {c.company?.team_setup})</Descriptions.Item>
        <Descriptions.Item label="Situation">{c.situation}</Descriptions.Item>
        <Descriptions.Item label="Works today with">{c.current_tools}</Descriptions.Item>
        <Descriptions.Item label="Budget and process">{c.budget_and_process}</Descriptions.Item>
        <Descriptions.Item label="Personality">{c.personality}</Descriptions.Item>
        <Descriptions.Item label="Next step only when">{c.next_step_conditions}</Descriptions.Item>
      </Descriptions>
      {list('Pains', c.pains)}
      {list('Goals', c.goals)}
      {list('Success measures', c.success_measures)}
      {list('Facts shared only when asked', c.company_facts)}
      <List
        size="small"
        header={<b>Hidden objections (never shown to the learner)</b>}
        dataSource={c.hidden_objections || []}
        renderItem={(o) => (
          <List.Item>
            <Space direction="vertical" size={2}>
              <span><Tag>{o.library?.category || o.objection_id}</Tag><b>“{o.raise_as}”</b></span>
              <Typography.Text type="secondary">When: {o.when}</Typography.Text>
              <Typography.Text type="secondary">Satisfied when: {o.satisfied_when}</Typography.Text>
              {o.library && <Typography.Text type="secondary">Library answer: {o.library.response}</Typography.Text>}
            </Space>
          </List.Item>
        )}
      />
      <Typography.Text type="secondary">{persona.model} · {persona.prompt_version}</Typography.Text>
    </Space>
  );
}

function BuildModal({ open, onClose, productId, options }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm();
  const build = useMutation({
    mutationFn: (values) => api.post(`/admin/products/${productId}/personas`, values, { timeout: 300_000 }).then((r) => r.data),
    onSuccess: (d) => {
      message.success(`${d.persona.name} built as a draft ($${Number(d.costUsd).toFixed(3)}). Review and approve it.`);
      queryClient.invalidateQueries({ queryKey: ['admin-personas', productId] });
      form.resetFields();
      onClose();
    },
    onError: (err) => message.error(errorMessage(err)),
  });
  return (
    <Modal
      open={open}
      title="Build a buyer persona"
      okText="Build (Tier 3, about $0.12)"
      onOk={() => form.submit()}
      confirmLoading={build.isPending}
      onCancel={onClose}
      destroyOnHidden
    >
      <Typography.Paragraph type="secondary">
        The card is written from the approved segment profiles you pick and 3–5 approved objection-library items. It is saved as a draft.
      </Typography.Paragraph>
      <Form form={form} layout="vertical" initialValues={{ is_certification: false }} onFinish={(v) => build.mutate(v)}>
        {DIMENSIONS.map(([key, label]) => (
          <Form.Item key={key} name={key} label={label} rules={key === 'role' ? [{ required: true }] : []}>
            <Select allowClear={key !== 'role'} placeholder={key === 'role' ? 'Choose' : 'Any'} options={(options[key] || []).map((v) => ({ value: v, label: v }))} />
          </Form.Item>
        ))}
        <Form.Item name="employees" label="Employees" extra="Default: 100 for SMBs, 1,000 for Enterprise, otherwise 300">
          <InputNumber min={2} max={200000} style={{ width: 160 }} />
        </Form.Item>
        <Form.Item name="is_certification" label="Certification buyer" valuePropName="checked">
          <Switch />
        </Form.Item>
        <Form.Item name="note" label="Note to the writer (optional)">
          <Input.TextArea autoSize={{ minRows: 2 }} placeholder="e.g. make the buyer sceptical about employee privacy" />
        </Form.Item>
      </Form>
      {build.isPending && <Alert type="info" showIcon message="Writing the persona card, this takes about a minute…" />}
    </Modal>
  );
}

function EditModal({ persona, onClose, productId }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [json, setJson] = useState('');
  const [cert, setCert] = useState(false);
  useEffect(() => {
    if (persona) {
      setJson(JSON.stringify(persona.card, null, 2));
      setCert(persona.is_certification);
    }
  }, [persona]);
  const save = useMutation({
    mutationFn: () => api.patch(`/admin/personas/${persona.id}`, { card: JSON.parse(json), is_certification: cert }),
    onSuccess: () => {
      message.success('Saved as draft. Approve it when ready.');
      queryClient.invalidateQueries({ queryKey: ['admin-personas', productId] });
      onClose();
    },
    onError: (err) => message.error(err instanceof SyntaxError ? `The card is not valid JSON: ${err.message}` : errorMessage(err)),
  });
  return (
    <Modal open={!!persona} title={`Edit ${persona?.name || ''}`} width={860} okText="Save" onOk={() => save.mutate()} confirmLoading={save.isPending} onCancel={onClose} destroyOnHidden>
      <Space style={{ marginBottom: 8 }}>
        <Switch checked={cert} onChange={setCert} />
        <Typography.Text>Certification buyer</Typography.Text>
      </Space>
      <Input.TextArea value={json} onChange={(e) => setJson(e.target.value)} autoSize={{ minRows: 18, maxRows: 30 }} style={{ fontFamily: 'monospace', fontSize: 12 }} />
      <Typography.Text type="secondary">Keep 3–5 hidden objections. Any edit needs a fresh approval.</Typography.Text>
    </Modal>
  );
}

function RoleplaySettings({ productId, program }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const update = useMutation({
    mutationFn: (patch) => api.patch(`/admin/products/${productId}/roleplay-settings`, patch),
    onSuccess: () => {
      message.success('Saved');
      queryClient.invalidateQueries({ queryKey: ['admin-personas', productId] });
    },
    onError: (err) => message.error(errorMessage(err)),
  });
  const s = program.settings || {};
  return (
    <Card size="small" style={{ marginBottom: 12 }}>
      <Space wrap size="large">
        <Space>
          <Typography.Text>Certification buyers to pass</Typography.Text>
          <InputNumber min={1} max={5} value={s.cert_required_personas || 1} onChange={(v) => v && update.mutate({ cert_required_personas: v })} style={{ width: 70 }} />
          <Typography.Text type="secondary">(1 for the pilot, 2 for full rollout)</Typography.Text>
        </Space>
        <Space>
          <Switch checked={s.practice_requires_course !== false} loading={update.isPending} onChange={(v) => update.mutate({ practice_requires_course: v })} />
          <Typography.Text>Practice opens only after every module is complete</Typography.Text>
        </Space>
        <Space>
          <Switch checked={s.scoring_confirmed === true} loading={update.isPending} onChange={(v) => update.mutate({ scoring_confirmed: v })} />
          <Typography.Text>Scoring confirmed by a sales lead</Typography.Text>
          <Typography.Text type="secondary">(off: new certificates are marked "Pilot")</Typography.Text>
        </Space>
      </Space>
    </Card>
  );
}

function SessionsPanel({ productId }) {
  const navigate = useNavigate();
  const { data, isLoading } = useQuery({
    queryKey: ['admin-roleplay-sessions', productId],
    queryFn: () => api.get(`/admin/products/${productId}/roleplay-sessions`).then((r) => r.data.sessions),
  });
  return (
    <Table
      size="small"
      rowKey="id"
      loading={isLoading}
      dataSource={data || []}
      onRow={(r) => ({ onClick: () => navigate(`/learn/roleplay/${r.id}`), style: { cursor: 'pointer' } })}
      columns={[
        { title: 'Started', dataIndex: 'started_at', render: (v) => dayjs(v).format('DD MMM HH:mm') },
        { title: 'Learner', dataIndex: 'user', render: (u) => u?.name },
        { title: 'Buyer', dataIndex: 'persona', render: (p) => <>{p.name} <Typography.Text type="secondary">({p.role})</Typography.Text></> },
        { title: 'Mode', dataIndex: 'mode', render: (m, r) => <Space size={4}><Tag color={m === 'certification' ? 'purple' : 'blue'}>{m}</Tag>{r.is_preview && <Tag>preview</Tag>}</Space> },
        { title: 'Turns', dataIndex: 'turns' },
        { title: 'Stage', dataIndex: 'stage' },
        { title: 'Result', render: (_, r) => (r.status === 'active' ? <Tag color="processing">active</Tag> : r.end_reason || r.status) },
        { title: 'Score', render: (_, r) => (r.score !== null ? `${r.score}%` : r.scoring || '–') },
      ]}
    />
  );
}

/** SuperAdmin persona review (doc 09 step 5.1): build, read, edit, approve, retire, try. */
export default function PersonaReview() {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: products } = useQuery({
    queryKey: ['admin-products'],
    queryFn: () => api.get('/admin/products').then((r) => r.data.products),
  });
  const productId = products?.[0]?.id;
  const [filter, setFilter] = useState('listed');
  const [building, setBuilding] = useState(false);
  const [editing, setEditing] = useState(null);

  const { data, isLoading } = useQuery({
    queryKey: ['admin-personas', productId],
    queryFn: () => api.get(`/admin/products/${productId}/personas`).then((r) => r.data),
    enabled: !!productId,
  });
  const setStatus = useMutation({
    mutationFn: ({ id, status }) => api.post(`/admin/personas/${id}/status`, { status }),
    onSuccess: (_, { status }) => {
      message.success(status === 'approved' ? 'Approved: learners can now meet this buyer' : 'Retired');
      queryClient.invalidateQueries({ queryKey: ['admin-personas', productId] });
    },
    onError: (err) => message.error(errorMessage(err)),
  });
  const tryIt = useMutation({
    mutationFn: (p) => api.post('/learn/roleplay/sessions', { personaId: p.id, mode: p.is_certification ? 'certification' : 'practice' }).then((r) => r.data),
    onSuccess: (d) => navigate(`/learn/roleplay/${d.sessionId}`),
    onError: (err) => message.error(errorMessage(err)),
  });

  if (!productId || isLoading || !data) return <Card loading />;
  const personas = data.personas.filter((p) => (filter === 'listed' ? p.status !== 'auto' && p.status !== 'retired' : filter === 'all' || p.status === filter));

  const table = (
    <>
      <RoleplaySettings productId={productId} program={data.program} />
      <Space style={{ marginBottom: 12 }} wrap>
        <Button type="primary" icon={<PlusOutlined />} onClick={() => setBuilding(true)}>Build a persona</Button>
        <Select
          value={filter}
          onChange={setFilter}
          style={{ width: 230 }}
          options={[
            { value: 'listed', label: 'Drafts and approved' },
            { value: 'draft', label: 'Drafts' },
            { value: 'approved', label: 'Approved' },
            { value: 'auto', label: 'Learner practice buyers' },
            { value: 'retired', label: 'Retired' },
            { value: 'all', label: 'All' },
          ]}
        />
        <Typography.Text type="secondary">{personas.length} persona(s)</Typography.Text>
      </Space>
      <Table
        rowKey="id"
        size="small"
        dataSource={personas}
        pagination={{ pageSize: 20, showSizeChanger: false }}
        expandable={{ expandedRowRender: (p) => <CardDetail persona={p} /> }}
        columns={[
          {
            title: 'Buyer',
            render: (_, p) => (
              <Space direction="vertical" size={0}>
                <b>{p.name}</b>
                <Typography.Text type="secondary">{p.card?.title} at {p.card?.company?.name}</Typography.Text>
              </Space>
            ),
          },
          {
            title: 'Segments',
            render: (_, p) => [p.role, p.industry, p.company_size, p.team_type, p.need].filter(Boolean).map((s) => <Tag key={s} style={{ marginBottom: 4 }}>{s}</Tag>),
          },
          { title: 'Use', dataIndex: 'is_certification', width: 110, render: (c) => <Tag color={c ? 'purple' : 'blue'}>{c ? 'certification' : 'practice'}</Tag> },
          { title: 'Status', dataIndex: 'status', width: 120, render: (s) => <Tag color={STATUS_COLOR[s]}>{STATUS_HELP[s] || s}</Tag> },
          { title: 'Calls', dataIndex: 'sessions', width: 60, align: 'right' },
          {
            title: '',
            width: 250,
            render: (_, p) => (
              <Space size={4} wrap>
                {p.status !== 'approved' && p.status !== 'retired' && (
                  <Button size="small" type="primary" loading={setStatus.isPending && setStatus.variables?.id === p.id} onClick={() => setStatus.mutate({ id: p.id, status: 'approved' })}>Approve</Button>
                )}
                {p.status !== 'retired' && <Button size="small" loading={tryIt.isPending && tryIt.variables?.id === p.id} onClick={() => tryIt.mutate(p)}>Try</Button>}
                {p.status !== 'auto' && <Button size="small" onClick={() => setEditing(p)}>Edit</Button>}
                {p.status !== 'retired' && (
                  <Popconfirm title="Retire this buyer?" description="Learners will no longer meet them." onConfirm={() => setStatus.mutate({ id: p.id, status: 'retired' })}>
                    <Button size="small" danger>Retire</Button>
                  </Popconfirm>
                )}
              </Space>
            ),
          },
        ]}
      />
      <BuildModal open={building} onClose={() => setBuilding(false)} productId={productId} options={data.options} />
      <EditModal persona={editing} onClose={() => setEditing(null)} productId={productId} />
    </>
  );

  return (
    <Tabs
      type="card"
      items={[
        { key: 'personas', label: 'Buyer personas', children: table },
        { key: 'sessions', label: 'Roleplay transcripts', children: <SessionsPanel productId={productId} /> },
      ]}
    />
  );
}
