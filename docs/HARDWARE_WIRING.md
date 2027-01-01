# Hardware Wiring & Assembly Guide (ESP32 + DS18B20)

This guide covers the hardware used in **Steps 8–9** after the cloud pipeline is verified with the Node.js simulator.

---

## 1. Parts List

1. **ESP32 development board** (e.g. ESP32-WROOM-32 DevKit v1)
2. **DS18B20 waterproof temperature probe** (3-wire: Red, Black, Yellow)
3. **4.7 kΩ pull-up resistor** (required for OneWire data line stability)
4. **USB data cable** (must support data, not charge-only)
5. **Power bank or battery backup** (keeps measuring through power cuts)
6. **Optional:** Magnetic reed door switch (for door-open tracking)
7. **Optional:** Mains-detect circuit (voltage divider / optocoupler module for power-cut flag)

---

## 2. Core Wiring (Probe → ESP32)

| DS18B20 Wire Color | ESP32 Pin | Notes |
| --- | --- | --- |
| **Red (VCC)** | `3V3` | Power (use 3.3V, **not** 5V/VIN) |
| **Black (GND)** | `GND` | Ground |
| **Yellow (DATA)** | `GPIO 4` | OneWire data pin |

### Pull-Up Resistor (Mandatory)
- Connect the **4.7 kΩ resistor** directly between **`GPIO 4` (Yellow)** and **`3V3` (Red)**.
- Without this resistor, the ESP32 will return `-127.00°C` or fail to detect the probe.

> **Check probe colors:** Most waterproof DS18B20 probes use Red/Black/Yellow, though some batches use Red/Black/Blue or Red/White/Green. Verify your supplier's pinout label before powering on.

---

## 3. Optional Magnetic Door Switch Wiring

- Connect one wire of the reed switch to **`GPIO 18`**, the other to **`GND`**.
- Configure `pinMode(18, INPUT_PULLUP)` in firmware (`HIGH` = open, `LOW` = closed).

---

## 4. Software Needed on Laptop (Step 8)

1. **Arduino IDE** (v2.x)
2. **ESP32 Board Support** (`esp32` by Espressif Systems via Boards Manager)
3. **Arduino Libraries** (via Library Manager):
   - `OneWire`
   - `DallasTemperature`
   - `PubSubClient` (for MQTT in Step 9)
   - `ArduinoJson` (for JSON payloads in Step 9)
4. Serial Monitor baud rate: **`115200`**

---

## 5. Quick Sanity Check (Step 8 Target)

- Upload the test sketch (provided in Step 8).
- Open Serial Monitor at `115200`.
- You should see live °C readings every few seconds.
- Hold the metal probe tip in your hand → reading should rise smoothly toward ~30–35°C.
- If it prints `-127.00°C`: recheck the 4.7 kΩ pull-up resistor, `GPIO 4` wire, and `3V3`/`GND`.
- If it prints `85.00°C`: wait for conversion (power/timing reset value on DS18B20).
