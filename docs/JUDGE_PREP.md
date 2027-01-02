# CryoPulse — Judge Prep, BOM & Field Validation Pack

Use this guide to answer tough technical, cost, and market questions cleanly during KAIROS / hackathon judging.

> **Honesty rule:** Clearly label **estimates** (BOM / market prices) vs **verified facts** (live AWS pipeline & automated tests). Do not claim shop visits or calibration results until you actually run them.

---

## 1. Estimated Hardware Bill of Materials (India — Verify With Supplier)

| Part | Role | Typical India Price (Est.) |
| --- | --- | --- |
| ESP32 DevKit v1 (Wi-Fi) | Microcontroller + TLS MQTT | ₹300 – ₹450 |
| Waterproof DS18B20 probe (1m) | Fridge temperature sensor | ₹90 – ₹150 |
| 4.7 kΩ resistor + jumper wires | OneWire pull-up | ₹10 – ₹20 |
| USB 5V adapter + cable | Normal mains power | ₹120 – ₹200 |
| Small power bank / Li-ion backup | Keeps logging during power cuts | ₹300 – ₹600 |
| Optional: Magnetic reed door switch | Detects door left open > 2 min | ₹40 – ₹80 |
| Optional: Plastic project enclosure | Splash protection | ₹60 – ₹120 |
| **Core total (without optional parts)** | | **~₹820 – ₹1,420 / fridge** *(unquoted estimate)* |

---

## 2. Estimated Monthly AWS Cost (1 Demo Device)

At **1 reading/minute = 43,200 readings/month**:
- **IoT Core:** ~43,200 MQTT publishes (well within typical free tier / pennies at scale)
- **Lambda (`nodejs22.x`):** ~43,200 ingests + ~43,200 1-min offline checks ≈ **86,400 invokes/mo** (well inside 1M free requests/mo)
- **DynamoDB (`PAY_PER_REQUEST` + 90-day TTL):** ~43k writes/mo across 3 tables (free tier covers 25 GB storage + generous requests)
- **SNS Email:** free up to 1,000 email notifications/mo
- **EventBridge:** scheduled rule (`rate(1 minute)`)
- **HTTP API Gateway v2:** low single-digit cents or free tier for demo dashboard traffic
- **Telegram Bot API (optional):** **₹0**, no DLT SMS registration required in India

> **Exact cost check:** Confirm current rates in the [AWS Pricing Calculator](https://calculator.aws/) before quoting a final commercial subscription price.

---

## 3. Why Live AWS Uses `ap-southeast-2` (Sydney)

The original proposal targeted **Mumbai (`ap-south-1`)**. Our AWS Free Project account's organization **Service Control Policy (SCP)** restricts deployments to **`ap-southeast-2` (Sydney)**, so all live resources run cleanly there (`DynamoDB`, `IoT Core`, `Lambda`, `EventBridge`, `SNS`, `API Gateway v2`).

For production shops in Tamil Nadu, migrating the exact same templates to **`ap-south-1`** takes under 10 minutes on a standard account (changing 1 region string) to reduce MQTT latency from ~120–180 ms to ~30 ms.

---

## 4. 5-Question Shop Visit Script (Run at 3–5 Milk Booths / Pharmacies / Clinics)

Spend 1 hour visiting local shops and write down real numbers to replace estimates in your PDF:
1. *"In the last 6 months, did a fridge fail, lose power overnight, or get left open?"*
2. *"Roughly how much stock (₹) was lost or risked that time?"*
3. *"How do you check fridge temperature today — and at night when the shop is closed?"*
4. *"If your fridge got too warm at 2 AM, what alert would actually wake you (phone call / WhatsApp / Telegram / buzzer)?"*
5. *"Would you pay ~₹1,000–₹1,500 once (plus a small monthly fee) if it protects your stock automatically?"*

---

## 5. Top 8 Tough Judge Q&A Answers

1. **Q: Why build this when ₹1,500 Wi-Fi thermometers already exist?**  
   *A:* Most cheap loggers only alert when *currently* online and send noisy instant spikes. CryoPulse focuses on small Indian shops with **sustained-rise filtering (no door-open spam)**, **offline buffering with zero lost outage history**, **cloud-side silent-device detection (catches dead routers/power cuts)**, **auditable CSV export for pharmacies/clinics**, and **local-language Telegram/WhatsApp alerts later (no DLT SMS hurdle)**.

2. **Q: Why didn't you use SMS alerts?**  
   *A:* Commercial SMS in India requires **TRAI DLT sender registration**. For the prototype we use **verified AWS SNS email** + **built-in optional Telegram Bot** (free instant phone alerts); SMS/WhatsApp in Tamil is phase 2.

3. **Q: How do you avoid false alarms when staff open the fridge door?**  
   *A:* Temperature must stay outside `[minTempC, maxTempC]` continuously for **`10 minutes`** (`breachDelayMin`) before raising **1 incident alert**. We also added a **`DOOR_OPEN` rule** (> 2 min) for optional reed switches.

4. **Q: What happens when Wi-Fi or power cuts out?**  
   *A:* On battery backup, the ESP32 keeps measuring and stores up to **60 readings** with reconstructed UTC timestamps. On reconnect, it replays them with `"buffered": true` — saved to history with **zero false live alerts**. Meanwhile, EventBridge checks server receipt time (`lastServerSeen`) every minute and raises an **`OFFLINE` alert** after 5 minutes of silence.

5. **Q: How is your IoT data secured?**  
   *A:* Unique **X.509 certificate per device** over TLS 8883, scoped strictly to `cryopulse/<deviceId>/temp`. Lambda double-checks `payload.deviceId === topicDeviceId` to block spoofing, uses **least-privilege IAM** + **optimistic locking (`version`)** in DynamoDB, and protects `POST /api/device-config` with an API key. Next phase adds **Amazon Cognito** per-owner sign-in for read endpoints too.

6. **Q: How do you know the DS18B20 probe hasn't failed?**  
   *A:* Firmware and cloud both inspect for invalid sentinels (`-127.0°C` disconnected, `85.0°C` reset, non-numeric payloads) and raise a **`SENSOR_FAULT`** alert with an exact `faultReason`.

7. **Q: How long is temperature history stored?**  
   *A:* **90-day automatic TTL (`expiresAt`)** on both `CryoPulseReadings` and `CryoPulseAlertsHistory` — keeps clinic/pharmacy logs auditable without unbounded DynamoDB storage cost.

8. **Q: What is verified live vs pending hardware?**  
   *A:* **Live & verified:** AWS IoT Core (X.509 mTLS), Topic Rule, 3 Node.js 22 Lambdas, 3 DynamoDB tables (90-day TTL), EventBridge 1-min offline check, confirmed SNS email, HTTP API Gateway, and `17/17` + `3/3` automated tests with **0 CloudWatch errors**. **Pending:** flashing the physical ESP32 (with teammate), `LittleFS` flash persistence, reference-thermometer calibration table, and shop-visit ₹ data.
