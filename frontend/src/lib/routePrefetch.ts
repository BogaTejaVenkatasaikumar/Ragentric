export const routeLoaders = {
  landing: () => import('../pages/LandingPage'),
  marketplace: () => import('../pages/MarketplacePage'),
  agentDetails: () => import('../pages/AgentDetailsPage'),
  login: () => import('../pages/LoginPage'),
  signup: () => import('../pages/SignupPage'),
  forgotPassword: () => import('../pages/ForgotPasswordPage'),
  resetPassword: () => import('../pages/ResetPasswordPage'),
  onboarding: () => import('../pages/OnboardingPage'),
  dashboard: () => import('../pages/DashboardPage'),
  createAgent: () => import('../pages/CreateAgentWizardPage'),
  agentWorkspace: () => import('../pages/AgentWorkspacePage'),
  knowledge: () => import('../pages/KnowledgePage'),
  catalog: () => import('../pages/CatalogPage'),
  testPlayground: () => import('../pages/TestPlaygroundPage'),
  deployment: () => import('../pages/DeploymentPage'),
  conversations: () => import('../pages/ConversationsPage'),
  leads: () => import('../pages/LeadsPage'),
  usage: () => import('../pages/UsagePage'),
  settings: () => import('../pages/SettingsPage'),
  adminTemplates: () => import('../pages/AdminTemplatesPage'),
  adminTemplateEdit: () => import('../pages/AdminTemplateEditPage'),
  apiArchitecture: () => import('../pages/ApiArchitecturePage'),
  legal: () => import('../pages/LegalPage'),
  acceptInvite: () => import('../pages/AcceptInvitePage'),
  hostedChat: () => import('../pages/HostedChatPage'),
};

let _prefetchedWorkspace = false;

/** Preload workspace JS chunks during idle time after sign-in so route switches never flash blank. */
export function prefetchWorkspaceRoutes(): void {
  if (_prefetchedWorkspace) return;
  _prefetchedWorkspace = true;

  const run = () => {
    const loaders = [
      routeLoaders.dashboard,
      routeLoaders.createAgent,
      routeLoaders.agentWorkspace,
      routeLoaders.knowledge,
      routeLoaders.catalog,
      routeLoaders.testPlayground,
      routeLoaders.deployment,
      routeLoaders.conversations,
      routeLoaders.leads,
      routeLoaders.usage,
      routeLoaders.settings,
    ];
    loaders.forEach((fn) => {
      try {
        fn().catch(() => {});
      } catch {}
    });
  };

  if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
    (window as any).requestIdleCallback(run, { timeout: 1200 });
  } else {
    setTimeout(run, 150);
  }
}

export function prefetchRouteByPath(path: string): void {
  try {
    if (path === '/dashboard') routeLoaders.dashboard().catch(() => {});
    else if (path === '/agents/new') routeLoaders.createAgent().catch(() => {});
    else if (path === '/dashboard/usage') routeLoaders.usage().catch(() => {});
    else if (path === '/dashboard/settings') routeLoaders.settings().catch(() => {});
    else if (path.startsWith('/admin')) routeLoaders.adminTemplates().catch(() => {});
    else if (path === '/agents') routeLoaders.marketplace().catch(() => {});
    else if (path === '/') routeLoaders.landing().catch(() => {});
    else if (/\/catalog$/.test(path)) routeLoaders.catalog().catch(() => {});
    else if (/\/knowledge$/.test(path)) routeLoaders.knowledge().catch(() => {});
    else if (/\/test$/.test(path)) routeLoaders.testPlayground().catch(() => {});
    else if (/\/deploy$/.test(path)) routeLoaders.deployment().catch(() => {});
    else if (/\/conversations$/.test(path)) routeLoaders.conversations().catch(() => {});
    else if (/\/leads$/.test(path)) routeLoaders.leads().catch(() => {});
    else if (path.startsWith('/dashboard/agents/')) routeLoaders.agentWorkspace().catch(() => {});
    else if (path.startsWith('/c/')) routeLoaders.hostedChat().catch(() => {});
  } catch {}
}
