/*
 * CryoPulse — Step 9: ESP32 + DS18B20 -> AWS IoT Core (MQTT over TLS 8883)
 *
 * Features:
 *   - Reads DS18B20 probe on GPIO 4 (requires 4.7 kOhm pull-up to 3V3)
 *   - Syncs UTC timestamps via NTP (ISO-8601: 2027-01-10T02:15:00Z)
 *   - Connects to AWS IoT Core with device X.509 certificate
 *   - Offline ring buffer (60 readings): stores readings during Wi-Fi/MQTT outages
 *     and flushes them with "buffered":true on reconnect (no false live alerts)
 *   - Optional door switch (GPIO 18) and mains-detect input (GPIO 34)
 *
 * Required Arduino Libraries:
 *   - OneWire
 *   - DallasTemperature
 *   - PubSubClient (by Nick O'Leary)
 *
 * Before uploading:
 *   Copy secrets.h.example -> secrets.h and fill in Wi-Fi + AWS endpoint + certs.
 */

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <PubSubClient.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <time.h>
#include "secrets.h"

#define ONE_WIRE_BUS 4
#define DOOR_SWITCH_PIN 18
#define MAINS_DETECT_PIN 34

#define ENABLE_DOOR_SWITCH false
#define ENABLE_MAINS_DETECT false

// 60000 ms = 1 reading/minute (set to 10000 for faster demo testing)
const unsigned long PUBLISH_INTERVAL_MS = 60000;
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
WiFiClientSecure net;
PubSubClient mqtt(net);

unsigned long lastReadMs = 0;

void getUtcIso(char* out, size_t outSize) {
  struct tm timeinfo;
  // Return empty string until NTP syncs past year 2020 so the server assigns its real UTC time
  if (getLocalTime(&timeinfo, 200) && (timeinfo.tm_year + 1900) >= 2020) {
    strftime(out, outSize, "%Y-%m-%dT%H:%M:%SZ", &timeinfo);
  } else {
    out[0] = '\0';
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

void bufferReading(const BufferedReading& r) {
  int idx;
  if (bufferCount < MAX_BUFFER) {
    idx = (bufferHead + bufferCount) % MAX_BUFFER;
    bufferCount++;
  } else {
    // Buffer full: overwrite oldest reading and flag overflow for cloud visibility
    idx = bufferHead;
    bufferHead = (bufferHead + 1) % MAX_BUFFER;
    bufferOverflowed = true;
    Serial.println("[BUFFER] FULL — oldest reading dropped (overflow flag set).");
  }
  offlineBuffer[idx] = r;
  Serial.print("[BUFFER] Stored reading offline. Count=");
  Serial.println(bufferCount);
}

bool publishReading(const BufferedReading& r, bool isBuffered) {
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

  bool ok = mqtt.publish(IOT_TOPIC, payload, false);
  if (ok && !isBuffered) {
    bufferOverflowed = false;
  }
  Serial.print(ok ? "[MQTT SENT] " : "[MQTT FAIL] ");
  Serial.println(payload);
  return ok;
}

void ensureWiFi() {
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
    Serial.print("[WiFi] Connected, IP=");
    Serial.println(WiFi.localIP());
    configTime(0, 0, "pool.ntp.org", "time.nist.gov");
  } else {
    Serial.println("[WiFi] Still offline — readings will buffer.");
  }
}

bool ensureMqtt() {
  if (WiFi.status() != WL_CONNECTED) return false;
  if (mqtt.connected()) return true;

  Serial.print("[MQTT] Connecting to ");
  Serial.println(AWS_IOT_ENDPOINT);

  if (mqtt.connect(DEVICE_ID)) {
    Serial.println("[MQTT] Connected to AWS IoT Core!");
    return true;
  }

  Serial.print("[MQTT] Failed, rc=");
  Serial.println(mqtt.state());
  return false;
}

// Non-blocking: publishes at most 1 buffered reading per loop() tick so mqtt.loop() stays healthy
void flushOneBuffered() {
  if (bufferCount == 0 || !mqtt.connected()) return;
  BufferedReading r = offlineBuffer[bufferHead];
  if (publishReading(r, true)) {
    bufferHead = (bufferHead + 1) % MAX_BUFFER;
    bufferCount--;
  }
}

BufferedReading takeReading() {
  BufferedReading r;
  getUtcIso(r.timeIso, sizeof(r.timeIso));
  r.uptimeSec = millis() / 1000UL;

  sensors.requestTemperatures();
  float t = sensors.getTempCByIndex(0);
  r.tempC = t;
  r.sensorOk = (t != DEVICE_DISCONNECTED_C && t != -127.0f && t != 85.0f && t > -55.0f && t < 125.0f);
  r.doorOpen = ENABLE_DOOR_SWITCH ? (digitalRead(DOOR_SWITCH_PIN) == HIGH) : false;
  r.onBattery = ENABLE_MAINS_DETECT ? (digitalRead(MAINS_DETECT_PIN) == LOW) : false;
  r.overflowFlag = bufferOverflowed;
  return r;
}

void setup() {
  Serial.begin(115200);
  delay(500);
  Serial.println("\n=== CryoPulse ESP32 -> AWS IoT Core ===");

  if (ENABLE_DOOR_SWITCH) pinMode(DOOR_SWITCH_PIN, INPUT_PULLUP);
  if (ENABLE_MAINS_DETECT) pinMode(MAINS_DETECT_PIN, INPUT);

  sensors.begin();
  Serial.print("Probes detected: ");
  Serial.println(sensors.getDeviceCount());

  net.setCACert(AWS_CERT_CA);
  net.setCertificate(AWS_CERT_CRT);
  net.setPrivateKey(AWS_CERT_PRIVATE);

  mqtt.setServer(AWS_IOT_ENDPOINT, 8883);
  mqtt.setBufferSize(512);

  ensureWiFi();
  if (ensureMqtt()) {
    Serial.println("Ready to publish readings.");
  }

  // Force first reading right away
  lastReadMs = millis() - PUBLISH_INTERVAL_MS;
}

void loop() {
  if (WiFi.status() == WL_CONNECTED) {
    if (!mqtt.connected()) {
      ensureMqtt();
    } else {
      mqtt.loop();
      flushOneBuffered();
    }
  } else {
    ensureWiFi();
  }

  if (millis() - lastReadMs >= PUBLISH_INTERVAL_MS) {
    lastReadMs = millis();
    BufferedReading r = takeReading();

    if (mqtt.connected()) {
      if (!publishReading(r, false)) {
        bufferReading(r);
      }
    } else {
      bufferReading(r);
    }
  }

  delay(200);
}
