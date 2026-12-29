import React, { useEffect, useState, useRef } from 'react';
import { useParams, Link } from 'react-router-dom';
import {
  ArrowLeft,
  ShoppingBag,
  RefreshCw,
  UploadCloud,
  Plus,
  Trash2,
  AlertCircle,
  CheckCircle2,
  Store,
  Search,
  Download,
  ExternalLink,
} from 'lucide-react';
import { Layout } from '../components/Layout';
import { Modal } from '../components/Modal';
import { apiGetCached, apiRequest, CatalogIntegrationConfig, PaginatedProductsResult, ProductCardItem } from '../api/client';

const SAMPLE_CSV = `sku,title,category,brand,tags,price,compare_at_price,currency,in_stock,inventory_quantity,image_url,product_url,description,variants
SHOE-HYP-BLK,HYPERMAX,Chunky Sneakers,Ragentric Store,"chunky,sneakers,streetwear",3699,4999,₹,true,18,https://images.unsplash.com/photo-1542291026-7eec264c27ff?w=600,https://example.com/products/hypermax,"Bold chunky men's sneaker with breathable mesh upper, cushioned EVA midsole, and grippy rubber outsole.","[{""id"":""uk7"",""label"":""UK 7"",""price"":3699,""in_stock"":true,""inventory_quantity"":6},{""id"":""uk8"",""label"":""UK 8"",""price"":3699,""in_stock"":true,""inventory_quantity"":8},{""id"":""uk9"",""label"":""UK 9"",""price"":3699,""in_stock"":false,""inventory_quantity"":0}]"
SHOE-BUB-BLU,BUBBLES,Platform Sneakers,Ragentric Store,"chunky,platform,casual",1299,2999,₹,true,24,https://images.unsplash.com/photo-1600185365483-26d7a4cc7519?w=600,https://example.com/products/bubbles,"Lightweight platform street sneaker with cloud-soft insole and extra height for everyday wear.","[{""id"":""uk6"",""label"":""UK 6"",""price"":1299,""in_stock"":true,""inventory_quantity"":10},{""id"":""uk7"",""label"":""UK 7"",""price"":1299,""in_stock"":true,""inventory_quantity"":14}]"
`;

