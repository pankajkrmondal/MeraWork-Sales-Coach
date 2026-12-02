import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { Alert, Button, Card, Form, Input, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../context/AuthContext.jsx';
import api, { errorMessage } from '../services/api.js';
import { homePathFor } from '../constants/roles.js';

const APP_NAME = import.meta.env.VITE_APP_NAME || 'MeraWork Sales Coach';

export default function LoginPage() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const { data: signup } = useQuery({
    queryKey: ['signup-status'],
    queryFn: () => api.get('/auth/signup-status').then((r) => r.data),
    staleTime: 60_000,
  });

  if (user) return <Navigate to={homePathFor(user.role)} replace />;

  async function onFinish({ email, password }) {
    setError(null);
    setSubmitting(true);
    try {
      const u = await login(email, password);
      navigate(homePathFor(u.role), { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: '#f5f7fb', padding: 16 }}>
      <Card style={{ width: '100%', maxWidth: 400 }}>
        <Typography.Title level={3} style={{ marginTop: 0 }}>
          {APP_NAME}
        </Typography.Title>
        <Typography.Paragraph type="secondary">Log in to continue your training.</Typography.Paragraph>
        {error && <Alert type="error" message={error} showIcon style={{ marginBottom: 16 }} />}
        <Form layout="vertical" onFinish={onFinish} requiredMark={false}>
          <Form.Item name="email" label="Email" rules={[{ required: true, type: 'email', message: 'Enter your email' }]}>
            <Input autoComplete="email" autoFocus />
          </Form.Item>
          <Form.Item name="password" label="Password" rules={[{ required: true, message: 'Enter your password' }]}>
            <Input.Password autoComplete="current-password" />
          </Form.Item>
          <Button type="primary" htmlType="submit" block loading={submitting}>
            Log in
          </Button>
        </Form>
        {signup?.enabled && signup.products.length > 0 && (
          <Typography.Paragraph style={{ marginTop: 16, marginBottom: 0, textAlign: 'center' }}>
            New here? <Link to="/signup">Create an account</Link>
          </Typography.Paragraph>
        )}
      </Card>
    </div>
  );
}
