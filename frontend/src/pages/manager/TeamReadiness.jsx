import { Card, Empty, Typography } from 'antd';

/** Team readiness table with the six dimensions and skill gaps (Sprint 7, doc 09 step 6.4). */
export default function TeamReadiness() {
  return (
    <>
      <Typography.Title level={3}>Team readiness</Typography.Title>
      <Card>
        <Empty description="Team progress and readiness scores appear here once learners start." />
      </Card>
    </>
  );
}
