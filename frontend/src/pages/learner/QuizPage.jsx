import { useState } from 'react';
import {
  Alert, App, Breadcrumb, Button, Card, Divider, Empty, List, Progress, Radio, Result, Space, Spin, Table, Tag, Typography,
} from 'antd';
import { CheckCircleTwoTone, CloseCircleTwoTone } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import dayjs from 'dayjs';
import api, { errorMessage } from '../../services/api.js';

function Overview({ data, onStart, starting }) {
  const navigate = useNavigate();
  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Typography.Paragraph>
        {data.quizSize} questions drawn from this module. You need <b>{data.passMark}%</b> to pass and open the next module.
        Each try gets different questions where possible, and the answer order changes every time.
      </Typography.Paragraph>
      {data.passed && <Alert type="success" showIcon message="You have passed this quiz. You can take it again for practice." />}
      {data.blockedReason && <Alert type="warning" showIcon message={data.blockedReason} />}
      {data.relearn.length > 0 && (
        <Card size="small" title="Go through these lessons again, then mark each one complete">
          {data.lastWeakConcepts.length > 0 && (
            <Typography.Paragraph type="secondary">Topics to strengthen: {data.lastWeakConcepts.join(', ')}</Typography.Paragraph>
          )}
          <List
            size="small"
            dataSource={data.relearn}
            renderItem={(l) => (
              <List.Item
                actions={[<Button key="open" size="small" onClick={() => navigate(`/learn/lessons/${l.id}`)}>Open</Button>]}
              >
                {l.reviewed ? <CheckCircleTwoTone twoToneColor="#52c41a" /> : <CloseCircleTwoTone twoToneColor="#faad14" />} {l.title}
                {l.reviewed && <Tag color="green" style={{ marginLeft: 8 }}>done</Tag>}
              </List.Item>
            )}
          />
        </Card>
      )}
      <Button type="primary" size="large" disabled={!data.canStart} loading={starting} onClick={onStart}>
        {data.attempts.length ? 'Start a new try' : 'Start the quiz'}
      </Button>
      {data.attempts.length > 0 && (
        <Table
          size="small"
          rowKey="id"
          pagination={false}
          dataSource={data.attempts}
          columns={[
            { title: 'Date', dataIndex: 'submitted_at', render: (v) => dayjs(v).format('DD MMM YYYY HH:mm') },
            { title: 'Score', dataIndex: 'score', render: (v) => `${v}%` },
            { title: 'Result', dataIndex: 'passed', render: (p) => <Tag color={p ? 'green' : 'red'}>{p ? 'passed' : 'not yet'}</Tag> },
          ]}
        />
      )}
    </Space>
  );
}

function Attempt({ attempt, onSubmit, submitting }) {
  const [answers, setAnswers] = useState({});
  const answered = Object.keys(answers).length;
  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Progress percent={Math.round((answered / attempt.questions.length) * 100)} format={() => `${answered}/${attempt.questions.length}`} />
      {attempt.questions.map((q, i) => (
        <Card key={q.id} size="small" title={<Typography.Text strong style={{ whiteSpace: 'normal' }}>{i + 1}. {q.stem}</Typography.Text>}>
          <Radio.Group value={answers[q.id]} onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))}>
            <Space direction="vertical">
              {q.options.map((o, k) => <Radio key={k} value={k}>{o}</Radio>)}
            </Space>
          </Radio.Group>
        </Card>
      ))}
      <Space>
        <Button
          type="primary"
          size="large"
          loading={submitting}
          onClick={() => onSubmit(Object.fromEntries(attempt.questions.map((q) => [q.id, answers[q.id] ?? null])))}
        >
          Submit answers
        </Button>
        {answered < attempt.questions.length && <Typography.Text type="secondary">Unanswered questions count as wrong.</Typography.Text>}
      </Space>
    </Space>
  );
}

