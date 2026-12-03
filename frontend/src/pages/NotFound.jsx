import { Button } from 'antd';
import { useNavigate } from 'react-router-dom';
import { Brand } from '../components/ui.jsx';

export default function NotFound() {
  const navigate = useNavigate();
  return (
    <div className="mw-center-screen mw-glow">
      <div style={{ textAlign: 'center', maxWidth: 480 }}>
        <Brand />
        <div className="mw-gradient-text" style={{ fontFamily: 'var(--mw-heading)', fontWeight: 800, fontSize: 96, lineHeight: 1, margin: '32px 0 8px' }}>404</div>
        <h1 style={{ margin: 0, fontSize: 28, fontWeight: 800, color: '#1B1340' }}>Page not found</h1>
        <p style={{ color: '#6E6A8A', fontSize: 16, margin: '8px 0 24px' }}>The page you opened does not exist.</p>
        <Button type="primary" size="large" onClick={() => navigate('/')}>Go home</Button>
      </div>
    </div>
  );
}
