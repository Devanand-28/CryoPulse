# CryoPulse Architecture & Technical Reference

This document captures the full specification from the **CryoPulse proposal** plus the agreed additional alert rules.

---

## 1. End-to-End Architecture

```text
[DS18B20 Probe + ESP32]  ──(MQTT / TLS 8883)──▶  [AWS IoT Core]
   (or Node.js simulator)                          │
                                              (IoT Rule)
                                                   ▼
                                         [Lambda: ingest-reading]
                                           ├── Writes reading ──▶ [DynamoDB: CryoPulseReadings]
                                           ├── Updates state  ──▶ [DynamoDB: CryoPulseDevices]
                                           └── Sends alert    ──▶ [Amazon SNS (Email)]

[EventBridge: every 1 min] ──▶ [Lambda: check-offline]
                                 ├── Scans lastServerSeen ──▶ [DynamoDB: CryoPulseDevices]
                                 ├── Saves history        ──▶ [DynamoDB: CryoPulseAlertsHistory (90d TTL)]
                                 └── Sends offline        ──▶ [Amazon SNS / optional Telegram]

[Web Dashboard (local / ?api=URL)] ──▶ [HTTP API Gateway v2] ──▶ [Lambda: api] ──▶ [DynamoDB (3 tables)]
```

> **Live deployment region:** **`ap-southeast-2` (Sydney)** *(AWS Free Project SCP restricts `ap-south-1`).*  
> **Protected writes:** `POST /api/device-config` requires `x-api-key` matching `ADMIN_API_KEY` and uses optimistic locking (`version`).

---

## 2. Target Users & Default Limits

| User | Need | Default / Notes |
| --- | --- | --- |
| Milk booth owner | Early warning before milk turns | Set per product rule/label |
| Small pharmacy | Alerts + temperature record for medicines | Set per product rule/label |
| Clinic / vaccines | History staff can review | **2.0°C to 8.0°C** (general cold-chain standard) |

---

## 3. MQTT Topic & Payload Design

### Topic Convention
Each device can only publish to its own topic (enforced by X.509 IoT Policy):
- Temperature reading: `cryopulse/<deviceId>/temp` (example: `cryopulse/shop01/temp`)

### Reading Payload (exact proposal format)
```json
{
  "deviceId": "shop01",
  "time": "2027-01-10T02:15:00Z",
  "tempC": 6.4
}
```

Optional extended fields supported by the simulator & firmware:
```json
{
  "deviceId": "shop01",
  "time": "2027-01-10T02:15:00Z",
  "tempC": 6.4,
  "buffered": false,
  "sensorOk": true,
  "onBattery": false,
  "doorOpen": false,
  "simulated": true
}
```

- `buffered`: `true` when uploaded late after a Wi-Fi outage → **saved to history, does NOT trigger new live alerts**.
- `sensorOk`: `false` (or `tempC` missing / `-127.0` / `85.0` invalid DS18B20 sentinel) → triggers **Sensor fault** alert.
- `onBattery`: `true` when mains-detect circuit is implemented → triggers **Power cut** alert.
- `doorOpen`: optional magnetic reed switch state.
- `simulated`: `true` for fake Node.js readings so test data is always clearly labelled.

### Volume Estimate
- 1 reading / minute = **1,440 readings / day** = **43,200 readings / 30 days** per device.

---

## 4. DynamoDB Table Design

### Table 1: `CryoPulseReadings` (History)
| Attribute | Key | Type | Example |
| --- | --- | --- | --- |
| `deviceId` | **Partition Key (PK)** | String | `"shop01"` |
| `time` | **Sort Key (SK)** | String (ISO-8601 UTC) | `"2027-01-10T02:15:00Z"` |
| `tempC` | Attribute | Number | `6.4` |
| `buffered` | Attribute | Boolean | `false` |
| `sensorOk` | Attribute | Boolean | `true` |
| `simulated` | Attribute | Boolean | `true` |

