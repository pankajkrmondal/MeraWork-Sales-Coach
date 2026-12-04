import { App, Button, Card, Col, Progress, Row, Space, Switch, Table, Tabs, Typography } from 'antd';
import { CalendarOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { IconTile, PageHeader } from '../../components/ui.jsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import api, { errorMessage } from '../../services/api.js';
import ContentReview from './ContentReview.jsx';
import CourseReview from './CourseReview.jsx';
import PersonaReview from './PersonaReview.jsx';
import WebsiteUpdates, { CertificatesPanel } from './WebsiteUpdates.jsx';
import { CompaniesPanel, TeamsPanel, UsersPanel } from './UserAdmin.jsx';
import ProductsPanel from './ProductsPanel.jsx';
import { AdminProductProvider, ProductPicker } from './AdminProduct.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { ADMIN_ROLES, ORG_ADMIN_ROLES, ROLES } from '../../constants/roles.js';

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
      <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
        {['day', 'month'].map((p) => (
          <Col xs={24} md={12} key={p}>
            <Card loading={isLoading}>
              <Space size={16} align="center" style={{ marginBottom: 12 }}>
                <IconTile icon={p === 'day' ? <ThunderboltOutlined /> : <CalendarOutlined />} color={p === 'day' ? 'violet' : 'cyan'} />
                <div>
                  <div className="mw-stat-label" style={{ marginTop: 0 }}>{p === 'day' ? 'AI spend today (IST)' : 'AI spend this month'}</div>
                  <div className="mw-stat-value">{usd(data?.[p]?.totalUsd)}</div>
                </div>
              </Space>
              <Progress
                percent={Math.min(100, Math.round(((data?.[p]?.totalUsd || 0) / (data?.[p]?.capUsd || 1)) * 100))}
                format={() => `cap ${usd(data?.[p]?.capUsd)}`}
                strokeColor={{ '0%': '#7A5AF8', '100%': '#17B6DE' }}
              />
            </Card>
          </Col>
        ))}
      </Row>
      {data?.daily?.length > 0 && (
        <Card title="Daily spend, last 14 days (IST)" style={{ marginBottom: 24 }}>
          <Space align="end" size={6} style={{ height: 120 }}>
            {data.daily.map((d) => {
              const max = Math.max(...data.daily.map((x) => x.cost_usd), 0.0001);
              return (
                <Space key={d.day} direction="vertical" size={2} align="center">
                  <Typography.Text style={{ fontSize: 11 }}>{usd(d.cost_usd)}</Typography.Text>
                  <div title={`${d.day}: ${d.calls} calls`} style={{ width: 28, height: Math.max(2, (d.cost_usd / max) * 70), background: 'linear-gradient(180deg,#7A5AF8,#5B3FD6)', borderRadius: 6 }} />
                  <Typography.Text type="secondary" style={{ fontSize: 11 }}>{dayjs(d.day).format('DD MMM')}</Typography.Text>
                </Space>
              );
            })}
          </Space>
        </Card>
      )}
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

  const { user } = useAuth();
  return (
    <>
      {/* The sign-up switch and product listing are platform settings: Super Admins only */}
      {user.role === ROLES.SUPER_ADMIN && <SignupSettings />}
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
 * Admin home. Tabs by role (G1):
 *   Super Admin       everything, plus AI cost and Companies
 *   Company Admin     users, teams, sign-up approvals, and all content of the company
 *   Product Manager   content of the products assigned to them (the API scopes every call)
 */
const TABS = [
  { key: 'cost', label: 'AI cost', roles: [ROLES.SUPER_ADMIN], render: () => <CostPanel /> },
  { key: 'people', label: 'Users', roles: ORG_ADMIN_ROLES, render: () => <UsersPanel /> },
  { key: 'teams', label: 'Teams', roles: ORG_ADMIN_ROLES, render: () => <TeamsPanel /> },
  { key: 'users', label: 'Sign-ups to approve', roles: ORG_ADMIN_ROLES, render: () => <PendingUsersPanel /> },
  { key: 'companies', label: 'Companies', roles: [ROLES.SUPER_ADMIN], render: () => <CompaniesPanel /> },
  { key: 'products', label: 'Products', roles: ADMIN_ROLES, render: () => <ProductsPanel /> },
  { key: 'content', label: 'Content review', roles: ADMIN_ROLES, render: () => <ContentReview /> },
  { key: 'course', label: 'Course', roles: ADMIN_ROLES, render: () => <CourseReview /> },
  { key: 'personas', label: 'Personas', roles: ADMIN_ROLES, render: () => <PersonaReview /> },
  { key: 'updates', label: 'Website updates', roles: ADMIN_ROLES, render: () => <WebsiteUpdates /> },
  { key: 'certificates', label: 'Certificates', roles: ADMIN_ROLES, render: () => <CertificatesPanel /> },
];

export default function AdminHome() {
  const { user } = useAuth();
  const tabs = TABS.filter((t) => t.roles.includes(user.role));
  const subtitle = user.role === ROLES.PRODUCT_MANAGER
    ? 'Course content, buyer personas, website updates and certificates of the products assigned to you.'
    : 'Users and teams, AI spend, sign-ups, course content, buyer personas, website updates and certificates in one place.';
  return (
    <AdminProductProvider>
      <PageHeader eyebrow="Administration" title="Control" accent="centre" subtitle={subtitle} extra={<ProductPicker />} />
      <Tabs
        className="mw-tabs"
        items={tabs.map((t) => ({ key: t.key, label: t.label, children: t.render() }))}
      />
    </AdminProductProvider>
  );
}
