import React, { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import {
  Code2,
  Globe,
  Copy,
  Check,
  Key,
  Trash2,
  Plus,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ShieldCheck,
  Lock,
  Unlock,
  Terminal,
  Hash,
  Image as ImageIcon,
  Upload,
  RotateCcw,
  QrCode,
  Download,
  ExternalLink,
  Share2,
  Palette,
  Sparkles,
  Send,
  X,
  Smartphone,
  MessageSquare,
} from 'lucide-react';
import QRCode from 'qrcode';
import { Layout } from '../components/Layout';
import { Modal } from '../components/Modal';
import { ImageUploadModal } from '../components/ImageUploadModal';
import { useToast } from '../components/ToastProvider';
import { apiGetCached, apiRequest, Agent, Deployment, ApiKeyItem } from '../api/client';
import { useAuth } from '../context/AuthContext';
import {
  DEFAULT_WIDGET_THEME,
  WIDGET_FONT_OPTIONS,
  WidgetTheme,
  computeThemeTokens,
  ensureAllFontsLoaded,
  getContrastInk,
  hexToRgba,
  normalizeHex,
  normalizeWidgetTheme,
  renderBrandedQrPoster,
  safeCoverPhotoUrl,
  safeLogoUrl,
} from '../lib/widgetTheme';

type CodeLang = 'python' | 'javascript' | 'curl' | 'php';

const LANG_LABELS: Record<CodeLang, string> = {
  python: 'Python',
  javascript: 'Node.js / JS',
  curl: 'cURL',
  php: 'PHP',
};

export const DeploymentPage: React.FC = () => {
  const { agentId } = useParams<{ agentId: string }>();
  const { company } = useAuth();
  const { showToast } = useToast();
  const cachedAgent = agentId ? apiGetCached<Agent>(`/agents/${agentId}`) : null;
  const cachedDeployments = agentId ? apiGetCached<Deployment[]>(`/agents/${agentId}/deployments`) : null;
  const cachedKeys = apiGetCached<ApiKeyItem[]>('/credentials');
  const cachedWidget = cachedDeployments?.find((d) => d.deployment_type === 'widget') || null;

  const [agent, setAgent] = useState<Agent | null>(() => cachedAgent);
  const [activeTab, setActiveTab] = useState<'design' | 'widget' | 'link' | 'api'>('design');
  const [widgetDeployment, setWidgetDeployment] = useState<Deployment | null>(() => cachedWidget);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [qrPosterBusy, setQrPosterBusy] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [theme, setTheme] = useState<WidgetTheme>(() =>
    normalizeWidgetTheme(cachedAgent?.configuration?.widget_theme)
  );
  const [welcomeMessage, setWelcomeMessage] = useState<string>(
    () => cachedAgent?.configuration?.welcome_message || ''
  );
  const [savedSnapshot, setSavedSnapshot] = useState<{ themeJson: string; welcome: string }>(() => ({
    themeJson: JSON.stringify(normalizeWidgetTheme(cachedAgent?.configuration?.widget_theme)),
    welcome: (cachedAgent?.configuration?.welcome_message || '').trim(),
  }));
  const [newStarterPrompt, setNewStarterPrompt] = useState('');
  const [previewMode, setPreviewMode] = useState<'widget' | 'hosted'>('widget');
  const [themeSaving, setThemeSaving] = useState(false);
  const [themeFeedback, setThemeFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [apiKeys, setApiKeys] = useState<ApiKeyItem[]>(() =>
    cachedKeys ? cachedKeys.filter((k) => !k.agent_id || k.agent_id === agentId) : []
  );
  const [, setIsLoading] = useState(() => !(cachedAgent && cachedDeployments));

  // Widget snippet copy
  const [copiedScript, setCopiedScript] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);

  // API Key modal
  const [isKeyModalOpen, setIsKeyModalOpen] = useState(false);
  const [keyName, setKeyName] = useState('Website API Key');
  const [newRawKey, setNewRawKey] = useState<string | null>(null);
  const [keySubmitting, setKeySubmitting] = useState(false);

  // Allowed domains
  const [allowedDomains, setAllowedDomains] = useState(() =>
    cachedWidget ? cachedWidget.allowed_domains.join(', ') : '*'
  );
  const [domainsUpdating, setDomainsUpdating] = useState(false);

  // Widget custom logo & hosted cover photo
  const [widgetLogo, setWidgetLogo] = useState(() => cachedAgent?.configuration?.widget_logo || '');
  const [coverPhoto, setCoverPhoto] = useState(() => cachedAgent?.configuration?.cover_photo || '');
  const [logoSaving, setLogoSaving] = useState(false);
  const [coverSaving, setCoverSaving] = useState(false);
  const [logoFeedback, setLogoFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [uploadModalTarget, setUploadModalTarget] = useState<null | 'cover' | 'logo'>(null);
  const [publishLoading, setPublishLoading] = useState(false);
  const [codeLang, setCodeLang] = useState<CodeLang>('python');
  const [apiMode, setApiMode] = useState<'stream' | 'json'>('stream');
  const [copiedAgentId, setCopiedAgentId] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [deployFeedback, setDeployFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ApiKeyItem | null>(null);
  const [isRevoking, setIsRevoking] = useState(false);

  const handlePublishNow = async () => {
    setPublishLoading(true);
    setDeployFeedback(null);
    try {
      await apiRequest(`/agents/${agentId}/publish`, { method: 'POST' });
      await fetchDeploymentData();
      setDeployFeedback({ type: 'success', text: 'Agent published and live!' });
    } catch (err: any) {
      setDeployFeedback({ type: 'error', text: err.message || 'Failed to publish agent.' });
    } finally {
      setPublishLoading(false);
    }
  };

  const fetchDeploymentData = async () => {
    try {
      const [agentData, deploymentsData, keysData] = await Promise.all([
        apiRequest<Agent>(`/agents/${agentId}`),
        apiRequest<Deployment[]>(`/agents/${agentId}/deployments`),
        apiRequest<ApiKeyItem[]>('/credentials'),
      ]);
      setAgent(agentData);
      setWidgetLogo(agentData.configuration?.widget_logo || '');
      setCoverPhoto(agentData.configuration?.cover_photo || '');
      const loadedTheme = normalizeWidgetTheme(agentData.configuration?.widget_theme);
      const loadedWelcome = agentData.configuration?.welcome_message || '';
      setTheme(loadedTheme);
      setWelcomeMessage(loadedWelcome);
      setSavedSnapshot({
        themeJson: JSON.stringify(loadedTheme),
        welcome: loadedWelcome.trim(),
      });
      const widget = deploymentsData.find((d) => d.deployment_type === 'widget');
      if (widget) {
        setWidgetDeployment(widget);
        setAllowedDomains(widget.allowed_domains.join(', '));
      } else {
        const createdWidget = await apiRequest<Deployment>(`/agents/${agentId}/deployments`, {
          method: 'POST',
          body: JSON.stringify({ deployment_type: 'widget', allowed_domains: ['*'] }),
        });
        setWidgetDeployment(createdWidget);
      }
      setApiKeys(keysData.filter((k) => !k.agent_id || k.agent_id === agentId));
    } catch (err) {
      console.error('Failed to load deployment info:', err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (agentId) fetchDeploymentData();
  }, [agentId]);

  useEffect(() => {
    ensureAllFontsLoaded();
  }, []);

  const backendBaseUrl =
    import.meta.env.VITE_BACKEND_URL ||
    (window.location.port === '5173'
      ? `${window.location.protocol}//${window.location.hostname}:8000`
      : window.location.origin);

  const widgetSnippet = widgetDeployment
    ? `<script\n  src="${backendBaseUrl}/widget.js"\n  data-agent-id="${widgetDeployment.public_id}"\n  defer\n></script>`
    : '';

  const hostedChatUrl = widgetDeployment
    ? `${window.location.origin}/c/${widgetDeployment.public_id}`
    : '';

  const qrDarkColor = getContrastInk(theme.primary_color) === '#FFFFFF' ? theme.primary_color : '#15112B';
  const showBrandingPreview = (company?.plan || 'free') === 'free';
  const themeTokens = computeThemeTokens(theme);
  const previewLogo = safeLogoUrl(widgetLogo);
  const previewCover = safeCoverPhotoUrl(coverPhoto);

  useEffect(() => {
    if (!hostedChatUrl) {
      return;
    }
    let active = true;
    QRCode.toDataURL(hostedChatUrl, {
      width: 512,
      margin: 2,
      color: { dark: qrDarkColor, light: '#FFFFFF' },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [hostedChatUrl, qrDarkColor]);

  const isThemeDirty =
    JSON.stringify(normalizeWidgetTheme(theme)) !== savedSnapshot.themeJson ||
    welcomeMessage.trim() !== savedSnapshot.welcome;

  useEffect(() => {
    if (!isThemeDirty) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isThemeDirty]);

  const handleDiscardTheme = () => {
    try {
      setTheme(normalizeWidgetTheme(JSON.parse(savedSnapshot.themeJson)));
    } catch {
      setTheme(DEFAULT_WIDGET_THEME);
    }
    setWelcomeMessage(savedSnapshot.welcome);
    setThemeFeedback(null);
  };

  const handleCopyHostedLink = () => {
    if (!hostedChatUrl) return;
    navigator.clipboard.writeText(hostedChatUrl);
    setCopiedLink(true);
    showToast('Hosted chat link copied!');
    setTimeout(() => setCopiedLink(false), 2000);
  };

  const handleDownloadQr = () => {
    if (!qrDataUrl) return;
    const a = document.createElement('a');
    a.href = qrDataUrl;
    const slug = (agent?.name || 'ragentric-agent').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    a.download = `${slug || 'ragentric-agent'}-qr.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handleDownloadBrandedQrPoster = async () => {
    if (!qrDataUrl) return;
    setQrPosterBusy(true);
    try {
      const posterUrl = await renderBrandedQrPoster({
        qrDataUrl,
        agentName: agent?.name || 'AI Assistant',
        tagline: theme.tagline || undefined,
        cta: theme.qr_cta,
        theme,
        showBranding: showBrandingPreview,
      });
      const a = document.createElement('a');
      a.href = posterUrl;
      const slug = (agent?.name || 'ragentric-agent').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      a.download = `${slug || 'ragentric-agent'}-qr-card.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch {
      setDeployFeedback({ type: 'error', text: 'Could not generate the branded QR card.' });
    } finally {
      setQrPosterBusy(false);
    }
  };

  const handleAddStarterPrompt = () => {
    const clean = newStarterPrompt.trim().slice(0, 60);
    if (!clean) return;
    setTheme((prev) => {
      if (prev.starter_prompts.length >= 4 || prev.starter_prompts.includes(clean)) return prev;
      return { ...prev, starter_prompts: [...prev.starter_prompts, clean] };
    });
    setNewStarterPrompt('');
    setThemeFeedback(null);
  };

  const handleRemoveStarterPrompt = (idx: number) => {
    setTheme((prev) => ({
      ...prev,
      starter_prompts: prev.starter_prompts.filter((_, i) => i !== idx),
    }));
    setThemeFeedback(null);
  };

  const handleSaveTheme = async () => {
    setThemeSaving(true);
    setThemeFeedback(null);
    try {
      const normalized = normalizeWidgetTheme(theme);
      const updated = await apiRequest<Agent>(`/agents/${agentId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          configuration: {
            widget_theme: normalized,
            welcome_message: welcomeMessage.trim().slice(0, 300),
          },
        }),
      });
      setAgent(updated);
      const nextTheme = normalizeWidgetTheme(updated.configuration?.widget_theme);
      const nextWelcome = updated.configuration?.welcome_message || '';
      setTheme(nextTheme);
      setWelcomeMessage(nextWelcome);
      setSavedSnapshot({
        themeJson: JSON.stringify(nextTheme),
        welcome: nextWelcome.trim(),
      });
      setThemeFeedback({ type: 'success', text: 'Design saved — live on your widget, hosted link, and QR card!' });
      showToast('Design saved across widget, hosted link & QR card!');
    } catch (err: any) {
      const msg = err.message || 'Failed to save design settings.';
      setThemeFeedback({ type: 'error', text: msg });
      showToast(msg, 'error');
    } finally {
      setThemeSaving(false);
    }
  };

  const handleResetTheme = () => {
    setTheme(DEFAULT_WIDGET_THEME);
    setWelcomeMessage('');
    setThemeFeedback(null);
  };

  const handleCopyScript = () => {
    navigator.clipboard.writeText(widgetSnippet);
    setCopiedScript(true);
    showToast('Widget embed script copied!');
    setTimeout(() => setCopiedScript(false), 2000);
  };

  const handleCreateApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setKeySubmitting(true);
    setDeployFeedback(null);
    try {
      const created = await apiRequest<{ raw_key: string; id: string; name: string }>(
        '/credentials',
        {
          method: 'POST',
          body: JSON.stringify({ name: keyName, agent_id: agentId }),
        }
      );
      setNewRawKey(created.raw_key);
      await fetchDeploymentData();
    } catch (err: any) {
      setDeployFeedback({ type: 'error', text: err.message || 'Failed to create API key.' });
      setIsKeyModalOpen(false);
    } finally {
      setKeySubmitting(false);
    }
  };

  const confirmRevokeKey = async () => {
    if (!revokeTarget) return;
    setIsRevoking(true);
    setDeployFeedback(null);
    try {
      await apiRequest(`/credentials/${revokeTarget.id}`, { method: 'DELETE' });
      setDeployFeedback({ type: 'success', text: `Revoked API key "${revokeTarget.name}".` });
      setRevokeTarget(null);
      await fetchDeploymentData();
    } catch (err: any) {
      setDeployFeedback({ type: 'error', text: err.message || 'Failed to revoke API key.' });
      setRevokeTarget(null);
    } finally {
      setIsRevoking(false);
    }
  };

  const handleSaveDomains = async () => {
    setDomainsUpdating(true);
    setDeployFeedback(null);
    try {
      const domainsList = allowedDomains
        .split(',')
        .map((d) => d.trim())
        .filter(Boolean);
      await apiRequest(`/agents/${agentId}/deployments`, {
        method: 'POST',
        body: JSON.stringify({
          deployment_type: 'widget',
          allowed_domains: domainsList.length > 0 ? domainsList : ['*'],
        }),
      });
      setDeployFeedback({ type: 'success', text: 'Allowed domains updated successfully.' });
    } catch (err: any) {
      setDeployFeedback({ type: 'error', text: err.message || 'Failed to update allowed domains.' });
    } finally {
      setDomainsUpdating(false);
    }
  };

  const saveWidgetLogo = async (logoValue: string | null, successMsg: string) => {
    setLogoSaving(true);
    setLogoFeedback(null);
    try {
      const updated = await apiRequest<Agent>(`/agents/${agentId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          configuration: {
            widget_logo: logoValue,
          },
        }),
      });
      setAgent(updated);
      setWidgetLogo(updated.configuration?.widget_logo || '');
      setLogoFeedback({ type: 'success', text: successMsg });
      showToast(successMsg);
    } catch (err: any) {
      const msg = err.message || 'Failed to update widget logo.';
      setLogoFeedback({ type: 'error', text: msg });
      showToast(msg, 'error');
      throw err;
    } finally {
      setLogoSaving(false);
    }
  };

  const saveCoverPhoto = async (coverValue: string | null, successMsg: string) => {
    setCoverSaving(true);
    setThemeFeedback(null);
    try {
      const updated = await apiRequest<Agent>(`/agents/${agentId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          configuration: {
            cover_photo: coverValue,
          },
        }),
      });
      setAgent(updated);
      setCoverPhoto(updated.configuration?.cover_photo || '');
      showToast(successMsg);
    } catch (err: any) {
      const msg = err.message || 'Failed to update cover photo.';
      showToast(msg, 'error');
      throw err;
    } finally {
      setCoverSaving(false);
    }
  };

  const handleResetLogo = async () => {
    try {
      await saveWidgetLogo(null, 'Widget logo reset to default.');
    } catch {
      // Feedback already surfaced via logoFeedback & toast
    }
  };

  // --- Code Snippet Generator ---
  const displayKey = apiKeys.find((k) => k.is_active)?.credential_prefix
    ? `${apiKeys.find((k) => k.is_active)!.credential_prefix}xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`
    : 'af_live_YOUR_KEY_HERE';

  const chatUrl = `${backendBaseUrl}/api/v1/agents/${agentId}/chat`;
  const chatStreamUrl = `${backendBaseUrl}/api/v1/agents/${agentId}/chat/stream`;

  const codeSnippets: Record<'stream' | 'json', Record<CodeLang, string>> = {
    stream: {
      python: `import json
import sys
import requests

# Live API key & configuration
API_KEY = "${displayKey}"
AGENT_ID = "${agentId}"
url = "${chatStreamUrl}"

response = requests.post(
    url,
    headers={
        "X-API-Key": API_KEY,
        "Content-Type": "application/json",
        "Accept": "text/event-stream"
    },
    json={
        "message": "Hello, what policies do you have?",
        "session_id": "user_session_123"   # optional: preserves session history
    },
    stream=True
)

if response.status_code != 200:
    print(f"Error {response.status_code}: {response.text}")
    sys.exit(1)

print("Agent Reply: ", end="", flush=True)

# Retrieve and process real-time SSE token stream
full_reply = ""
for line in response.iter_lines(decode_unicode=True):
    if not line or not line.startswith("data: "):
        continue
    try:
        data = json.loads(line[6:])
        if data.get("type") == "delta":
            token = data.get("text", "")
            full_reply += token
            sys.stdout.write(token)
            sys.stdout.flush()
    except json.JSONDecodeError:
        pass

print()`,

      javascript: `// Node.js or Browser Fetch with ReadableStream
const API_KEY = "${displayKey}";
const AGENT_ID = "${agentId}";
const streamUrl = "${chatStreamUrl}";

async function streamChat(userMessage, onToken) {
  const response = await fetch(streamUrl, {
    method: "POST",
    headers: {
      "X-API-Key": API_KEY,
      "Content-Type": "application/json",
      "Accept": "text/event-stream"
    },
    body: JSON.stringify({
      message: userMessage,
      session_id: "user_session_123"
    })
  });

  if (!response.ok) {
    throw new Error(\`API Error \${response.status}: \${await response.text()}\`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let fullReply = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\\n");
    buffer = lines.pop() || "";

    for (const line of lines) {
      if (line.startsWith("data: ")) {
        try {
          const payload = JSON.parse(line.slice(6));
          if (payload.type === "delta" && payload.text) {
            fullReply += payload.text;
            if (onToken) onToken(payload.text);
          }
        } catch (err) {}
      }
    }
  }

  return fullReply;
}

// Usage Example:
process.stdout.write("Agent Reply: ");
const reply = await streamChat(
  "Hello, what can you help me with?",
  (token) => process.stdout.write(token)
);
console.log();`,

      curl: `# Stream real-time tokens using Server-Sent Events (SSE)
curl -N -X POST "${chatStreamUrl}" \\
  -H "Content-Type: application/json" \\
  -H "Accept: text/event-stream" \\
  -H "X-API-Key: ${displayKey}" \\
  -d '{
    "message": "Hello, what can you help me with?",
    "session_id": "user_session_123"
  }'`,

      php: `<?php
// PHP — Server-Sent Events (SSE) Stream
$apiKey  = "${displayKey}";
$agentId = "${agentId}";
$url     = "${chatStreamUrl}";

$payload = json_encode([
    "message"    => "Hello, what can you help me with?",
    "session_id" => "user_session_123",
]);

echo "Agent Reply: ";

$ch = curl_init($url);
curl_setopt_array($ch, [
    CURLOPT_POST           => true,
    CURLOPT_POSTFIELDS     => $payload,
    CURLOPT_HTTPHEADER     => [
        "Content-Type: application/json",
        "Accept: text/event-stream",
        "X-API-Key: " . $apiKey,
    ],
    CURLOPT_WRITEFUNCTION  => function($ch, $chunk) {
        $lines = explode("\\n", $chunk);
        foreach ($lines as $line) {
            if (str_starts_with($line, "data: ")) {
                $data = json_decode(substr($line, 6), true);
                if (isset($data['type']) && $data['type'] === 'delta') {
                    echo $data['text'];
                    flush();
                }
            }
        }
        return strlen($chunk);
    }
]);

curl_exec($ch);
curl_close($ch);
echo PHP_EOL;`,
    },

    json: {
      python: `import requests

# Your live API key — keep this secret!
API_KEY = "${displayKey}"
AGENT_ID = "${agentId}"

url = "${chatUrl}"

response = requests.post(
    url,
    headers={
        "X-API-Key": API_KEY,
        "Content-Type": "application/json"
    },
    json={
        "message": "Hello, what can you help me with?",
        "session_id": "user_session_123"   # optional
    }
)

if response.status_code == 200:
    data = response.json()
    reply = data.get("message")
    print("Agent Reply:", reply)
else:
    print(f"Error {response.status_code}:", response.text)`,

      javascript: `// Node.js / Browser standard fetch
const API_KEY = "${displayKey}";
const AGENT_ID = "${agentId}";

async function chatWithAgent(userMessage, sessionId = "user_123") {
  const response = await fetch("${chatUrl}", {
    method: "POST",
    headers: {
      "X-API-Key": API_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      message: userMessage,
      session_id: sessionId,
    }),
  });

  if (response.ok) {
    const data = await response.json();
    console.log("Agent Reply:", data.message);
    return data.message;
  } else {
    throw new Error(\`API Error \${response.status}: \${await response.text()}\`);
  }
}

// Usage
chatWithAgent("Hello, what services do you offer?")
  .then(reply => console.log(reply))
  .catch(console.error);`,

      curl: `curl -X POST "${chatUrl}" \\
  -H "Content-Type: application/json" \\
  -H "X-API-Key: ${displayKey}" \\
  -d '{
    "message": "Hello, what can you help me with?",
    "session_id": "user_session_123"
  }'

# Expected response:
# {
#   "message": "Hello! How can I help you today?",
#   "session_id": "user_session_123",
#   "latency_ms": 12
# }`,

      php: `<?php
// PHP — Standard cURL JSON request
$apiKey  = "${displayKey}";
$agentId = "${agentId}";
$url     = "${chatUrl}";

$payload = json_encode([
    "message"    => "Hello, what can you help me with?",
    "session_id" => "user_session_123",
]);

$ch = curl_init($url);
curl_setopt_array($ch, [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_POST           => true,
    CURLOPT_POSTFIELDS     => $payload,
    CURLOPT_HTTPHEADER     => [
        "Content-Type: application/json",
        "X-API-Key: " . $apiKey,
    ],
]);

$response = curl_exec($ch);
$status   = curl_getinfo($ch, CURLINFO_HTTP_CODE);
curl_close($ch);

$data = json_decode($response, true);

if ($status === 200) {
    echo "Agent Reply: " . $data["message"] . PHP_EOL;
} else {
    echo "Error $status: " . ($data["detail"] ?? $response) . PHP_EOL;
}`,
    }
  };

  return (
    <Layout>
      <div className="max-w-5xl mx-auto space-y-6 font-sans">
        <div>
          <Link
            to={`/dashboard/agents/${agentId}`}
            className="text-xs font-semibold text-[#FF6B4A] hover:text-[#E05335] flex items-center gap-1.5 mb-2 transition"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Back to Agent Overview
          </Link>
          <h1 className="text-2xl sm:text-3xl font-semibold font-heading text-[#15112B]">Deploy &amp; Integrate Agent</h1>
          <p className="text-xs text-[#5B586F] mt-1">
            Deploy your agent to any website via our floating chat widget or connect your backend and mobile apps through the Ragentric REST API.
          </p>
        </div>

        {/* Dismissible feedback banner */}
        {deployFeedback && (
          <div
            className={`p-3.5 rounded-xl text-xs font-medium flex items-center justify-between gap-2 border ${
              deployFeedback.type === 'success'
                ? 'bg-[#EAF6EE] border-[#B8E3CA] text-[#178A5B]'
                : 'bg-red-50 border-red-200 text-red-600'
            }`}
          >
            <span>{deployFeedback.text}</span>
            <button
              type="button"
              onClick={() => setDeployFeedback(null)}
              aria-label="Dismiss"
              className="font-bold cursor-pointer"
            >
              ×
            </button>
          </div>
        )}

        {/* Tab Switcher */}
        <div className="flex border-b border-[#E3E4EA] gap-6 overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab('design')}
            className={`pb-3 text-xs font-semibold flex items-center gap-2 border-b-2 transition cursor-pointer whitespace-nowrap ${
              activeTab === 'design'
                ? 'border-[#15112B] text-[#15112B]'
                : 'border-transparent text-[#5B586F] hover:text-[#15112B]'
            }`}
          >
            <Palette className="w-4 h-4 text-[#FF6B4A]" />
            Design &amp; Theme
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('widget')}
            className={`pb-3 text-xs font-semibold flex items-center gap-2 border-b-2 transition cursor-pointer whitespace-nowrap ${
              activeTab === 'widget'
                ? 'border-[#15112B] text-[#15112B]'
                : 'border-transparent text-[#5B586F] hover:text-[#15112B]'
            }`}
          >
            <Globe className="w-4 h-4 text-[#15112B]" />
            Website Widget
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('link')}
            className={`pb-3 text-xs font-semibold flex items-center gap-2 border-b-2 transition cursor-pointer whitespace-nowrap ${
              activeTab === 'link'
                ? 'border-[#15112B] text-[#15112B]'
                : 'border-transparent text-[#5B586F] hover:text-[#15112B]'
            }`}
          >
            <QrCode className="w-4 h-4 text-[#15112B]" />
            Shareable Link &amp; QR Code
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('api')}
            className={`pb-3 text-xs font-semibold flex items-center gap-2 border-b-2 transition cursor-pointer whitespace-nowrap ${
              activeTab === 'api'
                ? 'border-[#15112B] text-[#15112B]'
                : 'border-transparent text-[#5B586F] hover:text-[#15112B]'
            }`}
          >
            <Code2 className="w-4 h-4 text-[#15112B]" />
            Developer REST API
          </button>
        </div>

        {/* TAB 0: DESIGN & THEME CUSTOMIZER */}
        {activeTab === 'design' && (
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
            {/* Controls Column */}
            <div className="xl:col-span-7 space-y-5">
              {/* Cover Photo & Brand Logo */}
              <div className="rounded-2xl border border-[#E3E4EA] bg-white p-6 shadow-sm space-y-4">
                <div>
                  <h2 className="text-sm font-semibold font-heading text-[#15112B]">Cover Photo &amp; Brand Logo</h2>
                  <p className="text-xs text-[#5B586F] mt-0.5">
                    Add a banner cover photo for your hosted chat page and a logo across every channel.
                  </p>
                </div>

                {/* Cover Photo Slot */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider">
                      Cover Photo (Hosted Page)
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setPreviewMode('hosted');
                          setUploadModalTarget('cover');
                        }}
                        disabled={coverSaving}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E3E4EA] bg-[#F5F5F8] hover:bg-white hover:border-[#15112B] text-[11px] font-semibold text-[#15112B] transition cursor-pointer disabled:opacity-50"
                      >
                        <Upload className="w-3 h-3" />
                        {previewCover ? 'Change Cover' : 'Add Cover'}
                      </button>
                      {previewCover && (
                        <button
                          type="button"
                          onClick={() => saveCoverPhoto(null, 'Cover photo removed.').catch(() => {})}
                          disabled={coverSaving}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium text-[#5B586F] hover:text-red-600 hover:bg-red-50 transition cursor-pointer disabled:opacity-50"
                        >
                          <Trash2 className="w-3 h-3" /> Remove
                        </button>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setPreviewMode('hosted');
                      setUploadModalTarget('cover');
                    }}
                    className="group relative w-full h-24 rounded-xl border border-dashed border-[#D0D1DC] bg-[#FAFAFC] hover:border-[#15112B]/50 overflow-hidden flex items-center justify-center transition cursor-pointer"
                  >
                    {previewCover ? (
                      <>
                        <img
                          src={previewCover}
                          alt="Hosted page cover preview"
                          className="w-full h-full object-cover"
                        />
                        <div className="absolute inset-0 bg-[#15112B]/0 group-hover:bg-[#15112B]/35 transition flex items-center justify-center">
                          <span className="opacity-0 group-hover:opacity-100 transition inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white text-[#15112B] text-xs font-semibold shadow-sm">
                            <ImageIcon className="w-3.5 h-3.5" /> Change cover
                          </span>
                        </div>
                      </>
                    ) : (
                      <div className="flex items-center gap-2 text-xs text-[#5B586F]">
                        <ImageIcon className="w-4 h-4 text-[#8A879D]" />
                        <span>Click to upload a cover photo or paste an image link</span>
                      </div>
                    )}
                  </button>
                </div>

                {/* Brand Logo Slot */}
                <div className="pt-2 border-t border-[#E3E4EA] flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3 min-w-0">
                    <button
                      type="button"
                      onClick={() => setUploadModalTarget('logo')}
                      className="w-12 h-12 rounded-full bg-[#15112B] border border-[#E3E4EA] flex items-center justify-center overflow-hidden shrink-0 shadow-xs hover:opacity-90 transition cursor-pointer"
                      title="Change brand logo"
                    >
                      {previewLogo ? (
                        <img src={previewLogo} alt="Brand logo preview" className="w-full h-full object-cover bg-white" />
                      ) : (
                        <span className="text-white text-xs font-bold">
                          {(agent?.name || 'AI').slice(0, 2).toUpperCase()}
                        </span>
                      )}
                    </button>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#15112B]">Brand Logo</div>
                      <div className="text-[11px] text-[#5B586F] truncate">
                        {previewLogo ? 'Custom logo active across widget & hosted page' : '200×200 recommended (PNG, JPG, WebP, SVG)'}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setUploadModalTarget('logo')}
                      disabled={logoSaving}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E3E4EA] bg-[#F5F5F8] hover:bg-white hover:border-[#15112B] text-[11px] font-semibold text-[#15112B] transition cursor-pointer disabled:opacity-50"
                    >
                      <Upload className="w-3 h-3" />
                      {previewLogo ? 'Change Logo' : 'Add Logo'}
                    </button>
                    {previewLogo && (
                      <button
                        type="button"
                        onClick={handleResetLogo}
                        disabled={logoSaving}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium text-[#5B586F] hover:text-red-600 hover:bg-red-50 transition cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Brand Colors & Style */}
              <div className="rounded-2xl border border-[#E3E4EA] bg-white p-6 shadow-sm space-y-5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold font-heading text-[#15112B]">Colors &amp; Visual Style</h2>
                    <p className="text-xs text-[#5B586F] mt-0.5">
                      Syncs automatically to your widget, hosted link, and QR card.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleResetTheme}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[#5B586F] hover:text-[#15112B] cursor-pointer shrink-0"
                  >
                    <RotateCcw className="w-3 h-3" /> Reset
                  </button>
                </div>

                <div className="space-y-1.5">
                  <span className="block text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider">
                    Layout Style
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {([
                      {
                        id: 'classic' as const,
                        label: 'Classic',
                        desc: 'Bold header, card hero & filled bubbles',
                      },
                      {
                        id: 'concierge' as const,
                        label: 'Concierge Drawer',
                        desc: 'Full-height docked side panel, company logo, sharp tinted bubbles & clean input',
                      },
                    ]).map((opt) => {
                      const active = theme.layout_style === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setTheme((prev) => ({
                              ...prev,
                              layout_style: opt.id,
                              show_ai_disclaimer:
                                opt.id === 'concierge' ? true : prev.show_ai_disclaimer,
                            }));
                            setThemeFeedback(null);
                          }}
                          className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                            active
                              ? 'border-[#15112B] bg-[#15112B] text-white shadow-xs'
                              : 'border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] hover:border-[#15112B]/50 hover:bg-white'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold">{opt.label}</span>
                            {opt.id === 'concierge' && (
                              <span
                                className={`text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full ${
                                  active ? 'bg-white/20 text-white' : 'bg-white text-[#5B586F] border border-[#E3E4EA]'
                                }`}
                              >
                                New
                              </span>
                            )}
                          </div>
                          <div
                            className={`text-[10.5px] mt-0.5 leading-snug ${
                              active ? 'text-white/75' : 'text-[#5B586F]'
                            }`}
                          >
                            {opt.desc}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="block text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider">
                      Primary Color
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={theme.primary_color}
                        onChange={(e) => {
                          setTheme((prev) => ({
                            ...prev,
                            preset: 'custom',
                            primary_color: e.target.value.toUpperCase(),
                          }));
                          setThemeFeedback(null);
                        }}
                        className="w-10 h-10 rounded-lg border border-[#E3E4EA] cursor-pointer p-0.5 bg-white"
                      />
                      <input
                        type="text"
                        value={theme.primary_color}
                        onChange={(e) => {
                          const raw = e.target.value;
                          setTheme((prev) => ({
                            ...prev,
                            preset: 'custom',
                            primary_color: raw.length <= 7 ? raw : prev.primary_color,
                          }));
                          setThemeFeedback(null);
                        }}
                        onBlur={() =>
                          setTheme((prev) => ({
                            ...prev,
                            primary_color: normalizeHex(prev.primary_color, '#15112B'),
                          }))
                        }
                        className="flex-1 px-3 py-2 text-xs font-mono rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B]"
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider">
                      Accent Color
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={theme.accent_color}
                        onChange={(e) => {
                          setTheme((prev) => ({
                            ...prev,
                            preset: 'custom',
                            accent_color: e.target.value.toUpperCase(),
                          }));
                          setThemeFeedback(null);
                        }}
                        className="w-10 h-10 rounded-lg border border-[#E3E4EA] cursor-pointer p-0.5 bg-white"
                      />
                      <input
                        type="text"
                        value={theme.accent_color}
                        onChange={(e) => {
                          const raw = e.target.value;
                          setTheme((prev) => ({
                            ...prev,
                            preset: 'custom',
                            accent_color: raw.length <= 7 ? raw : prev.accent_color,
                          }));
                          setThemeFeedback(null);
                        }}
                        onBlur={() =>
                          setTheme((prev) => ({
                            ...prev,
                            accent_color: normalizeHex(prev.accent_color, '#FF6B4A'),
                          }))
                        }
                        className="flex-1 px-3 py-2 text-xs font-mono rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B]"
                      />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <span className="block text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider">
                      Surface Mode
                    </span>
                    <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#F5F5F8]">
                      {(['light', 'dark'] as const).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => {
                            setTheme((prev) => ({ ...prev, preset: 'custom', surface_mode: mode }));
                            setThemeFeedback(null);
                          }}
                          className={`py-1.5 rounded-lg text-xs font-semibold capitalize transition cursor-pointer ${
                            theme.surface_mode === mode
                              ? 'bg-white text-[#15112B] shadow-2xs'
                              : 'text-[#5B586F] hover:text-[#15112B]'
                          }`}
                        >
                          {mode}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <span className="block text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider">
                      Corner Style
                    </span>
                    <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-[#F5F5F8]">
                      {(['sharp', 'rounded', 'pill'] as const).map((c) => (
                        <button
                          key={c}
                          type="button"
                          onClick={() => {
                            setTheme((prev) => ({ ...prev, preset: 'custom', corner_style: c }));
                            setThemeFeedback(null);
                          }}
                          className={`py-1.5 rounded-lg text-xs font-semibold capitalize transition cursor-pointer ${
                            theme.corner_style === c
                              ? 'bg-white text-[#15112B] shadow-2xs'
                              : 'text-[#5B586F] hover:text-[#15112B]'
                          }`}
                        >
                          {c}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <span className="block text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider">
                      Header Style
                    </span>
                    {theme.layout_style === 'concierge' ? (
                      <div className="px-3 py-2 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA] text-[11px] text-[#5B586F]">
                        Concierge uses a clean minimal header with dual brand identity.
                      </div>
                    ) : (
                      <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-[#F5F5F8]">
                        {(['gradient', 'solid', 'minimal'] as const).map((h) => (
                          <button
                            key={h}
                            type="button"
                            onClick={() => {
                              setTheme((prev) => ({ ...prev, preset: 'custom', header_style: h }));
                              setThemeFeedback(null);
                            }}
                            className={`py-1.5 rounded-lg text-xs font-semibold capitalize transition cursor-pointer ${
                              theme.header_style === h
                                ? 'bg-white text-[#15112B] shadow-2xs'
                                : 'text-[#5B586F] hover:text-[#15112B]'
                            }`}
                          >
                            {h}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="sm:col-span-2 space-y-1.5">
                    <span className="block text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider">
                      Font Family (Entire Chat &amp; Hosted Page)
                    </span>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {WIDGET_FONT_OPTIONS.map((fontOpt) => {
                        const active = theme.font_style === fontOpt.id;
                        return (
                          <button
                            key={fontOpt.id}
                            type="button"
                            onClick={() => {
                              setTheme((prev) => ({ ...prev, preset: 'custom', font_style: fontOpt.id }));
                              setThemeFeedback(null);
                            }}
                            style={{ fontFamily: fontOpt.family }}
                            className={`px-3 py-2.5 rounded-xl border text-left transition cursor-pointer ${
                              active
                                ? 'border-[#15112B] bg-[#15112B] text-white shadow-xs'
                                : 'border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] hover:border-[#15112B]/50 hover:bg-white'
                            }`}
                          >
                            <div className="text-xs font-semibold leading-tight">{fontOpt.label}</div>
                            <div
                              className={`text-[10px] mt-0.5 ${
                                active ? 'text-white/75' : 'text-[#5B586F]'
                              }`}
                            >
                              {fontOpt.sample}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>

              {/* Launcher, Copy & Starters */}
              <div className="rounded-2xl border border-[#E3E4EA] bg-white p-6 shadow-sm space-y-4">
                <h2 className="text-sm font-semibold font-heading text-[#15112B]">Launcher &amp; Welcome Experience</h2>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <span className="block text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider">
                      Launcher Shape
                    </span>
                    <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#F5F5F8]">
                      {(['pill', 'circle'] as const).map((ls) => (
                        <button
                          key={ls}
                          type="button"
                          onClick={() => setTheme((prev) => ({ ...prev, launcher_style: ls }))}
                          className={`py-1.5 rounded-lg text-xs font-semibold capitalize transition cursor-pointer ${
                            theme.launcher_style === ls
                              ? 'bg-white text-[#15112B] shadow-2xs'
                              : 'text-[#5B586F] hover:text-[#15112B]'
                          }`}
                        >
                          {ls === 'pill' ? 'Pill + Label' : 'Circle Icon'}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <span className="block text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider">
                      Widget Corner
                    </span>
                    <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#F5F5F8]">
                      {(['bottom-right', 'bottom-left'] as const).map((pos) => (
                        <button
                          key={pos}
                          type="button"
                          onClick={() => setTheme((prev) => ({ ...prev, position: pos }))}
                          className={`py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                            theme.position === pos
                              ? 'bg-white text-[#15112B] shadow-2xs'
                              : 'text-[#5B586F] hover:text-[#15112B]'
                          }`}
                        >
                          {pos === 'bottom-right' ? 'Bottom Right' : 'Bottom Left'}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="block text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider">
                      Launcher Label
                    </label>
                    <input
                      type="text"
                      maxLength={24}
                      value={theme.launcher_label}
                      onChange={(e) => setTheme((prev) => ({ ...prev, launcher_label: e.target.value }))}
                      placeholder="Chat with us"
                      className="w-full px-3.5 py-2 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B]"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="block text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider">
                      QR Card Call-to-Action
                    </label>
                    <input
                      type="text"
                      maxLength={40}
                      value={theme.qr_cta}
                      onChange={(e) => setTheme((prev) => ({ ...prev, qr_cta: e.target.value }))}
                      placeholder="Scan to chat with us"
                      className="w-full px-3.5 py-2 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B]"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider">
                    Greeting Nudge Bubble (optional)
                  </label>
                  <input
                    type="text"
                    maxLength={90}
                    value={theme.nudge_message}
                    onChange={(e) => setTheme((prev) => ({ ...prev, nudge_message: e.target.value }))}
                    placeholder="Leave blank to disable"
                    className="w-full px-3.5 py-2 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B]"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider">
                    Hosted Page Tagline (optional)
                  </label>
                  <input
                    type="text"
                    maxLength={120}
                    value={theme.tagline}
                    onChange={(e) => setTheme((prev) => ({ ...prev, tagline: e.target.value }))}
                    placeholder="e.g. Sizing help, live offers & order support"
                    className="w-full px-3.5 py-2 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B]"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider">
                    Welcome Message
                  </label>
                  <textarea
                    rows={2}
                    maxLength={300}
                    value={welcomeMessage}
                    onChange={(e) => setWelcomeMessage(e.target.value)}
                    placeholder="Hi there! Ask about products, pricing, or store policies."
                    className="w-full px-3.5 py-2 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B]"
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="block text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider">
                      Starter Prompt Chips ({theme.starter_prompts.length}/4)
                    </label>
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      maxLength={60}
                      value={newStarterPrompt}
                      onChange={(e) => setNewStarterPrompt(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddStarterPrompt();
                        }
                      }}
                      placeholder="e.g. Show running shoes under ₹3,000"
                      disabled={theme.starter_prompts.length >= 4}
                      className="flex-1 px-3.5 py-2 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B] disabled:opacity-50"
                    />
                    <button
                      type="button"
                      onClick={handleAddStarterPrompt}
                      disabled={theme.starter_prompts.length >= 4 || !newStarterPrompt.trim()}
                      className="px-4 py-2 rounded-xl border border-[#E3E4EA] bg-white hover:border-[#15112B] text-xs font-semibold text-[#15112B] cursor-pointer disabled:opacity-40"
                    >
                      Add
                    </button>
                  </div>
                  {theme.starter_prompts.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {theme.starter_prompts.map((prompt, idx) => (
                        <span
                          key={`${prompt}-${idx}`}
                          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#F5F5F8] border border-[#E3E4EA] text-[11px] font-medium text-[#15112B]"
                        >
                          <span>{prompt}</span>
                          <button
                            type="button"
                            onClick={() => handleRemoveStarterPrompt(idx)}
                            aria-label="Remove prompt"
                            className="text-[#8A879D] hover:text-red-600 cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Trust Footer & Optional Terms Gate */}
                <div className="pt-3 border-t border-[#E3E4EA] space-y-3">
                  <span className="block text-[11px] font-semibold text-[#5B586F] uppercase tracking-wider">
                    Trust &amp; Terms (Optional)
                  </span>

                  <label className="flex items-start justify-between gap-3 p-3 rounded-xl border border-[#E3E4EA] bg-[#FAFAFC] cursor-pointer">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#15112B]">Show AI disclaimer</div>
                      <div className="text-[11px] text-[#5B586F]">
                        Displays &ldquo;{agent?.name || 'Assistant'} can make mistakes&rdquo; softly under the composer.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={theme.show_ai_disclaimer}
                      onChange={(e) => {
                        setTheme((prev) => ({ ...prev, show_ai_disclaimer: e.target.checked }));
                        setThemeFeedback(null);
                      }}
                      className="mt-0.5 w-4 h-4 accent-[#15112B] cursor-pointer shrink-0"
                    />
                  </label>

                  <label className="flex items-start justify-between gap-3 p-3 rounded-xl border border-[#E3E4EA] bg-[#FAFAFC] cursor-pointer">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#15112B]">Require Terms acceptance</div>
                      <div className="text-[11px] text-[#5B586F]">
                        Great for clinics, recruiting, or finance — shows an inline receipt card before chatting.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={theme.require_terms}
                      onChange={(e) => {
                        setTheme((prev) => ({ ...prev, require_terms: e.target.checked }));
                        setThemeFeedback(null);
                      }}
                      className="mt-0.5 w-4 h-4 accent-[#15112B] cursor-pointer shrink-0"
                    />
                  </label>

                  {theme.require_terms && (
                    <div className="grid grid-cols-1 gap-3 pl-1">
                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium text-[#5B586F]">
                          Terms Prompt Message (optional)
                        </label>
                        <input
                          type="text"
                          maxLength={160}
                          value={theme.terms_label}
                          onChange={(e) => setTheme((prev) => ({ ...prev, terms_label: e.target.value }))}
                          placeholder="Before I can assist you, please accept our Terms of Use."
                          className="w-full px-3.5 py-2 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B]"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium text-[#5B586F]">
                          Terms of Use Link (optional, https://)
                        </label>
                        <input
                          type="url"
                          maxLength={300}
                          value={theme.terms_url}
                          onChange={(e) => setTheme((prev) => ({ ...prev, terms_url: e.target.value }))}
                          placeholder="https://yourdomain.com/terms"
                          className="w-full px-3.5 py-2 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] focus:bg-white focus:outline-none focus:border-[#15112B]"
                        />
                      </div>
                    </div>
                  )}
                </div>

                {themeFeedback && (
                  <div
                    className={`p-3 rounded-xl text-xs font-medium border ${
                      themeFeedback.type === 'success'
                        ? 'bg-[#EAF6EE] border-[#B8E3CA] text-[#178A5B]'
                        : 'bg-red-50 border-red-200 text-red-600'
                    }`}
                  >
                    {themeFeedback.text}
                  </div>
                )}

                <div className="flex flex-col sm:flex-row gap-2.5">
                  <button
                    type="button"
                    onClick={handleSaveTheme}
                    disabled={themeSaving}
                    className="flex-1 py-2.5 rounded-xl bg-[#15112B] hover:bg-[#2D2750] text-white text-xs font-semibold transition cursor-pointer disabled:opacity-50 shadow-sm"
                  >
                    {themeSaving ? 'Saving Design...' : 'Save Design Across All Channels'}
                  </button>
                  {hostedChatUrl && (
                    <a
                      href={hostedChatUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl border border-[#E3E4EA] bg-white hover:border-[#15112B] text-xs font-semibold text-[#15112B] transition shrink-0"
                    >
                      <span>Open Live Chat</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
              </div>
            </div>

            {/* Live Preview Column */}
            <div className="xl:col-span-5 xl:sticky xl:top-6 space-y-3">
              <div className="flex items-center justify-between bg-white border border-[#E3E4EA] rounded-2xl p-2 shadow-xs">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#5B586F] pl-2">
                  Live Preview
                </span>
                <div className="inline-flex gap-1 p-0.5 rounded-xl bg-[#F5F5F8]">
                  <button
                    type="button"
                    onClick={() => setPreviewMode('widget')}
                    className={`inline-flex items-center gap-1 px-3 py-1 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
                      previewMode === 'widget' ? 'bg-white text-[#15112B] shadow-2xs' : 'text-[#5B586F]'
                    }`}
                  >
                    <MessageSquare className="w-3 h-3" /> Widget
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewMode('hosted')}
                    className={`inline-flex items-center gap-1 px-3 py-1 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
                      previewMode === 'hosted' ? 'bg-white text-[#15112B] shadow-2xs' : 'text-[#5B586F]'
                    }`}
                  >
                    <Smartphone className="w-3 h-3" /> Hosted Page
                  </button>
                </div>
              </div>

              <div
                className="rounded-3xl p-4 border border-[#E3E4EA] shadow-sm min-h-[540px] flex flex-col justify-between"
                style={{
                  background: themeTokens.pageBg,
                  fontFamily: themeTokens.bodyFont,
                }}
              >
                {/* Preview Chat Shell */}
                <div
                  className="w-full overflow-hidden flex flex-col shadow-lg flex-1"
                  style={{
                    backgroundColor: themeTokens.shellBg,
                    borderRadius: Math.min(themeTokens.shellRadius, 26),
                    border: `1px solid ${themeTokens.isDark ? 'rgba(255,255,255,0.12)' : 'rgba(21,17,43,0.08)'}`,
                  }}
                >
                  {/* Header */}
                  <div
                    className="px-4 py-3 flex items-center justify-between gap-2"
                    style={{
                      background: themeTokens.headerBg,
                      color: themeTokens.headerText,
                      borderBottom: `1px solid ${themeTokens.headerBorder}`,
                    }}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className="w-8 h-8 flex items-center justify-center overflow-hidden shrink-0"
                        style={{
                          backgroundColor: themeTokens.isConcierge && !previewLogo ? themeTokens.primary : '#FFFFFF',
                          borderRadius: themeTokens.isConcierge ? 9999 : Math.min(themeTokens.cardRadius, 12),
                          padding: previewLogo ? 0 : 4,
                        }}
                      >
                        {previewLogo ? (
                          <img src={previewLogo} alt="" className="w-full h-full object-cover" />
                        ) : (
                          <span
                            className="text-[11px] font-bold"
                            style={{ color: themeTokens.isConcierge ? themeTokens.onPrimary : themeTokens.primary }}
                          >
                            {(agent?.name || 'AI').slice(0, 2).toUpperCase()}
                          </span>
                        )}
                      </div>
                      <div className="min-w-0">
                        <div
                          className="text-xs font-semibold truncate"
                          style={{ fontFamily: themeTokens.headingFont }}
                        >
                          {agent?.name || 'Your AI Agent'}
                        </div>
                        {!themeTokens.isConcierge && (
                          <div
                            className="text-[10px] flex items-center gap-1"
                            style={{ color: themeTokens.headerSubText }}
                          >
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                            Online &amp; ready
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {themeTokens.isConcierge && company?.name ? (
                        <span
                          className="text-[9.5px] font-semibold uppercase tracking-wider truncate max-w-[100px]"
                          style={{ color: themeTokens.headerSubText }}
                        >
                          {company.name}
                        </span>
                      ) : (
                        <span
                          className="px-2.5 py-1 text-[10px] font-semibold rounded-full"
                          style={{
                            backgroundColor: themeTokens.headerBtnBg,
                            border: `1px solid ${themeTokens.headerBtnBorder}`,
                            color: themeTokens.headerText,
                          }}
                        >
                          Get updates
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Body */}
                  <div
                    className="flex-1 p-3.5 space-y-2.5"
                    style={{ backgroundColor: themeTokens.bodyBg }}
                  >
                    {themeTokens.isConcierge ? (
                      <>
                        {previewCover && previewMode === 'hosted' ? (
                          <button
                            type="button"
                            onClick={() => setUploadModalTarget('cover')}
                            className="group relative block w-full h-20 overflow-hidden rounded-xl cursor-pointer"
                            title="Change cover photo"
                          >
                            <img src={previewCover} alt="Cover photo preview" className="w-full h-full object-cover" />
                          </button>
                        ) : null}
                        <div className={`text-center ${previewCover && previewMode === 'hosted' ? '-mt-7 pb-1' : 'pt-1 pb-1'} space-y-1`}>
                          <button
                            type="button"
                            onClick={() => setUploadModalTarget('logo')}
                            className="relative z-10 mx-auto w-12 h-12 rounded-full flex items-center justify-center overflow-hidden shadow-sm cursor-pointer"
                            style={{
                              backgroundColor: previewLogo ? '#FFFFFF' : themeTokens.primary,
                              border: `3px solid ${themeTokens.isDark ? '#0B1120' : '#FFFFFF'}`,
                            }}
                            title="Change brand logo"
                          >
                            {previewLogo ? (
                              <img src={previewLogo} alt="" className="w-full h-full object-cover" />
                            ) : (
                              <span className="text-xs font-bold" style={{ color: themeTokens.onPrimary }}>
                                {(agent?.name || 'AI').slice(0, 2).toUpperCase()}
                              </span>
                            )}
                          </button>
                          <div
                            className="text-sm font-semibold"
                            style={{ fontFamily: themeTokens.headingFont, color: themeTokens.textPrimary }}
                          >
                            {agent?.name || 'Your AI Agent'}
                          </div>
                          {theme.tagline && (
                            <div className="text-[10px]" style={{ color: themeTokens.textSecondary }}>
                              {theme.tagline}
                            </div>
                          )}
                        </div>

                        {theme.require_terms && (
                          <div className="space-y-1.5">
                            <div
                              className="px-3 py-1.5 rounded-lg text-[10px] font-medium flex items-center gap-1.5 border"
                              style={{
                                backgroundColor: themeTokens.mutedBg,
                                borderColor: themeTokens.cardBorder,
                                color: themeTokens.textSecondary,
                              }}
                            >
                              <Check className="w-3 h-3 shrink-0" style={{ color: themeTokens.conciergeTint }} />
                              <span>Terms accepted preview</span>
                            </div>
                          </div>
                        )}

                        <div className="flex items-start gap-2">
                          <div
                            className="w-6 h-6 rounded-full flex items-center justify-center overflow-hidden shrink-0 mt-0.5"
                            style={{ backgroundColor: previewLogo ? '#FFFFFF' : themeTokens.primary }}
                          >
                            {previewLogo ? (
                              <img src={previewLogo} alt="" className="w-full h-full object-cover" />
                            ) : (
                              <span className="text-[8px] font-bold" style={{ color: themeTokens.onPrimary }}>
                                {(agent?.name || 'AI').slice(0, 2).toUpperCase()}
                              </span>
                            )}
                          </div>
                          <div
                            className="max-w-[82%] px-3 py-2 text-[11px]"
                            style={{
                              backgroundColor: themeTokens.conciergeFill,
                              border: `1px solid ${themeTokens.conciergeBorder}`,
                              color: themeTokens.textPrimary,
                              borderRadius: themeTokens.bubbleRadius,
                            }}
                          >
                            {welcomeMessage || 'Hi there! How can I assist you today?'}
                          </div>
                        </div>

                        <div className="flex flex-wrap gap-1.5 pl-8">
                          {(theme.starter_prompts.length > 0
                            ? theme.starter_prompts.slice(0, 3)
                            : ['Show best sellers', 'Return policy']
                          ).map((p) => (
                            <span
                              key={p}
                              className="px-2.5 py-1 text-[10px] font-medium border"
                              style={{
                                backgroundColor: themeTokens.cardBg,
                                borderColor: themeTokens.conciergeBorder,
                                color: themeTokens.textPrimary,
                                borderRadius: themeTokens.inputRadius,
                              }}
                            >
                              {p}
                            </span>
                          ))}
                        </div>

                        <div className="flex justify-end">
                          <div
                            className="max-w-[78%] px-3 py-2 text-[11px]"
                            style={{
                              backgroundColor: themeTokens.primary,
                              color: themeTokens.onPrimary,
                              borderRadius: `${themeTokens.bubbleRadius}px ${themeTokens.bubbleRadius}px 5px ${themeTokens.bubbleRadius}px`,
                            }}
                          >
                            Any deals today?
                          </div>
                        </div>

                        <div className="flex items-start gap-2">
                          <div
                            className="w-6 h-6 rounded-full flex items-center justify-center overflow-hidden shrink-0 mt-0.5"
                            style={{ backgroundColor: previewLogo ? '#FFFFFF' : themeTokens.primary }}
                          >
                            {previewLogo ? (
                              <img src={previewLogo} alt="" className="w-full h-full object-cover" />
                            ) : (
                              <span className="text-[8px] font-bold" style={{ color: themeTokens.onPrimary }}>
                                {(agent?.name || 'AI').slice(0, 2).toUpperCase()}
                              </span>
                            )}
                          </div>
                          <div
                            className="max-w-[82%] px-3 py-2 text-[11px]"
                            style={{
                              backgroundColor: themeTokens.conciergeFill,
                              border: `1px solid ${themeTokens.conciergeBorder}`,
                              color: themeTokens.textPrimary,
                              borderRadius: themeTokens.bubbleRadius,
                            }}
                          >
                            Yes! Here are our top verified picks with live stock &amp; pricing.
                          </div>
                        </div>
                      </>
                    ) : (
                      <>
                        {previewMode === 'hosted' ? (
                          <div
                            className="overflow-hidden text-center"
                            style={{
                              background: themeTokens.isDark
                                ? `linear-gradient(155deg, ${hexToRgba(themeTokens.primary, 0.7)}, ${hexToRgba(themeTokens.accent, 0.14)})`
                                : `linear-gradient(155deg, #FFFFFF, ${hexToRgba(themeTokens.accent, 0.08)})`,
                              border: `1px solid ${themeTokens.cardBorder}`,
                              borderRadius: themeTokens.cardRadius,
                            }}
                          >
                            {previewCover ? (
                              <button
                                type="button"
                                onClick={() => setUploadModalTarget('cover')}
                                className="group relative block w-full h-24 overflow-hidden cursor-pointer"
                                title="Change cover photo"
                              >
                                <img
                                  src={previewCover}
                                  alt="Cover photo preview"
                                  className="w-full h-full object-cover"
                                />
                                <div className="absolute inset-0 bg-gradient-to-b from-black/5 to-black/25 group-hover:bg-black/35 transition flex items-center justify-center">
                                  <span className="opacity-0 group-hover:opacity-100 transition px-2.5 py-1 rounded-full bg-white text-[#15112B] text-[10px] font-semibold shadow-sm">
                                    Change cover
                                  </span>
                                </div>
                              </button>
                            ) : (
                              <div className="px-3 pt-2.5 flex justify-end">
                                <button
                                  type="button"
                                  onClick={() => setUploadModalTarget('cover')}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium opacity-70 hover:opacity-100 transition cursor-pointer"
                                  style={{
                                    backgroundColor: themeTokens.mutedBg,
                                    color: themeTokens.textSecondary,
                                    border: `1px solid ${themeTokens.cardBorder}`,
                                  }}
                                >
                                  <ImageIcon className="w-2.5 h-2.5" /> Add cover
                                </button>
                              </div>
                            )}
                            <div className={`${previewCover ? 'px-4 pb-4' : 'px-4 pb-4 pt-1'} space-y-1.5`}>
                              {previewCover && (
                                <button
                                  type="button"
                                  onClick={() => setUploadModalTarget('logo')}
                                  className="relative z-10 -mt-7 mx-auto w-12 h-12 rounded-full bg-white flex items-center justify-center overflow-hidden shadow-md cursor-pointer"
                                  style={{
                                    border: `3px solid ${themeTokens.isDark ? '#162033' : '#FFFFFF'}`,
                                  }}
                                  title="Change brand logo"
                                >
                                  {previewLogo ? (
                                    <img src={previewLogo} alt="" className="w-full h-full object-cover" />
                                  ) : (
                                    <span className="text-xs font-bold" style={{ color: themeTokens.primary }}>
                                      {(agent?.name || 'AI').slice(0, 2).toUpperCase()}
                                    </span>
                                  )}
                                </button>
                              )}
                              <div
                                className="text-sm font-bold"
                                style={{ fontFamily: themeTokens.headingFont, color: themeTokens.textPrimary }}
                              >
                                {agent?.name || 'Your AI Agent'}
                              </div>
                              {theme.tagline && (
                                <div className="text-[10.5px]" style={{ color: themeTokens.textSecondary }}>
                                  {theme.tagline}
                                </div>
                              )}
                              <div className="text-[11px]" style={{ color: themeTokens.textMuted }}>
                                {welcomeMessage || 'Hi there! How can I assist you today?'}
                              </div>
                            </div>
                          </div>
                        ) : (
                          <div
                            className="max-w-[85%] px-3 py-2 text-[11.5px]"
                            style={{
                              backgroundColor: themeTokens.cardBg,
                              border: `1px solid ${themeTokens.cardBorder}`,
                              color: themeTokens.textPrimary,
                              borderRadius: `${themeTokens.bubbleRadius}px ${themeTokens.bubbleRadius}px ${themeTokens.bubbleRadius}px 5px`,
                            }}
                          >
                            {welcomeMessage || 'Hi there! How can I assist you today?'}
                          </div>
                        )}

                        <div className="flex flex-wrap gap-1.5">
                          {(theme.starter_prompts.length > 0
                            ? theme.starter_prompts.slice(0, 3)
                            : ['Show best sellers', 'Return policy']
                          ).map((p) => (
                            <span
                              key={p}
                              className="px-2.5 py-1 text-[10px] font-medium border"
                              style={{
                                backgroundColor: themeTokens.cardBg,
                                borderColor: themeTokens.cardBorder,
                                color: themeTokens.textPrimary,
                                borderRadius: themeTokens.inputRadius,
                              }}
                            >
                              {p}
                            </span>
                          ))}
                        </div>

                        <div className="flex justify-end">
                          <div
                            className="max-w-[80%] px-3 py-2 text-[11.5px]"
                            style={{
                              backgroundColor: themeTokens.primary,
                              color: themeTokens.onPrimary,
                              borderRadius: `${themeTokens.bubbleRadius}px ${themeTokens.bubbleRadius}px 5px ${themeTokens.bubbleRadius}px`,
                            }}
                          >
                            Any deals today?
                          </div>
                        </div>

                        <div
                          className="max-w-[86%] px-3 py-2 text-[11.5px]"
                          style={{
                            backgroundColor: themeTokens.cardBg,
                            border: `1px solid ${themeTokens.cardBorder}`,
                            color: themeTokens.textPrimary,
                            borderRadius: `${themeTokens.bubbleRadius}px ${themeTokens.bubbleRadius}px ${themeTokens.bubbleRadius}px 5px`,
                          }}
                        >
                          Yes! Here are our top verified picks with live stock &amp; pricing.
                        </div>
                      </>
                    )}
                  </div>

                  {/* Composer */}
                  {themeTokens.isConcierge ? (
                    <div className="px-3 pt-1.5 pb-2" style={{ backgroundColor: themeTokens.shellBg }}>
                      <div
                        className="flex items-center justify-between gap-2 pl-3.5 pr-1.5 py-1.5 border"
                        style={{
                          backgroundColor: themeTokens.isDark ? '#162033' : '#FFFFFF',
                          borderColor: themeTokens.isDark ? 'rgba(255,255,255,0.12)' : '#E5E7EB',
                          borderRadius: themeTokens.inputRadius,
                          boxShadow: '0 4px 16px rgba(21,17,43,0.06)',
                        }}
                      >
                        <span className="text-[11px]" style={{ color: themeTokens.textMuted }}>
                          Write a reply...
                        </span>
                        <div
                          className="w-7 h-7 flex items-center justify-center shrink-0"
                          style={{
                            backgroundColor: themeTokens.primary,
                            color: themeTokens.onPrimary,
                            borderRadius: themeTokens.btnRadius,
                          }}
                        >
                          <ArrowRight className="w-3.5 h-3.5" />
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div
                      className="p-2.5 flex items-center gap-2"
                      style={{
                        backgroundColor: themeTokens.shellBg,
                        borderTop: `1px solid ${themeTokens.cardBorder}`,
                      }}
                    >
                      <div
                        className="flex-1 px-3 py-1.5 text-[11px] border"
                        style={{
                          backgroundColor: themeTokens.mutedBg,
                          borderColor: themeTokens.cardBorder,
                          color: themeTokens.textMuted,
                          borderRadius: themeTokens.inputRadius,
                        }}
                      >
                        Ask anything...
                      </div>
                      <div
                        className="w-8 h-8 flex items-center justify-center shrink-0"
                        style={{
                          backgroundColor: themeTokens.accent,
                          color: themeTokens.onAccent,
                          borderRadius: themeTokens.inputRadius,
                        }}
                      >
                        <Send className="w-3.5 h-3.5" />
                      </div>
                    </div>
                  )}
                  {(showBrandingPreview || theme.show_ai_disclaimer) && (
                    <div
                      className="pb-2.5 flex flex-wrap items-center justify-center gap-x-1.5 text-[10px]"
                      style={{ backgroundColor: themeTokens.shellBg, color: themeTokens.textMuted }}
                    >
                      {showBrandingPreview && <span>Powered by Ragentric</span>}
                      {showBrandingPreview && theme.show_ai_disclaimer && (
                        <span className="opacity-50">|</span>
                      )}
                      {theme.show_ai_disclaimer && (
                        <span>{agent?.name || 'AI'} can make mistakes</span>
                      )}
                    </div>
                  )}
                </div>

                {/* Launcher preview below shell when in widget mode */}
                {previewMode === 'widget' && (
                  <div
                    className={`pt-4 flex flex-col gap-2 ${
                      theme.position === 'bottom-left' ? 'items-start' : 'items-end'
                    }`}
                  >
                    {theme.nudge_message && (
                      <div
                        className="px-3 py-1.5 text-[11px] font-medium shadow-md border rounded-2xl max-w-[230px]"
                        style={{
                          backgroundColor: themeTokens.cardBg,
                          borderColor: themeTokens.cardBorder,
                          color: themeTokens.textPrimary,
                        }}
                      >
                        {theme.nudge_message}
                      </div>
                    )}
                    <div
                      className={`h-11 shadow-lg inline-flex items-center justify-center gap-2 rounded-full ${
                        theme.launcher_style === 'circle' ? 'w-11' : 'px-4'
                      }`}
                      style={{
                        backgroundColor: themeTokens.primary,
                        color: themeTokens.onPrimary,
                      }}
                    >
                      <MessageSquare className="w-4 h-4" />
                      {theme.launcher_style === 'pill' && (
                        <span className="text-xs font-semibold">{theme.launcher_label || 'Chat with us'}</span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 1: WEBSITE WIDGET */}
        {activeTab === 'widget' && (
          <div className="space-y-6">
            {agent && agent.status !== 'published' && (
              <div className="p-5 rounded-2xl bg-[#FFF6E5] border border-[#FFE3A8] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-[#FFE3A8] flex items-center justify-center shrink-0">
                    <Lock className="w-5 h-5 text-[#C47D00]" />
                  </div>
                  <div>
                    <h3 className="text-xs font-semibold text-[#15112B]">Widget Inactive Until Published</h3>
                    <p className="text-[11px] text-[#5B586F]">
                      Your agent is currently in <span className="font-mono font-semibold">{agent.status}</span> status. Publish it before testing the embedded widget on a webpage.
                    </p>
                  </div>
                </div>
                <button
                  onClick={handlePublishNow}
                  disabled={publishLoading}
                  className="px-4 py-2 rounded-xl bg-[#15112B] text-white text-xs font-medium hover:bg-[#2D2750] transition shrink-0 cursor-pointer disabled:opacity-50 shadow-sm"
                >
                  {publishLoading ? 'Publishing...' : 'Publish Agent Now'}
                </button>
              </div>
            )}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 space-y-6">
              {/* Copy Snippet Card */}
              <div className="rounded-2xl border border-[#E3E4EA] bg-white p-7 shadow-sm">
                <div className="flex items-center justify-between mb-2">
                  <h2 className="text-sm font-semibold font-heading text-[#15112B] uppercase tracking-wider">
                    Copy Embed Script
                  </h2>
                  <button
                    onClick={handleCopyScript}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#15112B] text-white text-xs font-medium hover:bg-[#2D2750] transition shadow-sm cursor-pointer"
                  >
                    {copiedScript ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-white" /> Copied!
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" /> Copy Code
                      </>
                    )}
                  </button>
                </div>
                <p className="text-xs text-[#5B586F] mb-4 leading-relaxed">
                  Paste this snippet right before the closing <code className="bg-[#F5F5F8] text-[#15112B] px-1.5 py-0.5 rounded font-mono border border-[#E3E4EA]">&lt;/body&gt;</code> tag on your website (WordPress, Shopify, Squarespace, Webflow or HTML).
                </p>

                <div className="p-5 rounded-2xl bg-[#15112B] text-white font-mono text-xs overflow-x-auto relative shadow-sm">
                  <pre className="text-[#86EFAC]">{widgetSnippet}</pre>
                </div>
              </div>

              {/* Widget Branding & Custom Logo */}
              <div className="rounded-2xl border border-[#E3E4EA] bg-white p-7 shadow-sm">
                <div className="flex items-center justify-between mb-2">
                  <h2 className="text-sm font-semibold font-heading text-[#15112B] uppercase tracking-wider flex items-center gap-2">
                    <ImageIcon className="w-4 h-4 text-[#FF6B4A]" />
                    Widget Logo &amp; Branding
                  </h2>
                  {widgetLogo && (
                    <button
                      type="button"
                      onClick={handleResetLogo}
                      disabled={logoSaving}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5B586F] hover:text-[#15112B] transition cursor-pointer disabled:opacity-50"
                    >
                      <RotateCcw className="w-3.5 h-3.5" /> Reset to Default
                    </button>
                  )}
                </div>
                <p className="text-xs text-[#5B586F] mb-5 leading-relaxed">
                  Upload your own company or agent logo to replace the default icon on the widget launcher button and chat header.
                </p>

                <div className="flex flex-col sm:flex-row items-start sm:items-center gap-5 mb-5">
                  {/* Live Preview */}
                  <div className="flex items-center gap-3 p-3.5 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA] shrink-0">
                    <div className="w-12 h-12 rounded-full bg-[#15112B] flex items-center justify-center overflow-hidden shadow-sm">
                      {widgetLogo ? (
                        <img
                          src={widgetLogo}
                          alt="Widget launcher preview"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <span className="text-white text-xs font-semibold">AI</span>
                      )}
                    </div>
                    <div className="text-[11px] text-[#5B586F] leading-tight">
                      <div className="font-semibold text-[#15112B]">Launcher Preview</div>
                      <div>{widgetLogo ? 'Custom logo active' : 'Using default logo'}</div>
                    </div>
                  </div>

                  {/* Upload & URL Controls (Tally-style popup) */}
                  <div className="flex-1 w-full flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => setUploadModalTarget('logo')}
                      disabled={logoSaving}
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#15112B] hover:bg-[#2D2750] text-white text-xs font-semibold transition cursor-pointer shadow-sm disabled:opacity-50"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      {widgetLogo ? 'Change Logo' : 'Upload Logo'}
                    </button>
                    <span className="text-[11px] text-[#8A879D]">
                      Upload a file or paste an image link (200×200 recommended).
                    </span>
                  </div>
                </div>

                {logoFeedback && (
                  <p
                    className={`text-xs font-medium ${
                      logoFeedback.type === 'success' ? 'text-[#178A5B]' : 'text-red-600'
                    }`}
                  >
                    {logoFeedback.text}
                  </p>
                )}
              </div>

              {/* Security & Domain Restrictions */}
              <div className="rounded-2xl border border-[#E3E4EA] bg-white p-7 shadow-sm">
                <h2 className="text-sm font-semibold font-heading text-[#15112B] uppercase tracking-wider mb-2 flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#178A5B]" />
                  Domain Restrictions &amp; Protection
                </h2>
                <p className="text-xs text-[#5B586F] mb-4 leading-relaxed">
                  Restrict which websites are allowed to load this chat widget. Use <code className="bg-[#F5F5F8] text-[#15112B] px-1.5 py-0.5 rounded font-mono border border-[#E3E4EA]">*</code> to allow all domains, or enter specific domains separated by commas (e.g. <code className="bg-[#F5F5F8] text-[#15112B] px-1.5 py-0.5 rounded font-mono border border-[#E3E4EA]">mycompany.com, app.mycompany.com</code>).
                </p>

                <div className="flex gap-2.5">
                  <input
                    type="text"
                    value={allowedDomains}
                    onChange={(e) => setAllowedDomains(e.target.value)}
                    placeholder="e.g. yourwebsite.com, *.yourwebsite.com"
                    className="flex-1 px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] placeholder-[#8A879D] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium"
                  />
                  <button
                    onClick={handleSaveDomains}
                    disabled={domainsUpdating}
                    className="px-5 py-2.5 rounded-xl bg-[#15112B] text-white text-xs font-medium hover:bg-[#2D2750] transition cursor-pointer shadow-sm disabled:opacity-50"
                  >
                    {domainsUpdating ? 'Saving...' : 'Update Domains'}
                  </button>
                </div>
              </div>
            </div>

            {/* Checklist Column */}
            <div className="space-y-6">
              <div className="rounded-2xl border border-[#E3E4EA] bg-white p-6 shadow-sm">
                <h3 className="text-xs font-semibold font-heading text-[#15112B] uppercase tracking-wider mb-4">
                  Deployment Checklist
                </h3>
                <div className="space-y-3.5 text-xs text-[#5B586F]">
                  <div className="flex items-center gap-2.5">
                    {agent?.status === 'published' ? (
                      <>
                        <CheckCircle2 className="w-4 h-4 text-[#178A5B] shrink-0" />
                        <span className="text-[#15112B]">Agent published and active</span>
                      </>
                    ) : (
                      <>
                        <Lock className="w-4 h-4 text-[#C47D00] shrink-0" />
                        <span className="text-[#C47D00] font-medium">Not published yet ({agent?.status || 'draft'})</span>
                      </>
                    )}
                  </div>
                  <div className="flex items-center gap-2.5">
                    <CheckCircle2 className="w-4 h-4 text-[#178A5B] shrink-0" />
                    <span className="text-[#15112B]">Company knowledge / catalog ready</span>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <CheckCircle2 className="w-4 h-4 text-[#178A5B] shrink-0" />
                    <span className="text-[#15112B]">Tested in Playground</span>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <CheckCircle2 className="w-4 h-4 text-[#178A5B] shrink-0" />
                    <span className="text-[#15112B]">Secure CORS &amp; Rate Limits active</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
          </div>
        )}

        {/* TAB 2: SHAREABLE HOSTED CHAT LINK & QR CODE */}
        {activeTab === 'link' && (
          <div className="space-y-6">
            {isThemeDirty && (
              <div className="p-3.5 rounded-2xl bg-[#FFF6E5] border border-[#FFE3A8] flex flex-wrap items-center justify-between gap-3 text-xs">
                <span className="text-[#8F5B00] font-medium">
                  You have unsaved design edits — your QR card preview reflects them, but your live link still uses the saved theme.
                </span>
                <button
                  type="button"
                  onClick={handleSaveTheme}
                  disabled={themeSaving}
                  className="px-3.5 py-1.5 rounded-lg bg-[#15112B] text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                >
                  {themeSaving ? 'Saving...' : 'Save Design Now'}
                </button>
              </div>
            )}
            {agent && agent.status !== 'published' && (
              <div className="p-5 rounded-2xl bg-[#FFF6E5] border border-[#FFE3A8] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-[#FFE3A8] flex items-center justify-center shrink-0">
                    <Lock className="w-5 h-5 text-[#C47D00]" />
                  </div>
                  <div>
                    <h3 className="text-xs font-semibold text-[#15112B]">Public Link Inactive Until Published</h3>
                    <p className="text-[11px] text-[#5B586F]">
                      Publish your agent so anyone opening the link or scanning the QR code can start chatting immediately.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handlePublishNow}
                  disabled={publishLoading}
                  className="px-4 py-2 rounded-xl bg-[#15112B] text-white text-xs font-medium hover:bg-[#2D2750] transition shrink-0 cursor-pointer disabled:opacity-50 shadow-sm"
                >
                  {publishLoading ? 'Publishing...' : 'Publish Agent Now'}
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              <div className="lg:col-span-2 rounded-2xl border border-[#E3E4EA] bg-white p-7 shadow-sm space-y-5">
                <div>
                  <h2 className="text-sm font-semibold font-heading text-[#15112B] uppercase tracking-wider flex items-center gap-2">
                    <Share2 className="w-4 h-4 text-[#FF6B4A]" />
                    Hosted Public Chat Link
                  </h2>
                  <p className="text-xs text-[#5B586F] mt-1 leading-relaxed">
                    No website required. Paste this link in your Instagram bio, Google Maps profile, WhatsApp status, email signature, or flyers — customers chat full-screen on any phone or desktop.
                  </p>
                </div>

                <div className="flex flex-col sm:flex-row gap-2.5">
                  <input
                    type="text"
                    readOnly
                    value={hostedChatUrl}
                    aria-label="Hosted public chat link"
                    className="flex-1 px-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] font-mono font-medium"
                  />
                  <button
                    type="button"
                    onClick={handleCopyHostedLink}
                    disabled={!hostedChatUrl}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition cursor-pointer disabled:opacity-50 shrink-0"
                  >
                    {copiedLink ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedLink ? 'Copied!' : 'Copy Link'}
                  </button>
                  {hostedChatUrl && (
                    <a
                      href={hostedChatUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl border border-[#E3E4EA] bg-white text-xs font-semibold text-[#15112B] hover:border-[#15112B] transition shrink-0"
                    >
                      <span>Open</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs pt-2">
                  <div className="p-4 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA]">
                    <p className="font-semibold text-[#15112B] mb-1">Always works on Ragentric</p>
                    <p className="text-[11px] text-[#5B586F]">
                      Even if you lock your embed widget to specific store domains, this hosted page remains accessible.
                    </p>
                  </div>
                  <div className="p-4 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA]">
                    <p className="font-semibold text-[#15112B] mb-1">Branding &amp; Pro perk</p>
                    <p className="text-[11px] text-[#5B586F]">
                      Free workspaces show &ldquo;Powered by Ragentric&rdquo;. Pro &amp; Growth remove it automatically.
                    </p>
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-[#E3E4EA] bg-white p-6 shadow-sm flex flex-col items-center text-center gap-4">
                <div>
                  <h3 className="text-xs font-semibold font-heading text-[#15112B] uppercase tracking-wider">
                    Printable QR Code
                  </h3>
                  <p className="text-[11px] text-[#5B586F] mt-1">
                    Counter standees, flyers, menus &amp; packaging.
                  </p>
                </div>

                <div className="w-48 h-48 rounded-2xl border border-[#E3E4EA] bg-white p-3 flex items-center justify-center shadow-2xs">
                  {qrDataUrl ? (
                    <img src={qrDataUrl} alt="QR code for public chat link" className="w-full h-full object-contain" />
                  ) : (
                    <span className="text-xs text-[#8A879D]">Generating QR...</span>
                  )}
                </div>

                <div className="w-full space-y-2">
                  <button
                    type="button"
                    onClick={handleDownloadBrandedQrPoster}
                    disabled={!qrDataUrl || qrPosterBusy}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold transition cursor-pointer disabled:opacity-50 shadow-sm"
                    style={{
                      backgroundColor: themeTokens.primary,
                      color: themeTokens.onPrimary,
                    }}
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    {qrPosterBusy ? 'Rendering Card...' : 'Download Branded Card (PNG)'}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadQr}
                    disabled={!qrDataUrl}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl border border-[#E3E4EA] bg-white hover:border-[#15112B] text-[#15112B] text-xs font-semibold transition cursor-pointer disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download Plain QR (PNG)
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: REST API */}
        {activeTab === 'api' && (
          <div className="space-y-6">
            {/* API Lock / Unlock Status Banner */}
            {agent?.status !== 'published' ? (
              <div className="p-5 rounded-2xl bg-[#FFF6E5] border border-[#FFE3A8] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-[#FFE3A8] flex items-center justify-center shrink-0">
                    <Lock className="w-5 h-5 text-[#C47D00]" />
                  </div>
                  <div>
                    <h3 className="text-xs font-semibold text-[#15112B]">REST API Locked in Draft Mode</h3>
                    <p className="text-[11px] text-[#5B586F]">
                      Publish your agent to unlock live API chat endpoints, webhook triggers, and generate production keys.
                    </p>
                  </div>
                </div>
                <button
                  onClick={handlePublishNow}
                  disabled={publishLoading}
                  className="px-4 py-2 rounded-xl bg-[#15112B] text-white text-xs font-medium hover:bg-[#2D2750] transition shrink-0 cursor-pointer disabled:opacity-50 shadow-sm"
                >
                  {publishLoading ? 'Unlocking...' : 'Publish Agent to Unlock API'}
                </button>
              </div>
            ) : (
              <div className="p-4 rounded-2xl bg-[#EAF6EE] border border-[#B8E3CA] flex items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-[#B8E3CA] flex items-center justify-center shrink-0">
                    <Unlock className="w-5 h-5 text-[#178A5B]" />
                  </div>
                  <div>
                    <h3 className="text-xs font-semibold text-[#178A5B]">REST API Unlocked &amp; Live</h3>
                    <p className="text-[11px] text-[#5B586F]">
                      Your agent is published. All HTTP POST chat completion requests with your active API keys will be processed immediately.
                    </p>
                  </div>
                </div>
                <span className="px-3 py-1 rounded-full bg-white text-[#178A5B] border border-[#B8E3CA] text-[10px] font-mono font-semibold uppercase tracking-wider shadow-sm">
                  Live &amp; Unlocked
                </span>
              </div>
            )}

            {/* Credentials Card */}
            <div className="rounded-2xl border border-[#E3E4EA] bg-white p-7 shadow-sm">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h2 className="text-sm font-semibold font-heading text-[#15112B] uppercase tracking-wider">
                    API Credentials
                  </h2>
                  <p className="text-xs text-[#5B586F] mt-0.5">
                    Generate secure API keys to integrate Ragentric into your backend, webhooks, or mobile apps.
                  </p>
                </div>
                <button
                  onClick={() => {
                    setNewRawKey(null);
                    setKeyName('Server API Key');
                    setIsKeyModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#15112B] text-white text-xs font-medium hover:bg-[#2D2750] transition shadow-sm cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Create API Key
                </button>
              </div>

              {apiKeys.length === 0 ? (
                <p className="text-xs text-[#5B586F] italic py-4">No API keys created yet.</p>
              ) : (
                <div className="divide-y divide-[#E3E4EA] border border-[#E3E4EA] rounded-2xl overflow-hidden bg-white">
                  {apiKeys.map((k) => (
                    <div key={k.id} className="p-4 flex items-center justify-between hover:bg-[#F5F5F8] transition">
                      <div className="flex items-center gap-3.5">
                        <Key className="w-4 h-4 text-[#15112B] shrink-0" />
                        <div>
                          <span className="text-xs font-semibold text-[#15112B] block">{k.name}</span>
                          <span className="text-[11px] font-mono text-[#5B586F]">
                            {k.credential_prefix}••••••••••••••••••••••••••••••••
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => setRevokeTarget(k)}
                        aria-label={`Revoke API key ${k.name}`}
                        className="p-2 rounded-xl text-[#5B586F] hover:text-red-600 hover:bg-red-50 transition cursor-pointer"
                        title="Revoke key"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Agent ID Card */}
            <div className="rounded-2xl border border-[#E3E4EA] bg-white p-5 shadow-sm">
              <div className="flex items-center justify-between gap-4 flex-wrap">
                <div>
                  <p className="text-[11px] font-semibold text-[#FF6B4A] uppercase tracking-widest mb-1">Your Agent ID</p>
                  <p className="text-xs text-[#5B586F] leading-relaxed">
                    Use this ID in every API request URL to target this specific agent.
                  </p>
                </div>
                <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA] font-mono text-xs text-[#15112B] min-w-0">
                  <Hash className="w-3.5 h-3.5 text-[#15112B] shrink-0" />
                  <span className="break-all font-semibold">{agentId}</span>
                  <button
                    onClick={() => {
                      navigator.clipboard.writeText(agentId || '');
                      setCopiedAgentId(true);
                      setTimeout(() => setCopiedAgentId(false), 2000);
                    }}
                    className="ml-2 p-1.5 rounded-lg bg-white border border-[#E3E4EA] text-[#15112B] hover:bg-[#F5F5F8] transition shrink-0 cursor-pointer shadow-sm"
                    title="Copy Agent ID"
                  >
                    {copiedAgentId ? <Check className="w-3 h-3 text-[#178A5B]" /> : <Copy className="w-3 h-3" />}
                  </button>
                </div>
              </div>
            </div>

            {/* REST Endpoint */}
            <div className="rounded-2xl border border-[#E3E4EA] bg-white p-6 shadow-sm space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold font-heading text-[#15112B] uppercase tracking-wider">
                  API Endpoints
                </h2>
                <div className="flex items-center gap-1.5 p-1 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA]">
                  <button
                    onClick={() => setApiMode('stream')}
                    className={`px-3 py-1 text-xs rounded-lg font-medium transition cursor-pointer flex items-center gap-1.5 ${
                      apiMode === 'stream'
                        ? 'bg-[#15112B] text-white shadow-sm'
                        : 'text-[#5B586F] hover:text-[#15112B]'
                    }`}
                  >
                    <span className="w-2 h-2 rounded-full bg-[#178A5B] animate-pulse"></span>
                    Real-time Streaming (SSE)
                  </button>
                  <button
                    onClick={() => setApiMode('json')}
                    className={`px-3 py-1 text-xs rounded-lg font-medium transition cursor-pointer ${
                      apiMode === 'json'
                        ? 'bg-[#15112B] text-white shadow-sm'
                        : 'text-[#5B586F] hover:text-[#15112B]'
                    }`}
                  >
                    Standard (JSON)
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2 font-mono text-xs p-3.5 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA] overflow-x-auto">
                <span className="px-2.5 py-1 rounded-lg bg-[#15112B] text-white font-bold shrink-0">POST</span>
                <span className="text-[#15112B] font-semibold whitespace-nowrap">
                  {backendBaseUrl}/api/v1/agents/<span className="text-[#FF6B4A]">{agentId}</span>{apiMode === 'stream' ? '/chat/stream' : '/chat'}
                </span>
                <span className="ml-auto px-2 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wider bg-white border border-[#E3E4EA] text-[#5B586F] whitespace-nowrap">
                  {apiMode === 'stream' ? 'text/event-stream' : 'application/json'}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="p-3.5 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA]">
                  <p className="text-[#15112B] font-semibold mb-1">Request Headers</p>
                  <p className="font-mono text-[#5B586F]">X-API-Key: af_live_...</p>
                  <p className="font-mono text-[#5B586F]">Content-Type: application/json</p>
                  {apiMode === 'stream' && <p className="font-mono text-[#178A5B]">Accept: text/event-stream</p>}
                </div>
                <div className="p-3.5 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA]">
                  <p className="text-[#15112B] font-semibold mb-1">Request Body (JSON)</p>
                  <p className="font-mono text-[#5B586F]">message: string (required)</p>
                  <p className="font-mono text-[#5B586F]">session_id: string (optional)</p>
                </div>
              </div>
            </div>

            {/* Code Examples */}
            <div className="rounded-2xl border border-[#E3E4EA] bg-white shadow-sm overflow-hidden">
              {/* Language Tab Bar */}
              <div className="flex items-center gap-0 border-b border-[#E3E4EA] px-6 pt-5 overflow-x-auto bg-[#FAFAFC]">
                <div className="flex items-center gap-1.5 mr-4 shrink-0">
                  <Terminal className="w-4 h-4 text-[#15112B]" />
                  <span className="text-xs font-semibold text-[#15112B] uppercase tracking-wider">
                    {apiMode === 'stream' ? 'Streaming Integration' : 'Standard Integration'}
                  </span>
                </div>
                <div className="flex items-center gap-1 ml-auto">
                  {(Object.keys(LANG_LABELS) as CodeLang[]).map((lang) => (
                    <button
                      key={lang}
                      onClick={() => setCodeLang(lang)}
                      className={`px-3.5 py-1.5 rounded-t-lg text-xs font-medium transition cursor-pointer whitespace-nowrap border-b-2 pb-2 ${
                        codeLang === lang
                          ? 'border-[#15112B] text-[#15112B] font-semibold'
                          : 'border-transparent text-[#5B586F] hover:text-[#15112B]'
                      }`}
                    >
                      {LANG_LABELS[lang]}
                    </button>
                  ))}
                </div>
              </div>

              {/* Code Block */}
              <div className="relative bg-[#15112B] p-6">
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(codeSnippets[apiMode][codeLang]);
                    setCopiedCode(true);
                    setTimeout(() => setCopiedCode(false), 2000);
                  }}
                  className="absolute top-4 right-4 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 text-white hover:bg-white/20 text-xs font-medium transition cursor-pointer border border-white/20"
                >
                  {copiedCode ? <><Check className="w-3 h-3 text-[#178A5B]" /> Copied!</> : <><Copy className="w-3 h-3" /> Copy</>}
                </button>
                <pre className="text-xs text-[#E3E4EA] font-mono overflow-x-auto leading-relaxed whitespace-pre pr-20">
                  <code>
                    {codeSnippets[apiMode][codeLang].split('\n').map((line, i) => {
                      const isComment = line.trim().startsWith('#') || line.trim().startsWith('//') || line.trim().startsWith('*') || line.trim().startsWith('<?php') || line.trim().startsWith('/*');
                      const isKeyword = /^\s*(import|from|const|async|function|await|if|else|echo|curl|throw)\b/.test(line);
                      return (
                        <span key={i} className={`block ${isComment ? 'text-[#8A879D]' : isKeyword ? 'text-[#FF8A65]' : 'text-[#E3E4EA]'}`}>
                          {line.replace(/(".*?")/g, (m) => `\x01${m}\x01`).split('\x01').map((part, j) =>
                            part.startsWith('"') || part.startsWith("'")
                              ? <span key={j} className="text-[#4ADE80]">{part}</span>
                              : <span key={j}>{part}</span>
                          )}
                          {'\n'}
                        </span>
                      );
                    })}
                  </code>
                </pre>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* API Key Modal */}
      <Modal
        isOpen={isKeyModalOpen}
        onClose={() => setIsKeyModalOpen(false)}
        title={newRawKey ? "Your New API Key" : "Create API Key"}
      >
        {newRawKey ? (
          <div className="space-y-4">
            <div className="p-3.5 rounded-xl bg-[#EAF6EE] border border-[#B8E3CA] text-[#178A5B] text-xs flex items-center gap-2 font-medium">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-[#178A5B]" />
              <span>Copy your key now. For security, it will never be displayed again.</span>
            </div>

            <div className="p-3.5 rounded-xl bg-[#F5F5F8] text-[#15112B] font-mono text-xs break-all border border-[#E3E4EA] flex items-center justify-between gap-2">
              <span className="font-semibold">{newRawKey}</span>
              <button
                onClick={() => {
                  navigator.clipboard.writeText(newRawKey);
                  setCopiedKey(true);
                  setTimeout(() => setCopiedKey(false), 2000);
                }}
                className="p-1.5 rounded-lg bg-[#15112B] text-white hover:bg-[#2D2750] transition shrink-0 cursor-pointer shadow-sm"
              >
                {copiedKey ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </div>

            <button
              onClick={() => setIsKeyModalOpen(false)}
              className="w-full py-2.5 rounded-xl bg-[#15112B] text-white text-xs font-medium hover:bg-[#2D2750] transition cursor-pointer shadow-sm"
            >
              Done
            </button>
          </div>
        ) : (
          <form onSubmit={handleCreateApiKey} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-[#15112B] mb-1.5">
                Key Label / Description
              </label>
              <input
                type="text"
                required
                value={keyName}
                onChange={(e) => setKeyName(e.target.value)}
                placeholder="e.g. Production Mobile App"
                className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] placeholder-[#8A879D] focus:bg-white focus:outline-none focus:border-[#15112B] font-medium"
              />
            </div>

            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setIsKeyModalOpen(false)}
                className="px-4 py-2 rounded-xl border border-[#E3E4EA] text-xs font-medium text-[#5B586F] hover:text-[#15112B] hover:bg-[#F5F5F8] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={keySubmitting}
                className="px-5 py-2 rounded-xl bg-[#15112B] text-white text-xs font-medium hover:bg-[#2D2750] transition shadow-sm cursor-pointer disabled:opacity-50"
              >
                {keySubmitting ? 'Generating...' : 'Generate Key'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      <Modal
        isOpen={!!revokeTarget}
        onClose={() => setRevokeTarget(null)}
        title="Revoke API Key?"
      >
        <div className="space-y-4">
          <p className="text-xs text-[#5B586F] leading-relaxed">
            Revoking <strong className="text-[#15112B]">{revokeTarget?.name}</strong> will immediately block any applications using this key.
          </p>
          <div className="flex justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setRevokeTarget(null)}
              className="px-4 py-2 rounded-xl border border-[#E3E4EA] text-xs font-medium text-[#5B586F] hover:text-[#15112B] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={confirmRevokeKey}
              disabled={isRevoking}
              className="px-5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold transition cursor-pointer disabled:opacity-50"
            >
              {isRevoking ? 'Revoking...' : 'Revoke Key'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Tally-style Image Upload / Link Popup */}
      <ImageUploadModal
        isOpen={uploadModalTarget !== null}
        onClose={() => setUploadModalTarget(null)}
        title={uploadModalTarget === 'cover' ? 'Upload cover photo' : 'Upload brand logo'}
        currentValue={uploadModalTarget === 'cover' ? coverPhoto : widgetLogo}
        recommendedDimensions={uploadModalTarget === 'cover' ? '1500×400 pixels' : '200×200 pixels'}
        maxFileSizeMb={5}
        allowSvg={uploadModalTarget !== 'cover'}
        maxWidth={uploadModalTarget === 'cover' ? 1400 : 256}
        maxHeight={uploadModalTarget === 'cover' ? 600 : 256}
        outputFormat={uploadModalTarget === 'cover' ? 'image/jpeg' : 'image/png'}
        maxDataUrlLength={uploadModalTarget === 'cover' ? 1_200_000 : 512_000}
        isBusy={uploadModalTarget === 'cover' ? coverSaving : logoSaving}
        onSelect={async (val) => {
          if (uploadModalTarget === 'cover') {
            await saveCoverPhoto(val, 'Cover photo updated!');
          } else {
            await saveWidgetLogo(val, 'Widget logo saved!');
          }
        }}
        onRemove={async () => {
          if (uploadModalTarget === 'cover') {
            await saveCoverPhoto(null, 'Cover photo removed.');
          } else {
            await saveWidgetLogo(null, 'Widget logo reset to default.');
          }
        }}
      />

      {/* Sticky Unsaved Design Changes Bar */}
      {isThemeDirty && activeTab === 'design' && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 w-[calc(100vw-2rem)] max-w-2xl px-4 py-3 rounded-2xl bg-[#15112B] text-white border border-white/15 shadow-2xl flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs font-medium">
            <span className="w-2 h-2 rounded-full bg-[#FF6B4A] shrink-0" />
            <span>You have unsaved design changes</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleDiscardTheme}
              disabled={themeSaving}
              className="px-3.5 py-1.5 rounded-lg border border-white/25 hover:bg-white/10 text-xs font-semibold transition cursor-pointer disabled:opacity-50"
            >
              Discard
            </button>
            <button
              type="button"
              onClick={handleSaveTheme}
              disabled={themeSaving}
              className="px-4 py-1.5 rounded-lg bg-[#FF6B4A] hover:bg-[#E05335] text-white text-xs font-semibold transition cursor-pointer disabled:opacity-50"
            >
              {themeSaving ? 'Saving...' : 'Save Design'}
            </button>
          </div>
        </div>
      )}
    </Layout>
  );
};
