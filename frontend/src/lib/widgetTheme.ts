export type WidgetThemePresetId =
  | 'midnight_coral'
  | 'minimal_light'
  | 'obsidian_dark'
  | 'ocean_glass'
  | 'warm_sand'
  | 'botanical'
  | 'custom';

export type WidgetFontStyle =
  | 'modern'
  | 'inter'
  | 'jakarta'
  | 'editorial'
  | 'playful'
  | 'tech';

export interface WidgetFontOption {
  id: WidgetFontStyle;
  label: string;
  sample: string;
  family: string;
  googleSpec: string;
}

export const WIDGET_FONT_OPTIONS: WidgetFontOption[] = [
  {
    id: 'modern',
    label: 'Outfit',
    sample: 'Modern Sans',
    family: "'Outfit', ui-sans-serif, system-ui, sans-serif",
    googleSpec: 'Outfit:wght@400;500;600;700',
  },
  {
    id: 'inter',
    label: 'Inter',
    sample: 'Clean SaaS',
    family: "'Inter', ui-sans-serif, system-ui, sans-serif",
    googleSpec: 'Inter:wght@400;500;600;700',
  },
  {
    id: 'jakarta',
    label: 'Jakarta',
    sample: 'Warm Rounded',
    family: "'Plus Jakarta Sans', ui-sans-serif, system-ui, sans-serif",
    googleSpec: 'Plus+Jakarta+Sans:wght@400;500;600;700',
  },
  {
    id: 'editorial',
    label: 'Lora',
    sample: 'Editorial Serif',
    family: "'Lora', Georgia, 'Iowan Old Style', serif",
    googleSpec: 'Lora:wght@400;500;600;700',
  },
  {
    id: 'playful',
    label: 'Space',
    sample: 'Bold Geometric',
    family: "'Space Grotesk', ui-sans-serif, system-ui, sans-serif",
    googleSpec: 'Space+Grotesk:wght@400;500;600;700',
  },
  {
    id: 'tech',
    label: 'JetBrains',
    sample: 'Tech Mono',
    family: "'JetBrains Mono', ui-monospace, SFMono-Regular, monospace",
    googleSpec: 'JetBrains+Mono:wght@400;500;600;700',
  },
];

const _FONT_ID_SET = new Set<string>(WIDGET_FONT_OPTIONS.map((f) => f.id));

export function getFontOption(fontStyle?: string | null): WidgetFontOption {
  return WIDGET_FONT_OPTIONS.find((f) => f.id === fontStyle) || WIDGET_FONT_OPTIONS[0];
}

export function ensureFontLoaded(fontStyle?: WidgetFontStyle | string | null): void {
  if (typeof document === 'undefined') return;
  const opt = getFontOption(fontStyle);
  const linkId = `ragentric-gfont-${opt.id}`;
  if (document.getElementById(linkId)) return;
  const link = document.createElement('link');
  link.id = linkId;
  link.rel = 'stylesheet';
  link.href = `https://fonts.googleapis.com/css2?family=${opt.googleSpec}&display=swap`;
  document.head.appendChild(link);
}

export function ensureAllFontsLoaded(): void {
  WIDGET_FONT_OPTIONS.forEach((f) => ensureFontLoaded(f.id));
}

export type WidgetLayoutStyle = 'classic' | 'concierge';

export interface WidgetTheme {
  preset: WidgetThemePresetId;
  layout_style: WidgetLayoutStyle;
  primary_color: string;
  accent_color: string;
  surface_mode: 'light' | 'dark';
  corner_style: 'sharp' | 'rounded' | 'pill';
  font_style: WidgetFontStyle;
  header_style: 'gradient' | 'solid' | 'minimal';
  launcher_style: 'circle' | 'pill';
  launcher_label: string;
  position: 'bottom-right' | 'bottom-left';
  nudge_message: string;
  tagline: string;
  starter_prompts: string[];
  qr_cta: string;
  show_ai_disclaimer: boolean;
  require_terms: boolean;
  terms_url: string;
  terms_label: string;
}

export interface WidgetThemePreset {
  id: Exclude<WidgetThemePresetId, 'custom'>;
  name: string;
  vibe: string;
  theme: Omit<
    WidgetTheme,
    'layout_style' | 'nudge_message' | 'tagline' | 'starter_prompts' | 'qr_cta' | 'show_ai_disclaimer' | 'require_terms' | 'terms_url' | 'terms_label'
  >;
}

