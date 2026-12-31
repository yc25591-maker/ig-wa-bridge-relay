/**
 * Renders the single-file, mobile-first Turkish pairing dashboard for /pair and /qr.
 * Security: never embeds BRIDGE_SECRET, QR data, or session backups in HTML.
 * @param {{ waMode?: string }} [options]
 * @returns {string}
 */
export function renderPairPage({ waMode = 'baileys' } = {}) {
  const safeMode = waMode === 'cloud' ? 'cloud' : 'baileys';

  return `<!doctype html>
<html lang="tr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="color-scheme" content="light dark">
  <title>IG ↔ WA Köprü | Sınırsız Bağlantı</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg-light: #f4f6f8;
      --bg-dark: #0f1419;
      --surface-light: #ffffff;
      --surface-dark: #19222b;
      --surface-muted-light: #edf1f5;
      --surface-muted-dark: #22303c;
      --border-light: #cbd5e1;
      --border-dark: #334155;
      --text-light: #0f172a;
      --text-dark: #f1f5f9;
      --muted-light: #475569;
      --muted-dark: #94a3b8;
      --brand-light: #0f766e;
      --brand-dark: #2dd4bf;
      --brand-ink-light: #ffffff;
      --brand-ink-dark: #042f2e;
      --ok-bg-light: #dcfce7;
      --ok-bg-dark: #064e3b;
      --ok-ink-light: #14532d;
      --ok-ink-dark: #a7f3d0;
      --warn-bg-light: #fef3c7;
      --warn-bg-dark: #78350f;
      --warn-ink-light: #78350f;
      --warn-ink-dark: #fde68a;
      --err-bg-light: #fee2e2;
      --err-bg-dark: #7f1d1d;
      --err-ink-light: #7f1d1d;
      --err-ink-dark: #fecaca;
      --focus-light: #0b57d0;
      --focus-dark: #60a5fa;

      --bg: var(--bg-light);
      --surface: var(--surface-light);
      --surface-muted: var(--surface-muted-light);
      --border: var(--border-light);
      --text: var(--text-light);
      --muted: var(--muted-light);
      --brand: var(--brand-light);
      --brand-ink: var(--brand-ink-light);
      --ok-bg: var(--ok-bg-light);
      --ok-ink: var(--ok-ink-light);
      --warn-bg: var(--warn-bg-light);
      --warn-ink: var(--warn-ink-light);
      --err-bg: var(--err-bg-light);
      --err-ink: var(--err-ink-light);
      --focus: var(--focus-light);
      --target-size: 48px;
      --scrollbar-track: #e2e8f0;
      --scrollbar-thumb: #64748b;
    }

    @media (prefers-color-scheme: dark) {
      :root {
        --bg: var(--bg-dark);
        --surface: var(--surface-dark);
        --surface-muted: var(--surface-muted-dark);
        --border: var(--border-dark);
        --text: var(--text-dark);
        --muted: var(--muted-dark);
        --brand: var(--brand-dark);
        --brand-ink: var(--brand-ink-dark);
        --ok-bg: var(--ok-bg-dark);
        --ok-ink: var(--ok-ink-dark);
        --warn-bg: var(--warn-bg-dark);
        --warn-ink: var(--warn-ink-dark);
        --err-bg: var(--err-bg-dark);
        --err-ink: var(--err-ink-dark);
        --focus: var(--focus-dark);
        --scrollbar-track: #1e293b;
        --scrollbar-thumb: #64748b;
      }
    }

    @supports (color: light-dark(white, black)) {
      :root {
        --bg: light-dark(var(--bg-light), var(--bg-dark));
        --surface: light-dark(var(--surface-light), var(--surface-dark));
        --surface-muted: light-dark(var(--surface-muted-light), var(--surface-muted-dark));
        --border: light-dark(var(--border-light), var(--border-dark));
        --text: light-dark(var(--text-light), var(--text-dark));
        --muted: light-dark(var(--muted-light), var(--muted-dark));
        --brand: light-dark(var(--brand-light), var(--brand-dark));
        --brand-ink: light-dark(var(--brand-ink-light), var(--brand-ink-dark));
        --ok-bg: light-dark(var(--ok-bg-light), var(--ok-bg-dark));
        --ok-ink: light-dark(var(--ok-ink-light), var(--ok-ink-dark));
        --warn-bg: light-dark(var(--warn-bg-light), var(--warn-bg-dark));
        --warn-ink: light-dark(var(--warn-ink-light), var(--warn-ink-dark));
        --err-bg: light-dark(var(--err-bg-light), var(--err-bg-dark));
        --err-ink: light-dark(var(--err-ink-light), var(--err-ink-dark));
        --focus: light-dark(var(--focus-light), var(--focus-dark));
        --scrollbar-track: light-dark(#e2e8f0, #1e293b);
        --scrollbar-thumb: light-dark(#64748b, #94a3b8);
      }
    }

    :root {
      accent-color: var(--brand);
      scrollbar-color: var(--scrollbar-thumb) var(--scrollbar-track);
    }

    *, *::before, *::after {
      box-sizing: border-box;
    }

    html {
      scroll-padding-top: max(1rem, env(safe-area-inset-top, 0px));
      scroll-padding-bottom: max(1rem, env(safe-area-inset-bottom, 0px));
    }

    body {
      margin: 0;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      line-height: 1.5;
      background: var(--bg);
      color: var(--text);
      overflow-wrap: break-word;
      padding-top: max(1.25rem, env(safe-area-inset-top, 0px));
      padding-bottom: max(2rem, env(safe-area-inset-bottom, 0px));
      padding-left: max(1rem, env(safe-area-inset-left, 0px));
      padding-right: max(1rem, env(safe-area-inset-right, 0px));
    }

    .container {
      max-inline-size: 38rem;
      margin-inline: auto;
      display: grid;
      gap: 1rem;
    }

    h1, h2, h3 {
      margin: 0;
      line-height: 1.25;
      text-wrap: balance;
    }

    h1 {
      font-size: clamp(1.4rem, 4vw, 1.8rem);
    }

    h2 {
      font-size: 1.15rem;
    }

    p, li {
      margin: 0;
      text-wrap: pretty;
    }

    .muted {
      color: var(--muted);
      font-size: 0.94rem;
    }

    code, textarea {
      overflow-wrap: anywhere;
    }

    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 1rem;
      padding: 1.25rem;
      display: grid;
      gap: 0.9rem;
    }

    .header-card {
      gap: 0.4rem;
    }

    .mode-pill {
      justify-self: start;
      display: inline-flex;
      align-items: center;
      gap: 0.35rem;
      font-size: 0.85rem;
      font-weight: 600;
      padding: 0.3rem 0.7rem;
      border-radius: 999px;
      background: var(--ok-bg);
      color: var(--ok-ink);
    }

    .mode-pill.cloud {
      background: var(--warn-bg);
      color: var(--warn-ink);
    }

    .field {
      display: flex;
      flex-direction: column;
      gap: 0.35rem;
    }

    label {
      font-weight: 600;
      font-size: 0.95rem;
      display: inline-block;
    }

    .input-row {
      display: flex;
      gap: 0.5rem;
      align-items: stretch;
    }

    input[type="text"],
    input[type="password"],
    input[type="tel"],
    textarea {
      inline-size: 100%;
      min-block-size: var(--target-size);
      padding: 0.7rem 0.85rem;
      border: 1.5px solid var(--border);
      border-radius: 0.65rem;
      background: var(--surface);
      color: var(--text);
      font: inherit;
      font-size: max(1rem, 1em);
    }

    textarea {
      min-block-size: 5.5rem;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 0.85rem;
      resize: vertical;
    }

    input:user-invalid {
      border-color: #dc2626;
    }

    button {
      min-block-size: var(--target-size);
      min-inline-size: var(--target-size);
      padding: 0.7rem 1rem;
      border-radius: 0.65rem;
      border: 1.5px solid var(--border);
      background: var(--surface-muted);
      color: var(--text);
      font: inherit;
      font-size: max(1rem, 1em);
      font-weight: 600;
      cursor: pointer;
    }

    button.primary {
      background: var(--brand);
      border-color: var(--brand);
      color: var(--brand-ink);
    }

    button.danger {
      background: var(--err-bg);
      border-color: var(--err-bg);
      color: var(--err-ink);
    }

    button:disabled {
      opacity: 0.65;
      cursor: wait;
    }

    :where(a, button, input, textarea):focus-visible {
      outline: 3px solid var(--focus);
      outline-offset: 2px;
    }

    .icon-toggle {
      flex-shrink: 0;
      font-size: 0.9rem;
      white-space: nowrap;
    }

    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.6rem;
    }

    .actions > button {
      flex: 1 1 11rem;
    }

    .status-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
      gap: 0.6rem;
    }

    .status-item {
      background: var(--surface-muted);
      border-radius: 0.75rem;
      padding: 0.7rem 0.85rem;
      display: grid;
      gap: 0.15rem;
    }

    .status-label {
      font-size: 0.82rem;
      color: var(--muted);
    }

    .status-value {
      font-weight: 700;
      font-size: 0.98rem;
    }

    .status-ok {
      color: var(--ok-ink);
    }

    .status-warn {
      color: var(--warn-ink);
    }

    .status-err {
      color: var(--err-ink);
    }

    .banner {
      border-radius: 0.75rem;
      padding: 0.75rem 0.9rem;
      font-size: 0.93rem;
      font-weight: 500;
      background: var(--surface-muted);
    }

    .banner.ok {
      background: var(--ok-bg);
      color: var(--ok-ink);
    }

    .banner.warn {
      background: var(--warn-bg);
      color: var(--warn-ink);
    }

    .banner.err {
      background: var(--err-bg);
      color: var(--err-ink);
    }

    .code-box {
      display: grid;
      gap: 0.6rem;
      background: var(--surface-muted);
      border: 1.5px dashed var(--brand);
      border-radius: 0.85rem;
      padding: 1rem;
      text-align: center;
    }

    .pair-code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: clamp(1.9rem, 8vw, 2.5rem);
      font-weight: 800;
      letter-spacing: 0.12em;
      user-select: all;
      color: var(--text);
    }

    .qr-wrap {
      display: grid;
      justify-items: center;
      gap: 0.7rem;
      padding: 0.75rem;
      background: var(--surface-muted);
      border-radius: 0.85rem;
    }

    .qr-wrap img {
      max-inline-size: 100%;
      inline-size: 260px;
      block-size: auto;
      border-radius: 0.5rem;
      background: #ffffff;
      padding: 0.4rem;
    }

    ol {
      margin: 0;
      padding-inline-start: 1.25rem;
      display: grid;
      gap: 0.25rem;
      font-size: 0.93rem;
    }

    .hidden {
      display: none !important;
    }

    .visually-hidden {
      position: absolute;
      clip-path: inset(50%);
      overflow: hidden;
      width: 1px;
      height: 1px;
      margin: -1px;
      padding: 0;
      border: 0;
      white-space: nowrap;
    }

    @media (pointer: coarse) {
      input[type="text"],
      input[type="password"],
      input[type="tel"],
      button {
        min-block-size: 52px;
      }
    }
  </style>
</head>
<body>
  <main class="container" data-wa-mode="${safeMode}">
    <header class="card header-card">
      <span class="mode-pill ${safeMode === 'cloud' ? 'cloud' : ''}">
        ${safeMode === 'cloud' ? 'Meta Cloud API Modu' : '∞ Sınırsız WhatsApp Web (Baileys)'}
      </span>
      <h1>IG ↔ WA Köprü Eşleştirme Paneli</h1>
      <p class="muted">
        ${safeMode === 'cloud'
          ? 'Sunucu şu an Meta Cloud API modunda çalışıyor. Belirteç ve 24 saat sınırı olmadan kullanmak için Render ortam değişkenlerinde WA_MODE değerini baileys yapın.'
          : 'Meta belirteci ve 24 saat mesaj penceresi sınırı yok. WhatsApp hesabınızı tek seferde 8 haneli kod veya QR kod ile bağlayın.'}
      </p>
    </header>

    <div id="feedback" class="banner hidden" role="status" aria-live="polite"></div>

    <section id="auth-card" class="card" aria-labelledby="auth-heading">
      <h2 id="auth-heading">Giriş Yap</h2>
      <p class="muted">Render ortam değişkenlerindeki <code>BRIDGE_SECRET</code> anahtarınızı girin.</p>
      <form id="auth-form" method="post" action="/api/wa/status">
        <div class="field">
          <label for="secret-input">BRIDGE_SECRET <span aria-hidden="true">*</span></label>
          <div class="input-row">
            <input
              id="secret-input"
              name="bridgeSecret"
              type="password"
              autocomplete="current-password"
              autocorrect="off"
              autocapitalize="none"
              spellcheck="false"
              enterkeyhint="done"
              aria-describedby="secret-help"
              required
            >
            <button
              id="toggle-secret"
              type="button"
              class="icon-toggle"
              aria-pressed="false"
              aria-label="Gizli anahtarı göster"
            >Göster</button>
          </div>
          <span id="secret-help" class="muted">Anahtar sadece bu tarayıcı sekmesinde saklanır.</span>
        </div>
        <div class="actions" style="margin-block-start: 0.9rem;">
          <button id="auth-submit" type="submit" class="primary">Paneli Aç</button>
        </div>
      </form>
    </section>

    <div id="dashboard" class="hidden" style="display: grid; gap: 1rem;">
      <section class="card" aria-labelledby="status-heading">
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
          <h2 id="status-heading">Canlı Bağlantı Durumu</h2>
          <button id="sign-out-token" type="button">Anahtarı Değiştir</button>
        </div>
        <div class="status-grid">
          <div class="status-item">
            <span class="status-label">WhatsApp</span>
            <span id="wa-status-text" class="status-value">Kontrol ediliyor…</span>
          </div>
          <div class="status-item">
            <span class="status-label">Android Uygulama</span>
            <span id="phone-status-text" class="status-value">Kontrol ediliyor…</span>
          </div>
          <div class="status-item">
            <span class="status-label">Bağlı Numara</span>
            <span id="connected-number" class="status-value">—</span>
          </div>
          <div class="status-item">
            <span class="status-label">Mod</span>
            <span id="mode-text" class="status-value">Sınırsız WhatsApp Web</span>
          </div>
        </div>
        <p id="last-error" class="banner err hidden" role="alert"></p>
      </section>

      <section id="pairing-card" class="card ${safeMode === 'cloud' ? 'hidden' : ''}" aria-labelledby="pair-heading">
        <h2 id="pair-heading">1. Tek Telefondan 8 Haneli Kod ile Bağla</h2>
        <p class="muted">Aynı telefondan QR okutamıyorsanız ülke kodlu numaranızı yazıp 8 haneli kod alın.</p>
        <form id="pair-code-form" method="post" action="/api/wa/pair-code">
          <div class="field">
            <label for="phone-input">WhatsApp Numaranız (ülke kodu ile) <span aria-hidden="true">*</span></label>
            <input
              id="phone-input"
              name="phone"
              type="tel"
              inputmode="numeric"
              autocomplete="tel"
              autocorrect="off"
              autocapitalize="none"
              spellcheck="false"
              placeholder="905xxxxxxxxx"
              pattern="[0-9+()\\s\\-]{8,20}"
              aria-describedby="phone-help"
              enterkeyhint="done"
              required
            >
            <span id="phone-help" class="muted">Türkiye için 905 ile başlayan numara (örn: 905551112233).</span>
          </div>
          <div class="actions" style="margin-block-start: 0.9rem;">
            <button id="pair-code-btn" type="submit" class="primary">Eşleştirme Kodu Al</button>
            <button id="reconnect-btn" type="button">Yenile / Yeni Kod</button>
          </div>
        </form>

        <div id="code-result" class="code-box hidden">
          <span class="muted">Eşleştirme Kodunuz</span>
          <div id="pair-code-value" class="pair-code" aria-live="polite"></div>
          <button id="copy-code-btn" type="button" class="primary">Kodu Kopyala</button>
          <ol style="text-align: start;">
            <li><strong>WhatsApp → Ayarlar → Bağlı Cihazlar → Cihaz Bağla</strong> yolunu açın.</li>
            <li>Alttaki <strong>"Telefon numarasıyla bağla"</strong> seçeneğine dokunun.</li>
            <li>Yukarıdaki 8 haneli kodu girin.</li>
          </ol>
        </div>
      </section>

      <section id="qr-card" class="card ${safeMode === 'cloud' ? 'hidden' : ''}" aria-labelledby="qr-heading">
        <h2 id="qr-heading">2. Veya QR Kod ile Bağla</h2>
        <p class="muted">İkinci bir ekranınız varsa WhatsApp kameranızla aşağıdaki QR kodu okutun.</p>
        <div class="qr-wrap">
          <img id="qr-image" class="hidden" alt="WhatsApp Web eşleştirme QR kodu" width="260" height="260">
          <p id="qr-placeholder" class="muted">QR kod hazırlanıyor veya bağlantı zaten açık…</p>
        </div>
      </section>

      <section id="backup-card" class="card ${safeMode === 'cloud' ? 'hidden' : ''}" aria-labelledby="backup-heading">
        <h2 id="backup-heading">Render Kalıcı Oturum Yedeği (WA_SESSION_B64)</h2>
        <p class="muted">
          Ücretsiz Render sunucusu yeniden başladığında tekrar kod istememesi için bağlantı kurulduktan sonra yedeği alıp
          Render → <strong>Environment</strong> → <code>WA_SESSION_B64</code> alanına yapıştırın.
        </p>
        <div class="actions">
          <button id="export-btn" type="button" class="primary">Oturum Yedeğini Al ve Kopyala</button>
        </div>
        <div id="export-result" class="field hidden">
          <label for="export-textarea">WA_SESSION_B64 Değeri</label>
          <textarea id="export-textarea" readonly aria-describedby="export-meta"></textarea>
          <span id="export-meta" class="muted"></span>
        </div>
      </section>

      <section class="card" aria-labelledby="tools-heading">
        <h2 id="tools-heading">Test ve Oturum Yönetimi</h2>
        <div class="actions">
          <button id="test-wa-btn" type="button">WhatsApp Test Mesajı Gönder</button>
          <button id="logout-btn" type="button" class="danger ${safeMode === 'cloud' ? 'hidden' : ''}">Oturumu Kapat / Sıfırla</button>
        </div>
      </section>
    </div>
  </main>

  <script>
    (function () {
      const STORAGE_KEY = 'igwa_bridge_secret';
      const mainEl = document.querySelector('main');
      const waMode = mainEl ? mainEl.dataset.waMode : 'baileys';

      const feedbackEl = document.getElementById('feedback');
      const authCard = document.getElementById('auth-card');
      const authForm = document.getElementById('auth-form');
      const secretInput = document.getElementById('secret-input');
      const toggleSecretBtn = document.getElementById('toggle-secret');
      const authSubmitBtn = document.getElementById('auth-submit');

      const dashboard = document.getElementById('dashboard');
      const signOutTokenBtn = document.getElementById('sign-out-token');
      const waStatusText = document.getElementById('wa-status-text');
      const phoneStatusText = document.getElementById('phone-status-text');
      const connectedNumber = document.getElementById('connected-number');
      const modeText = document.getElementById('mode-text');
      const lastErrorEl = document.getElementById('last-error');

      const pairCodeForm = document.getElementById('pair-code-form');
      const phoneInput = document.getElementById('phone-input');
      const pairCodeBtn = document.getElementById('pair-code-btn');
      const reconnectBtn = document.getElementById('reconnect-btn');
      const codeResult = document.getElementById('code-result');
      const pairCodeValue = document.getElementById('pair-code-value');
      const copyCodeBtn = document.getElementById('copy-code-btn');

      const qrImage = document.getElementById('qr-image');
      const qrPlaceholder = document.getElementById('qr-placeholder');
      const pairingCard = document.getElementById('pairing-card');
      const qrCard = document.getElementById('qr-card');

      const exportBtn = document.getElementById('export-btn');
      const exportResult = document.getElementById('export-result');
      const exportTextarea = document.getElementById('export-textarea');
      const exportMeta = document.getElementById('export-meta');

      const testWaBtn = document.getElementById('test-wa-btn');
      const logoutBtn = document.getElementById('logout-btn');

      let pollTimer = null;
      let phonePrefilled = false;

      // Capture ?token=... into sessionStorage and immediately remove from URL bar
      const params = new URLSearchParams(window.location.search);
      const urlToken = params.get('token');
      if (urlToken) {
        sessionStorage.setItem(STORAGE_KEY, urlToken.trim());
        params.delete('token');
        const nextQuery = params.toString();
        const nextUrl = window.location.pathname + (nextQuery ? '?' + nextQuery : '') + window.location.hash;
        window.history.replaceState({}, '', nextUrl);
      }

      function getToken() {
        return (sessionStorage.getItem(STORAGE_KEY) || '').trim();
      }

      function showFeedback(message, kind) {
        if (!message) {
          feedbackEl.className = 'banner hidden';
          feedbackEl.textContent = '';
          return;
        }
        feedbackEl.textContent = message;
        feedbackEl.className = 'banner ' + (kind || 'ok');
      }

      async function apiFetch(url, options) {
        const token = getToken();
        const headers = Object.assign(
          { Authorization: 'Bearer ' + token },
          (options && options.headers) || {}
        );
        return fetch(url, Object.assign({}, options, { headers }));
      }

      function translateStatus(s) {
        switch (s) {
          case 'open': return { label: '✅ Bağlı', cls: 'status-ok' };
          case 'qr': return { label: '📲 Eşleştirme Bekleniyor', cls: 'status-warn' };
          case 'connecting': return { label: '🔄 Bağlanıyor…', cls: 'status-warn' };
          case 'reconnecting': return { label: '🔄 Yeniden bağlanıyor…', cls: 'status-warn' };
          case 'logged_out': return { label: '❌ Oturum Kapalı', cls: 'status-err' };
          case 'error': return { label: '⚠️ Hata', cls: 'status-err' };
          case 'cloud': return { label: '☁️ Cloud API', cls: 'status-ok' };
          default: return { label: '⏸️ Bağlı Değil', cls: 'status-warn' };
        }
      }

      function stopPolling() {
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
      }

      function showAuth(message) {
        stopPolling();
        dashboard.classList.add('hidden');
        authCard.classList.remove('hidden');
        if (message) {
          showFeedback(message, 'err');
        }
      }

      function showDashboard() {
        authCard.classList.add('hidden');
        dashboard.classList.remove('hidden');
        startPolling();
      }

      async function refreshStatus() {
        if (!getToken()) {
          showAuth();
          return false;
        }

        try {
          const res = await apiFetch('/api/wa/status');
          if (res.status === 401) {
            sessionStorage.removeItem(STORAGE_KEY);
            showAuth('Geçersiz BRIDGE_SECRET anahtarı. Lütfen kontrol edip tekrar deneyin.');
            return false;
          }
          const data = await res.json();
          if (!res.ok || !data.ok) {
            showFeedback(data.error || 'Durum alınamadı.', 'err');
            return false;
          }

          const st = translateStatus(data.status);
          waStatusText.textContent = st.label;
          waStatusText.className = 'status-value ' + st.cls;

          phoneStatusText.textContent = data.phoneConnected ? '✅ Bağlı' : '❌ Bağlı Değil';
          phoneStatusText.className = 'status-value ' + (data.phoneConnected ? 'status-ok' : 'status-warn');

          connectedNumber.textContent = data.connectedPhone || '—';
          modeText.textContent = data.waMode === 'cloud' ? 'Meta Cloud API' : 'Sınırsız WhatsApp Web';

          if (!phonePrefilled && data.allowedWaPhone) {
            phoneInput.value = data.allowedWaPhone;
            phonePrefilled = true;
          }

          if (data.lastError) {
            lastErrorEl.textContent = data.lastError;
            lastErrorEl.classList.remove('hidden');
          } else {
            lastErrorEl.classList.add('hidden');
            lastErrorEl.textContent = '';
          }

          if (waMode !== 'cloud') {
            if (data.connected) {
              pairingCard.classList.add('hidden');
              qrCard.classList.add('hidden');
              codeResult.classList.add('hidden');
              qrImage.classList.add('hidden');
            } else {
              pairingCard.classList.remove('hidden');
              qrCard.classList.remove('hidden');
              if (data.pairingCode) {
                pairCodeValue.textContent = data.pairingCode;
                codeResult.classList.remove('hidden');
              }
              if (data.qrDataUrl) {
                qrImage.src = data.qrDataUrl;
                qrImage.classList.remove('hidden');
                qrPlaceholder.classList.add('hidden');
              } else {
                qrImage.classList.add('hidden');
                qrPlaceholder.classList.remove('hidden');
                qrPlaceholder.textContent =
                  data.status === 'idle' || data.status === 'logged_out'
                    ? 'Yeni QR kod veya 8 haneli kod almak için "Yenile / Yeni Kod" butonuna basın.'
                    : 'QR kod hazırlanıyor…';
              }
            }
          }

          return true;
        } catch (err) {
          showFeedback('Sunucuya ulaşılamadı: ' + (err.message || err), 'err');
          return false;
        }
      }

      function startPolling() {
        stopPolling();
        pollTimer = setInterval(refreshStatus, 2500);
      }

      toggleSecretBtn.addEventListener('click', () => {
        const isHidden = secretInput.type === 'password';
        secretInput.type = isHidden ? 'text' : 'password';
        toggleSecretBtn.setAttribute('aria-pressed', String(isHidden));
        toggleSecretBtn.setAttribute('aria-label', isHidden ? 'Gizli anahtarı gizle' : 'Gizli anahtarı göster');
        toggleSecretBtn.textContent = isHidden ? 'Gizle' : 'Göster';
      });

      authForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const val = secretInput.value.trim();
        if (!val) {
          secretInput.focus();
          return;
        }
        authSubmitBtn.disabled = true;
        showFeedback('');
        sessionStorage.setItem(STORAGE_KEY, val);
        const ok = await refreshStatus();
        authSubmitBtn.disabled = false;
        if (ok) {
          secretInput.value = '';
          showDashboard();
        }
      });

      signOutTokenBtn.addEventListener('click', () => {
        sessionStorage.removeItem(STORAGE_KEY);
        showFeedback('');
        showAuth();
      });

      async function copyText(text, successMsg) {
        try {
          await navigator.clipboard.writeText(text);
          showFeedback(successMsg, 'ok');
        } catch {
          showFeedback('Otomatik kopyalama yapılamadı; metni seçip elle kopyalayın.', 'warn');
        }
      }

      pairCodeForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const rawPhone = phoneInput.value.replace(/\\D/g, '');
        if (rawPhone.length < 8 || rawPhone.length > 15) {
          phoneInput.setAttribute('aria-invalid', 'true');
          showFeedback('Lütfen ülke kodu ile geçerli bir numara girin (örn: 905551112233).', 'err');
          phoneInput.focus();
          return;
        }
        phoneInput.removeAttribute('aria-invalid');
        pairCodeBtn.disabled = true;
        showFeedback('8 haneli eşleştirme kodu isteniyor…', 'warn');

        try {
          const res = await apiFetch('/api/wa/pair-code', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phone: rawPhone }),
          });
          const data = await res.json();
          if (!res.ok || !data.ok) {
            showFeedback(data.error || 'Eşleştirme kodu alınamadı.', 'err');
            return;
          }
          pairCodeValue.textContent = data.code;
          codeResult.classList.remove('hidden');
          showFeedback('Eşleştirme kodunuz hazır! WhatsApp uygulamanıza girin.', 'ok');
        } catch (err) {
          showFeedback('İstek hatası: ' + (err.message || err), 'err');
        } finally {
          pairCodeBtn.disabled = false;
        }
      });

      phoneInput.addEventListener('input', () => {
        phoneInput.removeAttribute('aria-invalid');
      });

      copyCodeBtn.addEventListener('click', () => {
        const raw = (pairCodeValue.textContent || '').replace(/[^A-Z0-9]/g, '');
        if (raw) copyText(raw, 'Eşleştirme kodu kopyalandı: ' + raw);
      });

      reconnectBtn.addEventListener('click', async () => {
        reconnectBtn.disabled = true;
        showFeedback('Bağlantı yenileniyor…', 'warn');
        try {
          const res = await apiFetch('/api/wa/reconnect', { method: 'POST' });
          const data = await res.json();
          if (!res.ok || !data.ok) {
            showFeedback(data.error || 'Yenileme başarısız.', 'err');
          } else {
            showFeedback('Yeni eşleştirme oturumu başlatıldı.', 'ok');
            await refreshStatus();
          }
        } catch (err) {
          showFeedback('Yenileme hatası: ' + (err.message || err), 'err');
        } finally {
          reconnectBtn.disabled = false;
        }
      });

      exportBtn.addEventListener('click', async () => {
        exportBtn.disabled = true;
        showFeedback('Oturum yedeği hazırlanıyor…', 'warn');
        try {
          const res = await apiFetch('/api/wa/session-export');
          const data = await res.json();
          if (!res.ok || !data.ok) {
            showFeedback(data.error || 'Oturum yedeği alınamadı.', 'err');
            return;
          }
          exportTextarea.value = data.sessionB64;
          exportMeta.textContent =
            data.fileCount + ' dosya • ' + Math.round(data.encodedBytes / 1024 * 10) / 10 + ' KB';
          exportResult.classList.remove('hidden');
          await copyText(
            data.sessionB64,
            'Oturum yedeği kopyalandı! Render → Environment → WA_SESSION_B64 alanına yapıştırın.'
          );
        } catch (err) {
          showFeedback('Yedek hatası: ' + (err.message || err), 'err');
        } finally {
          exportBtn.disabled = false;
        }
      });

      testWaBtn.addEventListener('click', async () => {
        testWaBtn.disabled = true;
        showFeedback('Test mesajı gönderiliyor…', 'warn');
        try {
          const res = await apiFetch('/api/test-wa', { method: 'POST' });
          const data = await res.json();
          if (!res.ok || !data.ok) {
            showFeedback(data.errorMessage || data.error || 'Test mesajı gönderilemedi.', 'err');
          } else {
            showFeedback('✅ Test mesajı WhatsApp sohbetinize gönderildi!', 'ok');
          }
        } catch (err) {
          showFeedback('Test hatası: ' + (err.message || err), 'err');
        } finally {
          testWaBtn.disabled = false;
        }
      });

      logoutBtn.addEventListener('click', async () => {
        if (!window.confirm('WhatsApp oturumu kapatılıp sıfırlansın mı?')) return;
        logoutBtn.disabled = true;
        try {
          const res = await apiFetch('/api/wa/logout', { method: 'POST' });
          const data = await res.json();
          if (!res.ok || !data.ok) {
            showFeedback(data.error || 'Oturum kapatılamadı.', 'err');
          } else {
            codeResult.classList.add('hidden');
            exportResult.classList.add('hidden');
            showFeedback('Oturum kapatıldı. Yeniden bağlamak için kod veya QR alabilirsiniz.', 'ok');
            await refreshStatus();
          }
        } catch (err) {
          showFeedback('Çıkış hatası: ' + (err.message || err), 'err');
        } finally {
          logoutBtn.disabled = false;
        }
      });

      if (getToken()) {
        refreshStatus().then((ok) => {
          if (ok) showDashboard();
        });
      }
    })();
  </script>
</body>
</html>`;
}
