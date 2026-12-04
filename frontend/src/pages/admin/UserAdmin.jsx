/**
 * User and role management (G1): users, teams and companies. Same look as the other
 * admin tabs. Rules (ranks, scopes) are enforced by the API; the screens only offer
 * what the signed-in admin may do.
 */
import { useEffect, useState } from 'react';
import {
  Alert, App, Button, Card, Form, Input, Modal, Popconfirm, Select, Space, Switch, Table, Tag, Tooltip, Typography,
} from 'antd';
import { KeyOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import api, { errorMessage } from '../../services/api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { ROLE_COLORS, ROLES, roleLabel } from '../../constants/roles.js';

const STATUS_COLORS = { active: 'green', pending: 'orange', disabled: 'default' };
const TEAM_ROLES = [ROLES.LEARNER, ROLES.SALES_MANAGER];

/** Form options for one company: roles the admin may give, courses, products, teams, companies (super admins). */
function useAccessOptions(orgId) {
  return useQuery({
    queryKey: ['access-options', orgId || 'own'],
    queryFn: () => api.get('/admin/access-options', { params: orgId ? { orgId } : {} }).then((r) => r.data),
  });
}

/** Super admins choose which company to manage; everyone else works on their own. */
function CompanyPicker({ orgId, onChange }) {
  const { user } = useAuth();
  const { data } = useAccessOptions();
  if (user.role !== ROLES.SUPER_ADMIN || !data?.companies?.length) return null;
  return (
    <Select
      value={orgId || data.organization.id}
      onChange={onChange}
      style={{ minWidth: 220 }}
      options={data.companies.map((c) => ({ value: c.id, label: c.status === 'disabled' ? `${c.name} (disabled)` : c.name }))}
    />
  );
}

/** Shows a starting password once, for the admin to pass on. */
export function PasswordNotice({ result, onClose }) {
  return (
    <Modal open={!!result} onCancel={onClose} onOk={onClose} cancelButtonProps={{ style: { display: 'none' } }} okText="Done" title="Starting password">
      {result && (
        <>
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 16 }}
            message="Shown only once"
            description="Copy it now and pass it on privately. The user must choose their own password at the first login."
          />
          <Typography.Paragraph><b>Login email:</b> {result.email}</Typography.Paragraph>
          <Typography.Paragraph copyable={{ text: result.password }} style={{ fontSize: 18, fontFamily: 'monospace' }}>
            {result.password}
          </Typography.Paragraph>
        </>
      )}
    </Modal>
  );
}

