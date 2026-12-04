import { useState } from 'react';
import { Alert, App, Breadcrumb, Button, Card, List, Result, Space, Spin, Tag, Typography } from 'antd';
import { ArrowLeftOutlined, ArrowRightOutlined, CheckOutlined, MessageOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import api, { errorMessage } from '../../services/api.js';
import Markdown from '../../components/Markdown.jsx';
import AssistantDrawer from '../../components/AssistantDrawer.jsx';

/** Lesson player (doc 09 step 3.1): content, key points, sources, mark complete, next. */
export default function LessonPage() {
  const { lessonId } = useParams();
  const navigate = useNavigate();
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [assistantOpen, setAssistantOpen] = useState(false);

  const { data, isLoading, error } = useQuery({
    queryKey: ['learn-lesson', lessonId],
    queryFn: () => api.get(`/learn/lessons/${lessonId}`).then((r) => r.data),
    retry: false,
  });
  const complete = useMutation({
    mutationFn: () => api.post(`/learn/lessons/${lessonId}/complete`),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['learn-program'] });
      const fresh = await queryClient.fetchQuery({
        queryKey: ['learn-lesson', lessonId],
        queryFn: () => api.get(`/learn/lessons/${lessonId}`).then((r) => r.data),
      });
      if (fresh.next) navigate(`/learn/lessons/${fresh.next.id}`);
      else message.success('Lesson complete');
    },
    onError: (err) => message.error(errorMessage(err)),
  });

  if (isLoading) return <Spin />;
  if (error) {
    return <Result status="warning" title={errorMessage(error)} extra={<Button onClick={() => navigate('/learn')}>Back to the course</Button>} />;
  }
  const { lesson, module, program, prev, next } = data;

  return (
    <>
      <Breadcrumb
        style={{ marginBottom: 12 }}
        items={[{ title: <Link to="/learn">{program.name}</Link> }, { title: `${module.sort_order}. ${module.title}` }, { title: lesson.title }]}
      />
      <Card
        title={
          <Space wrap>
            <span>{lesson.title}</span>
            {lesson.completed && <Tag color="green">done</Tag>}
          </Space>
        }
        extra={<Button icon={<MessageOutlined />} onClick={() => setAssistantOpen(true)}>Ask about this module</Button>}
      >
        <div style={{ maxWidth: 760 }}>
          <Markdown>{lesson.content_md}</Markdown>
        </div>
        {lesson.key_points?.length > 0 && (
          <Alert
            type="info"
            style={{ margin: '16px 0', maxWidth: 760 }}
            message="Remember"
            description={<List size="small" split={false} dataSource={lesson.key_points} renderItem={(k) => <List.Item style={{ padding: '2px 0' }}>• {k}</List.Item>} />}
          />
        )}
        {lesson.source_refs?.length > 0 && (
          <Typography.Paragraph type="secondary" style={{ fontSize: 13 }}>
            Sources:{' '}
            {lesson.source_refs.map((r, i) => (
              <span key={r.url}>{i > 0 && ' · '}<a href={r.url} target="_blank" rel="noreferrer">{r.url.replace(/^https?:\/\/[^/]+/, '')}</a></span>
            ))}
          </Typography.Paragraph>
        )}
        <Space style={{ marginTop: 8 }} wrap>
          <Button icon={<ArrowLeftOutlined />} disabled={!prev} onClick={() => navigate(`/learn/lessons/${prev.id}`)}>Previous</Button>
          {!lesson.completed ? (
            <Button type="primary" icon={<CheckOutlined />} loading={complete.isPending} onClick={() => complete.mutate()}>
              Mark as complete{next ? ' and continue' : ''}
            </Button>
          ) : (
            next && <Button type="primary" icon={<ArrowRightOutlined />} onClick={() => navigate(`/learn/lessons/${next.id}`)}>Next: {next.title}</Button>
          )}
          {module.hasQuiz && module.lessonsDone === module.lessonsTotal && (
            <Button type={module.quizPassed ? 'default' : 'primary'} onClick={() => navigate(`/learn/modules/${module.id}/quiz`)}>
              {module.quizPassed ? 'Module quiz (passed)' : 'Take the module quiz'}
            </Button>
          )}
          <Typography.Text type="secondary">Module progress: {module.lessonsDone}/{module.lessonsTotal}</Typography.Text>
        </Space>
      </Card>
      <AssistantDrawer
        open={assistantOpen}
        onClose={() => setAssistantOpen(false)}
        programId={program.id}
        moduleId={module.id}
        moduleTitle={`${module.sort_order}. ${module.title}`}
      />
    </>
  );
}