function ResultView({ result, onBack }) {
  const navigate = useNavigate();
  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Result
        status={result.passed ? 'success' : 'warning'}
        title={result.passed ? `Passed: ${result.score}%` : `${result.score}%: not yet. You need ${result.passMark}%.`}
        subTitle={`${result.correct} of ${result.total} correct.${result.passed ? ' The next module is open.' : ''}`}
        extra={[
          <Button key="back" onClick={onBack}>Back to the quiz page</Button>,
          <Button key="course" type="primary" onClick={() => navigate('/learn')}>Go to the course</Button>,
        ]}
      />
      {!result.passed && result.relearnLessons.length > 0 && (
        <Alert
          type="info"
          showIcon
          message="Before your next try"
          description={
            <>
              Go through these lessons again and mark each one complete:{' '}
              {result.relearnLessons.map((l, i) => <span key={l.id}>{i > 0 && ', '}<Link to={`/learn/lessons/${l.id}`}>{l.title}</Link></span>)}.
              {result.weakConcepts.length > 0 && <> Topics to strengthen: {result.weakConcepts.join(', ')}.</>}
            </>
          }
        />
      )}
      <Divider orientation="left">Review your answers</Divider>
      {result.results.map((r, i) => (
        <Card key={r.question_id} size="small" style={{ borderColor: r.correct ? '#BFE8CF' : '#F7C6C8', background: r.correct ? '#FAFEFB' : '#FFFBFB' }}>
          <Typography.Paragraph strong>
            {r.correct ? <CheckCircleTwoTone twoToneColor="#52c41a" /> : <CloseCircleTwoTone twoToneColor="#ff4d4f" />} {i + 1}. {r.stem}
          </Typography.Paragraph>
          <List
            size="small"
            split={false}
            dataSource={r.options}
            renderItem={(o, k) => (
              <List.Item style={{ padding: '2px 0' }}>
                <Typography.Text
                  type={k === r.correct_index ? 'success' : k === r.chosen_index ? 'danger' : undefined}
                  strong={k === r.correct_index}
                >
                  {k === r.correct_index ? '✓ ' : k === r.chosen_index ? '✗ ' : '   '}{o}
                </Typography.Text>
              </List.Item>
            )}
          />
          {r.chosen_index === null && <Typography.Text type="secondary">Not answered. </Typography.Text>}
          <Typography.Paragraph type="secondary" style={{ marginTop: 6, marginBottom: 0 }}>
            {r.explanation} {r.lesson && <Link to={`/learn/lessons/${r.lesson.id}`}>({r.lesson.title})</Link>}
          </Typography.Paragraph>
        </Card>
      ))}
    </Space>
  );
}

/** Module quiz (doc 09 step 4.3): overview → 10 questions → result and relearn. */
export default function QuizPage() {
  const { moduleId } = useParams();
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [attempt, setAttempt] = useState(null);
  const [result, setResult] = useState(null);
  const { data, isLoading, error } = useQuery({
    queryKey: ['quiz', moduleId],
    queryFn: () => api.get(`/learn/modules/${moduleId}/quiz`).then((r) => r.data),
    retry: false,
  });
  const start = useMutation({
    mutationFn: () => api.post(`/learn/modules/${moduleId}/quiz/attempts`).then((r) => r.data),
    onSuccess: (a) => { setResult(null); setAttempt(a); window.scrollTo(0, 0); },
    onError: (err) => message.error(errorMessage(err)),
  });
  const submit = useMutation({
    mutationFn: (answers) => api.post(`/learn/quiz/attempts/${attempt.attemptId}/submit`, { answers }).then((r) => r.data),
    onSuccess: (r) => {
      setAttempt(null);
      setResult(r);
      window.scrollTo(0, 0);
      queryClient.invalidateQueries({ queryKey: ['quiz', moduleId] });
      queryClient.invalidateQueries({ queryKey: ['learn-program'] });
    },
    onError: (err) => message.error(errorMessage(err)),
  });

  if (isLoading) return <Spin />;
  if (error) return <Result status="warning" title={errorMessage(error)} extra={<Link to="/learn">Back to the course</Link>} />;
  if (!data) return <Empty />;

  return (
    <>
      <Breadcrumb
        style={{ marginBottom: 12 }}
        items={[{ title: <Link to="/learn">{data.program.name}</Link> }, { title: `${data.module.sort_order}. ${data.module.title}` }, { title: 'Quiz' }]}
      />
      <Card title={`Quiz: ${data.module.title}`}>
        {result ? (
          <ResultView result={result} onBack={() => setResult(null)} />
        ) : attempt ? (
          <Attempt attempt={attempt} onSubmit={(a) => submit.mutate(a)} submitting={submit.isPending} />
        ) : (
          <Overview data={data} onStart={() => start.mutate()} starting={start.isPending} />
        )}
      </Card>
    </>
  );
}
