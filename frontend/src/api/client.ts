import { supabase } from '../lib/supabase';

export const API_BASE = (import.meta.env.VITE_API_BASE_URL || '') + '/api/v1';

export interface User {
  id: string;
  email: string;
  full_name: string;
  is_platform_admin: boolean;
  created_at: string;
}

export interface Company {
  id: string;
  name: string;
  slug: string;
  industry?: string;
  website?: string;
  description?: string;
  primary_goal?: string;
  preferred_language: string;
  escalation_contact?: string;
  logo_url?: string | null;
  monthly_quota: number;
  plan?: string;
  role: string;
  created_at: string;
}

export interface AgentTemplate {
  id: string;
  name: string;
  slug: string;
  category: string;
  short_description: string;
  detailed_description: string;
  icon: string;
  features: string[];
  example_use_cases: string[];
  required_setup_fields: any[];
  required_knowledge_sources: string[];
  default_instructions?: string;
  default_fallback_message: string;
  allowed_capabilities: string[];
  runtime_type: string;
  version: string;
  publication_status: 'draft' | 'published' | 'unpublished' | 'archived' | 'coming_soon';
  created_at: string;
}

export interface Agent {
  id: string;
  company_id: string;
  template_id: string;
  template_name?: string;
  template_slug?: string;
  template_icon?: string;
  template_version: string;
  name: string;
  configuration: Record<string, any>;
  knowledge_status: 'draft' | 'processing' | 'ready' | 'failed';
  status: 'draft' | 'ready_to_test' | 'ready_to_publish' | 'published' | 'paused';
  created_at: string;
  updated_at: string;
}

export interface DocumentItem {
  id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  processing_status: 'pending' | 'processing' | 'ready' | 'failed';
  error_message?: string;
  created_at: string;
}

export interface FAQItem {
  id: string;
  question: string;
  answer: string;
  created_at: string;
  updated_at: string;
}

export interface ProductVariantItem {
  id: string;
  sku?: string | null;
  label: string;
  price?: number | null;
  compare_at_price?: number | null;
  in_stock: boolean;
  inventory_quantity?: number | null;
}

export interface ProductCardItem {
  id: string;
  external_id?: string | null;
  sku?: string | null;
  handle?: string | null;
  title: string;
  description?: string | null;
  category?: string | null;
  brand?: string | null;
  tags?: string[];
  price: number;
  compare_at_price?: number | null;
  currency: string;
  in_stock: boolean;
  inventory_quantity?: number | null;
  image_url?: string | null;
  product_url?: string | null;
  variants: ProductVariantItem[];
  source_platform?: string;
  stock_accuracy?: string;
  is_active?: boolean;
  last_synced_at?: string;
}

