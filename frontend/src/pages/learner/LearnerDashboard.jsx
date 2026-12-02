import { useState } from 'react';
import { Alert, Button, Card, Collapse, Empty, List, Progress, Space, Spin, Steps, Tag, Typography } from 'antd';
import { CheckCircleTwoTone, LockOutlined, MessageOutlined, PhoneOutlined, ReadOutlined, TrophyOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.jsx';
import api from '../../services/api.js';
import AssistantDrawer from '../../components/AssistantDrawer.jsx';

const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);

function ModuleList({ view }) {
  const navigate = useNavigate();
  const firstOpenIncomplete = view.modules.find((m) => m.unlocked && !m.complete);
  return (
    <Collapse
      defaultActiveKey={firstOpenIncomplete ? [firstOpenIncomplete.id] : []}
      items={view.modules.map((m) => ({
        key: m.id,
        collapsible: m.unlocked ? undefined : 'disabled',
        label: (
          <Space wrap>
            {m.complete ? <CheckCircleTwoTone twoToneColor="#52c41a" /> : !m.unlocked ? <LockOutlined /> : <ReadOutlined />}
            <b>{m.sort_order}. {m.title}</b>
            <Typography.Text type="secondary">{m.lessonsDone}/{m.lessonsTotal} lessons</Typography.Text>
            {m.hasQuiz && <Tag color={m.quizPassed ? 'green' : 'default'}>{m.quizPassed ? 'quiz passed' : 'quiz'}</Tag>}
            {!m.unlocked && <Typography.Text type="secondary">Finish the module before this one to open it</Typography.Text>}
          </Space>
        ),
        children: (
          <>
            {m.summary && <Typography.Paragraph type="secondary">{m.summary}</Typography.Paragraph>}
            <List
              size="small"
              dataSource={m.lessons}
              renderItem={(l) => (
                <List.Item
                  style={{ cursor: 'pointer' }}
                  onClick={() => navigate(`/learn/lessons/${l.id}`)}
                  extra={l.completed ? <Tag color="green">done</Tag> : null}
                >
                  {l.sort_order}. {l.title}
                </List.Item>
              )}
            />
            {m.hasQuiz && (
              <Space style={{ marginTop: 8 }}>
                <Button
                  type={m.lessonsDone === m.lessonsTotal && !m.quizPassed ? 'primary' : 'default'}
                  onClick={() => navigate(`/learn/modules/${m.id}/quiz`)}
                >
                  Module quiz
                </Button>
                <Typography.Text type="secondary">
                  {m.quizPassed ? 'Passed' : m.lessonsDone === m.lessonsTotal ? 'Pass it to open the next module' : 'Opens when every lesson is read'}
                </Typography.Text>
              </Space>
            )}
          </>
        ),
      }))}
    />
  );
}

function ProgramCard({ programId }) {
  const navigate = useNavigate();
  const [assistantOpen, setAssistantOpen] = useState(false);
  const { data: view, isLoading } = useQuery({
    queryKey: ['learn-program', programId],
    queryFn: () => api.get(`/learn/programs/${programId}`).then((r) => r.data),
  });
  if (isLoading || !view) return <Spin />;
  const { totals } = view;
  const next = view.modules.find((m) => m.unlocked && !m.complete)?.lessons.find((l) => !l.completed);

  return (
    <Card
      title={view.program.name}
      extra={
        <Space>
          <Button icon={<MessageOutlined />} onClick={() => setAssistantOpen(true)}>Ask the assistant</Button>
          <Button icon={<PhoneOutlined />} onClick={() => navigate(`/learn/programs/${programId}/roleplay`)}>Roleplay</Button>
          <Button icon={<TrophyOutlined />} onClick={() => navigate(`/learn/programs/${programId}/readiness`)}>Readiness</Button>
          {next && <Button type="primary" onClick={() => navigate(`/learn/lessons/${next.id}`)}>{totals.lessonsComplete ? 'Continue' : 'Start'}: {next.title}</Button>}
        </Space>
      }
      style={{ marginBottom: 16 }}
    >
      {totals.modules === 0 ? (
        <Empty description="Modules appear here once the course is published." />
      ) : (
        <>
          <Space size="large" wrap style={{ marginBottom: 16 }}>
            <Progress type="circle" size={72} percent={pct(totals.modulesComplete, totals.modules)} />
            <Space direction="vertical" size={0}>
              <Typography.Text strong>{totals.modulesComplete} of {totals.modules} modules complete</Typography.Text>
              <Typography.Text type="secondary">{totals.lessonsComplete} of {totals.lessons} lessons read</Typography.Text>
            </Space>
          </Space>
          <ModuleList view={view} />
        </>
      )}
      <AssistantDrawer open={assistantOpen} onClose={() => setAssistantOpen(false)} programId={programId} />
    </Card>
  );
}

/** Learner home: path to certification, courses with progress and the module tree. */
export default function LearnerDashboard() {
  const { user } = useAuth();
  const pending = user.status === 'pending';
  const { data: programs, isLoading } = useQuery({
    queryKey: ['learn-programs'],
    queryFn: () => api.get('/learn/programs').then((r) => r.data.programs),
    enabled: !pending,
  });

  return (
    <>
      <Typography.Title level={3}>Welcome, {user.name}</Typography.Title>
      {pending && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          message="Your account is waiting for approval"
          description="An administrator will approve your account soon. Training opens after approval."
        />
      )}
      <Card title="Your path to certification" style={{ marginBottom: 16 }}>
        <Steps
          current={0}
          responsive
          items={[
            { title: 'Learn the product', description: 'Modules in order' },
            { title: 'Pass each quiz', description: '80% to move on' },
            { title: 'Practise selling', description: 'AI buyer roleplay' },
            { title: 'Certification', description: 'Scored roleplay' },
            { title: 'Certificate', description: 'With QR verification' },
          ]}
        />
      </Card>
      {!pending && isLoading && <Spin />}
      {!pending && programs?.length === 0 && <Empty description="You are not enrolled in a course yet. Ask your administrator." />}
      {programs?.map((p) => <ProgramCard key={p.id} programId={p.id} />)}
    </>
  );
}
