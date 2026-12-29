import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';

const rootEl = document.getElementById('root')!;
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  createRoot(rootEl).render(
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: '#F5F5F8',
        color: '#15112B',
        fontFamily: "'Outfit', system-ui, sans-serif",
        padding: '24px',
      }}
    >
      <div
        style={{
          maxWidth: '460px',
          width: '100%',
          background: '#FFFFFF',
          border: '1px solid #E3E4EA',
          borderRadius: '16px',
          padding: '28px',
          boxShadow: '0 4px 18px rgba(21, 17, 43, 0.06)',
        }}
      >
        <h1 style={{ fontSize: '20px', fontWeight: 700, margin: '0 0 8px' }}>
          Ragentric Configuration Required
        </h1>
        <p style={{ fontSize: '13px', color: '#5B586F', lineHeight: 1.55, margin: 0 }}>
          Missing required environment variables:{' '}
          <code>VITE_SUPABASE_URL</code> and/or <code>VITE_SUPABASE_ANON_KEY</code>.
          Add them in your deployment settings (see <code>frontend/.env.example</code>) and reload.
        </p>
      </div>
    </div>
  );
} else {
  import('./App.tsx').then(({ default: App }) => {
    createRoot(rootEl).render(
      <StrictMode>
        <App />
      </StrictMode>
    );
  });
}
