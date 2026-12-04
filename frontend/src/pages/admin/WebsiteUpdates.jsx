import { useState } from 'react';
import {
  Alert, App, Button, Card, Collapse, Empty, List, Popconfirm, Segmented, Space, Spin, Table, Tag, Typography,
} from 'antd';
import { SyncOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import api, { errorMessage } from '../../services/api.js';
import Markdown from '../../components/Markdown.jsx';

const TYPE = {
  new_feature: { color: 'purple', text: 'new feature' },
  changed_fact: { color: 'red', text: 'changed fact' },
  wording: { color: 'default', text: 'wording' },
  new_page: { color: 'blue', text: 'new page' },
  removed: { color: 'orange', text: 'page removed' },
};

/** Starts a draft revision of a flagged lesson, with the website change as its note. */
function ReviseButton({ u, lesson }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const facts = u.proposal?.classification?.changed_facts || [];
  const note = [`Website change on ${u.url}: ${u.summary || ''}`, ...facts.map((f) => `- ${f}`)].join('\n').slice(0, 2000);
  const start = useMutation({
    mutationFn: () => api.post(`/admin/lessons/${lesson.id}/revisions`, { origin: 'copy', note, contentUpdateId: u.id }),
    onSuccess: (r) => {
      message.success(r.status === 201 ? 'Draft revision started: edit it or rewrite it with AI in Admin → Course' : 'This lesson already has a draft revision in Admin → Course');
      queryClient.invalidateQueries({ queryKey: ['course'] });
    },
    onError: (err) => message.error(errorMessage(err)),
  });
  if (lesson.status !== 'approved') return null;
  return <Button size="small" type="link" loading={start.isPending} onClick={() => start.mutate()}>Start revision</Button>;
}

function UpdateDetail({ u }) {
  const p = u.proposal || {};
  const a = p.affected;
  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      {p.error && <Alert type="warning" showIcon message={p.error} />}
      {p.classification?.changed_facts?.length > 0 && (
        <Card size="small" title="Changed facts">
          <List size="small" dataSource={p.classification.changed_facts} renderItem={(f) => <List.Item>{f}</List.Item>} />
        </Card>
      )}
      {(p.diff?.removed?.length > 0 || p.diff?.added?.length > 0) && (
        <Card size="small" title="Text changes">
          {p.diff.removed.map((l, i) => <div key={`r${i}`} style={{ color: '#cf1322' }}>− {l}</div>)}
          {p.diff.added.map((l, i) => <div key={`a${i}`} style={{ color: '#389e0d' }}>+ {l}</div>)}
        </Card>
      )}
      {a && (
        <Card size="small" title={`Affected content: ${a.lessons.length} lesson(s), ${a.questions.length} question(s)`}>
          {a.lessons.map((l) => (
            <div key={l.id}>
              Lesson: M{l.module.sort_order} {l.module.title} → {l.title} <Tag>{l.status}</Tag>
              {u.status === 'approved' && <ReviseButton u={u} lesson={l} />}
            </div>
          ))}
          {a.questions.slice(0, 20).map((q) => <div key={q.id}><Typography.Text type="secondary">Question:</Typography.Text> {q.stem} <Tag>{q.status}</Tag></div>)}
          {a.questions.length > 20 && <Typography.Text type="secondary">…and {a.questions.length - 20} more</Typography.Text>}
          <div>
            <Typography.Text type="secondary">
              {u.status === 'approved'
                ? 'Lessons are not edited automatically: "Start revision" drafts a change (learners keep the live text until it is approved in Admin → Course).'
                : 'Approving does not edit these. After approval, start a revision of each lesson here or in Admin → Course.'}
            </Typography.Text>
          </div>
        </Card>
      )}
      {p.chapter && (
        <Card size="small" title={`Draft lesson for module ${p.chapter.suggested_module}: ${p.chapter.title}`}>
          <Markdown>{p.chapter.content_md}</Markdown>
          {p.chapter.key_points?.length > 0 && <List size="small" header="Key points" dataSource={p.chapter.key_points} renderItem={(k) => <List.Item>{k}</List.Item>} />}
        </Card>
      )}
      <Typography.Text type="secondary">
        {u.change_type === 'removed'
          ? 'Approve: the page is retired and its text no longer used by the Assistant or the scorer.'
          : `Approve: the page is re-indexed${p.publish_on_approval ? ' and its new text published (it is part of the course)' : ''}. Reject: nothing changes.`}
        {p.cost_usd ? ` AI cost of this item: $${Number(p.cost_usd).toFixed(4)}.` : ''}
      </Typography.Text>
    </Space>
  );
}