### Table 2: `CryoPulseDevices` (Config & Alert State)
| Attribute | Key | Type | Purpose |
| --- | --- | --- | --- |
| `deviceId` | **Partition Key (PK)** | String | `"shop01"` |
| `ownerEmail` | Attribute | String | Reference email (or SNS filter) |
| `minTempC` | Attribute | Number | Default `2.0` |
| `maxTempC` | Attribute | Number | Default `8.0` |
| `breachDelayMin` | Attribute | Number | Default `10` (shortened in demo) |
| `stillUnsafeMin` | Attribute | Number | Default `30` (shortened in demo) |
| `offlineAfterMin` | Attribute | Number | Default `5` (shortened in demo) |
| `lastSeen` | Attribute | String (ISO UTC) | Timestamp of last live reading |
| `lastTempC` | Attribute | Number | Most recent valid reading |
| `alertState` | Attribute | String | `NORMAL` \| `HIGH` \| `LOW` \| `OFFLINE` \| `SENSOR_FAULT` |
| `breachStartTime` | Attribute | String \| null | When current out-of-range period began |
| `alertSentAt` | Attribute | String \| null | When incident alert was sent |
| `stillUnsafeSent` | Attribute | Boolean | Prevent duplicate 30-min escalations |

### Table 3: `CryoPulseAlertsHistory` (Incident Audit Log)
| Attribute | Key | Type | Purpose |
| --- | --- | --- | --- |
| `deviceId` | **Partition Key (PK)** | String | `"shop01"` |
| `time` | **Sort Key (SK)** | String (ISO-8601 UTC) | Alert timestamp |
| `type` | Attribute | String | `HIGH` \| `LOW` \| `OFFLINE` \| `STILL_UNSAFE` \| `SENSOR_FAULT` \| `DOOR_OPEN` \| `DOOR_CLOSED` \| `POWER_CUT` \| `RECOVERY` |
| `severity` | Attribute | String | `CRITICAL` \| `WARNING` \| `INFO` |
| `message` | Attribute | String | Human-readable alert text |
| `expiresAt` | TTL | Number (Unix sec) | 90-day auto-expiry |

> **DynamoDB TTL:** Both `CryoPulseReadings` and `CryoPulseAlertsHistory` auto-expire rows after 90 days via `expiresAt`.

---

## 5. Alert Logic Matrix

> **Key rule:** One alert per incident, **not** one alert per reading. Late/buffered readings are saved to history only and never raise live alerts.

| Condition | Proposed Rule (adjustable) | Action | Included? |
| --- | --- | --- | --- |
| **High temperature** | Above `maxTempC` for 10 min | SNS Email alert | Yes |
| **Too cold** | Below `minTempC` for 10 min | SNS Email alert | Yes |
| **Device silent (Offline)** | No live reading for 5 min | SNS Offline alert (via EventBridge) | Yes |
| **Recovery** | Back within `[minTempC, maxTempC]` after an alert | SNS All-clear email | Yes |
| **Sensor fault** | Probe returns no valid reading (`null`, `-127`, etc.) | SNS Sensor fault alert | Yes |
| **Still unsafe** | No recovery 30 min after first alert | SNS Escalation email | Yes |
| **Power cut** | Device switches to battery (`onBattery: true`) | SNS Power cut alert | Yes, if hardware added |
| **Door left open** | Open ≥ 2 min | SNS / Telegram warning + `DOOR_CLOSED` recovery | Yes (with reed switch) |
| **Rapid rise** | Up 3°C in 5 min | — | Skipped for now (false alarms) |

---

## 6. Security Checklist

- Each device uses its **own X.509 certificate** with an IoT Policy restricted to its own topic (`cryopulse/<deviceId>/temp`).
- Certificates and `.env` files are excluded via `.gitignore`.
- Lambda IAM roles follow **least privilege** (write only to `CryoPulseReadings`/`CryoPulseDevices` and publish only to `CryoPulseAlerts`).
- Owners sign in via Cognito (Phase 3 dashboard) and see only their own devices.
- No customer personal data is collected.

---

## 7. Testing Plan & Targets

| Test Case | Target |
| --- | --- |
| Warm the probe past `maxTempC` | Alert within 1 min of delay ending |
| Unplug the device | Offline alert within ~6 min |
| Disconnect Wi-Fi for 15 min | Zero buffered readings lost on reconnect |
| Open the door briefly | No false alert |
| Compare with reference thermometer | Difference within ±1°C |
