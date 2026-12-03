import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { Alert, Button, Form, Input, Typography } from 'antd';
import { LockOutlined, MailOutlined, PhoneOutlined, ReadOutlined, SafetyCertificateOutlined } from '@ant-design/icons';
import { AuthShell } from '../components/ui.jsx';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../context/AuthContext.jsx';
import api, { errorMessage } from '../services/api.js';
import { homePathFor } from '../constants/roles.js';

const APP_NAME = import.meta.env.VITE_APP_NAME || 'MeraWork Sales Coach';

export const AUTH_FEATURES = [
  { icon: <ReadOutlined />, color: 'violet', title: 'Learn the product', text: 'Short modules with a quiz to move on' },
  { icon: <PhoneOutlined />, color: 'cyan', title: 'Practise with AI buyers', text: 'Realistic calls, scored on six sales skills' },
  { icon: <SafetyCertificateOutlined />, color: 'green', title: 'Get certified', text: 'A certificate anyone can verify by QR code' },
];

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
    <AuthShell
      title="Turn every rep into a"
      accent="confident seller"
      lead={`${APP_NAME} trains your team on the product, lets them practise with AI buyers, and certifies who is ready to sell.`}
      features={AUTH_FEATURES}
    >
      <h2>Welcome back</h2>
      <p className="sub">Log in to continue your training.</p>
      {error && <Alert type="error" message={error} showIcon style={{ marginBottom: 16 }} />}
      <Form layout="vertical" onFinish={onFinish} requiredMark={false} size="large">
        <Form.Item name="email" label="Work email" rules={[{ required: true, type: 'email', message: 'Enter your email' }]}>
          <Input prefix={<MailOutlined style={{ color: '#9a96b3' }} />} placeholder="you@company.com" autoComplete="email" autoFocus />
        </Form.Item>
        <Form.Item name="password" label="Password" rules={[{ required: true, message: 'Enter your password' }]}>
          <Input.Password prefix={<LockOutlined style={{ color: '#9a96b3' }} />} placeholder="Your password" autoComplete="current-password" />
        </Form.Item>
        <Button type="primary" htmlType="submit" block loading={submitting} style={{ marginTop: 8 }}>
          Log in
        </Button>
      </Form>
      {signup?.enabled && signup.products.length > 0 && (
        <Typography.Paragraph style={{ marginTop: 24, marginBottom: 0, textAlign: 'center' }} type="secondary">
          New here? <Link to="/signup" style={{ fontWeight: 600 }}>Create an account</Link>
        </Typography.Paragraph>
      )}
    </AuthShell>
  );
}