export const DEFAULT_WIDGET_THEME: WidgetTheme = {
  preset: 'midnight_coral',
  layout_style: 'classic',
  primary_color: '#15112B',
  accent_color: '#FF6B4A',
  surface_mode: 'light',
  corner_style: 'rounded',
  font_style: 'modern',
  header_style: 'gradient',
  launcher_style: 'pill',
  launcher_label: 'Chat with us',
  position: 'bottom-right',
  nudge_message: 'Hi! Have a question? Ask us anything.',
  tagline: '',
  starter_prompts: [],
  qr_cta: 'Scan to chat with us',
  show_ai_disclaimer: false,
  require_terms: false,
  terms_url: '',
  terms_label: '',
};

export const WIDGET_THEME_PRESETS: WidgetThemePreset[] = [
  {
    id: 'midnight_coral',
    name: 'Midnight Coral',
    vibe: 'Bold & modern',
    theme: {
      preset: 'midnight_coral',
      primary_color: '#15112B',
      accent_color: '#FF6B4A',
      surface_mode: 'light',
      corner_style: 'rounded',
      font_style: 'modern',
      header_style: 'gradient',
      launcher_style: 'pill',
      launcher_label: 'Chat with us',
      position: 'bottom-right',
    },
  },
  {
    id: 'minimal_light',
    name: 'Minimal Light',
    vibe: 'Editorial luxury',
    theme: {
      preset: 'minimal_light',
      primary_color: '#18181B',
      accent_color: '#52525B',
      surface_mode: 'light',
      corner_style: 'sharp',
      font_style: 'editorial',
      header_style: 'minimal',
      launcher_style: 'pill',
      launcher_label: 'Ask us',
      position: 'bottom-right',
    },
  },
  {
    id: 'obsidian_dark',
    name: 'Obsidian Dark',
    vibe: 'Sleek & electric',
    theme: {
      preset: 'obsidian_dark',
      primary_color: '#0F172A',
      accent_color: '#38BDF8',
      surface_mode: 'dark',
      corner_style: 'rounded',
      font_style: 'tech',
      header_style: 'gradient',
      launcher_style: 'pill',
      launcher_label: 'AI Concierge',
      position: 'bottom-right',
    },
  },
  {
    id: 'ocean_glass',
    name: 'Ocean Glass',
    vibe: 'Fresh & airy',
    theme: {
      preset: 'ocean_glass',
      primary_color: '#0C4A6E',
      accent_color: '#14B8A6',
      surface_mode: 'light',
      corner_style: 'pill',
      font_style: 'modern',
      header_style: 'gradient',
      launcher_style: 'pill',
      launcher_label: 'Need help?',
      position: 'bottom-right',
    },
  },
  {
    id: 'warm_sand',
    name: 'Warm Sand',
    vibe: 'Artisan & cozy',
    theme: {
      preset: 'warm_sand',
      primary_color: '#3F2E21',
      accent_color: '#C67D4B',
      surface_mode: 'light',
      corner_style: 'rounded',
      font_style: 'editorial',
      header_style: 'solid',
      launcher_style: 'circle',
      launcher_label: 'Chat',
      position: 'bottom-right',
    },
  },
  {
    id: 'botanical',
    name: 'Botanical',
    vibe: 'Calm & organic',
    theme: {
      preset: 'botanical',
      primary_color: '#1A3C34',
      accent_color: '#40916C',
      surface_mode: 'light',
      corner_style: 'rounded',
      font_style: 'editorial',
      header_style: 'gradient',
      launcher_style: 'pill',
      launcher_label: 'Ask our guide',
      position: 'bottom-right',
    },
  },
];