export interface PaginatedProductsResult {
  items: ProductCardItem[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
  pending_embeddings: number;
}

export interface CatalogIntegrationConfig {
  agent_id: string;
  provider: 'shopify' | 'woocommerce' | 'custom_api';
  store_url?: string | null;
  has_access_token: boolean;
  has_api_secret: boolean;
  webhook_secret: string;
  shopify_webhook_url: string;
  woocommerce_webhook_url: string;
  custom_sync_webhook_url: string;
  pull_webhook_url?: string;
  currency: string;
  add_to_cart_mode: 'event' | 'shopify_ajax' | 'product_link';
  auto_sync_interval_minutes?: number;
  status: string;
  last_synced_at?: string | null;
  last_sync_count: number;
  last_error?: string | null;
}

export interface ChatMessage {
  id?: string;
  role: 'user' | 'assistant';
  content: string;
  sources?: Array<{ title: string; snippet: string; source_type: string }>;
  products?: ProductCardItem[];
  latency_ms?: number;
  status?: string;
  feedback?: number | null;
  feedback_comment?: string | null;
  is_fallback?: boolean;
}

export interface Deployment {
  id: string;
  agent_id: string;
  deployment_type: 'api' | 'widget';
  public_id: string;
  allowed_domains: string[];
  status: 'active' | 'revoked';
  created_at: string;
}

export interface ApiKeyItem {
  id: string;
  name: string;
  agent_id?: string;
  credential_prefix: string;
  scopes: string[];
  is_active: boolean;
  created_at: string;
}

export interface UsageSummary {
  total_messages: number;
  total_input_tokens: number;
  total_output_tokens: number;
  estimated_total_cost: number;
  monthly_quota: number;
  quota_remaining: number;
  quota_percentage: number;
  plan?: string;
  plan_name?: string;
  recent_events: Array<{
    id: string;
    agent_id: string;
    model: string;
    channel: string;
    input_tokens: number;
    output_tokens: number;
    estimated_cost: number;
    latency_ms: number;
    created_at: string;
  }>;
}

export interface BillingPlan {
  name: string;
  slug: string;
  messages_per_month: number;
  price_usd: number;
  price_inr: number;
  features: string[];
  highlight: boolean;
}

export interface BillingStatus {
  plan: string;
  plan_name: string;
  plan_price_usd: number;
  plan_price_inr: number;
  max_agents?: number;
  max_upload_mb?: number;
  max_seats?: number;
  powered_by_badge?: boolean;
  subscription_id?: string | null;
  subscription_status?: string;
  current_period_end?: string | null;
  billing_email?: string | null;
  gst_number?: string | null;
  messages_used_this_month: number;
  messages_quota: number;
  messages_remaining: number;
  usage_percentage: number;
  input_tokens_this_month: number;
  output_tokens_this_month: number;
  ai_cost_this_month_usd: number;
  cache_hits_this_month: number;
  cache_tokens_saved: number;
  cache_cost_saved_usd: number;
  features: string[];
}

export interface ConversationItem {
  id: string;
  session_id: string;
  channel: string;
  title?: string;
  human_takeover?: boolean;
  handoff_status?: string;
  handoff_reason?: string | null;
  handoff_requested_at?: string | null;
  lead_name?: string | null;
  lead_email?: string | null;
  lead_phone?: string | null;
  message_count: number;
  created_at: string;
  updated_at: string;
  messages?: ChatMessage[];
}

export interface LeadItem {
  conversation_id: string;
  session_id: string;
  channel: string;
  lead_name?: string | null;
  lead_email?: string | null;
  lead_phone?: string | null;
  note?: string | null;
  handoff_status: 'none' | 'requested' | 'escalated' | 'resolved' | string;
  handoff_reason?: string | null;
  human_takeover: boolean;
  handoff_requested_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface KnowledgeGapItem {
  id: string;
  canonical_question: string;
  sample_questions: string[];
  reason: string;
  hit_count: number;
  status: 'open' | 'resolved_faq' | 'dismissed';
  resolved_faq_id?: string | null;
  last_seen_at?: string | null;
  created_at?: string | null;
}

export interface RoiAgentBreakdown {
  agent_id: string;
  agent_name: string;
  total_replies: number;
  fallback_replies: number;
  deflected_replies: number;
  deflection_rate: number | null;
  csat_positive: number;
  csat_negative: number;
  csat_score: number | null;
  open_gaps: number;
  leads_captured: number;
  handoff_requests: number;
  product_card_views: number;
  variant_clicks: number;
  add_to_cart_clicks: number;
  assisted_orders: number;
  assisted_revenue: number;
}

export interface RoiAnalytics {
  days: number;
  currency: string;
  total_replies: number;
  fallback_replies: number;
  deflected_replies: number;
  deflection_rate: number | null;
  csat_positive: number;
  csat_negative: number;
  csat_score: number | null;
  open_knowledge_gaps: number;
  leads_captured: number;
  handoff_requests: number;
  needs_human_conversations: number;
  active_takeovers: number;
  commerce: {
    product_card_views: number;
    variant_clicks: number;
    add_to_cart_clicks: number;
    atc_rate: number | null;
    assisted_orders: number;
    assisted_revenue: number;
  };
  agents: RoiAgentBreakdown[];
}

// ── Lightweight SWR in-memory GET cache & in-flight deduplication ───────────
const GET_CACHE_TTL_MS = 30_000;
const _getCache = new Map<string, { data: any; ts: number }>();
const _inFlightGets = new Map<string, Promise<any>>();

function _cacheKey(endpoint: string): string {
  const token = localStorage.getItem('agentforge_token') || '';
  const ws = localStorage.getItem('ragentric_workspace_id') || '';
  const scope = token ? token.slice(-16) : 'anon';
  return `${scope}:${ws}:${endpoint}`;
}

export function apiGetCached<T = any>(endpoint: string): T | null {
  const entry = _getCache.get(_cacheKey(endpoint));
  return entry ? (entry.data as T) : null;
}

export function setApiCached<T = any>(endpoint: string, data: T): void {
  _getCache.set(_cacheKey(endpoint), { data, ts: Date.now() });
}

export function invalidateApiCache(prefix?: string): void {
  if (!prefix) {
    _getCache.clear();
    return;
  }
  for (const key of Array.from(_getCache.keys())) {
    const first = key.indexOf(':');
    const second = first >= 0 ? key.indexOf(':', first + 1) : -1;
    const ep = second >= 0 ? key.slice(second + 1) : first >= 0 ? key.slice(first + 1) : key;
    if (ep.startsWith(prefix)) {
      _getCache.delete(key);
    }
  }
}

export function clearApiCache(): void {
  _getCache.clear();
  _inFlightGets.clear();
}

export async function apiRequest<T = any>(
  endpoint: string,
  options: RequestInit = {}
): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const isGet = method === 'GET' && !options.body;
  const key = isGet ? _cacheKey(endpoint) : '';

