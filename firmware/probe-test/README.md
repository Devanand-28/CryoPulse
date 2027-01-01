# Step 8 — ESP32 + DS18B20 Hardware Bench Test

Complete this **before** connecting the ESP32 to Wi-Fi or AWS so you know your wiring and probe work cleanly.

---

## 1. Wiring (Unplug USB first!)

| DS18B20 Wire | ESP32 Pin |
| --- | --- |
| **Red** (VCC) | `3V3` *(do NOT use 5V/VIN)* |
| **Black** (GND) | `GND` |
| **Yellow** (DATA) | `GPIO 4` |

**Mandatory resistor:** connect a **4.7 kΩ resistor** between **`GPIO 4`** and **`3V3`**.

*(Optional magnetic door switch: wire between `GPIO 18` and `GND`, and change `ENABLE_DOOR_SWITCH` to `true` in `probe-test.ino`.)*

---

## 2. Arduino IDE Setup

1. Install **Arduino IDE 2.x**.
2. Open **File → Preferences**, add to *Additional Boards Manager URLs*:
   `https://espressif.github.io/arduino-esp32/package_esp32_index.json`
3. Open **Boards Manager**, search **`esp32`**, install **esp32 by Espressif Systems**.
4. Open **Library Manager**, install:
   - **`OneWire`** (by Jim Studt / Paul Stoffregen)
   - **`DallasTemperature`** (by Miles Burton)

---

## 3. Upload & Verify

1. Connect your ESP32 to your laptop using a **USB data cable** (not a charge-only cable).
2. Open `firmware/probe-test/probe-test.ino`.
3. Select **Board:** `DOIT ESP32 DEVKIT V1` (or your exact ESP32 board) and your **COM Port**.
4. Click **Upload**. *(If it sticks on `Connecting...`, hold the **BOOT** button on the ESP32 for 1–2 seconds.)*
5. Open **Tools → Serial Monitor** and set baud rate to **`115200`**.

### Pass Criteria
- `DS18B20 probes detected: 1`
- Prints a steady room temperature (e.g. `26–32°C` on desk).
- **Warm-the-probe test:** Hold the metal probe tip in your hand — reading climbs smoothly toward ~33–36°C.
- **Ice-water test (optional):** Difference within **±1°C** of a reference thermometer.

---

## 4. Troubleshooting

| Serial Output | Fix |
| --- | --- |
| `Probes detected: 0` or `-127.0 C` | Recheck 4.7 kΩ resistor between `GPIO 4` and `3V3`, wire colors, and GND |
| `85.0 C` | Power-on reset sentinel; wait 1 cycle or check `3V3` power connection |
| Port missing / upload fails | Swap to a USB data cable or install CP210x / CH340 USB driver |
| Garbled text in Serial Monitor | Change baud rate dropdown to **`115200`** |
