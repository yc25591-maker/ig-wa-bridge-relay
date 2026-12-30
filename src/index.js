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
  console.log(`IG <-> WA köprü sunucusu çalışıyor: http://0.0.0.0:${config.port}`);
  console.log(`Sağlık kontrolü: /health | Webhook: /webhook | WebSocket: /ws`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    console.log(`${signal} alındı, sunucu kapatılıyor...`);
    await close();
    process.exit(0);
  });
}
