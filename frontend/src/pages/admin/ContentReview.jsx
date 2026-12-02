import { useState } from 'react';
import {
  App, Button, Descriptions, Empty, Form, Input, List, Modal, Select, Space, Table, Tabs, Tag, Typography,
} from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import api, { errorMessage } from '../../services/api.js';

const CATEGORIES = ['price', 'privacy_trust', 'competitor', 'adoption', 'value_roi', 'fit_scope', 'setup_support', 'other'];
const STATUS_COLOR = { draft: 'gold', approved: 'green', rejected: 'red' };

const label = (s) => s.replace(/_/g, ' ');

function useProducts() {
  return useQuery({
    queryKey: ['admin-products'],
    queryFn: () => api.get('/admin/products').then((r) => r.data.products),
  });
}

// ── Segment profiles ──────────────────────────────────────────────────

function ProfileDetail({ profile }) {
  const list = (title, items, render = (x) => x) =>
    items?.length ? (
      <List size="small" header={<b>{title}</b>} dataSource={items} renderItem={(x) => <List.Item>{render(x)}</List.Item>} />
    ) : null;
  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      <Typography.Paragraph>{profile.summary}</Typography.Paragraph>
      {list('Pains', profile.pains)}
      {list('Goals', profile.goals)}
      {list('Measures', profile.measures)}
      {list('Objections', profile.objections, (o) => <span><b>{o.objection}</b> — {o.supported_answer}</span>)}
      {list('FAQs', profile.faqs, (f) => <span><b>{f.question}</b> — {f.answer}</span>)}
      {list('Proof points', profile.proof_points)}
      <Typography.Text type="secondary">
        {profile._meta?.model} · {profile._meta?.prompt_version}
      </Typography.Text>
    </Space>
  );
}

function SegmentsPanel({ productId }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ['segments', productId],
    queryFn: () => api.get(`/admin/products/${productId}/segments`).then((r) => r.data.segments),
    enabled: !!productId,
  });
  const approve = useMutation({
    mutationFn: (id) => api.post(`/admin/segments/${id}/approve`),
    onSuccess: () => {
      message.success('Segment approved');
      queryClient.invalidateQueries({ queryKey: ['segments', productId] });
    },
    onError: (err) => message.error(errorMessage(err)),
  });

  return (
    <Table
      rowKey="id"
      size="small"
      loading={isLoading}
      dataSource={data || []}
      pagination={false}
      expandable={{
        expandedRowRender: (row) => (row.profile?.summary ? <ProfileDetail profile={row.profile} /> : <Empty description="Not generated yet" />),
      }}
      columns={[
        { title: 'Dimension', dataIndex: 'dimension', width: 110 },
        { title: 'Segment', dataIndex: 'name' },
        { title: 'Page', dataIndex: 'source_url', render: (u) => u && <a href={u} target="_blank" rel="noreferrer">{u.replace(/^https?:\/\/[^/]+/, '')}</a> },
        {
          title: 'Content',
          render: (_, r) => r.profile?.summary
            ? `${r.profile.pains?.length ?? 0} pains · ${r.profile.objections?.length ?? 0} objections · ${r.profile.faqs?.length ?? 0} FAQs`
            : '—',
        },
        { title: 'Status', dataIndex: 'status', width: 100, render: (s) => <Tag color={STATUS_COLOR[s]}>{s}</Tag> },
        {
          title: '',
          width: 100,
          render: (_, row) => row.status !== 'approved' && row.profile?.summary && (
            <Button size="small" type="primary" loading={approve.isPending && approve.variables === row.id} onClick={() => approve.mutate(row.id)}>
              Approve
            </Button>
          ),
        },
      ]}
    />
  );
}

// ── Objection library ─────────────────────────────────────────────────

function EditObjectionModal({ item, onClose, productId }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm();
  const save = useMutation({
    mutationFn: (values) => api.patch(`/admin/objections/${item.id}`, {
      ...values,
      proof_point: values.proof_point?.trim() || null,
      competitor: values.competitor?.trim() || null,
    }),
    onSuccess: () => {
      message.success('Saved as draft. Approve it when ready.');
      queryClient.invalidateQueries({ queryKey: ['objections', productId] });
      onClose();
    },
    onError: (err) => message.error(errorMessage(err)),
  });

  return (
    <Modal
      open={!!item}
      title="Edit objection"
      onCancel={onClose}
      onOk={() => form.submit()}
      okText="Save"
      confirmLoading={save.isPending}
      width={720}
      destroyOnHidden
    >
      {item && (
        <Form form={form} layout="vertical" initialValues={item} onFinish={(v) => save.mutate(v)}>
          <Form.Item name="category" label="Category" rules={[{ required: true }]}>
            <Select options={CATEGORIES.map((c) => ({ value: c, label: label(c) }))} />
          </Form.Item>
          <Form.Item name="objection" label="Buyer says" rules={[{ required: true, min: 3 }]}>
            <Input.TextArea autoSize={{ minRows: 2 }} />
          </Form.Item>
          <Form.Item name="response" label="Salesperson replies" rules={[{ required: true, min: 3 }]}>
            <Input.TextArea autoSize={{ minRows: 3 }} />
          </Form.Item>
          <Form.Item name="proof_point" label="Proof point">
            <Input.TextArea autoSize={{ minRows: 1 }} />
          </Form.Item>
          <Form.Item name="competitor" label="Competitor">
            <Input />
          </Form.Item>
          <Form.Item name="segment_tags" label="Segment tags">
            <Select mode="tags" />
          </Form.Item>
        </Form>
      )}
    </Modal>
  );
}

