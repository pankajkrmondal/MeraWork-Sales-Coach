import { Alert, Card, Empty, Steps, Typography } from 'antd';
import { useAuth } from '../../context/AuthContext.jsx';

/**
 * Learner home. Sprint 4 (Dec 9–11) adds the module tree with locks, the lesson
 * player and the Learning Assistant; later sprints add quiz, roleplay, scorecard
 * and certificate (Road-Map doc 06).
 */
export default function LearnerDashboard() {
  const { user } = useAuth();
  return (
    <>
      <Typography.Title level={3}>Welcome, {user.name}</Typography.Title>
      {user.status === 'pending' && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          message="Your account is waiting for approval"
          description="An admin will approve your account soon. Training opens after approval."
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
      <Card title="Modules">
        <Empty description="Modules appear here once the course is published." />
      </Card>
    </>
  );
}
