# Step 9 — Connect ESP32 Hardware to AWS IoT Core (or Local Node.js Server)

You now have **two ready-to-flash options**:

## Option A — Full AWS IoT Core Firmware (`cryopulse-esp32.ino`)
Matches the CryoPulse proposal end to end: MQTT over TLS (port `8883`), X.509 certificate authentication, UTC NTP timestamps, and a 60-reading offline buffer that replays with `"buffered": true` on reconnect.

### Setup
1. Install Arduino libraries: **`OneWire`**, **`DallasTemperature`**, **`PubSubClient`**.
2. Copy `firmware/cryopulse-esp32/secrets.h.example` → `firmware/cryopulse-esp32/secrets.h`.
3. Fill in:
   - `WIFI_SSID` / `WIFI_PASSWORD` *(must be 2.4 GHz)*
   - `AWS_IOT_ENDPOINT` *(from Step 6)*
   - Paste the contents of `certs/AmazonRootCA1.pem`, `certs/device-certificate.pem.crt`, and `certs/private.pem.key`
4. Open `cryopulse-esp32.ino` in Arduino IDE, select your ESP32 board + COM port, and click **Upload**.
5. Open Serial Monitor at **`115200`** → confirm:
   - `[WiFi] Connected`
   - `[MQTT] Connected to AWS IoT Core!`
   - `[MQTT SENT] {"deviceId":"shop01", ...}`

> **Demo tip:** Change `PUBLISH_INTERVAL_MS` from `60000` to `10000` (10 s) during your live demo so the dashboard updates rapidly.

---

## Option B — 100% Free Local Wi-Fi Mode (`cryopulse-local-wifi.ino`)
Test your real ESP32 + DS18B20 **right now without AWS**:
1. On your laptop, run `npm run server:local`.
2. Find your laptop's IPv4 address via `ipconfig` (same Wi-Fi network as ESP32).
3. Update `WIFI_SSID`, `WIFI_PASSWORD`, and `SERVER_URL` in `firmware/cryopulse-local-wifi/cryopulse-local-wifi.ino`.
4. Upload and open `http://localhost:3001` in your browser to watch live hardware temperatures arrive!

*(If Windows Firewall blocks port `3001`, allow Node.js on your private Wi-Fi network.)*

---

## Proposal Testing Checklist (Section 13)

| Test | How to Run | Target |
| --- | --- | --- |
| Warm the probe past limit | Hold metal probe tip in hand | Alert within 1 min of delay ending |
| Unplug the device | Pull USB power | Offline alert within ~6 min |
| Disconnect Wi-Fi 15 min | Turn off hotspot / router | Zero buffered readings lost on reconnect |
| Open door briefly | Warm briefly then release | No false alert |
| Compare with reference thermometer | Place both in cold water | Difference within ±1°C |
