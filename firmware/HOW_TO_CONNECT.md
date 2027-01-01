# How to Connect Your Real ESP32 Hardware (When You're Ready)

You do **not** need AWS to test your hardware — connect straight to your laptop's Node.js dashboard first, then switch to AWS later if needed.

---

## 1. Wire the Probe to ESP32 (USB unplugged)
```text
DS18B20 Red    (VCC)  ──► ESP32 3V3
DS18B20 Black  (GND)  ──► ESP32 GND
DS18B20 Yellow (DATA) ──► ESP32 GPIO 4
4.7 kΩ resistor       ──► between GPIO 4 and 3V3
```

---

## 2. Test the Probe Alone First (2 min)
Open [probe-test/probe-test.ino](probe-test/probe-test.ino) in Arduino IDE → Upload → Serial Monitor **`115200`**.
Hold the metal probe tip in your hand and confirm the °C number rises.

---

## 3. Connect ESP32 to Your Node.js Server (Free, Over Wi-Fi)
1. Start the server on your laptop:
   ```powershell
   npm run server:local
   ```
2. Find your laptop's Wi-Fi IPv4 address:
   ```powershell
   ipconfig
   ```
   *(Look for `IPv4 Address`, e.g., `192.168.1.100` — laptop and ESP32 must be on the same 2.4 GHz Wi-Fi or phone hotspot.)*
3. Open [cryopulse-local-wifi/cryopulse-local-wifi.ino](cryopulse-local-wifi/cryopulse-local-wifi.ino) and edit **only these 3 lines**:
   ```cpp
   const char* WIFI_SSID     = "YOUR_WIFI_NAME";
   const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";
   const char* SERVER_URL    = "http://192.168.1.100:3001/readings";
   ```
4. Upload to the ESP32 and open Serial Monitor at **`115200`** → you should see:
   ```text
   [HTTP 200] {"deviceId":"shop01","time":"...","tempC":28.50,...,"simulated":false}
   ```
5. Open **`http://localhost:3001`** in your browser — live readings appear with a green **`HARDWARE`** badge!

*(If you see `[HTTP -1]`, allow Node.js through Windows Firewall on your private Wi-Fi network.)*

---

## 4. Switch to AWS IoT Core Later (Optional)
Once your AWS account (`ap-south-1`) and certs are ready, flash [cryopulse-esp32/cryopulse-esp32.ino](cryopulse-esp32/cryopulse-esp32.ino) with `secrets.h` filled in — same wiring, zero rewiring needed!