const HEX6_RE = /^#[0-9a-fA-F]{6}$/;
const HEX3_RE = /^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/;
const LOGO_RE = /^(https?:\/\/[^\s<>"']+|data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=]+)$/i;
const COVER_RE = /^(https?:\/\/[^\s<>"']+|data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+)$/i;

export function normalizeHex(raw: string | undefined | null, fallback: string): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  const m3 = HEX3_RE.exec(trimmed);
  if (m3) {
    return `#${m3[1]}${m3[1]}${m3[2]}${m3[2]}${m3[3]}${m3[3]}`.toUpperCase();
  }
  return HEX6_RE.test(trimmed) ? trimmed.toUpperCase() : fallback;
}

export function safeLogoUrl(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512_000) return null;
  return LOGO_RE.test(trimmed) ? trimmed : null;
}

export function safeCoverPhotoUrl(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1_200_000) return null;
  return COVER_RE.test(trimmed) ? trimmed : null;
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = normalizeHex(hex, '#15112B').slice(1);
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

export function hexToRgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function mixHex(hexA: string, hexB: string, ratio: number): string {
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  const t = Math.max(0, Math.min(1, ratio));
  const r = Math.round(r1 + (r2 - r1) * t);
  const g = Math.round(g1 + (g2 - g1) * t);
  const b = Math.round(b1 + (b2 - b1) * t);
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

function relativeLuminance(hex: string): number {
  const channels = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

export function getContrastInk(bgHex: string): '#15112B' | '#FFFFFF' {
  return relativeLuminance(bgHex) > 0.42 ? '#15112B' : '#FFFFFF';
}

export function safeHttpUrl(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 300) return null;
  return /^https?:\/\/[^\s<>"']+$/i.test(trimmed) ? trimmed : null;
}

export function normalizeWidgetTheme(raw?: Partial<WidgetTheme> | null): WidgetTheme {
  const src = raw && typeof raw === 'object' ? raw : {};
  const validPresets: WidgetThemePresetId[] = [
    'midnight_coral',
    'minimal_light',
    'obsidian_dark',
    'ocean_glass',
    'warm_sand',
    'botanical',
    'custom',
  ];
  const preset = validPresets.includes(src.preset as WidgetThemePresetId)
    ? (src.preset as WidgetThemePresetId)
    : DEFAULT_WIDGET_THEME.preset;
  return {
    preset,
    layout_style: src.layout_style === 'concierge' ? 'concierge' : 'classic',
    primary_color: normalizeHex(src.primary_color, DEFAULT_WIDGET_THEME.primary_color),
    accent_color: normalizeHex(src.accent_color, DEFAULT_WIDGET_THEME.accent_color),
    surface_mode: src.surface_mode === 'dark' ? 'dark' : 'light',
    corner_style:
      src.corner_style === 'sharp' || src.corner_style === 'pill' ? src.corner_style : 'rounded',
    font_style: _FONT_ID_SET.has(src.font_style as string)
      ? (src.font_style as WidgetFontStyle)
      : 'modern',
    header_style:
      src.header_style === 'solid' || src.header_style === 'minimal' ? src.header_style : 'gradient',
    launcher_style: src.launcher_style === 'circle' ? 'circle' : 'pill',
    launcher_label: (src.launcher_label || '').trim().slice(0, 24) || DEFAULT_WIDGET_THEME.launcher_label,
    position: src.position === 'bottom-left' ? 'bottom-left' : 'bottom-right',
    nudge_message: typeof src.nudge_message === 'string' ? src.nudge_message.trim().slice(0, 90) : '',
    tagline: typeof src.tagline === 'string' ? src.tagline.trim().slice(0, 120) : '',
    starter_prompts: Array.isArray(src.starter_prompts)
      ? src.starter_prompts
          .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
          .map((p) => p.trim().slice(0, 60))
          .slice(0, 4)
      : [],
    qr_cta: (src.qr_cta || '').trim().slice(0, 40) || DEFAULT_WIDGET_THEME.qr_cta,
    show_ai_disclaimer: Boolean(src.show_ai_disclaimer),
    require_terms: Boolean(src.require_terms),
    terms_url: safeHttpUrl(src.terms_url) || '',
    terms_label: typeof src.terms_label === 'string' ? src.terms_label.trim().slice(0, 160) : '',
  };
}

export interface ComputedThemeTokens {
  isDark: boolean;
  isConcierge: boolean;
  primary: string;
  accent: string;
  onPrimary: string;
  onAccent: string;
  conciergeBorder: string;
  conciergeFill: string;
  conciergeTint: string;
  headerBg: string;
  headerText: string;
  headerSubText: string;
  headerBorder: string;
  headerBtnBg: string;
  headerBtnBorder: string;
  pageBg: string;
  shellBg: string;
  bodyBg: string;
  cardBg: string;
  cardBorder: string;
  mutedBg: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  shellRadius: number;
  cardRadius: number;
  bubbleRadius: number;
  inputRadius: number;
  btnRadius: number;
  bodyFont: string;
  headingFont: string;
}

export function computeThemeTokens(rawTheme?: Partial<WidgetTheme> | null): ComputedThemeTokens {
  const t = normalizeWidgetTheme(rawTheme);
  const isDark = t.surface_mode === 'dark';
  const isConcierge = t.layout_style === 'concierge';
  const primary = t.primary_color;
  const accent = t.accent_color;
  const onPrimary = getContrastInk(primary);
  const onAccent = getContrastInk(accent);

  // Auto-darken very light brand colors in light Concierge mode so hairline bubble borders stay crisp
  const rawTint =
    !isDark && relativeLuminance(primary) > 0.72
      ? relativeLuminance(accent) <= 0.72
        ? accent
        : '#334155'
      : isDark && relativeLuminance(primary) < 0.08
      ? relativeLuminance(accent) >= 0.12
        ? accent
        : '#94A3B8'
      : primary;
  const conciergeBorder = isDark ? hexToRgba(rawTint, 0.42) : hexToRgba(rawTint, 0.28);
  const conciergeFill = isDark ? hexToRgba(rawTint, 0.09) : hexToRgba(rawTint, 0.03);

  const gradEnd = mixHex(primary, accent, 0.42);
  let headerBg = primary;
  let headerText: string = onPrimary;
  let headerSubText = onPrimary === '#FFFFFF' ? 'rgba(255,255,255,0.78)' : 'rgba(21,17,43,0.70)';
  let headerBorder = 'transparent';
  let headerBtnBg = onPrimary === '#FFFFFF' ? 'rgba(255,255,255,0.16)' : 'rgba(21,17,43,0.08)';
  let headerBtnBorder = onPrimary === '#FFFFFF' ? 'rgba(255,255,255,0.28)' : 'rgba(21,17,43,0.16)';

  if (isConcierge || t.header_style === 'minimal') {
    headerBg = isDark ? '#111827' : '#FFFFFF';
    headerText = isDark ? '#F8FAFC' : '#15112B';
    headerSubText = isDark ? '#94A3B8' : '#64748B';
    headerBorder = isDark ? 'rgba(255,255,255,0.10)' : '#E5E7EB';
    headerBtnBg = isDark ? 'rgba(255,255,255,0.08)' : '#F4F4F5';
    headerBtnBorder = isDark ? 'rgba(255,255,255,0.14)' : '#E4E4E7';
  } else if (t.header_style === 'gradient') {
    headerBg = `linear-gradient(135deg, ${primary} 0%, ${gradEnd} 100%)`;
  }

  const pageBg = isConcierge
    ? isDark
      ? '#090D16'
      : '#F5F6F8'
    : isDark
    ? `radial-gradient(circle at 15% 15%, ${hexToRgba(accent, 0.22)}, transparent 45%), radial-gradient(circle at 85% 85%, ${hexToRgba(primary, 0.45)}, transparent 50%), #070A12`
    : `radial-gradient(circle at 12% 14%, ${hexToRgba(accent, 0.14)}, transparent 42%), radial-gradient(circle at 88% 82%, ${hexToRgba(primary, 0.10)}, transparent 45%), #F4F5F9`;

  const shellRadius = isConcierge
    ? t.corner_style === 'sharp' ? 6 : 12
    : t.corner_style === 'sharp' ? 10 : t.corner_style === 'pill' ? 30 : 24;
  const cardRadius = isConcierge
    ? t.corner_style === 'sharp' ? 6 : 10
    : t.corner_style === 'sharp' ? 8 : t.corner_style === 'pill' ? 22 : 16;
  const bubbleRadius = isConcierge
    ? t.corner_style === 'sharp' ? 6 : 10
    : t.corner_style === 'sharp' ? 8 : t.corner_style === 'pill' ? 22 : 18;
  const inputRadius = isConcierge
    ? t.corner_style === 'sharp' ? 6 : 12
    : t.corner_style === 'sharp' ? 8 : 999;
  const btnRadius = isConcierge
    ? t.corner_style === 'sharp' ? 6 : 8
    : t.corner_style === 'sharp' ? 6 : t.corner_style === 'pill' ? 999 : 12;

  const fontOpt = getFontOption(t.font_style);
  const bodyFont = fontOpt.family;
  const headingFont = fontOpt.family;

  return {
    isDark,
    isConcierge,
    primary,
    accent,
    onPrimary,
    onAccent,
    conciergeBorder,
    conciergeFill,
    conciergeTint: rawTint,
    headerBg,
    headerText,
    headerSubText,
    headerBorder,
    headerBtnBg,
    headerBtnBorder,
    pageBg,
    shellBg: isDark ? '#0B1120' : '#FFFFFF',
    bodyBg: isConcierge ? (isDark ? '#0B1120' : '#FFFFFF') : isDark ? '#0F172A' : '#F8F9FC',
    cardBg: isDark ? '#162033' : '#FFFFFF',
    cardBorder: isDark ? 'rgba(255,255,255,0.10)' : '#E5E7EB',
    mutedBg: isDark ? 'rgba(255,255,255,0.06)' : '#F3F4F6',
    textPrimary: isDark ? '#F8FAFC' : '#15112B',
    textSecondary: isDark ? '#CBD5E1' : '#475569',
    textMuted: isDark ? '#94A3B8' : '#7C7A8F',
    shellRadius,
    cardRadius,
    bubbleRadius,
    inputRadius,
    btnRadius,
    bodyFont,
    headingFont,
  };
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

export async function renderBrandedQrPoster(opts: {
  qrDataUrl: string;
  agentName: string;
  tagline?: string;
  cta?: string;
  theme: WidgetTheme;
  showBranding?: boolean;
}): Promise<string> {
  const tokens = computeThemeTokens(opts.theme);
  const w = 720;
  const h = 960;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return opts.qrDataUrl;

  // Poster background gradient
  const bgGrad = ctx.createLinearGradient(0, 0, w, h);
  bgGrad.addColorStop(0, tokens.primary);
  bgGrad.addColorStop(1, mixHex(tokens.primary, tokens.accent, 0.45));
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, w, h);

  // Subtle decorative glow orbs
  const orb = ctx.createRadialGradient(w * 0.85, h * 0.12, 10, w * 0.85, h * 0.12, 260);
  orb.addColorStop(0, hexToRgba(tokens.accent, 0.42));
  orb.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = orb;
  ctx.fillRect(0, 0, w, h);

  // White inner card
  const cardX = 56;
  const cardY = 176;
  const cardW = w - cardX * 2;
  const cardH = 684;
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.22)';
  ctx.shadowBlur = 40;
  ctx.shadowOffsetY = 18;
  ctx.fillStyle = '#FFFFFF';
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 36);
  ctx.fill();
  ctx.restore();

  // Header badge + agent name
  const ink = getContrastInk(tokens.primary);
  ctx.textAlign = 'center';
  ctx.fillStyle = ink;
  ctx.font = '700 38px "Outfit", system-ui, -apple-system, sans-serif';
  const name = (opts.agentName || 'AI Assistant').slice(0, 28);
  ctx.fillText(name, w / 2, 100);

  if (opts.tagline) {
    ctx.fillStyle = ink === '#FFFFFF' ? 'rgba(255,255,255,0.82)' : 'rgba(21,17,43,0.72)';
    ctx.font = '500 20px "Outfit", system-ui, -apple-system, sans-serif';
    ctx.fillText(opts.tagline.slice(0, 48), w / 2, 138);
  }

  // CTA pill at top of white card
  const ctaText = (opts.cta || 'Scan to chat with us').slice(0, 32);
  ctx.font = '700 24px "Outfit", system-ui, -apple-system, sans-serif';
  const pillW = Math.min(cardW - 80, Math.max(260, ctx.measureText(ctaText).width + 64));
  const pillX = (w - pillW) / 2;
  ctx.fillStyle = tokens.accent;
  drawRoundedRect(ctx, pillX, cardY + 48, pillW, 56, 28);
  ctx.fill();
  ctx.fillStyle = tokens.onAccent;
  ctx.fillText(ctaText, w / 2, cardY + 84);

  // QR image
  const img = new Image();
  img.crossOrigin = 'anonymous';
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('QR image failed to load'));
    img.src = opts.qrDataUrl;
  });

  const qrSize = 440;
  const qrX = (w - qrSize) / 2;
  const qrY = cardY + 138;
  ctx.fillStyle = '#F8F9FC';
  drawRoundedRect(ctx, qrX - 20, qrY - 20, qrSize + 40, qrSize + 40, 28);
  ctx.fill();
  ctx.drawImage(img, qrX, qrY, qrSize, qrSize);

  ctx.fillStyle = '#64748B';
  ctx.font = '500 18px "Outfit", system-ui, -apple-system, sans-serif';
  ctx.fillText('Open your phone camera and point here', w / 2, cardY + cardH - 42);

  if (opts.showBranding !== false) {
    ctx.fillStyle = ink === '#FFFFFF' ? 'rgba(255,255,255,0.72)' : 'rgba(21,17,43,0.60)';
    ctx.font = '600 18px "Outfit", system-ui, -apple-system, sans-serif';
    ctx.fillText('Powered by Ragentric', w / 2, h - 42);
  }

  return canvas.toDataURL('image/png');
}