/** Daily website sync queue (doc 09 step 6.5): nothing reaches learners until approved here. */
export default function WebsiteUpdates() {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState('pending');
  const { data, isLoading } = useQuery({
    queryKey: ['content-updates', status],
    queryFn: () => api.get('/admin/content-updates', { params: { status } }).then((r) => r.data),
  });
  const { data: products } = useQuery({ queryKey: ['admin-products'], queryFn: () => api.get('/admin/products').then((r) => r.data.products) });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['content-updates'] });
  const review = useMutation({
    mutationFn: ({ id, decision }) => api.post(`/admin/content-updates/${id}/review`, { decision }, { timeout: 180_000 }),
    onSuccess: (r) => { message.success(`Update ${r.data.update.status}`); refresh(); },
    onError: (err) => message.error(errorMessage(err)),
  });
  const resync = useMutation({
    mutationFn: (productId) => api.post(`/admin/products/${productId}/sync`),
    onSuccess: () => message.success('Sync queued. New items appear here when it finishes.'),
    onError: (err) => message.error(errorMessage(err)),
  });

  return (
    <>
      <Space style={{ marginBottom: 12, width: '100%', justifyContent: 'space-between' }} wrap>
        <Segmented
          value={status}
          onChange={setStatus}
          options={['pending', 'approved', 'rejected'].map((s) => ({ value: s, label: `${s}${data?.counts?.[s] ? ` (${data.counts[s]})` : ''}` }))}
        />
        <Space>
          {data?.runs?.[0] && (
            <Typography.Text type="secondary">
              Last sync {dayjs(data.runs[0].started_at).format('DD MMM HH:mm')}: {data.runs[0].status}, {data.runs[0].pages_checked} checked, {data.runs[0].pages_changed} changed, {data.runs[0].pages_new} new
            </Typography.Text>
          )}
          {products?.map((p) => (
            <Button key={p.id} icon={<SyncOutlined />} loading={resync.isPending} onClick={() => resync.mutate(p.id)}>Re-sync {p.name} now</Button>
          ))}
        </Space>
      </Space>
      {isLoading ? <Spin /> : !data?.updates?.length ? (
        <Empty description={status === 'pending' ? 'Nothing waiting for review. The website is checked daily at 02:00 IST.' : 'None'} />
      ) : (
        <Collapse
          items={data.updates.map((u) => ({
            key: u.id,
            label: (
              <Space wrap>
                <Tag color={TYPE[u.change_type]?.color}>{TYPE[u.change_type]?.text || u.change_type}</Tag>
                <Typography.Text strong>{u.summary}</Typography.Text>
                {u.proposal?.affected && <Typography.Text type="secondary">{u.proposal.affected.lessons.length} lesson(s), {u.proposal.affected.questions.length} question(s)</Typography.Text>}
                <Typography.Text type="secondary">{dayjs(u.created_at).format('DD MMM HH:mm')}</Typography.Text>
              </Space>
            ),
            extra: u.status === 'pending' && (
              <Space onClick={(e) => e.stopPropagation()}>
                <Popconfirm title="Approve this update?" onConfirm={() => review.mutate({ id: u.id, decision: 'approved' })}>
                  <Button size="small" type="primary" loading={review.isPending && review.variables?.id === u.id}>Approve</Button>
                </Popconfirm>
                <Button size="small" onClick={() => review.mutate({ id: u.id, decision: 'rejected' })}>Reject</Button>
              </Space>
            ),
            children: (
              <>
                <Typography.Paragraph><a href={u.url} target="_blank" rel="noreferrer">{u.url}</a></Typography.Paragraph>
                <UpdateDetail u={u} />
              </>
            ),
          }))}
        />
      )}
    </>
  );
}

/** Certificates issued (doc 09 step 6.3): list, verify link, revoke. */
export function CertificatesPanel() {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const { data: products } = useQuery({ queryKey: ['admin-products'], queryFn: () => api.get('/admin/products').then((r) => r.data.products) });
  const productId = products?.[0]?.id;
  const { data, isLoading } = useQuery({
    queryKey: ['admin-certificates', productId],
    queryFn: () => api.get(`/admin/products/${productId}/certificates`).then((r) => r.data.certificates),
    enabled: !!productId,
  });
  const revoke = useMutation({
    mutationFn: (id) => api.post(`/admin/certificates/${id}/revoke`),
    onSuccess: () => { message.success('Certificate revoked'); queryClient.invalidateQueries({ queryKey: ['admin-certificates'] }); },
    onError: (err) => message.error(errorMessage(err)),
  });
  return (
    <Table
      size="small"
      rowKey="id"
      loading={isLoading}
      dataSource={data || []}
      locale={{ emptyText: 'No certificates issued yet' }}
      columns={[
        { title: 'Learner', dataIndex: 'user', render: (u) => <>{u.name} <Typography.Text type="secondary">{u.email}</Typography.Text></> },
        { title: 'Code', dataIndex: 'code', render: (c) => <a href={`/verify/${encodeURIComponent(c)}`} target="_blank" rel="noreferrer">{c}</a> },
        { title: 'Issued', dataIndex: 'issued_at', render: (v) => dayjs(v).format('DD MMM YYYY') },
        { title: 'Overall', dataIndex: 'overall', render: (v) => `${v}%` },
        { title: 'Buyers', dataIndex: 'details', render: (d) => (d?.personas || []).join(', ') },
        { title: 'Status', render: (_, c) => <Space size={4}><Tag color={c.status === 'valid' ? 'green' : 'red'}>{c.status}</Tag>{c.is_pilot && <Tag color="blue">pilot</Tag>}</Space> },
        {
          title: '',
          render: (_, c) => c.status === 'valid' && (
            <Popconfirm title="Revoke this certificate?" description="The verification page will show it as revoked. The learner must pass a new certification call." onConfirm={() => revoke.mutate(c.id)}>
              <Button size="small" danger>Revoke</Button>
            </Popconfirm>
          ),
        },
      ]}
    />
  );
}