function ObjectionsPanel({ productId }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [filters, setFilters] = useState({ status: 'draft' });
  const [selected, setSelected] = useState([]);
  const [editing, setEditing] = useState(null);

  const { data, isLoading } = useQuery({
    queryKey: ['objections', productId, filters],
    queryFn: () => api.get(`/admin/products/${productId}/objections`, { params: filters }).then((r) => r.data.objections),
    enabled: !!productId,
  });
  const review = useMutation({
    mutationFn: ({ ids, decision }) => api.post('/admin/objections/review', { ids, decision }),
    onSuccess: (res, { decision }) => {
      message.success(`${res.data.updated} item(s) ${decision}`);
      setSelected([]);
      queryClient.invalidateQueries({ queryKey: ['objections', productId] });
    },
    onError: (err) => message.error(errorMessage(err)),
  });
  const groups = [...new Set((data || []).map((o) => o.group_key))].sort();

  return (
    <>
      <Space wrap style={{ marginBottom: 12 }}>
        <Select
          style={{ width: 140 }}
          allowClear
          placeholder="Status"
          value={filters.status}
          onChange={(status) => setFilters((f) => ({ ...f, status }))}
          options={['draft', 'approved', 'rejected'].map((s) => ({ value: s, label: s }))}
        />
        <Select
          style={{ width: 170 }}
          allowClear
          placeholder="Category"
          value={filters.category}
          onChange={(category) => setFilters((f) => ({ ...f, category }))}
          options={CATEGORIES.map((c) => ({ value: c, label: label(c) }))}
        />
        <Select
          style={{ width: 210 }}
          allowClear
          placeholder="Group"
          value={filters.group}
          onChange={(group) => setFilters((f) => ({ ...f, group }))}
          options={groups.map((g) => ({ value: g, label: g }))}
        />
        <Button type="primary" disabled={!selected.length} loading={review.isPending}
          onClick={() => review.mutate({ ids: selected, decision: 'approved' })}>
          Approve {selected.length || ''}
        </Button>
        <Button danger disabled={!selected.length} loading={review.isPending}
          onClick={() => review.mutate({ ids: selected, decision: 'rejected' })}>
          Reject {selected.length || ''}
        </Button>
        <Typography.Text type="secondary">{data?.length ?? 0} item(s)</Typography.Text>
      </Space>
      <Table
        rowKey="id"
        size="small"
        loading={isLoading}
        dataSource={data || []}
        pagination={{ pageSize: 25, showSizeChanger: false }}
        rowSelection={{ selectedRowKeys: selected, onChange: setSelected }}
        expandable={{
          expandedRowRender: (r) => (
            <Descriptions size="small" column={1} bordered>
              {r.proof_point && <Descriptions.Item label="Proof">{r.proof_point}</Descriptions.Item>}
              <Descriptions.Item label="Sources">
                {r.source_urls.map((u) => <div key={u}><a href={u} target="_blank" rel="noreferrer">{u}</a></div>)}
              </Descriptions.Item>
              <Descriptions.Item label="Generated by">{r.model} · {r.prompt_version}</Descriptions.Item>
            </Descriptions>
          ),
        }}
        columns={[
          { title: 'Category', dataIndex: 'category', width: 120, render: (c, r) => <>{label(c)}{r.competitor && <div><Tag>{r.competitor}</Tag></div>}</> },
          { title: 'Buyer says', dataIndex: 'objection', width: '28%' },
          { title: 'Salesperson replies', dataIndex: 'response' },
          { title: 'Segments', dataIndex: 'segment_tags', width: 170, render: (tags) => tags.map((t) => <Tag key={t} style={{ marginBottom: 4 }}>{t}</Tag>) },
          { title: 'Status', dataIndex: 'status', width: 90, render: (s) => <Tag color={STATUS_COLOR[s]}>{s}</Tag> },
          { title: '', width: 60, render: (_, r) => <Button size="small" onClick={() => setEditing(r)}>Edit</Button> },
        ]}
      />
      <EditObjectionModal item={editing} productId={productId} onClose={() => setEditing(null)} />
    </>
  );
}

/** Review screen for AI-generated content: nothing reaches learners until approved here. */
export default function ContentReview() {
  const { data: products, isLoading } = useProducts();
  const [chosen, setChosen] = useState(null);
  const productId = chosen || products?.[0]?.id;

  return (
    <>
      <Space style={{ marginBottom: 12 }}>
        <Typography.Text>Product</Typography.Text>
        <Select
          style={{ width: 220 }}
          loading={isLoading}
          value={productId}
          onChange={setChosen}
          options={(products || []).map((p) => ({ value: p.id, label: p.name }))}
        />
      </Space>
      {productId && (
        <Tabs
          type="card"
          items={[
            { key: 'objections', label: 'Objection library', children: <ObjectionsPanel productId={productId} /> },
            { key: 'segments', label: 'Segment profiles', children: <SegmentsPanel productId={productId} /> },
          ]}
        />
      )}
    </>
  );
}