function UserModal({ open, editing, orgId, onClose, onCreated }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm();
  const { data: options } = useAccessOptions(orgId);
  const role = Form.useWatch('role', form);

  useEffect(() => {
    if (!open) return;
    form.resetFields();
    if (editing) {
      form.setFieldsValue({
        name: editing.name,
        role: editing.role,
        programIds: editing.programs.map((p) => p.id),
        productIds: editing.products.map((p) => p.id),
        teamIds: editing.teams.filter((t) => t.role === 'member').map((t) => t.id),
      });
    } else {
      form.setFieldsValue({ role: ROLES.LEARNER, programIds: options?.programs?.length === 1 ? [options.programs[0].id] : [] });
    }
  }, [open, editing, form, options]);

  const save = useMutation({
    mutationFn: (values) => (editing
      ? api.patch(`/admin/users/${editing.id}`, values)
      : api.post('/admin/users', { ...values, organizationId: orgId || undefined })),
    onSuccess: (res, values) => {
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      queryClient.invalidateQueries({ queryKey: ['admin-teams'] });
      if (editing) message.success('User updated');
      else onCreated({ email: values.email.trim().toLowerCase(), password: res.data.temporaryPassword });
      onClose();
    },
    onError: (err) => message.error(errorMessage(err)),
  });

  const roleOptions = [...(options?.roles || [])];
  if (editing && !roleOptions.some((r) => r.value === editing.role)) roleOptions.push({ value: editing.role, label: roleLabel(editing.role), disabled: true });

  function onFinish(values) {
    const body = { ...values };
    if (!body.password) delete body.password;
    if (body.role !== ROLES.PRODUCT_MANAGER) body.productIds = [];
    if (!TEAM_ROLES.includes(body.role)) body.teamIds = [];
    if (editing) {
      delete body.email;
      delete body.password;
      if (body.role === editing.role) delete body.role;
    }
    // Your own access changes through another admin; you may change your name only
    save.mutate(editing?.isSelf ? { name: body.name } : body);
  }

  return (
    <Modal
      open={open}
      title={editing ? `Edit ${editing.name}` : 'Add user'}
      onCancel={onClose}
      onOk={() => form.submit()}
      okText={editing ? 'Save' : 'Create user'}
      confirmLoading={save.isPending}
      destroyOnHidden
      width={560}
    >
      <Form form={form} layout="vertical" onFinish={onFinish} requiredMark={false}>
        <Form.Item name="name" label="Full name" rules={[{ required: true, min: 2, message: 'Enter the name' }]}>
          <Input />
        </Form.Item>
        {!editing && (
          <Form.Item name="email" label="Email (login)" rules={[{ required: true, type: 'email', message: 'Enter a valid email' }]}>
            <Input autoComplete="off" />
          </Form.Item>
        )}
        <Form.Item name="role" label="Role" rules={[{ required: true }]}>
          <Select options={roleOptions} disabled={editing?.isSelf} />
        </Form.Item>
        {editing?.isSelf && <Alert type="info" showIcon style={{ marginBottom: 16 }} message="You can change your own name. Ask another admin to change your role or access." />}
        {!editing && (
          <Form.Item
            name="password"
            label="Starting password"
            extra="Leave empty to generate one. Either way it is shown once, and the user must change it at first login."
            rules={[{ min: 8, message: 'Use at least 8 characters' }, { pattern: /(?=.*[A-Za-z])(?=.*\d)/, message: 'Use letters and at least one number' }]}
          >
            <Input.Password autoComplete="new-password" placeholder="Generate for me" />
          </Form.Item>
        )}
        <Form.Item name="programIds" label="Courses" extra="The user can learn these courses.">
          <Select mode="multiple" allowClear options={(options?.programs || []).map((p) => ({ value: p.id, label: p.name }))} placeholder="No course" />
        </Form.Item>
        {role === ROLES.PRODUCT_MANAGER && (
          <Form.Item
            name="productIds"
            label="Products this Product Manager works on"
            rules={[{ required: true, type: 'array', min: 1, message: 'Choose at least one product' }]}
          >
            <Select mode="multiple" options={(options?.products || []).map((p) => ({ value: p.id, label: p.name }))} />
          </Form.Item>
        )}
        {TEAM_ROLES.includes(role) && (
          <Form.Item name="teamIds" label="Teams" extra="Team managers are set on the Teams tab.">
            <Select mode="multiple" allowClear options={(options?.teams || []).map((t) => ({ value: t.id, label: t.name }))} placeholder="No team" />
          </Form.Item>
        )}
      </Form>
    </Modal>
  );
}

