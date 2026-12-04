/**
 * Admin → Products (G2): add a product, set up its website, documents and sales
 * settings, and run the onboarding steps that used to be CLI scripts. Every AI result
 * is a draft to approve in Content review, Course and Personas.
 */
import { useEffect, useState } from 'react';
import {
  Alert, App, Button, Card, Col, Descriptions, Empty, Form, Input, InputNumber, Modal, Popconfirm, Row, Select, Space, Switch,
  Table, Tabs, Tag, Tooltip, Typography, Upload,
} from 'antd';
import {
  DeleteOutlined, PlayCircleOutlined, PlusOutlined, ReloadOutlined, UploadOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import api, { errorMessage } from '../../services/api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { ORG_ADMIN_ROLES } from '../../constants/roles.js';
import { useAdminProduct } from './AdminProduct.jsx';

const DIMENSIONS = ['need', 'team', 'industry', 'role', 'size', 'custom'];
const STATE = {
  queued: { color: 'blue', text: 'queued' },
  running: { color: 'processing', text: 'running' },
  done: { color: 'green', text: 'done' },
  failed: { color: 'red', text: 'failed' },
};
const ORIGIN = {
  saved: { color: 'green', text: 'Saved here' },
  file: { color: 'gold', text: 'From the data file (not saved here yet)' },
  none: { color: 'default', text: 'Not set' },
};
const ACCEPT = '.pdf,.docx,.pptx,.txt,.md';

const lines = (text) => (text || '').split('\n').map((l) => l.trim()).filter(Boolean);
const joinLines = (list) => (list || []).join('\n');
const emptyToNull = (v) => (v === '' || v === undefined ? null : v);

function useSetup(productId) {
  return useQuery({
    queryKey: ['product-setup', productId],
    queryFn: () => api.get(`/admin/products/${productId}/setup`).then((r) => r.data),
    enabled: !!productId,
    // Poll while a step is queued or running
    refetchInterval: (q) => (Object.values(q.state.data?.onboarding || {}).some((s) => ['queued', 'running'].includes(s?.state)) ? 5000 : false),
  });
}

function useSaveSettings(productId, label) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (parts) => api.put(`/admin/products/${productId}/settings`, parts).then((r) => r.data),
    onSuccess: (data) => {
      queryClient.setQueryData(['product-setup', productId], data);
      message.success(`${label} saved`);
    },
    onError: (err) => message.error(errorMessage(err)),
  });
}

function OriginTag({ origin }) {
  const o = ORIGIN[origin] || ORIGIN.none;
  return <Tag color={o.color}>{o.text}</Tag>;
}

// ── New product ───────────────────────────────────────────────────────

function NewProductModal({ open, onClose }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const { setProductId } = useAdminProduct();
  const [form] = Form.useForm();
  const create = useMutation({
    mutationFn: (values) => api.post('/admin/products', values).then((r) => r.data),
    onSuccess: (data) => {
      message.success(`${data.product.name} added with its sales program`);
      queryClient.invalidateQueries({ queryKey: ['admin-products'] });
      queryClient.invalidateQueries({ queryKey: ['manager-programs'] });
      setProductId(data.product.id);
      onClose();
    },
    onError: (err) => message.error(errorMessage(err)),
  });
  return (
    <Modal open={open} onCancel={onClose} title="New product" okText="Add product" confirmLoading={create.isPending} onOk={() => form.submit()} destroyOnHidden>
      <Typography.Paragraph type="secondary">
        Adds the product and its sales program with the six readiness skills. Next, add documents or check the website,
        fill in the sales facts, then run the onboarding steps.
      </Typography.Paragraph>
      <Form form={form} layout="vertical" preserve={false} onFinish={(v) => create.mutate({ ...v, website_url: emptyToNull(v.website_url), sitemap_url: emptyToNull(v.sitemap_url) })}>
        <Form.Item name="name" label="Product name" rules={[{ required: true, min: 2, message: 'Enter the product name' }]}>
          <Input maxLength={200} />
        </Form.Item>
        <Form.Item name="website_url" label="Website" extra="Optional. Leave empty for a product known only from documents.">
          <Input placeholder="https://example.com" maxLength={500} />
        </Form.Item>
        <Form.Item name="sitemap_url" label="Sitemap" extra="Empty: the website address + /sitemap.xml.">
          <Input placeholder="https://example.com/sitemap.xml" maxLength={500} />
        </Form.Item>
        <Form.Item name="exclude_paths" label="Pages never read" extra="Path starts, e.g. /careers/. Blog and admin paths are always skipped.">
          <Select mode="tags" tokenSeparators={[',', ' ']} placeholder="/careers/" />
        </Form.Item>
      </Form>
    </Modal>
  );
}