export const CatalogPage: React.FC = () => {
  const { agentId } = useParams<{ agentId: string }>();

  const PAGE_SIZE = 50;
  const initPaged = agentId ? apiGetCached<PaginatedProductsResult>(`/agents/${agentId}/catalog/products/paginated?page=1&page_size=${PAGE_SIZE}`) : null;
  const initInteg = agentId ? apiGetCached<CatalogIntegrationConfig>(`/agents/${agentId}/catalog/integration`) : null;

  const [products, setProducts] = useState<ProductCardItem[]>(() => initPaged?.items || []);
  const [totalProducts, setTotalProducts] = useState(() => initPaged?.total ?? 0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(() => initPaged?.total_pages ?? 1);
  const [pendingEmbeddings, setPendingEmbeddings] = useState(() => initPaged?.pending_embeddings ?? 0);
  const [integration, setIntegration] = useState<CatalogIntegrationConfig | null>(() => initInteg);
  const [isLoading, setIsLoading] = useState(() => !(initPaged && initInteg));
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [isBulkSyncing, setIsBulkSyncing] = useState(false);
  const didMountFilterRef = useRef(false);

  // Store Sync Form
  const [provider, setProvider] = useState<'shopify' | 'woocommerce' | 'custom_api'>(() => initInteg?.provider || 'shopify');
  const [storeUrl, setStoreUrl] = useState(() => initInteg?.store_url || '');
  const [accessToken, setAccessToken] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [currency, setCurrency] = useState(() => initInteg?.currency || '₹');
  const [addToCartMode, setAddToCartMode] = useState<'event' | 'shopify_ajax' | 'product_link'>(() => initInteg?.add_to_cart_mode || 'event');
  const [autoSyncInterval, setAutoSyncInterval] = useState<number>(() => initInteg?.auto_sync_interval_minutes || 0);
  const [isSavingInteg, setIsSavingInteg] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncBanner, setSyncBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Upload & Add Product Modal
  const [isUploading, setIsUploading] = useState(false);
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newSku, setNewSku] = useState('');
  const [newCategory, setNewCategory] = useState('');
  const [newPrice, setNewPrice] = useState('');
  const [newCompareAt, setNewCompareAt] = useState('');
  const [newQty, setNewQty] = useState('10');
  const [newInStock, setNewInStock] = useState(true);
  const [newImageUrl, setNewImageUrl] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newVariantsText, setNewVariantsText] = useState('UK 7, UK 8, UK 9');
  const [isAddingProd, setIsAddingProd] = useState(false);

  const loadProductsPage = async (targetPage = page, q = debouncedQuery) => {
    const params = new URLSearchParams({
      page: String(targetPage),
      page_size: String(PAGE_SIZE),
    });
    if (q.trim()) params.set('q', q.trim());
    const paged = await apiRequest<PaginatedProductsResult>(
      `/agents/${agentId}/catalog/products/paginated?${params.toString()}`
    );
    setProducts(paged?.items || []);
    setTotalProducts(paged?.total ?? (paged?.items?.length || 0));
    setPage(paged?.page ?? targetPage);
    setTotalPages(paged?.total_pages ?? 1);
    setPendingEmbeddings(paged?.pending_embeddings ?? 0);
  };

  const loadCatalog = async (targetPage = page, q = debouncedQuery) => {
    try {
      const [, integ] = await Promise.all([
        loadProductsPage(targetPage, q),
        apiRequest<CatalogIntegrationConfig>(`/agents/${agentId}/catalog/integration`),
      ]);
      if (integ) {
        setIntegration(integ);
        setProvider(integ.provider || 'shopify');
        setStoreUrl(integ.store_url || '');
        setCurrency(integ.currency || '₹');
        setAddToCartMode(integ.add_to_cart_mode || 'event');
        setAutoSyncInterval(integ.auto_sync_interval_minutes || 0);
      }
    } catch (err: any) {
      setSyncBanner({ type: 'error', text: err.message || 'Failed to load catalog.' });
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (!agentId) return;
    didMountFilterRef.current = false;
    setSearchQuery('');
    setDebouncedQuery('');
    setPage(1);
    const cachedPaged = apiGetCached<PaginatedProductsResult>(`/agents/${agentId}/catalog/products/paginated?page=1&page_size=${PAGE_SIZE}`);
    const cachedInteg = apiGetCached<CatalogIntegrationConfig>(`/agents/${agentId}/catalog/integration`);
    if (cachedPaged) {
      setProducts(cachedPaged.items || []);
      setTotalProducts(cachedPaged.total ?? 0);
      setTotalPages(cachedPaged.total_pages ?? 1);
      setPendingEmbeddings(cachedPaged.pending_embeddings ?? 0);
    }
    if (cachedInteg) {
      setIntegration(cachedInteg);
      setProvider(cachedInteg.provider || 'shopify');
      setStoreUrl(cachedInteg.store_url || '');
      setCurrency(cachedInteg.currency || '₹');
      setAddToCartMode(cachedInteg.add_to_cart_mode || 'event');
      setAutoSyncInterval(cachedInteg.auto_sync_interval_minutes || 0);
    }
    setIsLoading(!(cachedPaged && cachedInteg));
    loadCatalog(1, '');
  }, [agentId]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery((prev) => {
        if (prev === searchQuery) return prev;
        setPage(1);
        return searchQuery;
      });
    }, 280);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    if (!agentId) return;
    if (!didMountFilterRef.current) {
      didMountFilterRef.current = true;
      return;
    }
    loadProductsPage(page, debouncedQuery).catch(() => {});
  }, [page, debouncedQuery]);

  const handleBulkSync = async () => {
    setIsBulkSyncing(true);
    setSyncBanner(null);
    try {
      const res = await apiRequest<{ synced_count: number; message: string }>(`/agents/${agentId}/catalog/sync/bulk`, {
        method: 'POST',
      });
      setSyncBanner({ type: 'success', text: res.message });
      await loadCatalog(1, debouncedQuery);
    } catch (err: any) {
      setSyncBanner({ type: 'error', text: err.message || 'Shopify Bulk Sync failed.' });
    } finally {
      setIsBulkSyncing(false);
    }
  };

  const handleSaveIntegration = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingInteg(true);
    setSyncBanner(null);
    try {
      const saved = await apiRequest<CatalogIntegrationConfig>(`/agents/${agentId}/catalog/integration`, {
        method: 'POST',
        body: JSON.stringify({
          provider,
          store_url: storeUrl.trim() || null,
          access_token: accessToken.trim() || undefined,
          api_secret: apiSecret.trim() || undefined,
          currency,
          add_to_cart_mode: addToCartMode,
          auto_sync_interval_minutes: autoSyncInterval,
        }),
      });
      setIntegration(saved);
      setAccessToken('');
      setApiSecret('');
      setSyncBanner({
        type: 'success',
        text: autoSyncInterval > 0
          ? `Store sync settings saved — automatic pull active every ${autoSyncInterval} minute(s).`
          : 'Store sync settings saved and encrypted.',
      });
    } catch (err: any) {
      setSyncBanner({ type: 'error', text: err.message || 'Failed to save integration.' });
    } finally {
      setIsSavingInteg(false);
    }
  };

  const handleRunSync = async () => {
    setIsSyncing(true);
    setSyncBanner(null);
    try {
      // Save current form URL/tokens first if storeUrl is filled
      if (storeUrl.trim()) {
        const saved = await apiRequest<CatalogIntegrationConfig>(`/agents/${agentId}/catalog/integration`, {
          method: 'POST',
          body: JSON.stringify({
            provider,
            store_url: storeUrl.trim(),
            access_token: accessToken.trim() || undefined,
            api_secret: apiSecret.trim() || undefined,
            currency,
            add_to_cart_mode: addToCartMode,
            auto_sync_interval_minutes: autoSyncInterval,
          }),
        });
        setIntegration(saved);
        setAccessToken('');
        setApiSecret('');
      }
      const res = await apiRequest<{ synced_count: number; message: string }>(`/agents/${agentId}/catalog/sync`, {
        method: 'POST',
      });
      setSyncBanner({ type: 'success', text: res.message });
      await loadCatalog();
    } catch (err: any) {
      setSyncBanner({ type: 'error', text: err.message || 'Catalog sync failed.' });
    } finally {
      setIsSyncing(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsUploading(true);
    setSyncBanner(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await apiRequest<{ synced_count: number; message: string }>(`/agents/${agentId}/catalog/upload`, {
        method: 'POST',
        body: fd,
      });
      setSyncBanner({ type: 'success', text: res.message });
      await loadCatalog();
    } catch (err: any) {
      setSyncBanner({ type: 'error', text: err.message || 'Failed to import catalog file.' });
    } finally {
      setIsUploading(false);
      e.target.value = '';
    }
  };

  const handleDownloadSampleCsv = () => {
    const blob = new Blob([SAMPLE_CSV], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ragentric_sample_catalog.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleAddProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsAddingProd(true);
    setSyncBanner(null);
    try {
      const variants = newVariantsText
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean)
        .map((label, idx) => ({
          id: `v-${Date.now()}-${idx}`,
          label,
          price: Number(newPrice) || 0,
          compare_at_price: newCompareAt ? Number(newCompareAt) : null,
          in_stock: newInStock,
          inventory_quantity: newQty ? Number(newQty) : null,
        }));

      await apiRequest(`/agents/${agentId}/catalog/products`, {
        method: 'POST',
        body: JSON.stringify({
          title: newTitle.trim(),
          sku: newSku.trim() || undefined,
          category: newCategory.trim() || undefined,
          price: Number(newPrice) || 0,
          compare_at_price: newCompareAt ? Number(newCompareAt) : null,
          currency,
          in_stock: newInStock,
          inventory_quantity: newQty ? Number(newQty) : null,
          image_url: newImageUrl.trim() || undefined,
          description: newDesc.trim() || undefined,
          variants,
        }),
      });
      setIsAddOpen(false);
      setNewTitle('');
      setNewSku('');
      setNewCategory('');
      setNewPrice('');
      setNewCompareAt('');
      setNewImageUrl('');
      setNewDesc('');
      setSyncBanner({ type: 'success', text: 'Product added and live cache refreshed.' });
      await loadCatalog();
    } catch (err: any) {
      setSyncBanner({ type: 'error', text: err.message || 'Failed to add product.' });
    } finally {
      setIsAddingProd(false);
    }
  };

  const handleToggleStock = async (prod: ProductCardItem) => {
    const nextStock = !prod.in_stock;
    setProducts((prev) => prev.map((p) => (p.id === prod.id ? { ...p, in_stock: nextStock } : p)));
    try {
      await apiRequest(`/agents/${agentId}/catalog/products/${prod.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          in_stock: nextStock,
          inventory_quantity: nextStock ? Math.max(1, prod.inventory_quantity || 10) : 0,
        }),
      });
    } catch {
      await loadCatalog();
    }
  };

  const handleDeleteProduct = async (prodId: string) => {
    setProducts((prev) => prev.filter((p) => p.id !== prodId));
    try {
      await apiRequest(`/agents/${agentId}/catalog/products/${prodId}`, { method: 'DELETE' });
    } catch {
      await loadCatalog();
    }
  };

  const filteredProducts = products;

  return (
    <Layout>
      <div className="max-w-6xl mx-auto space-y-6 font-sans">
        {/* Header */}
        <div>
          <Link
            to={`/dashboard/agents/${agentId}`}
            className="text-xs font-semibold text-[#FF6B4A] hover:text-[#E05335] flex items-center gap-1.5 mb-2 transition"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Back to Agent Overview
          </Link>
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div>
              <h1 className="text-2xl sm:text-3xl font-semibold font-heading text-[#15112B]">
                Live Commerce Catalog &amp; Store Sync
              </h1>
              <p className="text-xs text-[#5B586F] mt-1">
                Connect Shopify, WooCommerce, or a Custom JSON Feed so prices and stock availability stay automatically synced.
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {pendingEmbeddings > 0 && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-[#FFF6E5] text-[#C47D00] border border-[#FFE3A8]">
                  Indexing {pendingEmbeddings.toLocaleString()} vector{pendingEmbeddings === 1 ? '' : 's'}
                </span>
              )}
              <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold bg-[#EAF6EE] text-[#178A5B] border border-[#B8E3CA]">
                <ShoppingBag className="w-3.5 h-3.5" />
                {totalProducts.toLocaleString()} Live Product{totalProducts === 1 ? '' : 's'}
              </span>
              <Link
                to={`/dashboard/agents/${agentId}/test`}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-semibold bg-[#15112B] text-white hover:bg-[#2D2750] transition"
              >
                Test Shopping Chat
                <ExternalLink className="w-3 h-3" />
              </Link>
            </div>
          </div>
        </div>

        {syncBanner && (
          <div
            className={`p-3.5 rounded-xl text-xs font-medium flex items-center gap-2 border ${
              syncBanner.type === 'success'
                ? 'bg-[#EAF6EE] border-[#B8E3CA] text-[#178A5B]'
                : 'bg-red-50 border-red-200 text-red-600'
            }`}
          >
            {syncBanner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{syncBanner.text}</span>
          </div>
        )}

        {/* Store Connection & Auto-Pull Sync */}
        <form
          onSubmit={handleSaveIntegration}
          className="rounded-2xl border border-[#E3E4EA] bg-white p-6 shadow-xs space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E3E4EA] pb-3">
            <div className="flex items-center gap-2">
              <Store className="w-4 h-4 text-[#FF6B4A]" />
              <h2 className="text-sm font-semibold font-heading text-[#15112B]">
                Store Connector &amp; Auto-Pull Sync
              </h2>
            </div>
            <div className="flex items-center gap-2.5">
              {autoSyncInterval > 0 && (
                <span className="text-[10px] font-semibold px-2.5 py-0.5 rounded-full bg-[#EAF6EE] text-[#178A5B] border border-[#B8E3CA]">
                  Auto-Pull: {autoSyncInterval}m
                </span>
              )}
              {integration?.last_synced_at && (
                <span className="text-[10px] font-mono text-[#5B586F]">
                  Last sync: {new Date(integration.last_synced_at).toLocaleString()} ({integration.last_sync_count} items)
                </span>
              )}
            </div>
          </div>

            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'shopify', label: 'Shopify' },
                  { id: 'woocommerce', label: 'WooCommerce' },
                  { id: 'custom_api', label: 'Custom JSON Feed / API' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setProvider(opt.id)}
                  className={`py-2 px-3 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                    provider === opt.id
                      ? 'bg-[#15112B] text-white border-[#15112B]'
                      : 'bg-[#F5F5F8] text-[#5B586F] border-[#E3E4EA] hover:text-[#15112B]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#15112B] mb-1">
                {provider === 'shopify'
                  ? 'Shopify Store Domain'
                  : provider === 'woocommerce'
                  ? 'WooCommerce Store URL'
                  : 'Custom Catalog API / JSON Feed URL'}
              </label>
              <input
                type="text"
                value={storeUrl}
                onChange={(e) => setStoreUrl(e.target.value)}
                placeholder={
                  provider === 'shopify'
                    ? 'https://yourstore.myshopify.com'
                    : provider === 'woocommerce'
                    ? 'https://yourstore.com'
                    : 'https://api.yourstore.com/v1/products.json (for Pull Sync)'
                }
                className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] focus:bg-white focus:outline-none focus:border-[#15112B]"
              />
            </div>

            {provider === 'shopify' ? (
              <div>
                <label className="block text-xs font-semibold text-[#15112B] mb-1">
                  Shopify Admin API Access Token{' '}
                  <span className="font-normal text-[#5B586F]">
                    {integration?.has_access_token ? '(Saved — enter to replace)' : '(Optional — public fallback shows Available/Unavailable only)'}
                  </span>
                </label>
                <input
                  type="password"
                  value={accessToken}
                  onChange={(e) => setAccessToken(e.target.value)}
                  placeholder="shpat_..."
                  className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] focus:bg-white focus:outline-none focus:border-[#15112B] font-mono"
                />
                {!integration?.has_access_token && (
                  <p className="text-[11px] text-[#5B586F] mt-1">
                    Uses Shopify GraphQL Admin API (2026-07) when a token is provided for exact variant counts; public <code>/products.json</code> fallback reports binary availability only.
                  </p>
                )}
              </div>
            ) : provider === 'woocommerce' ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#15112B] mb-1">
                    Consumer Key {integration?.has_access_token && <span className="text-[#178A5B]">(Saved)</span>}
                  </label>
                  <input
                    type="password"
                    value={accessToken}
                    onChange={(e) => setAccessToken(e.target.value)}
                    placeholder="ck_..."
                    className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] focus:bg-white focus:outline-none focus:border-[#15112B] font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#15112B] mb-1">
                    Consumer Secret {integration?.has_api_secret && <span className="text-[#178A5B]">(Saved)</span>}
                  </label>
                  <input
                    type="password"
                    value={apiSecret}
                    onChange={(e) => setApiSecret(e.target.value)}
                    placeholder="cs_..."
                    className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] focus:bg-white focus:outline-none focus:border-[#15112B] font-mono"
                  />
                </div>
              </div>
            ) : (
              <div>
                <label className="block text-xs font-semibold text-[#15112B] mb-1">
                  API Bearer Token / Auth Header{' '}
                  <span className="font-normal text-[#5B586F]">
                    {integration?.has_access_token ? '(Saved — enter to replace)' : '(Optional — e.g. token or X-API-Key: your_key)'}
                  </span>
                </label>
                <input
                  type="password"
                  value={accessToken}
                  onChange={(e) => setAccessToken(e.target.value)}
                  placeholder="Bearer token or Header:Value (optional for public JSON feeds)"
                  className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] focus:bg-white focus:outline-none focus:border-[#15112B] font-mono"
                />
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-[#15112B] mb-1">Auto-Pull Schedule</label>
                <select
                  value={autoSyncInterval}
                  onChange={(e) => setAutoSyncInterval(Number(e.target.value))}
                  className="w-full px-3 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] focus:bg-white focus:outline-none focus:border-[#15112B]"
                >
                  <option value={0}>Manual Sync Only</option>
                  <option value={1}>Auto-pull every 1 min</option>
                  <option value={5}>Auto-pull every 5 mins</option>
                  <option value={15}>Auto-pull every 15 mins</option>
                  <option value={60}>Auto-pull every 1 hour</option>
                  <option value={360}>Auto-pull every 6 hours</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#15112B] mb-1">Currency Symbol</label>
                <select
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                  className="w-full px-3 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] focus:bg-white focus:outline-none focus:border-[#15112B]"
                >
                  <option value="₹">₹ (INR)</option>
                  <option value="$">$ (USD)</option>
                  <option value="€">€ (EUR)</option>
                  <option value="£">£ (GBP)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#15112B] mb-1">Widget ADD Action</label>
                <select
                  value={addToCartMode}
                  onChange={(e: any) => setAddToCartMode(e.target.value)}
                  className="w-full px-3 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] focus:bg-white focus:outline-none focus:border-[#15112B]"
                >
                  <option value="event">Storefront Event (add-to-cart)</option>
                  <option value="shopify_ajax">Shopify Cart AJAX (/cart/add.js)</option>
                  <option value="product_link">Open Product Page</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                type="submit"
                disabled={isSavingInteg}
                className="px-4 py-2.5 rounded-xl border border-[#E3E4EA] bg-white text-xs font-semibold text-[#15112B] hover:bg-[#F5F5F8] transition cursor-pointer disabled:opacity-50"
              >
                {isSavingInteg ? 'Saving...' : 'Save Settings'}
              </button>
              <button
                type="button"
                disabled={isSyncing || !storeUrl.trim()}
                onClick={handleRunSync}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                {isSyncing ? 'Syncing Store...' : 'Sync Catalog Now'}
              </button>
              {provider === 'shopify' && integration?.has_access_token && (
                <button
                  type="button"
                  disabled={isBulkSyncing || isSyncing}
                  onClick={handleBulkSync}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-[#F6CFC3] bg-[#FFF6F3] text-[#FF6B4A] text-xs font-semibold hover:bg-[#FFEAE4] transition cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isBulkSyncing ? 'animate-spin' : ''}`} />
                  {isBulkSyncing ? 'Bulk Importing...' : 'Shopify Bulk Sync (10k+)'}
                </button>
              )}
            </div>
        </form>

        {/* Product Catalog Table & Upload */}
        <div className="rounded-2xl border border-[#E3E4EA] bg-white p-6 shadow-xs space-y-5">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold font-heading text-[#15112B]">
                Live Product Database ({totalProducts.toLocaleString()})
              </h2>
              <p className="text-xs text-[#5B586F]">
                Import a Shopify/flat CSV or JSON file, add items manually, or toggle stock live.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleDownloadSampleCsv}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#E3E4EA] bg-white text-xs font-semibold text-[#15112B] hover:bg-[#F5F5F8] transition cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" /> Sample CSV
              </button>
              <label className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-xs font-semibold text-[#15112B] hover:border-[#15112B] transition cursor-pointer">
                <UploadCloud className="w-3.5 h-3.5" />
                {isUploading ? 'Importing...' : 'Upload CSV / JSON'}
                <input type="file" accept=".csv,.json" className="hidden" disabled={isUploading} onChange={handleFileUpload} />
              </label>
              <button
                type="button"
                onClick={() => setIsAddOpen(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Add Product
              </button>
            </div>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-[#8A879D] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter products by title, SKU, or category..."
              className="w-full pl-9 pr-4 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] focus:bg-white focus:outline-none focus:border-[#15112B]"
            />
          </div>

          {isLoading ? (
            <div className="py-10 text-center text-xs text-[#5B586F] animate-pulse">Loading live products...</div>
          ) : filteredProducts.length === 0 ? (
            <div className="py-12 text-center border-2 border-dashed border-[#E3E4EA] rounded-2xl bg-[#F5F5F8]">
              <ShoppingBag className="w-8 h-8 text-[#8A879D] mx-auto mb-2" />
              <p className="text-xs font-semibold text-[#15112B]">No products in catalog yet</p>
              <p className="text-[11px] text-[#5B586F] mt-1">
                Sync from Shopify/WooCommerce above, upload the Sample CSV, or add a product manually.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[#E3E4EA] border border-[#E3E4EA] rounded-2xl overflow-hidden">
              {filteredProducts.map((prod) => (
                <div key={prod.id} className="p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 hover:bg-[#F5F5F8]/70 transition">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-14 h-14 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA] overflow-hidden flex items-center justify-center shrink-0">
                      {prod.image_url ? (
                        <img src={prod.image_url} alt={prod.title} className="w-full h-full object-cover" />
                      ) : (
                        <ShoppingBag className="w-5 h-5 text-[#8A879D]" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-semibold text-[#15112B] truncate">{prod.title}</span>
                        {prod.sku && (
                          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-[#F5F5F8] border border-[#E3E4EA] text-[#5B586F]">
                            {prod.sku}
                          </span>
                        )}
                        <span className="text-[10px] uppercase font-mono px-2 py-0.5 rounded bg-[#FFF6F3] text-[#FF6B4A]">
                          {prod.source_platform || 'manual'}
                        </span>
                      </div>
                      <div className="text-xs text-[#5B586F] mt-0.5 flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-[#15112B]">
                          {prod.currency || '₹'}
                          {Number(prod.price || 0).toLocaleString()}
                        </span>
                        {prod.compare_at_price && prod.compare_at_price > prod.price && (
                          <span className="line-through text-[#8A879D]">
                            {prod.currency || '₹'}
                            {Number(prod.compare_at_price).toLocaleString()}
                          </span>
                        )}
                        {prod.category && <span>&bull; {prod.category}</span>}
                        {prod.variants && prod.variants.length > 0 && (
                          <span>&bull; {prod.variants.length} variants</span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 self-end sm:self-center">
                    <button
                      type="button"
                      onClick={() => handleToggleStock(prod)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                        prod.in_stock
                          ? 'bg-[#EAF6EE] text-[#178A5B] border-[#B8E3CA] hover:bg-[#daf0e2]'
                          : 'bg-red-50 text-red-600 border-red-200 hover:bg-red-100'
                      }`}
                      title="Click to toggle live stock status"
                    >
                      {prod.in_stock
                        ? (prod.stock_accuracy === 'boolean_only'
                            ? 'Available'
                            : `In Stock${prod.inventory_quantity != null ? ` (${prod.inventory_quantity})` : ''}`)
                        : (prod.stock_accuracy === 'boolean_only' ? 'Unavailable' : 'Out of Stock')}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteProduct(prod.id)}
                      className="p-2 rounded-xl text-[#5B586F] hover:text-red-600 hover:bg-red-50 transition cursor-pointer"
                      title="Delete product"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#E3E4EA] text-xs">
              <span className="text-[#5B586F]">
                Showing {((page - 1) * PAGE_SIZE + 1).toLocaleString()}–{Math.min(page * PAGE_SIZE, totalProducts).toLocaleString()} of {totalProducts.toLocaleString()} products
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-3.5 py-1.5 rounded-xl border border-[#E3E4EA] bg-white font-semibold text-[#15112B] hover:bg-[#F5F5F8] transition cursor-pointer disabled:opacity-40"
                >
                  Previous
                </button>
                <span className="font-mono text-[#5B586F] px-2">
                  Page {page} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="px-3.5 py-1.5 rounded-xl border border-[#E3E4EA] bg-white font-semibold text-[#15112B] hover:bg-[#F5F5F8] transition cursor-pointer disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Add Product Modal */}
      <Modal isOpen={isAddOpen} onClose={() => setIsAddOpen(false)} title="Add Live Catalog Product">
        <form onSubmit={handleAddProduct} className="space-y-3.5 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2 sm:col-span-1">
              <label className="block font-semibold text-[#15112B] mb-1">Product Title *</label>
              <input
                type="text"
                required
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="e.g. HYPERMAX"
                className="w-full px-3 py-2 rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] focus:bg-white focus:outline-none focus:border-[#15112B]"
              />
            </div>
            <div className="col-span-2 sm:col-span-1">
              <label className="block font-semibold text-[#15112B] mb-1">SKU</label>
              <input
                type="text"
                value={newSku}
                onChange={(e) => setNewSku(e.target.value)}
                placeholder="e.g. SHOE-HYP-01"
                className="w-full px-3 py-2 rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] focus:bg-white focus:outline-none focus:border-[#15112B] font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block font-semibold text-[#15112B] mb-1">Price ({currency}) *</label>
              <input
                type="number"
                required
                min="0"
                step="0.01"
                value={newPrice}
                onChange={(e) => setNewPrice(e.target.value)}
                placeholder="3699"
                className="w-full px-3 py-2 rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] focus:bg-white focus:outline-none focus:border-[#15112B]"
              />
            </div>
            <div>
              <label className="block font-semibold text-[#15112B] mb-1">MRP / Compare At</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={newCompareAt}
                onChange={(e) => setNewCompareAt(e.target.value)}
                placeholder="4999"
                className="w-full px-3 py-2 rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] focus:bg-white focus:outline-none focus:border-[#15112B]"
              />
            </div>
            <div>
              <label className="block font-semibold text-[#15112B] mb-1">Stock Qty</label>
              <input
                type="number"
                min="0"
                value={newQty}
                onChange={(e) => setNewQty(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] focus:bg-white focus:outline-none focus:border-[#15112B]"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-[#15112B] mb-1">Category</label>
              <input
                type="text"
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)}
                placeholder="e.g. Chunky Sneakers"
                className="w-full px-3 py-2 rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] focus:bg-white focus:outline-none focus:border-[#15112B]"
              />
            </div>
            <div>
              <label className="block font-semibold text-[#15112B] mb-1">Variants (comma-separated)</label>
              <input
                type="text"
                value={newVariantsText}
                onChange={(e) => setNewVariantsText(e.target.value)}
                placeholder="UK 7, UK 8, UK 9"
                className="w-full px-3 py-2 rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] focus:bg-white focus:outline-none focus:border-[#15112B]"
              />
            </div>
          </div>

          <div>
            <label className="block font-semibold text-[#15112B] mb-1">Image URL</label>
            <input
              type="url"
              value={newImageUrl}
              onChange={(e) => setNewImageUrl(e.target.value)}
              placeholder="https://..."
              className="w-full px-3 py-2 rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] focus:bg-white focus:outline-none focus:border-[#15112B]"
            />
          </div>

          <div>
            <label className="block font-semibold text-[#15112B] mb-1">Short Description</label>
            <textarea
              rows={2}
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="Breathable mesh upper, cushioned EVA midsole, grippy rubber outsole..."
              className="w-full px-3 py-2 rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] focus:bg-white focus:outline-none focus:border-[#15112B]"
            />
          </div>

          <label className="flex items-center gap-2 font-semibold text-[#15112B] cursor-pointer">
            <input
              type="checkbox"
              checked={newInStock}
              onChange={(e) => setNewInStock(e.target.checked)}
            />
            Currently In Stock
          </label>

          <div className="pt-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setIsAddOpen(false)}
              className="px-4 py-2 rounded-xl border border-[#E3E4EA] bg-white font-semibold cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isAddingProd}
              className="px-5 py-2 rounded-xl bg-[#15112B] text-white font-semibold cursor-pointer disabled:opacity-50"
            >
              {isAddingProd ? 'Saving...' : 'Save Product'}
            </button>
          </div>
        </form>
      </Modal>
    </Layout>
  );
};
