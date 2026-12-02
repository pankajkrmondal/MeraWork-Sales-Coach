import { App, Button, Card, Col, Progress, Row, Space, Statistic, Switch, Table, Tabs, Typography } from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import api, { errorMessage } from '../../services/api.js';
import ContentReview from './ContentReview.jsx';
import CourseReview from './CourseReview.jsx';
import PersonaReview from './PersonaReview.jsx';

function usd(n) {
  return `$${Number(n || 0).toFixed(n < 1 ? 4 : 2)}`;
}

function CostPanel() {
  const { data, isLoading } = useQuery({
    queryKey: ['ai-usage'],
    queryFn: () => api.get('/admin/ai/usage').then((r) => r.data),
    refetchInterval: 60_000,
  });

  const columns = [
    { title: 'Route', dataIndex: 'route' },
    { title: 'Model', dataIndex: 'model' },
    { title: 'Status', dataIndex: 'status' },
    { title: 'Calls', dataIndex: 'calls', align: 'right' },
    { title: 'Input tokens', dataIndex: 'inputTokens', align: 'right' },
    { title: 'Cached', dataIndex: 'cachedTokens', align: 'right' },
    { title: 'Output tokens', dataIndex: 'outputTokens', align: 'right' },
    { title: 'Cost', dataIndex: 'costUsd', align: 'right', render: usd },
  ];

  return (
    <>
      <Row gutter={16} style={{ marginBottom: 16 }}>
        {['day', 'month'].map((p) => (
          <Col xs={24} md={12} key={p}>
            <Card loading={isLoading}>
              <Statistic title={p === 'day' ? 'AI spend today (IST)' : 'AI spend this month'} value={usd(data?.[p]?.totalUsd)} />
              <Progress
                percent={Math.min(100, Math.round(((data?.[p]?.totalUsd || 0) / (data?.[p]?.capUsd || 1)) * 100))}
                format={() => `cap ${usd(data?.[p]?.capUsd)}`}
              />
            </Card>
          </Col>
        ))}
      </Row>
      <Card title={`Today by route — key: ${data?.keyAlias ?? '…'}, environment: ${data?.environment ?? '…'}`}>
        <Table
          size="small"
          rowKey={(r) => `${r.route}-${r.model}-${r.status}`}
          loading={isLoading}
          columns={columns}
          dataSource={data?.day?.byRoute || []}
          pagination={false}
        />
      </Card>
    </>
  );
}

function PendingUsersPanel() {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ['pending-users'],
    queryFn: () => api.get('/admin/users/pending').then((r) => r.data.users),
  });
  const approve = useMutation({
    mutationFn: (id) => api.post(`/admin/users/${id}/approve`),
    onSuccess: () => {
      message.success('User approved');
      queryClient.invalidateQueries({ queryKey: ['pending-users'] });
    },
    onError: (err) => message.error(errorMessage(err)),
  });

  return (
    <>
      <SignupSettings />
      <Table
        rowKey="id"
        loading={isLoading}
        dataSource={data || []}
        locale={{ emptyText: 'No sign-ups waiting for approval' }}
        columns={[
          { title: 'Name', dataIndex: 'name' },
          { title: 'Email', dataIndex: 'email' },
          { title: 'Email verified', dataIndex: 'email_verified_at', render: (v) => (v ? 'Yes' : 'No') },
          { title: 'Signed up', dataIndex: 'created_at', render: (v) => dayjs(v).format('DD MMM YYYY HH:mm') },
          {
            title: '',
            render: (_, row) => (
              <Button
                type="primary"
                size="small"
                disabled={row.source === 'self_signup' && !row.email_verified_at}
                loading={approve.isPending && approve.variables === row.id}
                onClick={() => approve.mutate(row.id)}
              >
                Approve
              </Button>
            ),
          },
        ]}
      />
    </>
  );
}

/** Sign-up on/off switch and which products appear in the sign-up list (published). */
function SignupSettings() {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ['signup-settings'],
    queryFn: () => api.get('/admin/settings/signup').then((r) => r.data),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['signup-settings'] });
  const toggle = useMutation({
    mutationFn: (enabled) => api.put('/admin/settings/signup', { enabled }),
    onSuccess: (r) => { message.success(r.data.enabled ? 'Sign-up is open' : 'Sign-up is closed'); refresh(); },
    onError: (err) => message.error(errorMessage(err)),
  });
  const productStatus = useMutation({
    mutationFn: ({ id, status }) => api.patch(`/admin/products/${id}/status`, { status }),
    onSuccess: refresh,
    onError: (err) => message.error(errorMessage(err)),
  });
  if (!data) return null;
  return (
    <Card size="small" style={{ marginBottom: 16 }}>
      <Space wrap size="large">
        <Space>
          <Switch checked={data.enabled} loading={toggle.isPending} onChange={(v) => toggle.mutate(v)} />
          <Typography.Text>Public sign-up {data.enabled ? 'open' : 'closed'}</Typography.Text>
        </Space>
        {data.products.map((p) => (
          <Space key={p.id}>
            <Switch
              size="small"
              checked={p.status === 'published'}
              loading={productStatus.isPending && productStatus.variables?.id === p.id}
              onChange={(v) => productStatus.mutate({ id: p.id, status: v ? 'published' : 'draft' })}
            />
            <Typography.Text>{p.name} listed for sign-up</Typography.Text>
          </Space>
        ))}
      </Space>
    </Card>
  );
}

/**
 * SuperAdmin home: AI cost, sign-ups, content review (segment profiles and the
 * objection library), course and question pool, personas and roleplay
 * transcripts (Sprint 6). Next: sync queue (Sprint 7).
 */
export default function AdminHome() {
  return (
    <>
      <Typography.Title level={3}>Admin</Typography.Title>
      <Tabs
        items={[
          { key: 'cost', label: 'AI cost', children: <CostPanel /> },
          { key: 'users', label: 'Sign-ups to approve', children: <PendingUsersPanel /> },
          { key: 'content', label: 'Content review', children: <ContentReview /> },
          { key: 'course', label: 'Course', children: <CourseReview /> },
          { key: 'personas', label: 'Personas', children: <PersonaReview /> },
        ]}
      />
    </>
  );
}