// ── Onboarding steps ──────────────────────────────────────────────────

const STEPS = [
  {
    key: 'ingest',
    title: '1. Read website and documents',
    text: 'Reads every website page (from the sitemap, or by following links; JavaScript pages in a headless browser) and every uploaded document, splits them into passages and indexes them for search. Safe to repeat: unchanged pages cost nothing.',
    result: (r) => [
      r.website && `${r.website.checked} pages ${r.website.discovery === 'crawl' ? 'found by following links' : 'in the sitemap'}, ${r.website.added} new, ${r.website.changed} changed`,
      r.website?.browser > 0 && `${r.website.browser} read with the browser`,
      r.website?.truncated && 'stopped at the page limit',
      `${r.indexed} sources indexed, ${r.chunks} passages (${r.embedded} new)`,
      r.segments && `${r.segments.total} segment pages listed`,
    ],
  },
  {
    key: 'segments',
    title: '2. Build segment profiles',
    text: 'One AI call per segment page: pains, goals, objections and proof for each buyer group. Drafts: approve them in Content review → Segment profiles.',
    result: (r) => [`${r.built} built, ${r.skipped} approved and unchanged`],
  },
  {
    key: 'objections',
    title: '3. Build objection library',
    text: 'One AI call per objection group, plus one per segment dimension. Drafts: approve them in Content review → Objection library.',
    result: (r) => [`${r.groups} groups, ${r.items} objections`],
  },
  {
    key: 'personas',
    title: '4. Build buyer personas',
    text: 'One AI call per persona preset not built yet. Drafts: approve them in Personas. Build after the objection library is approved, so buyers raise real objections.',
    result: (r) => [`${r.built} built, ${r.skipped} already built`],
  },
];

function StepRow({ step, state, estimate, productId }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const run = useMutation({
    mutationFn: () => api.post(`/admin/products/${productId}/onboarding/${step.key}`, {}),
    onSuccess: () => {
      message.success('Started. This page updates when it finishes.');
      queryClient.invalidateQueries({ queryKey: ['product-setup', productId] });
    },
    onError: (err) => message.error(errorMessage(err)),
  });
  const busy = ['queued', 'running'].includes(state?.state);
  const s = STATE[state?.state];
  const result = state?.state === 'done' && state.result ? step.result(state.result).filter(Boolean) : [];
  const cost = state?.result?.costUsd;
  return (
    <Card size="small" style={{ marginBottom: 12 }}>
      <Row gutter={16} align="middle" wrap={false}>
        <Col flex="auto">
          <Space wrap style={{ marginBottom: 4 }}>
            <Typography.Text strong>{step.title}</Typography.Text>
            {s ? <Tag color={s.color}>{s.text}</Tag> : <Tag>not run</Tag>}
            {state?.finished_at && <Typography.Text type="secondary">{dayjs(state.finished_at).format('DD MMM HH:mm')}</Typography.Text>}
          </Space>
          <Typography.Paragraph type="secondary" style={{ marginBottom: 4 }}>{step.text}</Typography.Paragraph>
          {result.length > 0 && (
            <Typography.Text>{result.join(' · ')}{cost ? ` · $${cost.toFixed(2)}` : ''}</Typography.Text>
          )}
          {state?.result?.failed?.length > 0 && (
            <Typography.Paragraph type="warning" style={{ marginBottom: 0 }}>
              {state.result.failed.length} failed: {state.result.failed.slice(0, 3).map((f) => f.url || f.name).join(', ')}
            </Typography.Paragraph>
          )}
          {state?.state === 'failed' && <Alert type="error" showIcon style={{ marginTop: 8 }} message={state.error} />}
        </Col>
        <Col flex="none">
          <Popconfirm
            title={`Run "${step.title.slice(3)}"?`}
            description={estimate ? `Estimated AI cost: about $${estimate.toFixed(2)}.` : 'Costs a few cents at most.'}
            onConfirm={() => run.mutate()}
            disabled={busy}
          >
            <Button type="primary" icon={<PlayCircleOutlined />} loading={run.isPending || busy}>
              {state?.state ? 'Run again' : 'Run'}
            </Button>
          </Popconfirm>
        </Col>
      </Row>
    </Card>
  );
}

