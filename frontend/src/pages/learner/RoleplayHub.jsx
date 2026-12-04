import { useState } from 'react';
import {
  Alert, App, Breadcrumb, Button, Card, Col, Empty, Form, Popconfirm, Row, Select, Space, Spin, Table, Tag, Typography,
} from 'antd';
import { LockOutlined, PlusOutlined, TrophyOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import dayjs from 'dayjs';
import api, { errorMessage } from '../../services/api.js';
import { PageHeader } from '../../components/ui.jsx';

export const END_REASON = {
  next_step: { color: 'green', text: 'next step agreed' },
  buyer_ended: { color: 'orange', text: 'buyer ended the call' },
  turn_cap: { color: 'default', text: 'message limit reached' },
  learner_ended: { color: 'default', text: 'you ended the call' },
  expired: { color: 'default', text: 'timed out' },
};

/** One buyer: who they are and how the call came about (never their hidden concerns). */
export function BuyerCard({ persona, actions, compact = false }) {
  const c = persona.company;
  return (
    <Card size="small" style={{ height: '100%' }} actions={actions}>
      <Space direction="vertical" size={4} style={{ width: '100%' }}>
        <Space wrap>
          <Typography.Text strong>{persona.name}</Typography.Text>
          {persona.status === 'draft' && <Tag color="gold">draft</Tag>}
        </Space>
        <Typography.Text type="secondary">{persona.title}{c ? ` at ${c.name}` : ''}</Typography.Text>
        <Space size={[4, 4]} wrap>
          {c?.industry && <Tag>{c.industry}</Tag>}
          {c?.employees && <Tag>{c.employees.toLocaleString('en-IN')} employees</Tag>}
          {persona.team_type && <Tag>{persona.team_type}</Tag>}
          {persona.need && <Tag>{persona.need}</Tag>}
        </Space>
        {!compact && persona.scenario_brief && (
          <Typography.Paragraph type="secondary" ellipsis={{ rows: 3, expandable: true, symbol: 'more' }} style={{ marginBottom: 0 }}>
            {persona.scenario_brief}
          </Typography.Paragraph>
        )}
      </Space>
    </Card>
  );
}

function BuildBuyer({ programId, options, onBuilt, disabled }) {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const build = useMutation({
    mutationFn: (values) => api.post(`/learn/programs/${programId}/roleplay/personas`, values, { timeout: 180_000 }).then((r) => r.data),
    onSuccess: (data) => {
      message.success(data.reused ? 'This buyer was ready: pick them below.' : 'Your buyer is ready.');
      form.resetFields();
      onBuilt();
    },
    onError: (err) => message.error(errorMessage(err)),
  });
  const select = (name, label, required = false) => (
    <Form.Item name={name} label={label} rules={required ? [{ required: true, message: 'Choose a role' }] : []} style={{ minWidth: 170, marginBottom: 8 }}>
      <Select allowClear={!required} placeholder={required ? 'Choose' : 'Any'} options={(options[name] || []).map((v) => ({ value: v, label: v }))} />
    </Form.Item>
  );
  return (
    <Form form={form} layout="vertical" onFinish={(v) => build.mutate(v)} disabled={disabled || build.isPending}>
      <Space wrap align="end">
        {select('role', 'Role', true)}
        {select('industry', 'Industry')}
        {select('size', 'Company size')}
        {select('team', 'Team setup')}
        {select('need', 'Main need')}
        <Form.Item style={{ marginBottom: 8 }}>
          <Button htmlType="submit" icon={<PlusOutlined />} loading={build.isPending}>Create this buyer</Button>
        </Form.Item>
      </Space>
      {build.isPending && <Typography.Text type="secondary">Creating your buyer, this takes up to a minute…</Typography.Text>}
    </Form>
  );
}

/** Learner roleplay home: practice buyers, certification buyers, past calls (doc 09 phase 5). */
export default function RoleplayHub() {
  const { programId } = useParams();
  const navigate = useNavigate();
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [starting, setStarting] = useState(null);
  const { data, isLoading, error } = useQuery({
    queryKey: ['roleplay-hub', programId],
    queryFn: () => api.get(`/learn/programs/${programId}/roleplay`).then((r) => r.data),
  });
  const start = useMutation({
    mutationFn: ({ personaId, mode }) => api.post('/learn/roleplay/sessions', { personaId, mode }).then((r) => r.data),
    onMutate: ({ personaId }) => setStarting(personaId),
    onSuccess: (d) => navigate(`/learn/roleplay/${d.sessionId}`),
    onError: (err) => message.error(errorMessage(err)),
    onSettled: () => setStarting(null),
  });

  if (isLoading) return <Spin />;
  if (error) return <Alert type="error" showIcon message={errorMessage(error)} />;

  const practiceBuyers = [...data.practicePersonas, ...data.myPracticePersonas.filter((p) => !data.practicePersonas.some((x) => x.id === p.id))];
  const practiceFull = data.usage.practice.used >= data.usage.practice.limit;
  const certFull = data.usage.certification.used >= data.usage.certification.limit;
  const startButton = (p, mode) => {
    const btn = (
      <Button
        key="start"
        type={mode === 'certification' ? 'primary' : 'default'}
        loading={starting === p.id}
        disabled={mode === 'certification' ? !data.certificationOpen || certFull : !data.practiceOpen || practiceFull}
        onClick={mode === 'certification' ? undefined : () => start.mutate({ personaId: p.id, mode })}
      >
        {mode === 'certification' ? 'Start certification call' : 'Start practice call'}
      </Button>
    );
    if (mode !== 'certification') return btn;
    return (
      <Popconfirm
        key="start"
        title="Start a certification call?"
        description={`This call is scored for your certificate. You have up to ${data.turnCap} messages.`}
        okText="Start"
        onConfirm={() => start.mutate({ personaId: p.id, mode })}
        disabled={!data.certificationOpen || certFull}
      >
        {btn}
      </Popconfirm>
    );
  };

  return (
    <>
      <Breadcrumb style={{ marginBottom: 12 }} items={[{ title: <Link to="/learn">Learn</Link> }, { title: data.program.name }, { title: 'Roleplay' }]} />
      <PageHeader
        eyebrow="Roleplay"
        title="Practise selling to"
        accent="AI buyers"
        subtitle={`Each buyer has their own company, problems and concerns that they do not reveal at once. Ask questions before you pitch, link what ${data.program.product.name} does to their problems, answer their concerns, and agree a clear next step. A call allows up to ${data.turnCap} of your messages. Hinglish is fine.`}
      />
      {!data.practiceOpen && (
        <Alert
          type="info"
          showIcon
          icon={<LockOutlined />}
          style={{ marginBottom: 16 }}
          message="Roleplay opens when every module is complete"
          description={`${data.totals.modulesComplete} of ${data.totals.modules} modules complete.`}
        />
      )}
      {data.preview && (
        <Alert type="warning" showIcon style={{ marginBottom: 16 }} message="Admin preview: locks and approvals do not apply to you (draft buyers are shown), and your calls never count towards a certificate." />
      )}

      <Card
        title="Practice"
        extra={<Typography.Text type="secondary">{data.usage.practice.used}/{data.usage.practice.limit} practice calls today</Typography.Text>}
        style={{ marginBottom: 16 }}
      >
        {practiceBuyers.length ? (
          <Row gutter={[12, 12]} style={{ marginBottom: 16 }}>
            {practiceBuyers.map((p) => (
              <Col xs={24} md={12} lg={8} key={p.id}>
                <BuyerCard persona={p} actions={[startButton(p, 'practice')]} />
              </Col>
            ))}
          </Row>
        ) : (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No practice buyers listed yet. Create your own below." style={{ marginBottom: 16 }} />
        )}
        <Typography.Text strong>Create your own buyer</Typography.Text>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
          Pick the kind of buyer you want to practise with, for example a CTO of an enterprise IT company with remote teams.
        </Typography.Paragraph>
        <BuildBuyer
          programId={programId}
          options={data.options}
          disabled={!data.practiceOpen}
          onBuilt={() => queryClient.invalidateQueries({ queryKey: ['roleplay-hub', programId] })}
        />
      </Card>

      <Card
        title={<Space><TrophyOutlined />Certification</Space>}
        extra={<Typography.Text type="secondary">{data.usage.certification.used}/{data.usage.certification.limit} certification calls today</Typography.Text>}
        style={{ marginBottom: 16 }}
      >
        <Typography.Paragraph>
          Every learner meets the same certification buyers. To be certified, pass a scored call (80% or more) with <b>{data.certRequired}</b> of them.
          {!data.certificationOpen && ' Certification opens when every module is complete.'}{' '}
          <Link to={`/learn/programs/${programId}/readiness`}>See your readiness and certificate</Link>
        </Typography.Paragraph>
        {data.certificationPersonas.length ? (
          <Row gutter={[12, 12]}>
            {data.certificationPersonas.map((p) => (
              <Col xs={24} md={12} lg={8} key={p.id}>
                <BuyerCard persona={p} actions={[startButton(p, 'certification')]} />
              </Col>
            ))}
          </Row>
        ) : (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Certification buyers will appear here once approved." />
        )}
      </Card>

      <Card title="Your calls">
        <Table
          size="small"
          rowKey="id"
          dataSource={data.sessions}
          pagination={false}
          locale={{ emptyText: 'No calls yet' }}
          onRow={(r) => ({ onClick: () => navigate(`/learn/roleplay/${r.id}`), style: { cursor: 'pointer' } })}
          columns={[
            { title: 'Started', dataIndex: 'started_at', render: (v) => dayjs(v).format('DD MMM HH:mm') },
            { title: 'Buyer', dataIndex: 'persona', render: (p) => `${p.name}, ${p.title}` },
            { title: 'Mode', dataIndex: 'mode', render: (m, r) => <Space size={4}><Tag color={m === 'certification' ? 'purple' : 'blue'}>{m}</Tag>{r.is_preview && <Tag>preview</Tag>}</Space> },
            { title: 'Messages', dataIndex: 'turns', render: (t) => Math.ceil(t / 2) },
            {
              title: 'Result',
              render: (_, r) => (r.status === 'active'
                ? <Tag color="processing">in progress</Tag>
                : <Tag color={END_REASON[r.end_reason]?.color}>{END_REASON[r.end_reason]?.text || r.status}</Tag>),
            },
            {
              title: 'Score',
              render: (_, r) => (r.score !== null
                ? <Typography.Text strong style={{ color: r.score >= 80 ? '#389e0d' : '#d46b08' }}>{r.score}%</Typography.Text>
                : r.scoring === 'pending' ? <Tag color="processing">scoring</Tag> : r.scoring === 'failed' ? <Tag color="warning">open to retry</Tag> : '–'),
            },
          ]}
        />
      </Card>
    </>
  );
}