/** Users of one company: add, edit role and access, reset password, disable. */
export function UsersPanel() {
  const { message, modal } = App.useApp();
  const queryClient = useQueryClient();
  const [orgId, setOrgId] = useState(null);
  const [filters, setFilters] = useState({});
  const [modalState, setModalState] = useState({ open: false, editing: null });
  const [password, setPassword] = useState(null);

  const { data, isLoading, error } = useQuery({
    queryKey: ['admin-users', orgId, filters],
    queryFn: () => api.get('/admin/users', { params: { ...(orgId ? { orgId } : {}), ...filters } }).then((r) => r.data),
  });

  const setStatus = useMutation({
    mutationFn: ({ id, status }) => api.patch(`/admin/users/${id}`, { status }),
    onSuccess: (_, v) => { message.success(v.status === 'disabled' ? 'User disabled' : 'User enabled'); queryClient.invalidateQueries({ queryKey: ['admin-users'] }); },
    onError: (err) => message.error(errorMessage(err)),
  });
  const reset = useMutation({
    mutationFn: (u) => api.post(`/admin/users/${u.id}/reset-password`).then((r) => ({ email: u.email, password: r.data.temporaryPassword })),
    onSuccess: (result) => { setPassword(result); queryClient.invalidateQueries({ queryKey: ['admin-users'] }); },
    onError: (err) => message.error(errorMessage(err)),
  });

  const columns = [
    {
      title: 'User',
      dataIndex: 'name',
      render: (_, u) => (
        <div>
          <b>{u.name}</b>{u.isSelf && <Tag style={{ marginLeft: 6 }}>you</Tag>}
          <br /><Typography.Text type="secondary" style={{ fontSize: 12 }}>{u.email}</Typography.Text>
        </div>
      ),
    },
    { title: 'Role', dataIndex: 'role', render: (r) => <Tag color={ROLE_COLORS[r]}>{roleLabel(r)}</Tag> },
    {
      title: 'Status',
      dataIndex: 'status',
      render: (s, u) => (
        <Space size={4} wrap>
          <Tag color={STATUS_COLORS[s]}>{s}</Tag>
          {u.must_change_password && s === 'active' && <Tooltip title="Has not chosen their own password yet"><Tag color="gold">new password due</Tag></Tooltip>}
        </Space>
      ),
    },
    {
      title: 'Access',
      render: (_, u) => (
        <Space size={[4, 4]} wrap style={{ maxWidth: 320 }}>
          {u.programs.map((p) => <Tag key={p.id} color="geekblue">{p.name}</Tag>)}
          {u.products.map((p) => <Tag key={p.id} color="cyan">product: {p.name}</Tag>)}
          {u.teams.map((t) => <Tag key={t.id}>{t.role === 'manager' ? 'manages ' : 'team '}{t.name}</Tag>)}
          {!u.programs.length && !u.products.length && !u.teams.length && <Typography.Text type="secondary">–</Typography.Text>}
        </Space>
      ),
    },
    { title: 'Last login', dataIndex: 'last_login_at', render: (v) => (v ? dayjs(v).format('DD MMM YYYY HH:mm') : 'never') },
    {
      title: '',
      align: 'right',
      render: (_, u) => (u.canManage ? (
        <Space size={4}>
          <Button size="small" onClick={() => setModalState({ open: true, editing: u })}>Edit</Button>
          <Button
            size="small"
            icon={<KeyOutlined />}
            loading={reset.isPending && reset.variables?.id === u.id}
            onClick={() => modal.confirm({
              title: `Reset ${u.name}'s password?`,
              content: 'A new starting password is shown once; the old one stops working at once.',
              okText: 'Reset password',
              onOk: () => reset.mutateAsync(u).catch(() => {}),
            })}
          >
            Reset
          </Button>
          {u.status !== 'pending' && (
            <Popconfirm
              title={u.status === 'disabled' ? `Enable ${u.name}?` : `Disable ${u.name}?`}
              description={u.status === 'disabled' ? 'They can log in again.' : 'They can no longer log in. Their work is kept.'}
              onConfirm={() => setStatus.mutate({ id: u.id, status: u.status === 'disabled' ? 'active' : 'disabled' })}
            >
              <Button size="small" danger={u.status !== 'disabled'}>{u.status === 'disabled' ? 'Enable' : 'Disable'}</Button>
            </Popconfirm>
          )}
        </Space>
      ) : u.isSelf ? (
        <Button size="small" onClick={() => setModalState({ open: true, editing: u })}>Edit name</Button>
      ) : null),
    },
  ];

  return (
    <>
      <Card size="small" style={{ marginBottom: 16 }}>
        <Space wrap>
          <CompanyPicker orgId={orgId} onChange={setOrgId} />
          <Input allowClear prefix={<SearchOutlined />} placeholder="Name or email" style={{ width: 220 }} onChange={(e) => setFilters((f) => ({ ...f, q: e.target.value || undefined }))} />
          <Select allowClear placeholder="Any role" style={{ width: 170 }} onChange={(v) => setFilters((f) => ({ ...f, role: v }))} options={Object.values(ROLES).map((r) => ({ value: r, label: roleLabel(r) }))} />
          <Select allowClear placeholder="Any status" style={{ width: 140 }} onChange={(v) => setFilters((f) => ({ ...f, status: v }))} options={['active', 'pending', 'disabled'].map((s) => ({ value: s, label: s }))} />
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setModalState({ open: true, editing: null })}>Add user</Button>
        </Space>
      </Card>
      {error && <Alert type="error" showIcon message={errorMessage(error)} style={{ marginBottom: 16 }} />}
      <Table
        rowKey="id"
        loading={isLoading}
        dataSource={data?.users || []}
        columns={columns}
        pagination={{ pageSize: 25, hideOnSinglePage: true }}
        locale={{ emptyText: 'No users match' }}
      />
      <UserModal
        open={modalState.open}
        editing={modalState.editing}
        orgId={orgId}
        onClose={() => setModalState({ open: false, editing: null })}
        onCreated={setPassword}
      />
      <PasswordNotice result={password} onClose={() => setPassword(null)} />
    </>
  );
}