  if (isGet) {
    const inFlight = _inFlightGets.get(key);
    if (inFlight) {
      return inFlight as Promise<T>;
    }
  }

  const exec = async (): Promise<T> => {
    const token = localStorage.getItem('agentforge_token');
    const workspaceId = localStorage.getItem('ragentric_workspace_id');
    const headers = new Headers(options.headers || {});

    if (token && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    if (workspaceId && !headers.has('X-Workspace-Id')) {
      headers.set('X-Workspace-Id', workspaceId);
    }

    if (!(options.body instanceof FormData) && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    let response = await fetch(`${API_BASE}${endpoint}`, {
      ...options,
      headers,
    });

    // Seamless auto-retry on 401 using Supabase silent session refresh
    if (response.status === 401) {
      try {
        const { data, error } = await supabase.auth.refreshSession();
        if (!error && data?.session?.access_token) {
          const freshToken = data.session.access_token;
          localStorage.setItem('agentforge_token', freshToken);
          headers.set('Authorization', `Bearer ${freshToken}`);
          response = await fetch(`${API_BASE}${endpoint}`, {
            ...options,
            headers,
          });
        }
      } catch {
        // Continue to error handling if refresh fails
      }
    }

    if (!response.ok) {
      let errorDetail = 'Something went wrong. Please try again.';
      try {
        const errorJson = await response.json();
        if (errorJson.detail) {
          if (typeof errorJson.detail === 'string') {
            errorDetail = errorJson.detail;
          } else if (Array.isArray(errorJson.detail)) {
            errorDetail = errorJson.detail.map((err: any) => err.msg || JSON.stringify(err)).join(', ');
          } else {
            errorDetail = JSON.stringify(errorJson.detail);
          }
        }
      } catch {
        // Use status text if no json
        errorDetail = response.statusText || errorDetail;
      }
      const err = new Error(errorDetail) as Error & { status?: number };
      err.status = response.status;
      throw err;
    }

    const json = (await response.json()) as T;
    if (isGet) {
      // Cache under the current token scope so post-refresh retries stay aligned
      const freshKey = _cacheKey(endpoint);
      _getCache.set(freshKey, { data: json, ts: Date.now() });
      // Bound cache size to avoid unbounded growth
      if (_getCache.size > 150) {
        const oldestKey = _getCache.keys().next().value;
        if (oldestKey) _getCache.delete(oldestKey);
      }
      // Evict stale entries opportunistically
      if (_getCache.size > 50) {
        const cutoff = Date.now() - GET_CACHE_TTL_MS * 10;
        for (const [k, v] of _getCache.entries()) {
          if (v.ts < cutoff) _getCache.delete(k);
        }
      }
    } else {
      // Any mutation invalidates cached reads so UI never stays stale after edits
      _getCache.clear();
    }
    return json;
  };

  if (isGet) {
    const promise = exec().finally(() => {
      _inFlightGets.delete(key);
    });
    _inFlightGets.set(key, promise);
    return promise;
  }

  return exec();
}

export interface StreamHandlers {
  onSources?: (sources: Array<{ title: string; snippet: string; source_type: string; url?: string }>) => void;
  onProducts?: (products: ProductCardItem[]) => void;
  onDelta?: (deltaText: string) => void;
  onReplace?: (text: string) => void;
  onDone?: (meta: { latency_ms: number; session_id: string; cached?: boolean }) => void;
  onError?: (error: Error) => void;
}

export async function apiStreamRequest(
  endpoint: string,
  bodyData: Record<string, any>,
  handlers: StreamHandlers,
  signal?: AbortSignal
): Promise<void> {
  let token = localStorage.getItem('agentforge_token');
  const workspaceId = localStorage.getItem('ragentric_workspace_id');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  if (workspaceId) {
    headers['X-Workspace-Id'] = workspaceId;
  }

  let response = await fetch(`${API_BASE}${endpoint}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(bodyData),
    signal,
  });

  if (response.status === 401) {
    try {
      const { data, error } = await supabase.auth.refreshSession();
      if (!error && data?.session?.access_token) {
        const freshToken = data.session.access_token;
        localStorage.setItem('agentforge_token', freshToken);
        headers['Authorization'] = `Bearer ${freshToken}`;
        response = await fetch(`${API_BASE}${endpoint}`, {
          method: 'POST',
          headers,
          body: JSON.stringify(bodyData),
          signal,
        });
      }
    } catch {}
  }

  if (!response.ok) {
    let errorDetail = response.statusText || 'Failed to stream response';
    try {
      const errJson = await response.json();
      if (errJson.detail) errorDetail = typeof errJson.detail === 'string' ? errJson.detail : JSON.stringify(errJson.detail);
    } catch {}
    const err = new Error(errorDetail);
    handlers.onError?.(err);
    throw err;
  }

  const reader = response.body?.getReader();
  if (!reader) {
    const err = new Error('Streaming not supported by browser.');
    handlers.onError?.(err);
    throw err;
  }

  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith('data: ')) {
          try {
            const data = JSON.parse(trimmed.slice(6));
            if (data.type === 'sources' && handlers.onSources) {
              handlers.onSources(data.sources || []);
            } else if (data.type === 'products' && handlers.onProducts) {
              handlers.onProducts(data.items || []);
            } else if (data.type === 'delta' && handlers.onDelta) {
              handlers.onDelta(data.text || '');
            } else if (data.type === 'replace' && handlers.onReplace) {
              handlers.onReplace(data.text || '');
            } else if (data.type === 'done' && handlers.onDone) {
              handlers.onDone({
                latency_ms: data.latency_ms || 0,
                session_id: data.session_id || '',
                cached: data.cached,
              });
            } else if (data.type === 'error' && handlers.onError) {
              handlers.onError(new Error(data.message || 'Streaming error'));
            }
          } catch (parseErr) {
            console.warn('[SSE] Ignored malformed stream frame:', parseErr);
          }
        }
      }
    }
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      try {
        await reader.cancel();
      } catch {}
      return;
    }
    handlers.onError?.(err);
    throw err;
  }
}
