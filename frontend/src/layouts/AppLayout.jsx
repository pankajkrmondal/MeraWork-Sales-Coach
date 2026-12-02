import { Layout, Menu, Button, Space, Typography, Tag } from 'antd';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { BookOutlined, TeamOutlined, SettingOutlined, LogoutOutlined } from '@ant-design/icons';
import { useAuth } from '../context/AuthContext.jsx';
import { ROLES } from '../constants/roles.js';

const { Header, Content } = Layout;
const APP_NAME = import.meta.env.VITE_APP_NAME || 'MeraWork Sales Coach';

export default function AppLayout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();

  const items = [{ key: '/learn', icon: <BookOutlined />, label: 'Learn' }];
  if ([ROLES.SALES_MANAGER, ROLES.PRODUCT_ADMIN, ROLES.SUPER_ADMIN].includes(user.role)) {
    items.push({ key: '/manager', icon: <TeamOutlined />, label: 'Team' });
  }
  if ([ROLES.SUPER_ADMIN, ROLES.PRODUCT_ADMIN].includes(user.role)) {
    items.push({ key: '/admin', icon: <SettingOutlined />, label: 'Admin' });
  }

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Header style={{ display: 'flex', alignItems: 'center', gap: 24, background: '#fff', borderBottom: '1px solid #f0f0f0' }}>
        <Typography.Title level={4} style={{ margin: 0, whiteSpace: 'nowrap' }}>
          {APP_NAME}
        </Typography.Title>
        <Menu
          mode="horizontal"
          selectedKeys={[items.find((i) => pathname.startsWith(i.key))?.key]}
          items={items}
          onClick={({ key }) => navigate(key)}
          style={{ flex: 1, borderBottom: 'none' }}
        />
        <Space>
          <Typography.Text>{user.name}</Typography.Text>
          {user.status === 'pending' && <Tag color="orange">Waiting for approval</Tag>}
          <Button
            icon={<LogoutOutlined />}
            onClick={() => {
              logout();
              navigate('/login');
            }}
          >
            Log out
          </Button>
        </Space>
      </Header>
      <Content style={{ padding: 24, maxWidth: 1200, width: '100%', margin: '0 auto' }}>
        <Outlet />
      </Content>
    </Layout>
  );
}