function OverviewTab({ setup }) {
  const { counts } = setup;
  const sum = (o) => Object.values(o || {}).reduce((n, v) => n + v, 0);
  const sourceCount = (type) => counts.sources.filter((s) => s.type === type && s.status === 'active').reduce((n, s) => n + s.count, 0);
  const pair = (o, a = 'approved') => `${o?.[a] || 0} approved of ${sum(o)}`;
  return (
    <>
      <Descriptions size="small" bordered column={{ xs: 1, md: 2, xl: 3 }} style={{ marginBottom: 16 }}>
        <Descriptions.Item label="Web pages">{sourceCount('website')}</Descriptions.Item>
        <Descriptions.Item label="Documents">{sourceCount('document')}</Descriptions.Item>
        <Descriptions.Item label="Passages">{sum(counts.chunks) - (counts.chunks.superseded || 0)} ({counts.chunks.published || 0} published)</Descriptions.Item>
        <Descriptions.Item label="Segment profiles">{pair(counts.segments)}</Descriptions.Item>
        <Descriptions.Item label="Objections">{pair(counts.objections)}</Descriptions.Item>
        <Descriptions.Item label="Personas">{pair(counts.personas)}</Descriptions.Item>
        <Descriptions.Item label="Course modules">{sum(counts.modules) ? `${counts.modules.published || 0} published of ${sum(counts.modules)}` : 'No outline yet'}</Descriptions.Item>
        <Descriptions.Item label="Sales program">{setup.program?.name || '–'}</Descriptions.Item>
        <Descriptions.Item label="Listed for sign-up">{setup.product.status === 'published' ? 'Yes' : 'No'}</Descriptions.Item>
      </Descriptions>
      {STEPS.map((step) => (
        <StepRow key={step.key} step={step} state={setup.onboarding[step.key]} estimate={setup.estimates[step.key]} productId={setup.product.id} />
      ))}
      <Alert
        type="info"
        showIcon
        message="After these steps"
        description="Approve the segment profiles and objections in Content review, then open Course → Build academy: it writes the outline, the lessons and the quiz questions, and stops at each approval. Publish the modules there, and approve the personas. Learners see nothing until it is approved."
      />
    </>
  );
}

// ── Website and documents ─────────────────────────────────────────────

function WebsiteForm({ setup }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm();
  const { product } = setup;
  useEffect(() => {
    form.setFieldsValue({ name: product.name, website_url: product.website_url, sitemap_url: product.sitemap_url, exclude_paths: product.exclude_paths });
  }, [product, form]);
  const save = useMutation({
    mutationFn: (v) => api.patch(`/admin/products/${product.id}`, v).then((r) => r.data),
    onSuccess: (data) => {
      queryClient.setQueryData(['product-setup', product.id], data);
      queryClient.invalidateQueries({ queryKey: ['admin-products'] });
      message.success('Product saved');
    },
    onError: (err) => message.error(errorMessage(err)),
  });
  return (
    <Card size="small" title="Product and website" style={{ marginBottom: 16 }}>
      <Form form={form} layout="vertical" onFinish={(v) => save.mutate({ ...v, website_url: emptyToNull(v.website_url), sitemap_url: emptyToNull(v.sitemap_url) })}>
        <Row gutter={16}>
          <Col xs={24} md={8}><Form.Item name="name" label="Name" rules={[{ required: true, min: 2 }]}><Input maxLength={200} /></Form.Item></Col>
          <Col xs={24} md={8}><Form.Item name="website_url" label="Website"><Input placeholder="https://example.com" maxLength={500} /></Form.Item></Col>
          <Col xs={24} md={8}><Form.Item name="sitemap_url" label="Sitemap" extra="Optional. Without a sitemap (or if it is broken) the site is read by following its links."><Input placeholder="https://example.com/sitemap.xml" maxLength={500} /></Form.Item></Col>
        </Row>
        <Form.Item name="exclude_paths" label="Pages never read" extra="Path starts such as /careers/. Blog and admin paths are always skipped.">
          <Select mode="tags" tokenSeparators={[',', ' ']} />
        </Form.Item>
        <Button type="primary" htmlType="submit" loading={save.isPending}>Save</Button>
      </Form>
    </Card>
  );
}

