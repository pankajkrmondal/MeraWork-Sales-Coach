import { Avatar, Dropdown, Tag } from 'antd';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { BookOutlined, TeamOutlined, SettingOutlined, LogoutOutlined, DownOutlined, KeyOutlined } from '@ant-design/icons';
import { useAuth } from '../context/AuthContext.jsx';
import { ADMIN_ROLES, REVIEW_ROLES, roleLabel } from '../constants/roles.js';
import { Brand } from '../components/ui.jsx';

const initials = (name = '') =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join('');

export default function AppLayout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const items = [{ to: '/learn', icon: <BookOutlined />, label: 'Learn' }];
  if (REVIEW_ROLES.includes(user.role)) {
    items.push({ to: '/manager', icon: <TeamOutlined />, label: 'Team' });
  }
  if (ADMIN_ROLES.includes(user.role)) {
    items.push({ to: '/admin', icon: <SettingOutlined />, label: 'Admin' });
  }

  const menu = {
    items: [
      { key: 'who', disabled: true, label: <span style={{ color: '#6E6A8A' }}>{user.email}{user.organization?.name ? ` · ${user.organization.name}` : ''}</span> },
      { type: 'divider' },
      { key: 'password', icon: <KeyOutlined />, label: 'Change password' },
      { key: 'logout', icon: <LogoutOutlined />, label: 'Log out', danger: true },
    ],
    onClick: ({ key }) => {
      if (key === 'password') navigate('/change-password');
      if (key === 'logout') {
        logout();
        navigate('/login');
      }
    },
  };

  return (
    <div className="mw-glow" style={{ minHeight: '100vh' }}>
      <header className="mw-header">
        <Brand to="/" />
        <nav className="mw-nav">
          {items.map((i) => (
            <NavLink key={i.to} to={i.to} className={({ isActive }) => (isActive ? 'active' : undefined)}>
              {i.icon}
              <span className="label">{i.label}</span>
            </NavLink>
          ))}
        </nav>
        {user.status === 'pending' && <Tag color="orange" style={{ borderRadius: 999 }}>Waiting for approval</Tag>}
        <Dropdown menu={menu} trigger={['click']} placement="bottomRight">
          <div className="mw-user" role="button" tabIndex={0}>
            <Avatar size={34} style={{ background: 'linear-gradient(135deg,#8B6CF9,#4A2FC0)', fontWeight: 700 }}>
              {initials(user.name)}
            </Avatar>
            <div className="mw-user-meta">
              <div className="mw-user-name">{user.name}</div>
              <div className="mw-user-role">{roleLabel(user.role)}</div>
            </div>
            <DownOutlined style={{ fontSize: 11, color: '#6E6A8A', marginRight: 6 }} />
          </div>
        </Dropdown>
      </header>
      <main className="mw-content">
        <Outlet />
      </main>
    </div>
  );
}
