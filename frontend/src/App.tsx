import React, { Suspense, lazy, useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ToastProvider } from './components/ToastProvider';
import { NotFoundPage } from './pages/NotFoundPage';
import { routeLoaders } from './lib/routePrefetch';

const LandingPage = lazy(() => routeLoaders.landing().then((m) => ({ default: m.LandingPage })));
const MarketplacePage = lazy(() => routeLoaders.marketplace().then((m) => ({ default: m.MarketplacePage })));
const AgentDetailsPage = lazy(() => routeLoaders.agentDetails().then((m) => ({ default: m.AgentDetailsPage })));
const LoginPage = lazy(() => routeLoaders.login().then((m) => ({ default: m.LoginPage })));
const SignupPage = lazy(() => routeLoaders.signup().then((m) => ({ default: m.SignupPage })));
const ForgotPasswordPage = lazy(() => routeLoaders.forgotPassword().then((m) => ({ default: m.ForgotPasswordPage })));
const ResetPasswordPage = lazy(() => routeLoaders.resetPassword().then((m) => ({ default: m.ResetPasswordPage })));
const OnboardingPage = lazy(() => routeLoaders.onboarding().then((m) => ({ default: m.OnboardingPage })));
const DashboardPage = lazy(() => routeLoaders.dashboard().then((m) => ({ default: m.DashboardPage })));
const CreateAgentWizardPage = lazy(() => routeLoaders.createAgent().then((m) => ({ default: m.CreateAgentWizardPage })));
const AgentWorkspacePage = lazy(() => routeLoaders.agentWorkspace().then((m) => ({ default: m.AgentWorkspacePage })));
const KnowledgePage = lazy(() => routeLoaders.knowledge().then((m) => ({ default: m.KnowledgePage })));
const CatalogPage = lazy(() => routeLoaders.catalog().then((m) => ({ default: m.CatalogPage })));
const TestPlaygroundPage = lazy(() => routeLoaders.testPlayground().then((m) => ({ default: m.TestPlaygroundPage })));
const DeploymentPage = lazy(() => routeLoaders.deployment().then((m) => ({ default: m.DeploymentPage })));
const ConversationsPage = lazy(() => routeLoaders.conversations().then((m) => ({ default: m.ConversationsPage })));
const LeadsPage = lazy(() => routeLoaders.leads().then((m) => ({ default: m.LeadsPage })));
const UsagePage = lazy(() => routeLoaders.usage().then((m) => ({ default: m.UsagePage })));
const SettingsPage = lazy(() => routeLoaders.settings().then((m) => ({ default: m.SettingsPage })));
const AdminTemplatesPage = lazy(() => routeLoaders.adminTemplates().then((m) => ({ default: m.AdminTemplatesPage })));
const AdminTemplateEditPage = lazy(() => routeLoaders.adminTemplateEdit().then((m) => ({ default: m.AdminTemplateEditPage })));
const ApiArchitecturePage = lazy(() => routeLoaders.apiArchitecture());
const LegalPage = lazy(() => routeLoaders.legal().then((m) => ({ default: m.LegalPage })));
const AcceptInvitePage = lazy(() => routeLoaders.acceptInvite().then((m) => ({ default: m.AcceptInvitePage })));
const HostedChatPage = lazy(() => routeLoaders.hostedChat().then((m) => ({ default: m.HostedChatPage })));

const RouteTitleUpdater: React.FC = () => {
  const { pathname } = useLocation();
  useEffect(() => {
    const titles: Record<string, string> = {
      '/': 'Ragentric — Grounded AI Agents for Your Business',
      '/agents': 'Agent Marketplace — Ragentric',
      '/api-architecture': 'API Architecture — Ragentric',
      '/login': 'Sign In — Ragentric',
      '/signup': 'Create Account — Ragentric',
      '/dashboard': 'Console Overview — Ragentric',
      '/dashboard/usage': 'AI Usage & Billing — Ragentric',
      '/dashboard/settings': 'Workspace Settings — Ragentric',
      '/terms': 'Terms of Service — Ragentric',
      '/privacy': 'Privacy Policy — Ragentric',
      '/data-deletion': 'Data Deletion — Ragentric',
      '/refund': 'Refund Policy — Ragentric',
      '/security': 'Security Overview — Ragentric',
    };
    document.title = titles[pathname] || 'Ragentric — AI Agent Workspace';
  }, [pathname]);
  return null;
};

