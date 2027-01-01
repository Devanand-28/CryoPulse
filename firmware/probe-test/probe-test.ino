/*
 * CryoPulse — Step 8: ESP32 + DS18B20 Probe Bench Test
 *
 * Wiring:
 *   DS18B20 Red    (VCC)  -> ESP32 3V3
 *   DS18B20 Black  (GND)  -> ESP32 GND
 *   DS18B20 Yellow (DATA) -> ESP32 GPIO 4
 *   4.7 kOhm resistor     -> between GPIO 4 and 3V3 (REQUIRED)
 *
 * Optional door switch (set ENABLE_DOOR_SWITCH to true):
 *   One wire -> GPIO 18, other wire -> GND (uses internal pull-up)
 *
 * Arduino IDE Libraries required:
 *   - OneWire
 *   - DallasTemperature
 *
 * Serial Monitor baud rate: 115200
 */

#include <OneWire.h>
#include <DallasTemperature.h>

#define ONE_WIRE_BUS 4
#define DOOR_SWITCH_PIN 18
#define ENABLE_DOOR_SWITCH false

OneWire oneWire(ONE_WIRE_BUS);
DallasTemperature sensors(&oneWire);

void setup() {
  Serial.begin(115200);
  delay(500);

  Serial.println();
  Serial.println("=== CryoPulse Probe Bench Test ===");
  Serial.println("Data pin: GPIO 4 (needs 4.7k pull-up to 3V3)");

  if (ENABLE_DOOR_SWITCH) {
    pinMode(DOOR_SWITCH_PIN, INPUT_PULLUP);
    Serial.println("Door switch enabled on GPIO 18");
  }

  sensors.begin();
  int count = sensors.getDeviceCount();
  Serial.print("DS18B20 probes detected: ");
  Serial.println(count);

  if (count == 0) {
    Serial.println("WARNING: No probe found! Check Red->3V3, Black->GND, Yellow->GPIO 4, and 4.7k resistor.");
  }
  Serial.println("Hold the metal probe tip in your hand — temperature should rise.\n");
}

void loop() {
  sensors.requestTemperatures();
  float tempC = sensors.getTempCByIndex(0);

  bool sensorOk = true;
  if (tempC == DEVICE_DISCONNECTED_C || tempC == -127.0f) {
    sensorOk = false;
    Serial.println("[FAULT] -127.0 C -> Check wiring & 4.7k pull-up resistor between GPIO 4 and 3V3.");
  } else if (tempC == 85.0f) {
    sensorOk = false;
    Serial.println("[WAIT] 85.0 C -> DS18B20 power-on reset reading; retrying next cycle.");
  } else {
    Serial.print("Temp: ");
    Serial.print(tempC, 2);
    Serial.print(" C");

    if (tempC > 8.0f) {
      Serial.print("  [ABOVE 8 C LIMIT]");
    } else if (tempC < 2.0f) {
      Serial.print("  [BELOW 2 C LIMIT]");
    } else {
      Serial.print("  [IN 2-8 C SAFE RANGE]");
    }

    if (ENABLE_DOOR_SWITCH) {
      bool doorOpen = (digitalRead(DOOR_SWITCH_PIN) == HIGH);
      Serial.print(" | door=");
      Serial.print(doorOpen ? "OPEN" : "CLOSED");
    }
    Serial.println();
  }

  delay(2000);
}
