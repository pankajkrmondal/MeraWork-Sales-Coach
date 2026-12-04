import { useState } from 'react';
import {
  Alert, App, Breadcrumb, Button, Card, Col, Empty, List, Progress, Result, Row, Space, Spin, Steps, Table, Tag, Typography,
} from 'antd';
import { DownloadOutlined, SafetyCertificateOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import dayjs from 'dayjs';
import api, { errorMessage } from '../../services/api.js';
import { BAND, DimensionRow, scoreColor } from '../../components/Scorecard.jsx';
import { PageHeader } from '../../components/ui.jsx';

/** Downloads a certificate PDF with the login token (a plain link would not send it). */
export async function downloadCertificate(cert, message) {
  try {
    const res = await api.get(`/learn/certificates/${cert.id}/pdf`, { responseType: 'blob' });
    const url = URL.createObjectURL(res.data);
    const a = document.createElement('a');
    a.href = url;
    a.download = `certificate-${cert.code}.pdf`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  } catch (err) {
    message.error(errorMessage(err));
  }
}

/**
 * Readiness scorecard (doc 02 modules 6–8): overall readiness on the six skills,
 * the steps to the certificate, the certificate with download, and past scorecards.
 */
export default function ReadinessPage() {
  const { programId } = useParams();
  const navigate = useNavigate();
  const { message } = App.useApp();
  const [downloading, setDownloading] = useState(false);
  const { data, isLoading, error } = useQuery({
    queryKey: ['readiness', programId],
    queryFn: () => api.get(`/learn/programs/${programId}/readiness`).then((r) => r.data),
  });
  if (error) return <Alert type="error" showIcon message={errorMessage(error)} />;
  if (isLoading || !data) return <Spin />;
  const { readiness: r, certificate: cert, totals } = data;
  const band = BAND[r.band];
  const req = r.requirements;
  const courseDone = totals.modules > 0 && totals.modulesComplete === totals.modules;
  const step = cert ? 3 : req.passedBuyers >= req.required ? 2 : courseDone ? 1 : 0;

  return (
    <>
      <Breadcrumb style={{ marginBottom: 12 }} items={[{ title: <Link to="/learn">Learn</Link> }, { title: data.program.name }, { title: 'Readiness' }]} />
      <PageHeader
        eyebrow={data.program.name}
        title="Your sales"
        accent="readiness"
        subtitle="Six skills, scored from your roleplay calls. Pass certification to earn your certificate."
      />

      <Card style={{ marginBottom: 24 }}>
        <Steps
          current={step}
          responsive
          items={[
            { title: 'Complete every module', description: `${totals.modulesComplete}/${totals.modules} done` },
            { title: 'Pass certification', description: `${req.passedBuyers}/${req.required} certification buyer(s) passed at ${r.passMark}%` },
            { title: 'Certificate', description: cert ? 'Issued' : 'Issued automatically' },
          ]}
        />
      </Card>

      {cert && (
        <Result
          icon={<SafetyCertificateOutlined style={{ color: '#b8922e' }} />}
          title={cert.title}
          subTitle={(
            <Space direction="vertical" size={2}>
              <span>Issued {dayjs(cert.issued_at).format('DD MMM YYYY')} · ID {cert.code} · overall {cert.overall}%</span>
              {cert.is_pilot && <span><Tag color="blue">Pilot</Tag> issued during the pilot, before a sales lead confirmed the scoring</span>}
            </Space>
          )}
          extra={[
            <Button key="pdf" type="primary" icon={<DownloadOutlined />} loading={downloading} onClick={async () => { setDownloading(true); await downloadCertificate(cert, message); setDownloading(false); }}>
              Download certificate (PDF)
            </Button>,
            <Button key="verify" onClick={() => window.open(`/verify/${encodeURIComponent(cert.code)}`, '_blank')}>Open verification page</Button>,
          ]}
          style={{ background: 'linear-gradient(135deg,#fffdf5,#fff7e6)', border: '1px solid #f0e6c8', borderRadius: 20, marginBottom: 24 }}
        />
      )}

      <Row gutter={16}>
        <Col xs={24} lg={14}>
          <Card title="Six-skill readiness" style={{ marginBottom: 16 }}>
            {r.overall === null ? (
              <Empty description="Your readiness appears after your first scored roleplay." >
                <Button onClick={() => navigate(`/learn/programs/${programId}/roleplay`)}>Go to roleplay</Button>
              </Empty>
            ) : (
              <>
                <Space size="large" style={{ marginBottom: 16 }} wrap>
                  <Progress type="dashboard" percent={r.overall} format={(p) => `${p}%`} strokeColor={scoreColor(r.overall, r.passMark)} />
                  <Space direction="vertical" size={4}>
                    <Tag color={band?.color} style={{ fontSize: 14, padding: '2px 10px' }}>{band?.text}</Tag>
                    <Typography.Text type="secondary">
                      {r.source === 'certification'
                        ? `From your best certification call${req.required > 1 ? `s with ${req.required} buyers` : ''}.`
                        : 'Estimate from your last practice calls; certification calls decide the certificate.'}
                    </Typography.Text>
                    {r.quizAverage !== null && <Typography.Text type="secondary">Product Knowledge includes your quiz average ({r.quizAverage}%).</Typography.Text>}
                  </Space>
                </Space>
                {r.dimensions.map((d) => <DimensionRow key={d.key} d={d} passMark={r.passMark} />)}
              </>
            )}
          </Card>
        </Col>
        <Col xs={24} lg={10}>
          {r.recommendedModules?.length > 0 && (
            <Card title="Recommended learning" style={{ marginBottom: 16 }}>
              <List size="small" dataSource={r.recommendedModules} renderItem={(m) => <List.Item>Module {m.sort_order}: {m.title}</List.Item>} />
            </Card>
          )}
          <Card title="Scored calls" style={{ marginBottom: 16 }}>
            <Table
              size="small"
              rowKey="sessionId"
              dataSource={data.scorecards}
              pagination={false}
              locale={{ emptyText: 'No scored calls yet' }}
              onRow={(row) => ({ onClick: () => navigate(`/learn/roleplay/${row.sessionId}`), style: { cursor: 'pointer' } })}
              columns={[
                { title: 'Date', dataIndex: 'ended_at', render: (v) => (v ? dayjs(v).format('DD MMM') : '–') },
                { title: 'Buyer', dataIndex: 'persona' },
                { title: 'Mode', dataIndex: 'mode', render: (m, row) => <Space size={4}><Tag color={m === 'certification' ? 'purple' : 'blue'}>{m}</Tag>{row.is_preview && <Tag>preview</Tag>}</Space> },
                { title: 'Score', dataIndex: 'overall', render: (v) => (v === null ? '–' : `${v}%`) },
              ]}
            />
          </Card>
        </Col>
      </Row>
    </>
  );
}