const RouteLoader: React.FC = () => (
  <div className="min-h-screen bg-[#F5F5F8] flex flex-col">
    <div className="h-16 bg-white border-b border-[#E3E4EA]" />
    <div className="flex-1 p-8 max-w-6xl w-full mx-auto space-y-5">
      <div className="h-7 w-48 rounded-lg bg-[#E9E9F0] animate-pulse" />
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-24 rounded-2xl bg-white border border-[#E3E4EA] animate-pulse" />
        ))}
      </div>
      <div className="h-64 rounded-2xl bg-white border border-[#E3E4EA] animate-pulse" />
    </div>
  </div>
);

const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, isLoading } = useAuth();
  if (isLoading) {
    return <RouteLoader />;
  }
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
};

const AdminRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, isLoading } = useAuth();
  if (isLoading) {
    return <RouteLoader />;
  }
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  if (!user.is_platform_admin) {
    return <Navigate to="/dashboard" replace />;
  }
  return <>{children}</>;
};

export const App: React.FC = () => {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <ToastProvider>
        <BrowserRouter>
          <RouteTitleUpdater />
          <Suspense fallback={<RouteLoader />}>
          <Routes>
          {/* Public Visitor Routes */}
          <Route path="/" element={<LandingPage />} />
          <Route path="/api-architecture" element={<ApiArchitecturePage />} />
          <Route path="/agents" element={<MarketplacePage />} />
          <Route path="/agents/:slug" element={<AgentDetailsPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<SignupPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />
          <Route path="/terms" element={<LegalPage kind="terms" />} />
          <Route path="/privacy" element={<LegalPage kind="privacy" />} />
          <Route path="/refund" element={<LegalPage kind="refund" />} />
          <Route path="/security" element={<LegalPage kind="security" />} />
          <Route path="/data-deletion" element={<LegalPage kind="data-deletion" />} />
          <Route path="/accept-invite" element={<AcceptInvitePage />} />
          <Route path="/c/:publicId" element={<HostedChatPage />} />

          {/* Authenticated Routes */}
          <Route
            path="/onboarding"
            element={
              <ProtectedRoute>
                <OnboardingPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/dashboard"
            element={
              <ProtectedRoute>
                <DashboardPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/agents/new"
            element={
              <ProtectedRoute>
                <CreateAgentWizardPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/dashboard/agents/:agentId"
            element={
              <ProtectedRoute>
                <AgentWorkspacePage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/dashboard/agents/:agentId/knowledge"
            element={
              <ProtectedRoute>
                <KnowledgePage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/dashboard/agents/:agentId/catalog"
            element={
              <ProtectedRoute>
                <CatalogPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/dashboard/agents/:agentId/test"
            element={
              <ProtectedRoute>
                <TestPlaygroundPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/dashboard/agents/:agentId/deploy"
            element={
              <ProtectedRoute>
                <DeploymentPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/dashboard/agents/:agentId/conversations"
            element={
              <ProtectedRoute>
                <ConversationsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/dashboard/agents/:agentId/leads"
            element={
              <ProtectedRoute>
                <LeadsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/dashboard/usage"
            element={
              <ProtectedRoute>
                <UsagePage />
              </ProtectedRoute>
            }
          />
          <Route path="/billing" element={<Navigate to="/dashboard/usage" replace />} />
          <Route path="/upgrade" element={<Navigate to="/dashboard/usage" replace />} />
          <Route
            path="/dashboard/settings"
            element={
              <ProtectedRoute>
                <SettingsPage />
              </ProtectedRoute>
            }
          />

          {/* Admin Routes (Guarded by is_platform_admin) */}
          <Route
            path="/admin"
            element={
              <AdminRoute>
                <AdminTemplatesPage />
              </AdminRoute>
            }
          />
          <Route
            path="/admin/agent-templates"
            element={
              <AdminRoute>
                <AdminTemplatesPage />
              </AdminRoute>
            }
          />
          <Route
            path="/admin/agent-templates/new"
            element={
              <AdminRoute>
                <AdminTemplateEditPage />
              </AdminRoute>
            }
          />
          <Route
            path="/admin/agent-templates/:templateId/edit"
            element={
              <AdminRoute>
                <AdminTemplateEditPage />
              </AdminRoute>
            }
          />

          {/* Fallback */}
          <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
        </ToastProvider>
    </AuthProvider>
    </ErrorBoundary>
  );
};

export default App;
