/*
 * CryoPulse — ESP32 + DS18B20 -> Local Node.js Server (Wi-Fi, No AWS Needed)
 *
 * Connects your real ESP32 hardware directly to:
 *   npm run server:local  (http://localhost:3001)
 *
 * Hardware Wiring (unplug USB first!):
 *   DS18B20 Red    (VCC)  -> ESP32 3V3
 *   DS18B20 Black  (GND)  -> ESP32 GND
 *   DS18B20 Yellow (DATA) -> ESP32 GPIO 4
 *   4.7 kOhm resistor     -> between GPIO 4 and 3V3 (REQUIRED)
 *
 * Optional:
 *   Magnetic door switch  -> GPIO 18 and GND (set ENABLE_DOOR_SWITCH true)
 *   Mains-detect module   -> GPIO 34 (set ENABLE_MAINS_DETECT true)
 *
 * ONLY EDIT THESE 3 LINES BELOW:
 *   1. WIFI_SSID
 *   2. WIFI_PASSWORD
 *   3. SERVER_URL  (replace 192.168.1.100 with your laptop IPv4 from `ipconfig`)
 *
 * Arduino IDE Libraries required:
 *   - OneWire
 *   - DallasTemperature
 *   (WiFi and HTTPClient are built into ESP32 board support)
 */

#include <WiFi.h>
#include <HTTPClient.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <time.h>

// ===================== EDIT THESE 3 LINES =====================
const char* WIFI_SSID     = "YOUR_WIFI_NAME";        // 2.4 GHz Wi-Fi only
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";
const char* SERVER_URL    = "http://192.168.1.100:3001/readings";
// ==============================================================

const char* DEVICE_ID = "shop01";

#define ONE_WIRE_BUS     4
#define DOOR_SWITCH_PIN  18
#define MAINS_DETECT_PIN 34

#define ENABLE_DOOR_SWITCH  false
#define ENABLE_MAINS_DETECT false

// 10000 ms (10s) for live bench testing; change to 60000 ms (1 min) for real shop use
const unsigned long PUBLISH_INTERVAL_MS = 10000;
const int MAX_BUFFER = 60;

struct BufferedReading {
  char timeIso[25];
  unsigned long uptimeSec;
  float tempC;
  bool sensorOk;
  bool onBattery;
  bool doorOpen;
  bool overflowFlag;
};

BufferedReading offlineBuffer[MAX_BUFFER];
int bufferHead = 0;
int bufferCount = 0;
bool bufferOverflowed = false;

OneWire oneWire(ONE_WIRE_BUS);
DallasTemperature sensors(&oneWire);
unsigned long lastReadMs = 0;

bool isValidTemp(float t) {
  return (t != DEVICE_DISCONNECTED_C && t != -127.0f && t != 85.0f && t > -55.0f && t < 125.0f);
}

void getUtcIso(char* out, size_t outSize) {
  struct tm timeinfo;
  // Return empty string until NTP syncs past year 2020 so the server assigns its real UTC time
  if (getLocalTime(&timeinfo, 200) && (timeinfo.tm_year + 1900) >= 2020) {
    strftime(out, outSize, "%Y-%m-%dT%H:%M:%SZ", &timeinfo);
  } else {
    out[0] = '\0';
  }
}

void connectWiFi() {
  if (WiFi.status() == WL_CONNECTED) return;
  Serial.print("[WiFi] Connecting to ");
  Serial.println(WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 10000) {
    delay(500);
    Serial.print(".");
  }
  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("[WiFi] Connected! ESP32 IP: ");
    Serial.println(WiFi.localIP());
    configTime(0, 0, "pool.ntp.org", "time.nist.gov");
  } else {
    Serial.println("[WiFi] Offline — readings will be buffered in RAM.");
  }
}

void resolveReadingTime(const BufferedReading& r, char* out, size_t outSize) {
  if (r.timeIso[0] != '\0') {
    snprintf(out, outSize, "%s", r.timeIso);
    return;
  }
  // Reconstruct outage time using uptime delta once NTP syncs
  time_t nowSec = time(nullptr);
  if (nowSec > 1577836800) {
    unsigned long currentUp = millis() / 1000UL;
    unsigned long ageSec = (currentUp >= r.uptimeSec) ? (currentUp - r.uptimeSec) : 0;
    time_t estSec = nowSec - (time_t)ageSec;
    struct tm timeinfo;
    gmtime_r(&estSec, &timeinfo);
    strftime(out, outSize, "%Y-%m-%dT%H:%M:%SZ", &timeinfo);
  } else {
    out[0] = '\0';
  }
}

