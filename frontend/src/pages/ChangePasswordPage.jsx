import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Alert, Button, Form, Input, Typography } from 'antd';
import { LockOutlined } from '@ant-design/icons';
import { AuthShell } from '../components/ui.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { errorMessage } from '../services/api.js';
import { homePathFor } from '../constants/roles.js';
import { AUTH_FEATURES } from './LoginPage.jsx';

/**
 * Choose a new password. Required after an admin creates the account or resets its
 * password (G1); also reachable from the user menu at any time.
 */
export default function ChangePasswordPage() {
  const { user, changePassword, logout } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const forced = Boolean(user?.must_change_password);

  async function onFinish({ currentPassword, newPassword }) {
    setError(null);
    setSubmitting(true);
    try {
      const u = await changePassword(currentPassword, newPassword);
      navigate(homePathFor(u.role), { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthShell
      title={forced ? 'Set your own' : 'Change your'}
      accent="password"
      lead={forced
        ? 'Your admin gave you a starting password. Choose your own before you continue.'
        : 'Choose a new password for your account. You stay logged in.'}
      features={AUTH_FEATURES}
    >
      <h2>{forced ? 'Choose a new password' : 'Change password'}</h2>
      <p className="sub">{user?.email}</p>
      {error && <Alert type="error" message={error} showIcon style={{ marginBottom: 16 }} />}
      <Form layout="vertical" onFinish={onFinish} requiredMark={false} size="large">
        <Form.Item
          name="currentPassword"
          label={forced ? 'Starting password (from your admin)' : 'Current password'}
          rules={[{ required: true, message: 'Enter your current password' }]}
        >
          <Input.Password prefix={<LockOutlined style={{ color: '#9a96b3' }} />} autoComplete="current-password" autoFocus />
        </Form.Item>
        <Form.Item
          name="newPassword"
          label="New password"
          extra="At least 8 characters, with letters and a number."
          rules={[
            { required: true, message: 'Enter a new password' },
            { min: 8, message: 'Use at least 8 characters' },
            { pattern: /(?=.*[A-Za-z])(?=.*\d)/, message: 'Use letters and at least one number' },
          ]}
        >
          <Input.Password prefix={<LockOutlined style={{ color: '#9a96b3' }} />} autoComplete="new-password" />
        </Form.Item>
        <Form.Item
          name="confirm"
          label="New password again"
          dependencies={['newPassword']}
          rules={[
            { required: true, message: 'Enter the new password again' },
            ({ getFieldValue }) => ({
              validator: (_, v) => (!v || v === getFieldValue('newPassword') ? Promise.resolve() : Promise.reject(new Error('The two passwords differ'))),
            }),
          ]}
        >
          <Input.Password prefix={<LockOutlined style={{ color: '#9a96b3' }} />} autoComplete="new-password" />
        </Form.Item>
        <Button type="primary" htmlType="submit" block loading={submitting} style={{ marginTop: 8 }}>
          Save password
        </Button>
      </Form>
      <Typography.Paragraph style={{ marginTop: 24, marginBottom: 0, textAlign: 'center' }} type="secondary">
        {forced
          ? <a onClick={() => { logout(); navigate('/login'); }}>Log out</a>
          : <a onClick={() => navigate(-1)}>Back</a>}
      </Typography.Paragraph>
    </AuthShell>
  );
}
