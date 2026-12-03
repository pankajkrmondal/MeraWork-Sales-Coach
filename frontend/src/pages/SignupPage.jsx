import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { Alert, Button, Form, Input, Result, Select, Spin, Steps, Typography } from 'antd';
import { AuthShell } from '../components/ui.jsx';
import { AUTH_FEATURES } from './LoginPage.jsx';
import { useQuery } from '@tanstack/react-query';
import api, { errorMessage } from '../services/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { homePathFor } from '../constants/roles.js';

const APP_NAME = import.meta.env.VITE_APP_NAME || 'MeraWork Sales Coach';

/**
 * Public sign-up ("Register & Select Product", doc 09 step 3.3): details →
 * 6-digit email code → wait for SuperAdmin approval.
 */
export default function SignupPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [step, setStep] = useState(0);
  const [email, setEmail] = useState('');
  const [notice, setNotice] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const { data: status, isLoading } = useQuery({
    queryKey: ['signup-status'],
    queryFn: () => api.get('/auth/signup-status').then((r) => r.data),
  });

  if (user) return <Navigate to={homePathFor(user.role)} replace />;

  async function run(fn) {
    setError(null);
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const register = (values) =>
    run(async () => {
      const r = await api.post('/auth/register', values);
      setEmail(values.email);
      setNotice(r.data.message);
      setStep(1);
    });
  const verify = ({ code }) =>
    run(async () => {
      const r = await api.post('/auth/verify-email', { email, code });
      setNotice(r.data.message);
      setStep(2);
    });
  const resend = () =>
    run(async () => {
      const r = await api.post('/auth/resend-code', { email });
      setNotice(r.data.message);
    });

  let body;
  if (isLoading) body = <Spin />;
  else if (!status?.enabled || !status.products.length) {
    body = <Result status="info" title="Sign-up is closed at the moment" subTitle="Ask your administrator for an account." />;
  } else if (step === 0) {
    body = (
      <Form layout="vertical" onFinish={register} requiredMark={false} initialValues={{ productId: status.products[0].id }}>
        <Form.Item name="productId" label="Product you sell" rules={[{ required: true }]}>
          <Select options={status.products.map((p) => ({ value: p.id, label: p.name }))} />
        </Form.Item>
        <Form.Item name="name" label="Full name" rules={[{ required: true, min: 2, message: 'Enter your name' }]}>
          <Input autoComplete="name" />
        </Form.Item>
        <Form.Item name="email" label="Work email" rules={[{ required: true, type: 'email', message: 'Enter your email' }]}>
          <Input autoComplete="email" />
        </Form.Item>
        <Form.Item name="password" label="Password" rules={[{ required: true, min: 8, message: 'Use at least 8 characters' }]}>
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        <Button type="primary" htmlType="submit" block loading={busy}>Create account</Button>
      </Form>
    );
  } else if (step === 1) {
    body = (
      <Form layout="vertical" onFinish={verify} requiredMark={false}>
        <Typography.Paragraph type="secondary">{notice}</Typography.Paragraph>
        <Form.Item name="code" label={`Code sent to ${email}`} rules={[{ required: true, pattern: /^\d{6}$/, message: 'Enter the 6-digit code' }]}>
          <Input inputMode="numeric" maxLength={6} autoComplete="one-time-code" autoFocus />
        </Form.Item>
        <Button type="primary" htmlType="submit" block loading={busy}>Verify email</Button>
        <Button type="link" block onClick={resend} disabled={busy}>Send a new code</Button>
      </Form>
    );
  } else {
    body = (
      <Result
        status="success"
        title="Email verified"
        subTitle={notice}
        extra={<Button type="primary" onClick={() => navigate('/login')}>Go to log in</Button>}
      />
    );
  }

  return (
    <AuthShell
      title="Start selling with"
      accent="confidence"
      lead={`Create your ${APP_NAME} account. An administrator approves new accounts before training opens.`}
      features={AUTH_FEATURES}
    >
      <h2>Create your account</h2>
      <p className="sub">Three quick steps and you are in.</p>
      {status?.enabled && status.products.length > 0 && (
        <Steps size="small" current={step} style={{ marginBottom: 24 }} items={[{ title: 'Details' }, { title: 'Verify email' }, { title: 'Approval' }]} />
      )}
      {error && <Alert type="error" message={error} showIcon style={{ marginBottom: 16 }} />}
      {body}
      <Typography.Paragraph type="secondary" style={{ marginTop: 24, marginBottom: 0, textAlign: 'center' }}>
        Already have an account? <Link to="/login" style={{ fontWeight: 600 }}>Log in</Link>
      </Typography.Paragraph>
    </AuthShell>
  );
}
