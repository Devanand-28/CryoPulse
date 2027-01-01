# CryoPulse — Hardware Teammate Handoff Guide

Everything in **AWS (`ap-southeast-2` / Sydney)**, the **Node.js simulator**, the **Lambda backend**, the **HTTP API**, and the **web dashboard** is already built, tested, and live!

Follow these 4 quick steps with the **ESP32 + DS18B20 + 4.7 kΩ resistor**:

---

## 1. Clone the Repository & Install Arduino Tools
```powershell
git clone https://github.com/Devanand-28/CryoPulse.git
cd CryoPulse
```
In **Arduino IDE 2.x**:
1. Add ESP32 board support (`esp32` by Espressif Systems).
2. Install libraries:
   - **`OneWire`**
   - **`DallasTemperature`**
   - **`PubSubClient`** *(by Nick O'Leary)*

---

## 2. Wire the DS18B20 Probe (USB unplugged!)
```text
DS18B20 Red    (VCC)  ──► ESP32 3V3      (do NOT use 5V!)
DS18B20 Black  (GND)  ──► ESP32 GND
DS18B20 Yellow (DATA) ──► ESP32 GPIO 4
4.7 kΩ resistor       ──► between GPIO 4 and 3V3  (REQUIRED)
```

Test first with **`firmware/probe-test/probe-test.ino`** → Serial Monitor **`115200`**:
- Must print `DS18B20 probes detected: 1`
- Hold the metal probe tip in your hand → temperature rises toward ~33–36°C.

---

## 3. Add `secrets.h` & Flash AWS Firmware
1. Get **`firmware/cryopulse-esp32/secrets.h`** securely from Devanand *(private file — **NEVER** upload to GitHub or public chat!)*.
2. Edit only these 2 lines inside `secrets.h`:
   ```cpp
   const char WIFI_SSID[]     = "YOUR_2.4GHZ_WIFI";
   const char WIFI_PASSWORD[] = "YOUR_WIFI_PASSWORD";
   ```
3. Open **`firmware/cryopulse-esp32/cryopulse-esp32.ino`**.
   - *(Tip for fast live demo: set `PUBLISH_INTERVAL_MS = 10000;`)*
4. Upload to the ESP32 and open Serial Monitor at **`115200`**.
5. Confirm:
   ```text
   [WiFi] Connected, IP=...
   [MQTT] Connected to AWS IoT Core!
   [MQTT SENT] {"deviceId":"shop01","time":"...","tempC":...,"simulated":false}
   ```

---

## 4. Verify Live on the Dashboard & Email
- Open the live AWS dashboard:
  **`http://localhost:3001/?api=https://padcs6sjgg.execute-api.ap-southeast-2.amazonaws.com`** *(after running `npm run server:local`)*
- Direct API check:
  **`https://padcs6sjgg.execute-api.ap-southeast-2.amazonaws.com/api/summary`**
- Readings should appear with a green **`HARDWARE`** badge!
- Warm the probe past `8°C` (hold for delay) → check Gmail for the **`CryoPulse HIGH`** alert.
- Unplug the ESP32 → after ~5–6 min, EventBridge sends **`CryoPulse OFFLINE`**.

---

## Quick Troubleshooting
| Symptom | Fix |
| --- | --- |
| `-127.0 C` / `0` probes | Recheck `GPIO 4`, `3V3`, `GND`, and **4.7 kΩ pull-up resistor** |
| `85.0 C` | DS18B20 power-on reset — wait 1 reading cycle |
| Wi-Fi never connects | ESP32 supports **2.4 GHz only** (use phone hotspot set to 2.4 GHz) |
| `[MQTT] Failed, rc=-2` | Check `secrets.h` certificates & hotspot internet access |