function TeamModal({ open, editing, orgId, onClose }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm();
  const { data: people } = useQuery({
    queryKey: ['admin-users', orgId, { team: true }],
    queryFn: () => api.get('/admin/users', { params: orgId ? { orgId } : {} }).then((r) => r.data.users),
    enabled: open,
  });

  useEffect(() => {
    if (!open) return;
    form.resetFields();
    if (editing) {
      form.setFieldsValue({
        name: editing.name,
        description: editing.description,
        managerIds: editing.managers.map((m) => m.id),
        memberIds: editing.members.map((m) => m.id),
      });
    }
  }, [open, editing, form]);

  const save = useMutation({
    mutationFn: (values) => (editing ? api.patch(`/admin/teams/${editing.id}`, values) : api.post('/admin/teams', { ...values, organizationId: orgId || undefined })),
    onSuccess: () => {
      message.success(editing ? 'Team updated' : 'Team created');
      queryClient.invalidateQueries({ queryKey: ['admin-teams'] });
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      queryClient.invalidateQueries({ queryKey: ['access-options'] });
      onClose();
    },
    onError: (err) => message.error(errorMessage(err)),
  });

  const label = (u) => `${u.name} · ${u.email}${u.status !== 'active' ? ` (${u.status})` : ''}`;
  const managers = (people || []).filter((u) => u.role === ROLES.SALES_MANAGER);
  const members = (people || []).filter((u) => TEAM_ROLES.includes(u.role));

  return (
    <Modal
      open={open}
      title={editing ? `Edit team ${editing.name}` : 'New team'}
      onCancel={onClose}
      onOk={() => form.submit()}
      okText={editing ? 'Save' : 'Create team'}
      confirmLoading={save.isPending}
      destroyOnHidden
      width={600}
    >
      <Form form={form} layout="vertical" onFinish={(v) => save.mutate({ ...v, managerIds: v.managerIds || [], memberIds: v.memberIds || [] })} requiredMark={false}>
        <Form.Item name="name" label="Team name" rules={[{ required: true, min: 2, message: 'Enter a team name' }]}>
          <Input placeholder="e.g. North India inside sales" />
        </Form.Item>
        <Form.Item name="description" label="Description">
          <Input.TextArea rows={2} maxLength={500} />
        </Form.Item>
        <Form.Item name="managerIds" label="Managers" extra="Sales Managers who see this team's readiness.">
          <Select mode="multiple" allowClear optionFilterProp="label" options={managers.map((u) => ({ value: u.id, label: label(u) }))} placeholder="No manager yet" />
        </Form.Item>
        <Form.Item
          name="memberIds"
          label="Members"
          dependencies={['managerIds']}
          rules={[({ getFieldValue }) => ({
            validator: (_, v) => ((v || []).some((id) => (getFieldValue('managerIds') || []).includes(id))
              ? Promise.reject(new Error('A manager cannot also be a member of the same team'))
              : Promise.resolve()),
          })]}
        >
          <Select mode="multiple" allowClear optionFilterProp="label" options={members.map((u) => ({ value: u.id, label: label(u) }))} placeholder="No members yet" />
        </Form.Item>
      </Form>
    </Modal>
  );
}

