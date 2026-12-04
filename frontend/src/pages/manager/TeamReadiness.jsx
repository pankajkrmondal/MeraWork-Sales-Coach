import { useEffect, useState } from 'react';
import {
  Alert, App, Button, Card, Col, Drawer, Empty, Progress, Row, Select, Space, Spin, Statistic, Table, Tag, Tooltip, Typography,
} from 'antd';
import { DownloadOutlined, ReadOutlined, RiseOutlined, SafetyCertificateOutlined, TeamOutlined } from '@ant-design/icons';
import { PageHeader, StatTile } from '../../components/ui.jsx';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import dayjs from 'dayjs';
import api, { errorMessage } from '../../services/api.js';
import { BAND, DimensionRow, scoreColor } from '../../components/Scorecard.jsx';
import { downloadCertificate } from '../learner/ReadinessPage.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { ROLES } from '../../constants/roles.js';

const SHORT = {
  product_knowledge: 'Product',
  customer_understanding: 'Customer',
  sales_pitching: 'Pitch',
  objection_handling: 'Objections',
  communication: 'Comms',
  closing: 'Closing',
};

function ScoreCell({ value, passMark }) {
  if (value === null || value === undefined) return <Typography.Text type="secondary">–</Typography.Text>;
  return <Typography.Text strong style={{ color: scoreColor(value, passMark) }}>{value}</Typography.Text>;
}

/** One learner: readiness on the six skills, certificate, and every call with its score and transcript. */
function LearnerDrawer({ programId, learnerId, onClose }) {
  const navigate = useNavigate();
  const { message } = App.useApp();
  const { data, isLoading, error } = useQuery({
    queryKey: ['manager-learner', programId, learnerId],
    queryFn: () => api.get(`/manager/programs/${programId}/learners/${learnerId}`).then((r) => r.data),
    enabled: !!learnerId,
  });
  const r = data?.readiness;
  return (
    <Drawer open={!!learnerId} onClose={onClose} width={720} title={data?.learner?.name || 'Learner'}>
      {error && <Alert type="error" showIcon message={errorMessage(error)} />}
      {isLoading && <Spin />}
      {data && (
        <>
          <Typography.Paragraph type="secondary">{data.learner.email}</Typography.Paragraph>
          {data.certificate && (
            <Alert
              type="success"
              showIcon
              style={{ marginBottom: 16 }}
              message={`Certified ${dayjs(data.certificate.issued_at).format('DD MMM YYYY')} · ${data.certificate.code} · ${data.certificate.overall}%${data.certificate.is_pilot ? ' · Pilot' : ''}`}
              action={<Button size="small" icon={<DownloadOutlined />} onClick={() => downloadCertificate(data.certificate, message)}>PDF</Button>}
            />
          )}
          <Card size="small" title="Readiness" style={{ marginBottom: 16 }}>
            {r.overall === null ? <Empty description="No scored calls yet" /> : (
              <>
                <Space style={{ marginBottom: 12 }}>
                  <Typography.Title level={3} style={{ margin: 0 }}>{r.overall}%</Typography.Title>
                  <Tag color={BAND[r.band]?.color}>{BAND[r.band]?.text}</Tag>
                  <Typography.Text type="secondary">{r.source === 'certification' ? 'from certification' : 'practice estimate'}{r.quizAverage !== null ? ` · quiz average ${r.quizAverage}%` : ''}</Typography.Text>
                </Space>
                {r.dimensions.map((d) => <DimensionRow key={d.key} d={d} passMark={r.passMark} />)}
                {r.recommendedModules?.length > 0 && (
                  <Typography.Text type="secondary">Recommended: {r.recommendedModules.map((m) => `M${m.sort_order} ${m.title}`).join(' · ')}</Typography.Text>
                )}
              </>
            )}
          </Card>
          <Card size="small" title="Calls">
            <Table
              size="small"
              rowKey="id"
              dataSource={data.sessions}
              pagination={false}
              locale={{ emptyText: 'No calls yet' }}
              onRow={(s) => ({ onClick: () => navigate(`/learn/roleplay/${s.id}`), style: { cursor: 'pointer' } })}
              columns={[
                { title: 'Date', dataIndex: 'started_at', render: (v) => dayjs(v).format('DD MMM HH:mm') },
                { title: 'Buyer', dataIndex: 'persona', render: (p) => `${p.name} (${p.role})` },
                { title: 'Mode', dataIndex: 'mode', render: (m, s) => <Space size={4}><Tag color={m === 'certification' ? 'purple' : 'blue'}>{m}</Tag>{s.is_preview && <Tag>preview</Tag>}</Space> },
                { title: 'Score', dataIndex: 'score', render: (v, s) => (v !== null ? `${v}%` : s.scoring || '–') },
              ]}
            />
            <Typography.Text type="secondary">Click a call to read the transcript and its scorecard.</Typography.Text>
          </Card>
        </>
      )}
    </Drawer>
  );
}

