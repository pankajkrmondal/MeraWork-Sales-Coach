import { Alert, Button, Card, Col, List, Progress, Row, Space, Spin, Tag, Tooltip, Typography } from 'antd';
import { CheckCircleFilled, ExclamationCircleFilled, ReloadOutlined } from '@ant-design/icons';

export const BAND = {
  ready: { color: 'green', text: 'Sales ready' },
  training_required: { color: 'orange', text: 'Training required' },
};

const OBJECTION_STATUS = {
  handled: { color: 'green', text: 'handled' },
  partly: { color: 'gold', text: 'partly handled' },
  missed: { color: 'red', text: 'missed' },
  not_raised: { color: 'default', text: 'not raised' },
};

export const scoreColor = (score, passMark = 80) => (score >= passMark ? '#22A05C' : score >= passMark - 20 ? '#E8A317' : '#E5484D');

/** One dimension: bar, score, evidence quote and reason. */
export function DimensionRow({ d, passMark = 80, showRuns = false }) {
  return (
    <div style={{ marginBottom: 14 }}>
      <Space style={{ width: '100%', justifyContent: 'space-between' }}>
        <Typography.Text strong>{d.name}</Typography.Text>
        <Space size={4}>
          {showRuns && d.run_scores?.length > 1 && <Tooltip title="Score of each scoring run (median kept)"><Typography.Text type="secondary">runs {d.run_scores.join(' / ')}</Typography.Text></Tooltip>}
          {d.roleplay_score !== undefined && <Tooltip title="Roleplay score, blended 50/50 with your quiz average"><Typography.Text type="secondary">call {d.roleplay_score}</Typography.Text></Tooltip>}
          <Typography.Text strong>{d.score}</Typography.Text>
        </Space>
      </Space>
      <Progress percent={d.score} showInfo={false} strokeColor={scoreColor(d.score, passMark)} size="small" />
      {d.evidence_quote && <Typography.Text italic type="secondary">“{d.evidence_quote}”</Typography.Text>}
      {d.reason && <div><Typography.Text>{d.reason}</Typography.Text></div>}
    </div>
  );
}

/**
 * Scorecard of one roleplay (doc 08 "Evaluation"; concept doc layout): overall
 * readiness, six skills with evidence, strengths (✓), gaps (!), product facts to
 * correct, the buyer's concerns (practice only) and recommended modules.
 */
export default function Scorecard({ evaluation, scorable = true, reason, onRetry, retrying = false }) {
  if (!scorable) return <Alert type="info" showIcon message="No scorecard for this call" description={reason} />;
  if (!evaluation || evaluation.status === 'pending') {
    return (
      <Card>
        <Space><Spin /> <Typography.Text>Scoring your call on the six skills… this takes up to a minute{evaluation?.mode === 'certification' ? ' (certification calls are scored three times)' : ''}.</Typography.Text></Space>
      </Card>
    );
  }
  if (evaluation.status === 'failed') {
    return (
      <Alert
        type="warning"
        showIcon
        message={evaluation.error}
        action={onRetry && <Button size="small" icon={<ReloadOutlined />} loading={retrying} onClick={onRetry}>Score again</Button>}
      />
    );
  }

  const fb = evaluation.feedback || {};
  const band = BAND[evaluation.band];
  return (
    <Card title="Scorecard" extra={evaluation.reviewer && onRetry && <Button size="small" icon={<ReloadOutlined />} loading={retrying} onClick={onRetry}>Score again</Button>}>
      <Row gutter={24}>
        <Col xs={24} md={8} style={{ textAlign: 'center', marginBottom: 16 }}>
          <Progress type="dashboard" percent={evaluation.overall} format={(p) => `${p}%`} strokeColor={scoreColor(evaluation.overall, evaluation.passMark)} />
          <div><Tag color={band?.color} style={{ fontSize: 14, padding: '2px 10px' }}>{band?.text}</Tag></div>
          <Typography.Text type="secondary">Overall sales readiness (pass mark {evaluation.passMark}%)</Typography.Text>
          {evaluation.runs?.length > 1 && (
            <div style={{ marginTop: 8 }}>
              <Typography.Text type="secondary">Scoring runs: {evaluation.runs.map((r) => r.overall).join(' / ')}</Typography.Text>
            </div>
          )}
          {fb.summary && <Typography.Paragraph style={{ marginTop: 12, textAlign: 'left' }}>{fb.summary}</Typography.Paragraph>}
        </Col>
        <Col xs={24} md={16}>
          {evaluation.dimensions.map((d) => <DimensionRow key={d.key} d={d} passMark={evaluation.passMark} showRuns={!!evaluation.runs} />)}
        </Col>
      </Row>
      <Row gutter={16}>
        <Col xs={24} md={12}>
          <Card size="small" title="What went well" style={{ marginBottom: 16 }}>
            <List size="small" dataSource={fb.strengths || []} renderItem={(s) => <List.Item><Space align="start"><CheckCircleFilled style={{ color: '#22A05C' }} />{s}</Space></List.Item>} />
          </Card>
        </Col>
        <Col xs={24} md={12}>
          <Card size="small" title="What to improve" style={{ marginBottom: 16 }}>
            <List size="small" dataSource={fb.improvements || []} renderItem={(s) => <List.Item><Space align="start"><ExclamationCircleFilled style={{ color: '#E8A317' }} />{s}</Space></List.Item>} />
          </Card>
        </Col>
      </Row>
      {fb.factual_errors?.length > 0 && (
        <Card size="small" title="Product facts to correct" style={{ marginBottom: 16 }}>
          <List size="small" dataSource={fb.factual_errors} renderItem={(e) => <List.Item><div><Typography.Text delete type="danger">{e.claim}</Typography.Text><br /><Typography.Text>{e.correct_fact}</Typography.Text></div></List.Item>} />
        </Card>
      )}
      {fb.objections?.length > 0 && (
        <Card size="small" title="The buyer's concerns" style={{ marginBottom: 16 }}>
          <List size="small" dataSource={fb.objections} renderItem={(o) => <List.Item><Space align="start"><Tag color={OBJECTION_STATUS[o.status]?.color}>{OBJECTION_STATUS[o.status]?.text || o.status}</Tag>{o.note}</Space></List.Item>} />
        </Card>
      )}
      {fb.recommended_modules?.length > 0 && (
        <Alert
          type="info"
          showIcon
          message="Recommended learning"
          description={fb.recommended_modules.map((m) => `Module ${m.sort_order}: ${m.title}`).join(' · ')}
        />
      )}
    </Card>
  );
}