/** Teams of one company: managers see their teams' readiness in the Team view. */
export function TeamsPanel() {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [orgId, setOrgId] = useState(null);
  const [modalState, setModalState] = useState({ open: false, editing: null });
  const { data, isLoading, error } = useQuery({
    queryKey: ['admin-teams', orgId],
    queryFn: () => api.get('/admin/teams', { params: orgId ? { orgId } : {} }).then((r) => r.data),
  });
  const remove = useMutation({
    mutationFn: (id) => api.delete(`/admin/teams/${id}`),
    onSuccess: () => {
      message.success('Team deleted');
      queryClient.invalidateQueries({ queryKey: ['admin-teams'] });
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      queryClient.invalidateQueries({ queryKey: ['access-options'] });
    },
    onError: (err) => message.error(errorMessage(err)),
  });

  const people = (list) => (list.length
    ? <Space size={[4, 4]} wrap>{list.map((p) => <Tooltip key={p.id} title={p.email}><Tag>{p.name}</Tag></Tooltip>)}</Space>
    : <Typography.Text type="secondary">–</Typography.Text>);

  return (
    <>
      <Card size="small" style={{ marginBottom: 16 }}>
        <Space wrap>
          <CompanyPicker orgId={orgId} onChange={setOrgId} />
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setModalState({ open: true, editing: null })}>New team</Button>
        </Space>
      </Card>
      {error && <Alert type="error" showIcon message={errorMessage(error)} style={{ marginBottom: 16 }} />}
      <Table
        rowKey="id"
        loading={isLoading}
        dataSource={data?.teams || []}
        pagination={false}
        locale={{ emptyText: 'No teams yet. A Sales Manager sees only the teams they manage.' }}
        columns={[
          { title: 'Team', dataIndex: 'name', render: (n, t) => <div><b>{n}</b>{t.description && <><br /><Typography.Text type="secondary" style={{ fontSize: 12 }}>{t.description}</Typography.Text></>}</div> },
          { title: 'Managers', dataIndex: 'managers', render: people },
          { title: 'Members', dataIndex: 'members', render: (m) => <Tooltip title={m.map((p) => p.name).join(', ') || 'No members'}>{m.length}</Tooltip> },
          {
            title: '',
            align: 'right',
            render: (_, t) => (
              <Space size={4}>
                <Button size="small" onClick={() => setModalState({ open: true, editing: t })}>Edit</Button>
                <Popconfirm title={`Delete team ${t.name}?`} description="Members keep their accounts and work." onConfirm={() => remove.mutate(t.id)}>
                  <Button size="small" danger>Delete</Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />
      <TeamModal open={modalState.open} editing={modalState.editing} orgId={orgId} onClose={() => setModalState({ open: false, editing: null })} />
    </>
  );
}

/** Super Admin: companies (tenants) and their Company Admins. */
export function CompaniesPanel() {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [form] = Form.useForm();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState(null);
  const { data, isLoading, error } = useQuery({
    queryKey: ['admin-companies'],
    queryFn: () => api.get('/admin/companies').then((r) => r.data.companies),
  });
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['admin-companies'] });
    queryClient.invalidateQueries({ queryKey: ['access-options'] });
  };
  const create = useMutation({
    mutationFn: (values) => api.post('/admin/companies', values),
    onSuccess: (res) => {
      refresh();
      setOpen(false);
      setPassword({ email: res.data.adminEmail, password: res.data.temporaryPassword });
    },
    onError: (err) => message.error(errorMessage(err)),
  });
  const setStatus = useMutation({
    mutationFn: ({ id, status }) => api.patch(`/admin/companies/${id}`, { status }),
    onSuccess: refresh,
    onError: (err) => message.error(errorMessage(err)),
  });

  return (
    <>
      <Card size="small" style={{ marginBottom: 16 }}>
        <Space wrap>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setOpen(true)}>New company</Button>
          <Typography.Text type="secondary">A company gets its own users, teams and products. Its Company Admin manages them.</Typography.Text>
        </Space>
      </Card>
      {error && <Alert type="error" showIcon message={errorMessage(error)} style={{ marginBottom: 16 }} />}
      <Table
        rowKey="id"
        loading={isLoading}
        dataSource={data || []}
        pagination={false}
        columns={[
          { title: 'Company', dataIndex: 'name', render: (n, c) => <div><b>{n}</b>{c.id === user.organization?.id && <Tag style={{ marginLeft: 6 }}>yours</Tag>}<br /><Typography.Text type="secondary" style={{ fontSize: 12 }}>{c.slug}</Typography.Text></div> },
          { title: 'Company Admins', dataIndex: 'admins', render: (a) => (a.length ? <Space size={[4, 4]} wrap>{a.map((x) => <Tooltip key={x.id} title={x.email}><Tag color={x.status === 'active' ? 'purple' : 'default'}>{x.name}</Tag></Tooltip>)}</Space> : '–') },
          { title: 'Users', dataIndex: 'users', align: 'right' },
          { title: 'Products', dataIndex: 'products', align: 'right' },
          { title: 'Teams', dataIndex: 'teams', align: 'right' },
          { title: 'Created', dataIndex: 'created_at', render: (v) => dayjs(v).format('DD MMM YYYY') },
          {
            title: 'Active',
            dataIndex: 'status',
            render: (s, c) => (
              <Tooltip title={c.id === user.organization?.id ? 'Your own company cannot be disabled' : s === 'active' ? 'Disable: nobody of this company can log in' : 'Enable'}>
                <Switch
                  size="small"
                  checked={s === 'active'}
                  disabled={c.id === user.organization?.id}
                  loading={setStatus.isPending && setStatus.variables?.id === c.id}
                  onChange={(v) => setStatus.mutate({ id: c.id, status: v ? 'active' : 'disabled' })}
                />
              </Tooltip>
            ),
          },
        ]}
      />
      <Modal open={open} title="New company" onCancel={() => setOpen(false)} onOk={() => form.submit()} okText="Create company" confirmLoading={create.isPending} destroyOnHidden>
        <Form form={form} layout="vertical" requiredMark={false} preserve={false} onFinish={(v) => create.mutate({ name: v.name, admin: { name: v.adminName, email: v.adminEmail, ...(v.adminPassword ? { password: v.adminPassword } : {}) } })}>
          <Form.Item name="name" label="Company name" rules={[{ required: true, min: 2, message: 'Enter the company name' }]}>
            <Input />
          </Form.Item>
          <Typography.Text strong>First Company Admin</Typography.Text>
          <Form.Item name="adminName" label="Full name" style={{ marginTop: 8 }} rules={[{ required: true, min: 2, message: 'Enter the name' }]}>
            <Input />
          </Form.Item>
          <Form.Item name="adminEmail" label="Email (login)" rules={[{ required: true, type: 'email', message: 'Enter a valid email' }]}>
            <Input autoComplete="off" />
          </Form.Item>
          <Form.Item
            name="adminPassword"
            label="Starting password"
            extra="Leave empty to generate one. It is shown once."
            rules={[{ min: 8, message: 'Use at least 8 characters' }, { pattern: /(?=.*[A-Za-z])(?=.*\d)/, message: 'Use letters and at least one number' }]}
          >
            <Input.Password autoComplete="new-password" placeholder="Generate for me" />
          </Form.Item>
        </Form>
      </Modal>
      <PasswordNotice result={password} onClose={() => setPassword(null)} />
    </>
  );
}
