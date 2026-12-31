import 'dotenv/config';
import { loadConfig, getMissingEnvWarnings } from './config.js';
import { createBridgeServer } from './app.js';

const config = loadConfig(process.env);
const missing = getMissingEnvWarnings(config);

if (missing.length > 0) {
  console.warn(
    `[uyarı] Eksik ortam değişkenleri: ${missing.join(', ')}. .env dosyasını veya platform ayarlarını kontrol edin.`
  );
}

const { server, close } = createBridgeServer(config);

server.listen(config.port, () => {
  const modeLabel =
    config.waMode === 'cloud' ? 'Meta Cloud API' : 'Sınırsız WhatsApp Web (Baileys)';
  console.log(`IG <-> WA köprü sunucusu çalışıyor (${modeLabel}): http://0.0.0.0:${config.port}`);
  if (config.waMode === 'baileys') {
    console.log(`Eşleştirme paneli: /pair | Sağlık: /health | WebSocket: /ws`);
  } else {
    console.log(`Sağlık kontrolü: /health | Webhook: /webhook | WebSocket: /ws`);
  }
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    console.log(`${signal} alındı, sunucu kapatılıyor...`);
    await close();
    process.exit(0);
  });
}