/** How the website is read (G2c): plain HTTP, the headless browser, or automatic; page limit for crawls. */
function WebsiteReadingForm({ setup }) {
  const [form] = Form.useForm();
  const save = useSaveSettings(setup.product.id, 'Website reading');
  useEffect(() => {
    const w = setup.settings.website || {};
    // No saved mode = page source only (how products read before G2c, e.g. MeraWork)
    form.setFieldsValue({ fetch_mode: w.fetch_mode || 'http', max_pages: w.max_pages || 300 });
  }, [setup.settings.website, form]);
  return (
    <Card size="small" title="How to read the website" style={{ marginBottom: 16 }}>
      <Form form={form} layout="vertical" onFinish={(v) => save.mutate({ website: { fetch_mode: v.fetch_mode, max_pages: v.max_pages } })}>
        <Row gutter={16}>
          <Col xs={24} md={16}>
            <Form.Item
              name="fetch_mode"
              label="Reading"
              extra="Automatic reads each page directly and opens it in a headless browser only when its text is built by JavaScript (almost no text in the page source)."
            >
              <Select
                options={[
                  { value: 'auto', label: 'Automatic (recommended)' },
                  { value: 'http', label: 'Page source only (fastest; for classic websites)' },
                  { value: 'browser', label: 'Always in a browser (JavaScript sites; slower)' },
                ]}
              />
            </Form.Item>
          </Col>
          <Col xs={24} md={8}>
            <Form.Item name="max_pages" label="Page limit when following links" extra="Only used without a sitemap.">
              <InputNumber min={1} max={2000} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
        </Row>
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          message="Interactive demos and live dashboards show made-up sample data in a browser (names, hours, counts). Add such pages to “Pages never read” above, so the course never learns from them."
        />
        <Button type="primary" htmlType="submit" loading={save.isPending}>Save</Button>
      </Form>
    </Card>
  );
}

