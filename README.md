# IG ↔ WA Bridge Relay

Android Instagram bildirim köprüsü için çift yönlü **Instagram ↔ WhatsApp** sunucusu.

Varsayılan olarak **Sınırsız WhatsApp Web (`WA_MODE=baileys`)** modunda çalışır:
- Meta belirteç (access token) süresi dolmaz.
- 24 saatlik mesaj penceresi ve şablon zorunluluğu yoktur (`aç` yazmak gerekmez).
- Mevcut Android uygulamanızın HTTP/WebSocket uçlarıyla (`/api/forward-to-wa`, `/api/test-wa`, `/ws`) %100 uyumludur.

> Not: `baileys` resmi Meta API'si değildir; kendi ana numaranız yerine mümkünse yedek bir WhatsApp numarası kullanmanız önerilir. Kendi numaranızla kullanıldığında mesajlar **Kendinize Mesaj** sohbetine düşer ve yalnızca bu sohbette yazdığınız mesajlar Instagram'a iletilir (arkadaşlarınıza yazdığınız mesajlar kesinlikle iletilmez).

## Render Üzerinde Kurulum (3 Adım)

1. **Ortam Değişkenleri (Render → Environment):**
   - `NODE_VERSION`: `22`
   - `WA_MODE`: `baileys`
   - `BRIDGE_SECRET`: Android uygulamanızdaki gizli anahtar
   - `ALLOWED_WA_PHONE`: Ülke kodu ile numaranız (örn: `905xxxxxxxxx`)
2. **Eşleştirme (`/pair`):**
   - Render adresinizin sonuna `/pair` ekleyin (örn: `https://<servis>.onrender.com/pair`).
   - `BRIDGE_SECRET` ile giriş yapın.
   - Tek telefondan **8 haneli kod** alın ve **WhatsApp → Ayarlar → Bağlı Cihazlar → Cihaz Bağla → Telefon numarasıyla bağla** ekranına girin (veya ikinci ekrandan QR okutun).
3. **Kalıcı Oturum Yedeği (Önerilir):**
   - Bağlandıktan sonra `/pair` ekranındaki **Oturum Yedeğini Al ve Kopyala** butonuna basın.
   - Kopyalanan metni Render → Environment → `WA_SESSION_B64` değişkenine kaydedin. Böylece sunucu yeniden başlasa bile tekrar kod istemez.

## Sunucuyu Uyanık Tutma (Ücretsiz)

Render ücretsiz planda 15 dakika boşta kalınca uyur. UptimeRobot veya cron-job.org üzerinden `https://<servis>.onrender.com/health` adresine 5–10 dakikada bir `GET` isteği tanımlayabilirsiniz.

## WhatsApp İçi Komutlar

- `/durum`: Aktif mod, WhatsApp ve Android bağlantı durumunu gösterir.
- `/test`: Android uygulamasına ping atıp gecikmeyi ölçer.

## Meta Cloud API Modu (İsteğe Bağlı)

Eski resmi Meta Cloud API moduna dönmek için Render'da `WA_MODE=cloud` yapıp `WA_ACCESS_TOKEN`, `WA_PHONE_NUMBER_ID`, `WA_VERIFY_TOKEN` değişkenlerini doldurmanız yeterlidir.

## Testleri Çalıştırma

```bash
npm install
npm test
```