/** Team readiness (doc 09 step 6.4, doc 02 module 8): progress, six-skill scores, skill gaps, certification. */
export default function TeamReadiness() {
  const { user } = useAuth();
  const [programId, setProgramId] = useState(null);
  const [teamId, setTeamId] = useState(null);
  const [learnerId, setLearnerId] = useState(null);
  const { data: programs } = useQuery({
    queryKey: ['manager-programs'],
    queryFn: () => api.get('/manager/programs').then((r) => r.data.programs),
  });
  // Teams to filter by: a sales manager's own teams, or every team of the company (G1)
  const { data: teams } = useQuery({
    queryKey: ['manager-teams'],
    queryFn: () => api.get('/manager/teams').then((r) => r.data.teams),
  });
  useEffect(() => {
    if (!programId && programs?.length) setProgramId(programs[0].id);
  }, [programs, programId]);
  const { data, isLoading, error } = useQuery({
    queryKey: ['manager-team', programId, teamId],
    queryFn: () => api.get(`/manager/programs/${programId}/team`, { params: teamId ? { teamId } : {} }).then((r) => r.data),
    enabled: !!programId,
  });
  const isSalesManager = user.role === ROLES.SALES_MANAGER;

  const passMark = data?.passMark || 80;
  const columns = [
    { title: 'Learner', dataIndex: 'user', fixed: 'left', width: 200, render: (u) => <div style={{ maxWidth: 200 }}><b>{u.name}</b><br /><Typography.Text type="secondary" ellipsis={{ tooltip: u.email }} style={{ fontSize: 12, maxWidth: 190 }}>{u.email}</Typography.Text></div>, sorter: (a, b) => a.user.name.localeCompare(b.user.name) },
    { title: 'Modules', width: 150, render: (_, r) => <Tooltip title={`${r.modulesComplete} of ${r.modules}`}><Progress percent={r.modules ? Math.round((r.modulesComplete / r.modules) * 100) : 0} size="small" style={{ width: 90 }} /></Tooltip>, sorter: (a, b) => a.modulesComplete - b.modulesComplete },
    { title: 'Quiz avg', dataIndex: 'quizAverage', render: (v) => (v === null ? '–' : `${v}%`) },
    { title: 'Calls', render: (_, r) => <Tooltip title="practice / certification">{r.practiceCalls} / {r.certificationCalls}</Tooltip> },
    ...(data?.dimensions || []).map((d) => ({
      title: <Tooltip title={d.name}>{SHORT[d.key] || d.name}</Tooltip>,
      key: d.key,
      align: 'center',
      render: (_, r) => <ScoreCell value={r.readiness.dimensions?.find((x) => x.key === d.key)?.score} passMark={passMark} />,
    })),
    {
      title: 'Readiness',
      width: 130,
      render: (_, r) => (r.readiness.overall === null ? '–' : (
        <Space direction="vertical" size={0}>
          <Typography.Text strong>{r.readiness.overall}%</Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>{r.readiness.source === 'certification' ? 'certification' : 'practice est.'}</Typography.Text>
        </Space>
      )),
      sorter: (a, b) => (a.readiness.overall ?? -1) - (b.readiness.overall ?? -1),
      defaultSortOrder: 'descend',
    },
    {
      title: 'Certificate',
      width: 130,
      render: (_, r) => (r.certificate
        ? <Tooltip title={r.certificate.code}><Tag color="green">{dayjs(r.certificate.issued_at).format('DD MMM')}{r.certificate.is_pilot ? ' · pilot' : ''}</Tag></Tooltip>
        : <Tag>not yet</Tag>),
    },
  ];

  return (
    <>
      <PageHeader
        eyebrow="Manager view"
        title="Team"
        accent="readiness"
        subtitle="Progress, six-skill scores and certification for everyone on your team. Click a learner to see their calls."
        extra={(programs?.length > 1 || teams?.length > 0) && (
          <Space wrap>
            {teams?.length > 0 && (
              <Select
                size="large"
                allowClear
                value={teamId}
                onChange={(v) => setTeamId(v ?? null)}
                placeholder={isSalesManager ? 'All my teams' : 'All learners'}
                style={{ minWidth: 200 }}
                options={teams.map((t) => ({ value: t.id, label: t.name }))}
              />
            )}
            {programs?.length > 1 && (
              <Select size="large" value={programId} onChange={setProgramId} style={{ minWidth: 260 }} options={programs.map((p) => ({ value: p.id, label: p.name }))} />
            )}
          </Space>
        )}
      />
      {isSalesManager && teams && teams.length === 0 && (
        <Alert type="info" showIcon style={{ marginBottom: 16 }} message="You do not manage a team yet. Ask your Company Admin to add you as a manager of a team." />
      )}
      {error && <Alert type="error" showIcon message={errorMessage(error)} />}
      {isLoading && <Spin />}
      {data && (
        <>
          <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
            <Col xs={12} lg={6}><StatTile icon={<TeamOutlined />} color="violet" value={data.summary.learners} label="Learners" /></Col>
            <Col xs={12} lg={6}><StatTile icon={<ReadOutlined />} color="blue" value={data.summary.courseComplete} label="Course complete" /></Col>
            <Col xs={12} lg={6}><StatTile icon={<RiseOutlined />} color="cyan" value={data.summary.ready} label={`Sales ready (≥ ${passMark}%)`} /></Col>
            <Col xs={12} lg={6}><StatTile icon={<SafetyCertificateOutlined />} color="green" value={data.summary.certified} label="Certified" /></Col>
          </Row>
          <Card title="Average by skill (skill gaps)" style={{ marginBottom: 24 }}>
            <Row gutter={[16, 8]}>
              {data.averages.map((a) => (
                <Col xs={24} md={12} lg={8} key={a.key}>
                  <Space style={{ width: '100%', justifyContent: 'space-between' }}>
                    <Typography.Text>{a.name}</Typography.Text>
                    <Typography.Text strong>{a.average === null ? '–' : a.average}</Typography.Text>
                  </Space>
                  <Progress percent={a.average || 0} showInfo={false} size="small" strokeColor={a.average === null ? '#E3E0EF' : scoreColor(a.average, passMark)} />
                </Col>
              ))}
            </Row>
            {!data.averages.some((a) => a.learners) && <Typography.Text type="secondary">Skill averages appear once learners have scored roleplays.</Typography.Text>}
          </Card>
          <Card title="Learners">
            <Table
              size="small"
              rowKey={(r) => r.user.id}
              dataSource={data.rows}
              columns={columns}
              scroll={{ x: 1300 }}
              pagination={{ pageSize: 25, hideOnSinglePage: true }}
              locale={{ emptyText: 'No learners are enrolled in this program yet.' }}
              onRow={(r) => ({ onClick: () => setLearnerId(r.user.id), style: { cursor: 'pointer' } })}
            />
          </Card>
          <LearnerDrawer programId={programId} learnerId={learnerId} onClose={() => setLearnerId(null)} />
        </>
      )}
    </>
  );
}
