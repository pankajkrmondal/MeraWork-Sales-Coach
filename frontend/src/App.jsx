import { Navigate, Route, Routes } from 'react-router-dom';
import { Spin } from 'antd';
import { useAuth } from './context/AuthContext.jsx';
import { ROLES, homePathFor } from './constants/roles.js';
import AppLayout from './layouts/AppLayout.jsx';
import LoginPage from './pages/LoginPage.jsx';
import NotFound from './pages/NotFound.jsx';
import LearnerDashboard from './pages/learner/LearnerDashboard.jsx';
import LessonPage from './pages/learner/LessonPage.jsx';
import QuizPage from './pages/learner/QuizPage.jsx';
import RoleplayHub from './pages/learner/RoleplayHub.jsx';
import RoleplaySession from './pages/learner/RoleplaySession.jsx';
import ReadinessPage from './pages/learner/ReadinessPage.jsx';
import SignupPage from './pages/SignupPage.jsx';
import AdminHome from './pages/admin/AdminHome.jsx';
import TeamReadiness from './pages/manager/TeamReadiness.jsx';
import VerifyCertificate from './pages/verify/VerifyCertificate.jsx';

function RequireAuth({ roles, children }) {
  const { user, loading } = useAuth();
  if (loading) return <Spin fullscreen />;
  if (!user) return <Navigate to="/login" replace />;
  if (roles && !roles.includes(user.role)) return <Navigate to={homePathFor(user.role)} replace />;
  return children;
}

function Home() {
  const { user, loading } = useAuth();
  if (loading) return <Spin fullscreen />;
  return <Navigate to={user ? homePathFor(user.role) : '/login'} replace />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/signup" element={<SignupPage />} />
      {/* Public: the certificate QR code opens this page */}
      <Route path="/verify/:code" element={<VerifyCertificate />} />

      <Route
        element={
          <RequireAuth>
            <AppLayout />
          </RequireAuth>
        }
      >
        <Route path="/learn" element={<LearnerDashboard />} />
        <Route path="/learn/lessons/:lessonId" element={<LessonPage />} />
        <Route path="/learn/modules/:moduleId/quiz" element={<QuizPage />} />
        <Route path="/learn/programs/:programId/roleplay" element={<RoleplayHub />} />
        <Route path="/learn/roleplay/:sessionId" element={<RoleplaySession />} />
        <Route path="/learn/programs/:programId/readiness" element={<ReadinessPage />} />
        <Route
          path="/manager"
          element={
            <RequireAuth roles={[ROLES.SALES_MANAGER, ROLES.PRODUCT_ADMIN, ROLES.SUPER_ADMIN]}>
              <TeamReadiness />
            </RequireAuth>
          }
        />
        <Route
          path="/admin"
          element={
            <RequireAuth roles={[ROLES.SUPER_ADMIN, ROLES.PRODUCT_ADMIN]}>
              <AdminHome />
            </RequireAuth>
          }
        />
      </Route>

      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
