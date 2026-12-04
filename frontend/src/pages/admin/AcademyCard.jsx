import { useEffect, useRef } from 'react';
import { Alert, App, Button, Card, List, Popconfirm, Progress, Space, Tag, Typography } from 'antd';
import { PauseCircleOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import api, { errorMessage } from '../../services/api.js';

const usd = (n) => `$${Number(n || 0).toFixed(2)}`;
const isActive = (run) => run && ['queued', 'running'].includes(run.state);

const NEXT = {
  outline: (p) => `Next: the AI proposes the course outline (about ${usd(p.estimate.outline)}).`,
  approve_outline: () => 'Waiting for you: approve the outline below. Then build again to write the lessons.',
  lessons: (p) => `Next: the AI writes ${p.todo.lessons.length} lesson(s) not written yet (about ${usd(p.estimate.lessons)})${p.todo.pools.length ? `, then questions for ${p.todo.pools.length} lesson(s) of published modules` : ''}.`,
  questions: (p) => `Next: the AI writes and checks quiz questions for ${p.todo.pools.length} lesson(s) of published modules (about ${usd(p.estimate.questions)}).`,
  review: () => 'Waiting for you: the AI has nothing to do until the approvals below are done.',
  done: () => 'Complete: every module is published and its questions approved.',
};
const PHASE = { starting: 'Starting', outline: 'Writing the outline', lessons: 'Writing lessons', questions: 'Writing and checking questions' };
const RUN_TAG = { queued: 'blue', running: 'processing', done: 'green', stopped: 'orange', failed: 'red' };

/** What waits for a person, as short lines. */
function waitingLines(w) {
  const lines = [];
  if (w.outline) lines.push(`Approve the outline (${w.outline} module${w.outline > 1 ? 's' : ''})`);
  if (w.lessons) lines.push(`Approve ${w.lessons} written lesson${w.lessons > 1 ? 's' : ''}`);
  if (w.publish.length) lines.push(`Publish module${w.publish.length > 1 ? 's' : ''} ${w.publish.map((m) => m.module).join(', ')} (all lessons approved)`);
  if (w.questions) lines.push(`Approve ${w.questions} checked question${w.questions > 1 ? 's' : ''}`);
  if (w.flagged) lines.push(`Fix or retire ${w.flagged} flagged question${w.flagged > 1 ? 's' : ''}`);
  return lines;
}

function resultLine(r) {
  if (!r) return null;
  const parts = [];
  if (r.outline) parts.push(`outline: ${r.outline.modules} modules, ${r.outline.lessons} lessons`);
  if (r.lessons?.written) parts.push(`${r.lessons.written} lesson(s) written`);
  if (r.questions?.lessons) parts.push(`questions for ${r.questions.lessons} lesson(s): ${r.questions.written} written, ${r.questions.checked} checked, ${r.questions.flagged} flagged`);
  return parts.join(' · ') || 'nothing written';
}

/**
 * Build academy (G3a): runs every AI step of the course allowed right now
 * (outline, unwritten lessons, question pools of published modules) and stops
 * at each approval. Polls while a run is active.
 */
export default function AcademyCard({ programId, productId, busy, onRunningChange }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ['academy', programId],
    queryFn: () => api.get(`/admin/programs/${programId}/academy`).then((r) => r.data),
    enabled: !!programId,
    refetchInterval: (q) => (isActive(q.state.data?.run) ? 3000 : false),
  });
  const run = data?.run;
  const active = isActive(run);

  // Refresh the course list as lessons get written, and once the run ends
  const seen = useRef({ active: false, done: null });
  useEffect(() => {
    onRunningChange?.(active);
    const done = run?.progress?.done ?? null;
    if ((active && done !== seen.current.done) || (seen.current.active && !active)) {
      queryClient.invalidateQueries({ queryKey: ['course', productId] });
    }
    if (seen.current.active && !active && run) {
      if (run.state === 'failed') message.error(`Build academy failed: ${run.error || 'unknown error'}`);
      else message.success(`Build academy ${run.state === 'stopped' ? 'stopped' : 'finished'}`);
    }
    seen.current = { active, done };
  }, [active, run, onRunningChange, productId, queryClient, message]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['academy', programId] });
  const start = useMutation({
    mutationFn: () => api.post(`/admin/programs/${programId}/academy`),
    onSuccess: refresh,
    onError: (err) => message.error(errorMessage(err)),
  });
  const stop = useMutation({
    mutationFn: () => api.post(`/admin/programs/${programId}/academy/stop`),
    onSuccess: () => {
      message.info('Stopping after the item in progress…');
      refresh();
    },
    onError: (err) => message.error(errorMessage(err)),
  });

  if (isLoading || !data) return <Card loading style={{ marginBottom: 16 }} />;
  const { plan, budget } = data; // data.credit: OpenRouter credit vs the ATS floor (only when the AI has work)
  const waiting = waitingLines(plan.waiting);
  const overCap = budget && plan.estimate.total > budget.day.left;
  const p = run?.progress;
  const percent = p?.total ? Math.round((p.done / p.total) * 100) : 0;

  return (
    <Card
      style={{ marginBottom: 16 }}
      title={<Space><ThunderboltOutlined />Build academy</Space>}
      extra={
        active ? (
          <Popconfirm title="Stop after the item in progress? Build again later to continue." onConfirm={() => stop.mutate()}>
            <Button icon={<PauseCircleOutlined />} loading={stop.isPending} disabled={run?.stop_requested}>
              {run?.stop_requested ? 'Stopping…' : 'Stop'}
            </Button>
          </Popconfirm>
        ) : (
          <Popconfirm
            title={`Run Build academy? Estimated ${usd(plan.estimate.total)}. It runs in the background; you can leave this page.`}
            onConfirm={() => start.mutate()}
            disabled={!plan.canRun || busy || data.credit?.enough === false}
          >
            <Button type="primary" disabled={!plan.canRun || busy || data.credit?.enough === false} loading={start.isPending}>Build academy</Button>
          </Popconfirm>
        )
      }
    >
      <Space direction="vertical" style={{ width: '100%' }}>
        <Typography.Text type="secondary">
          Outline → lessons → quiz questions in one action. It stops at every approval; nothing reaches learners until a person approves and publishes it.
          Lessons already written are never rewritten.
        </Typography.Text>

        {active ? (
          <div>
            <Space wrap>
              <Tag color={RUN_TAG[run.state]}>{run.state}</Tag>
              <Typography.Text strong>{PHASE[p?.phase] || 'Queued'}</Typography.Text>
              {p?.total > 0 && <Typography.Text type="secondary">{p.done} of {p.total}</Typography.Text>}
              <Typography.Text type="secondary">cost so far {usd(run.cost_usd)}</Typography.Text>
            </Space>
            <Progress percent={percent} status="active" />
            {p?.current && <Typography.Text type="secondary">Now: {p.current}</Typography.Text>}
          </div>
        ) : (
          <Typography.Text>{NEXT[plan.stage]?.(plan)}</Typography.Text>
        )}

        {!active && plan.canRun && data.credit && !data.credit.enough && (
          <Alert
            type="error"
            showIcon
            message={`Not enough OpenRouter credit: ${usd(data.credit.left)} left, and ${usd(data.credit.floor)} is kept for the ATS. The build would be refused until credit is added.`}
          />
        )}
        {!active && plan.canRun && overCap && (
          <Alert
            type="warning"
            showIcon
            message={`The estimate (${usd(plan.estimate.total)}) is more than what is left of today's AI cap (${usd(budget.day.left)}). The build stops at the cap; build again tomorrow to continue where it stopped.`}
          />
        )}

        {waiting.length > 0 && (
          <List
            size="small"
            header={<Typography.Text strong>Waiting for you (in the modules below)</Typography.Text>}
            dataSource={waiting}
            renderItem={(line) => <List.Item>{line}</List.Item>}
          />
        )}

        {!active && run?.state && (
          <Alert
            type={run.state === 'failed' ? 'error' : run.state === 'stopped' ? 'warning' : 'success'}
            showIcon
            message={`Last run: ${run.state}${run.finished_at ? `, ${new Date(run.finished_at).toLocaleString()}` : ''} · cost ${usd(run.cost_usd)}`}
            description={
              <Space direction="vertical" size={2}>
                <span>{resultLine(run.result)}</span>
                {run.stop_reason && <span>{run.stop_reason}</span>}
                {run.error && <span>{run.error}</span>}
                {[...(run.result?.lessons?.failed || []), ...(run.result?.questions?.failed || [])].slice(0, 8).map((f) => (
                  <Typography.Text key={`${f.module}-${f.title}`} type="danger">Module {f.module}, {f.title}: {f.error}</Typography.Text>
                ))}
              </Space>
            }
          />
        )}
      </Space>
    </Card>
  );
}