function DocumentsCard({ productId }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const { data: docs, isLoading } = useQuery({
    queryKey: ['product-documents', productId],
    queryFn: () => api.get(`/admin/products/${productId}/documents`).then((r) => r.data.documents),
    // Refresh while a new upload is still being indexed
    refetchInterval: (q) => (q.state.data?.some((d) => d.chunks === 0) ? 8000 : false),
  });
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['product-documents', productId] });
    queryClient.invalidateQueries({ queryKey: ['product-setup', productId] });
  };
  const upload = useMutation({
    mutationFn: ({ file, replaceId }) => {
      const body = new FormData();
      body.append('file', file);
      if (replaceId) body.append('replaceId', replaceId);
      return api.post(`/admin/products/${productId}/documents`, body, { timeout: 180_000 }).then((r) => r.data);
    },
    onSuccess: (d) => {
      message.success(d.unchanged ? 'Same text as before: nothing to update' : `${d.document.title} uploaded; indexing in the background`);
      refresh();
    },
    onError: (err) => message.error(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: (id) => api.delete(`/admin/documents/${id}`).then((r) => r.data),
    onSuccess: () => {
      message.success('Document removed');
      refresh();
    },
    onError: (err) => message.error(errorMessage(err)),
  });
  const picker = (replaceId) => ({
    accept: ACCEPT,
    showUploadList: false,
    beforeUpload: (file) => {
      upload.mutate({ file, replaceId });
      return false; // we send it ourselves
    },
  });
  return (
    <Card
      size="small"
      title="Documents"
      extra={(
        <Upload {...picker(null)}>
          <Button icon={<UploadOutlined />} loading={upload.isPending && !upload.variables?.replaceId}>Upload</Button>
        </Upload>
      )}
    >
      <Typography.Paragraph type="secondary">
        PDF, Word (.docx), PowerPoint (.pptx), .txt or .md, up to 15 MB: brochures, price lists, sales decks, product manuals.
        The text is read on upload; scanned PDFs need OCR first. A document can be used in segment pages and objection groups
        with its reference (doc://…), or with the prefix doc:// for all documents.
      </Typography.Paragraph>
      <Table
        size="small"
        rowKey="id"
        loading={isLoading}
        dataSource={docs || []}
        pagination={false}
        locale={{ emptyText: 'No documents yet' }}
        columns={[
          {
            title: 'Document',
            render: (_, d) => (
              <Space direction="vertical" size={0}>
                <b>{d.title}</b>
                <Typography.Text type="secondary" copyable={{ text: d.url, tooltips: ['Copy reference', 'Copied'] }} style={{ fontSize: 12 }}>{d.file_name}</Typography.Text>
              </Space>
            ),
          },
          { title: 'Text', dataIndex: 'characters', width: 110, render: (n) => `${Math.round(n / 1000)}k chars` },
          { title: 'Passages', dataIndex: 'chunks', width: 110, render: (n) => (n ? n : <Tag color="processing">indexing</Tag>) },
          { title: 'Updated', dataIndex: 'fetched_at', width: 140, render: (v) => dayjs(v).format('DD MMM HH:mm') },
          {
            title: '',
            width: 190,
            render: (_, d) => (
              <Space size={4}>
                <Upload {...picker(d.id)}>
                  <Tooltip title="Upload a new version of this document">
                    <Button size="small" icon={<ReloadOutlined />} loading={upload.isPending && upload.variables?.replaceId === d.id}>Replace</Button>
                  </Tooltip>
                </Upload>
                <Popconfirm
                  title="Remove this document?"
                  description="Its passages leave the knowledge base. Lessons written from it keep their text."
                  onConfirm={() => remove.mutate(d.id)}
                >
                  <Button size="small" danger icon={<DeleteOutlined />} loading={remove.isPending && remove.variables === d.id} />
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />
    </Card>
  );
}

// ── Settings forms ────────────────────────────────────────────────────

function SettingsCard({ title, origin, help, children, form, onFinish, saving }) {
  return (
    <Card size="small" title={<Space>{title}<OriginTag origin={origin} /></Space>}>
      {help && <Typography.Paragraph type="secondary">{help}</Typography.Paragraph>}
      <Form form={form} layout="vertical" onFinish={onFinish}>
        {children}
        <Button type="primary" htmlType="submit" loading={saving}>Save</Button>
      </Form>
    </Card>
  );
}

function FactsForm({ setup }) {
  const [form] = Form.useForm();
  const save = useSaveSettings(setup.product.id, 'Sales facts');
  useEffect(() => {
    const f = setup.settings.facts || {};
    form.setFieldsValue({ buyer_summary: f.buyer_summary, pricing_rule: f.pricing_rule, top_competitors: f.top_competitors || [] });
  }, [setup.settings.facts, form]);
  return (
    <SettingsCard
      title="Sales facts"
      origin={setup.origin.facts}
      form={form}
      saving={save.isPending}
      help="Used by every lesson, quiz question, buyer and scorecard. The pricing rule stops the AI from inventing prices or discounts."
      onFinish={(v) => save.mutate({ facts: { buyer_summary: v.buyer_summary || '', pricing_rule: v.pricing_rule || '', top_competitors: v.top_competitors || [] } })}
    >
      <Form.Item name="buyer_summary" label="What the product is, in one or two sentences">
        <Input.TextArea rows={2} maxLength={2000} showCount />
      </Form.Item>
      <Form.Item name="pricing_rule" label="Pricing rule" extra="The exact prices, plans, trial and minimums a salesperson may quote.">
        <Input.TextArea rows={3} maxLength={3000} showCount />
      </Form.Item>
      <Form.Item name="top_competitors" label="Top competitors" extra="Only these get comparison lessons and competitor objections.">
        <Select mode="tags" tokenSeparators={[',']} />
      </Form.Item>
    </SettingsCard>
  );
}

function CourseSettingsForm({ setup }) {
  const [form] = Form.useForm();
  const save = useSaveSettings(setup.product.id, 'Course settings');
  useEffect(() => {
    const c = setup.settings.course || {};
    form.setFieldsValue({
      target_modules: c.target_modules || '10 to 15',
      lessons_per_module: c.lessons_per_module || '3 to 5',
      comparison_path: c.comparison_path || '',
      exclude_paths: c.exclude_paths || [],
      suggested_outline: joinLines(c.suggested_outline),
    });
  }, [setup.settings.course, form]);
  return (
    <SettingsCard
      title="Course settings"
      origin={setup.origin.course}
      form={form}
      saving={save.isPending}
      help="Guides Course → Generate outline. The outline is still a draft you edit and approve."
      onFinish={(v) => save.mutate({
        course: {
          target_modules: v.target_modules,
          lessons_per_module: v.lessons_per_module,
          comparison_path: emptyToNull(v.comparison_path),
          exclude_paths: v.exclude_paths || [],
          suggested_outline: lines(v.suggested_outline),
        },
      })}
    >
      <Row gutter={16}>
        <Col xs={24} md={8}><Form.Item name="target_modules" label="Modules" rules={[{ required: true }]}><Input placeholder="10 to 15" maxLength={20} /></Form.Item></Col>
        <Col xs={24} md={8}><Form.Item name="lessons_per_module" label="Lessons per module" rules={[{ required: true }]}><Input placeholder="3 to 5" maxLength={20} /></Form.Item></Col>
        <Col xs={24} md={8}><Form.Item name="comparison_path" label="Comparison pages path" extra="e.g. /comparisons/; only top competitors are used."><Input maxLength={200} /></Form.Item></Col>
      </Row>
      <Form.Item name="exclude_paths" label="Pages left out of the course" extra="Read for search, but not used for lessons (sign-up, contact, legal pages…).">
        <Select mode="tags" tokenSeparators={[',', ' ']} />
      </Form.Item>
      <Form.Item name="suggested_outline" label="Suggested modules" extra="One per line. The AI follows it where the material supports it.">
        <Input.TextArea rows={8} />
      </Form.Item>
    </SettingsCard>
  );
}

function SegmentsForm({ setup }) {
  const [form] = Form.useForm();
  const save = useSaveSettings(setup.product.id, 'Segment pages');
  useEffect(() => {
    form.setFieldsValue({ segments: setup.settings.segments || [] });
  }, [setup.settings.segments, form]);
  return (
    <SettingsCard
      title="Segment pages"
      origin={setup.origin.segments}
      form={form}
      saving={save.isPending}
      help="Buyer groups (by need, team, industry, role or size) and the page or document that describes each one. Each gets a segment profile, and buyers and lessons are tagged with them."
      onFinish={(v) => save.mutate({ segments: (v.segments || []).map((s) => ({ dimension: s.dimension, name: s.name.trim(), url: s.url.trim() })) })}
    >
      <Form.List name="segments">
        {(fields, { add, remove }) => (
          <>
            {fields.map(({ key, name }) => (
              <Row gutter={8} key={key} wrap={false}>
                <Col flex="140px">
                  <Form.Item name={[name, 'dimension']} rules={[{ required: true, message: 'Choose' }]}>
                    <Select options={DIMENSIONS.map((d) => ({ value: d, label: d }))} placeholder="Dimension" />
                  </Form.Item>
                </Col>
                <Col flex="220px">
                  <Form.Item name={[name, 'name']} rules={[{ required: true, message: 'Name' }]}><Input placeholder="e.g. CFO" maxLength={100} /></Form.Item>
                </Col>
                <Col flex="auto">
                  <Form.Item name={[name, 'url']} rules={[{ required: true, message: 'Page or document' }]}><Input placeholder="https://… or doc://…" maxLength={500} /></Form.Item>
                </Col>
                <Col flex="none"><Button icon={<DeleteOutlined />} onClick={() => remove(name)} /></Col>
              </Row>
            ))}
            <Button icon={<PlusOutlined />} onClick={() => add({ dimension: 'role' })} style={{ marginBottom: 16 }}>Add segment</Button>
          </>
        )}
      </Form.List>
    </SettingsCard>
  );
}

function ObjectionGroupsForm({ setup }) {
  const [form] = Form.useForm();
  const save = useSaveSettings(setup.product.id, 'Objection groups');
  useEffect(() => {
    const c = setup.settings.objection_groups || {};
    form.setFieldsValue({
      groups: (c.groups || []).map((g) => ({ ...g, urls: joinLines(g.urls) })),
      segment_focus: c.segment_groups?.focus || '',
      segment_target: c.segment_groups?.target || '',
    });
  }, [setup.settings.objection_groups, form]);
  return (
    <SettingsCard
      title="Objection groups"
      origin={setup.origin.objection_groups}
      form={form}
      saving={save.isPending}
      help="Each group is one AI call over the pages listed: e.g. pricing, trust and privacy, each top competitor, proof. Objections by segment are added automatically from the segment profiles."
      onFinish={(v) => save.mutate({
        objection_groups: {
          groups: (v.groups || []).map((g) => ({
            key: g.key.trim(),
            label: g.label.trim(),
            focus: g.focus.trim(),
            urls: lines(g.urls),
            url_prefix: emptyToNull(g.url_prefix?.trim()),
            target: g.target || '10 to 14',
          })),
          ...(v.segment_focus?.trim() ? { segment_groups: { focus: v.segment_focus.trim(), target: v.segment_target || '15 to 25' } } : {}),
        },
      })}
    >
      <Form.List name="groups">
        {(fields, { add, remove }) => (
          <>
            {fields.map(({ key, name }) => (
              <Card size="small" key={key} style={{ marginBottom: 12 }} extra={<Button size="small" icon={<DeleteOutlined />} onClick={() => remove(name)} />}>
                <Row gutter={8}>
                  <Col xs={24} md={6}><Form.Item name={[name, 'key']} label="Key" rules={[{ required: true }]}><Input placeholder="pricing" maxLength={50} /></Form.Item></Col>
                  <Col xs={24} md={12}><Form.Item name={[name, 'label']} label="Label" rules={[{ required: true }]}><Input placeholder="Price, plans and ROI" maxLength={200} /></Form.Item></Col>
                  <Col xs={24} md={6}><Form.Item name={[name, 'target']} label="How many"><Input placeholder="10 to 14" maxLength={20} /></Form.Item></Col>
                </Row>
                <Form.Item name={[name, 'focus']} label="What buyers object to" rules={[{ required: true }]}>
                  <Input.TextArea rows={2} maxLength={2000} />
                </Form.Item>
                <Row gutter={8}>
                  <Col xs={24} md={16}><Form.Item name={[name, 'urls']} label="Pages or documents, one per line"><Input.TextArea rows={3} placeholder="https://example.com/pricing/" /></Form.Item></Col>
                  <Col xs={24} md={8}><Form.Item name={[name, 'url_prefix']} label="Or every page starting with"><Input placeholder="https://example.com/case-studies/" maxLength={500} /></Form.Item></Col>
                </Row>
              </Card>
            ))}
            <Button icon={<PlusOutlined />} onClick={() => add({ target: '10 to 14' })} style={{ marginBottom: 16 }}>Add group</Button>
          </>
        )}
      </Form.List>
      <Row gutter={8}>
        <Col xs={24} md={18}><Form.Item name="segment_focus" label="Instruction for the segment groups (optional)" extra="{{dimension}} is replaced by need, role, industry…"><Input.TextArea rows={2} maxLength={2000} /></Form.Item></Col>
        <Col xs={24} md={6}><Form.Item name="segment_target" label="How many"><Input placeholder="15 to 25" maxLength={20} /></Form.Item></Col>
      </Row>
    </SettingsCard>
  );
}

function PersonaPresetsForm({ setup }) {
  const [form] = Form.useForm();
  const save = useSaveSettings(setup.product.id, 'Persona presets');
  const segmentNames = (dimension) => [...new Set((setup.settings.segments || []).filter((s) => s.dimension === dimension).map((s) => s.name))]
    .map((n) => ({ value: n, label: n }));
  useEffect(() => {
    form.setFieldsValue({ personas: setup.settings.personas || [] });
  }, [setup.settings.personas, form]);
  const field = (name, key, placeholder) => (
    <Form.Item name={[name, key]} style={{ marginBottom: 8 }}>
      <Select allowClear showSearch placeholder={placeholder} options={segmentNames(key)} />
    </Form.Item>
  );
  return (
    <SettingsCard
      title="Persona presets"
      origin={setup.origin.personas}
      form={form}
      saving={save.isPending}
      help="The buyers built by step 4. Certification buyers are the ones learners must pass; practice buyers are for training. Values come from the segment pages."
      onFinish={(v) => save.mutate({
        personas: (v.personas || []).map((p) => ({
          ...p,
          key: p.key.trim(),
          label: p.label || '',
          role: p.role,
          industry: p.industry || null,
          size: p.size || null,
          team: p.team || null,
          need: p.need || null,
          employees: p.employees || null,
          is_certification: !!p.is_certification,
        })),
      })}
    >
      <Form.List name="personas">
        {(fields, { add, remove }) => (
          <>
            {fields.map(({ key, name }) => (
              <Card size="small" key={key} style={{ marginBottom: 12 }} extra={<Button size="small" icon={<DeleteOutlined />} onClick={() => remove(name)} />}>
                <Row gutter={8}>
                  <Col xs={24} md={6}><Form.Item name={[name, 'key']} rules={[{ required: true, message: 'Key' }]} style={{ marginBottom: 8 }}><Input placeholder="cert-ceo-smb" maxLength={60} /></Form.Item></Col>
                  <Col xs={24} md={12}><Form.Item name={[name, 'label']} style={{ marginBottom: 8 }}><Input placeholder="Label for admins" maxLength={200} /></Form.Item></Col>
                  <Col xs={24} md={6}>
                    <Space style={{ height: 32 }}>
                      <Form.Item name={[name, 'is_certification']} valuePropName="checked" noStyle><Switch size="small" /></Form.Item>
                      <Typography.Text>Certification</Typography.Text>
                    </Space>
                  </Col>
                </Row>
                <Row gutter={8}>
                  <Col xs={12} md={4}>
                    <Form.Item name={[name, 'role']} rules={[{ required: true, message: 'Role' }]} style={{ marginBottom: 8 }}>
                      <Select showSearch placeholder="Role" options={segmentNames('role')} />
                    </Form.Item>
                  </Col>
                  <Col xs={12} md={4}>{field(name, 'industry', 'Industry')}</Col>
                  <Col xs={12} md={4}>{field(name, 'size', 'Size')}</Col>
                  <Col xs={12} md={4}>{field(name, 'team', 'Team')}</Col>
                  <Col xs={12} md={4}>{field(name, 'need', 'Need')}</Col>
                  <Col xs={12} md={4}>
                    <Form.Item name={[name, 'employees']} style={{ marginBottom: 8 }}><InputNumber min={2} max={200000} placeholder="Employees" style={{ width: '100%' }} /></Form.Item>
                  </Col>
                </Row>
              </Card>
            ))}
            <Button icon={<PlusOutlined />} onClick={() => add({ is_certification: false })} style={{ marginBottom: 16 }}>Add preset</Button>
          </>
        )}
      </Form.List>
    </SettingsCard>
  );
}

// ── Screen ────────────────────────────────────────────────────────────

export default function ProductsPanel() {
  const { user } = useAuth();
  const { productId, products, isLoading: loadingProducts } = useAdminProduct();
  const [adding, setAdding] = useState(false);
  const { data: setup, isLoading, error } = useSetup(productId);
  const canAdd = ORG_ADMIN_ROLES.includes(user.role);

  const toolbar = canAdd && (
    <Space style={{ marginBottom: 12 }}>
      <Button type="primary" icon={<PlusOutlined />} onClick={() => setAdding(true)}>New product</Button>
      {products.length > 1 && <Typography.Text type="secondary">Choose the product at the top of the page.</Typography.Text>}
    </Space>
  );

  let body;
  if (loadingProducts || (productId && isLoading)) body = <Card loading />;
  else if (!productId) body = <Empty description="No products yet" />;
  else if (error) body = <Alert type="error" showIcon message={errorMessage(error)} />;
  else {
    body = (
      <Tabs
        type="card"
        items={[
          { key: 'overview', label: 'Onboarding', children: <OverviewTab setup={setup} /> },
          {
            key: 'sources',
            label: 'Website and documents',
            children: (
              <>
                <WebsiteForm setup={setup} />
                <WebsiteReadingForm setup={setup} />
                <DocumentsCard productId={productId} />
              </>
            ),
          },
          { key: 'facts', label: 'Sales facts', children: <FactsForm setup={setup} /> },
          { key: 'segments', label: 'Segment pages', children: <SegmentsForm setup={setup} /> },
          { key: 'objections', label: 'Objection groups', children: <ObjectionGroupsForm setup={setup} /> },
          { key: 'personas', label: 'Persona presets', children: <PersonaPresetsForm setup={setup} /> },
          { key: 'course', label: 'Course settings', children: <CourseSettingsForm setup={setup} /> },
        ]}
      />
    );
  }
  return (
    <>
      {toolbar}
      {body}
      <NewProductModal open={adding} onClose={() => setAdding(false)} />
    </>
  );
}