void addToBuffer(const BufferedReading& r) {
  int idx;
  if (bufferCount < MAX_BUFFER) {
    idx = (bufferHead + bufferCount) % MAX_BUFFER;
    bufferCount++;
  } else {
    idx = bufferHead;
    bufferHead = (bufferHead + 1) % MAX_BUFFER;
    bufferOverflowed = true;
    Serial.println("[BUFFER] FULL — oldest reading dropped (overflow flag set).");
  }
  offlineBuffer[idx] = r;
  Serial.print("[BUFFER] Saved offline. Count=");
  Serial.println(bufferCount);
}

bool sendToServer(const BufferedReading& r, bool isBuffered) {
  if (WiFi.status() != WL_CONNECTED) return false;

  char timeOut[25];
  resolveReadingTime(r, timeOut, sizeof(timeOut));

  char payload[320];
  snprintf(
    payload,
    sizeof(payload),
    "{\"deviceId\":\"%s\",\"time\":\"%s\",\"tempC\":%.2f,\"buffered\":%s,\"sensorOk\":%s,\"bufferOverflow\":%s,\"onBattery\":%s,\"doorOpen\":%s,\"simulated\":false}",
    DEVICE_ID,
    timeOut,
    r.tempC,
    isBuffered ? "true" : "false",
    r.sensorOk ? "true" : "false",
    (r.overflowFlag || bufferOverflowed) ? "true" : "false",
    r.onBattery ? "true" : "false",
    r.doorOpen ? "true" : "false"
  );

  HTTPClient http;
  http.begin(SERVER_URL);
  http.setTimeout(5000);
  http.addHeader("Content-Type", "application/json");

  int code = http.POST(payload);
  http.end();

  if (code >= 200 && code < 300 && !isBuffered) {
    bufferOverflowed = false;
  }

  Serial.print("[HTTP ");
  Serial.print(code);
  Serial.print("] ");
  Serial.println(payload);

  return (code >= 200 && code < 300);
}

// Non-blocking: sends at most 1 buffered reading per loop() tick
void flushOneBuffered() {
  if (bufferCount == 0 || WiFi.status() != WL_CONNECTED) return;
  BufferedReading r = offlineBuffer[bufferHead];
  if (sendToServer(r, true)) {
    bufferHead = (bufferHead + 1) % MAX_BUFFER;
    bufferCount--;
  }
}

BufferedReading readSensor() {
  BufferedReading r;
  getUtcIso(r.timeIso, sizeof(r.timeIso));
  r.uptimeSec = millis() / 1000UL;

  sensors.requestTemperatures();
  float t = sensors.getTempCByIndex(0);
  r.tempC = t;
  r.sensorOk = isValidTemp(t);
  r.doorOpen = ENABLE_DOOR_SWITCH ? (digitalRead(DOOR_SWITCH_PIN) == HIGH) : false;
  r.onBattery = ENABLE_MAINS_DETECT ? (digitalRead(MAINS_DETECT_PIN) == LOW) : false;
  r.overflowFlag = bufferOverflowed;

  if (!r.sensorOk) {
    Serial.println("[WARNING] Invalid probe reading (-127 or 85). Check GPIO 4 & 4.7k resistor!");
  }
  return r;
}

void setup() {
  Serial.begin(115200);
  delay(500);
  Serial.println("\n=== CryoPulse Hardware -> Local Node.js Server ===");

  if (ENABLE_DOOR_SWITCH) pinMode(DOOR_SWITCH_PIN, INPUT_PULLUP);
  if (ENABLE_MAINS_DETECT) pinMode(MAINS_DETECT_PIN, INPUT);

  sensors.begin();
  Serial.print("DS18B20 probes detected: ");
  Serial.println(sensors.getDeviceCount());

  connectWiFi();
  Serial.print("Target server: ");
  Serial.println(SERVER_URL);

  // Send first reading right away
  lastReadMs = millis() - PUBLISH_INTERVAL_MS;
}

void loop() {
  if (WiFi.status() != WL_CONNECTED) {
    connectWiFi();
  } else {
    flushOneBuffered();
  }

  if (millis() - lastReadMs >= PUBLISH_INTERVAL_MS) {
    lastReadMs = millis();
    BufferedReading r = readSensor();

    if (WiFi.status() == WL_CONNECTED) {
      if (!sendToServer(r, false)) {
        addToBuffer(r);
      }
    } else {
      addToBuffer(r);
    }
  }

  delay(200);
}
