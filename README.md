# CryoPulse — Cold-Chain Temperature Alerts for Small Shops

Reference implementation and step-by-step build guide based on the **CryoPulse KAIROS selection proposal** (PSR Engineering College), using **Node.js** for the simulator, local test server, and AWS Lambda functions, and **ESP32 + DS18B20** for the hardware probe.

> **Live AWS Region:** Sydney (`ap-southeast-2`) *(Free Project account SCP restricts `ap-south-1`)*  
> **Live Dashboard API:** `https://padcs6sjgg.execute-api.ap-southeast-2.amazonaws.com`  
> **IoT Core ATS Endpoint:** `a73fe2d7bwjyv-ats.iot.ap-southeast-2.amazonaws.com`  
> **Runtime:** Node.js (ESM, v20+ — `nodejs22.x` in AWS Lambda)  
> **Tests:** `npm test` (`16/16` alert-engine scenarios + `3/3` Lambda handler mock tests)

---

## Mental Model (How It Works)

| Story Role | Real Component | What It Does |
| --- | --- | --- |
| Guard's finger | DS18B20 probe (+ 4.7 kΩ resistor) | Measures fridge temperature |
| Guard's brain | ESP32 board (or Node.js simulator) | Reads every minute & buffers offline |
| Post office | AWS IoT Core (MQTT over TLS) | Receives JSON readings securely |
| Checker | AWS Lambda (`ingest-reading`) | Validates, stores, checks alert rules |
| Diary | Amazon DynamoDB | Keeps time-stamped history & state |
| Loudspeaker | Amazon SNS | Sends email alerts & all-clear messages |
| Roll call | EventBridge + Lambda (`check-offline`) | Runs every minute to detect silent devices |
| Notice board | API Gateway + Web Dashboard | Shows history and device status |

---

## Project Structure

```text
ColdChain/
├── package.json              # Node.js ESM project & npm scripts
├── .gitignore                # Keeps certs, keys, .env, secrets.h out of Git
├── .env.example              # Template for AWS & simulator settings
├── README.md                 # This master reference & step tracker
├── docs/
│   ├── ARCHITECTURE.md       # Full proposal spec, DynamoDB schema & alert logic
│   └── HARDWARE_WIRING.md    # ESP32 + DS18B20 wiring, power backup & pinout
├── certs/                    # (Git-ignored) AWS IoT X.509 certificates
├── simulator/                # [Step 2] Node.js fake sensor & local test server
├── aws/                      # [Steps 4-6] IAM & IoT policy JSON templates
├── lambda/                   # [Step 5] Node.js Lambda functions (ingest, offline check)
└── firmware/                 # [Steps 8-9] ESP32 Arduino sketches
```

---

## Step-by-Step Build Tracker

We build and verify **one step at a time**:

- [x] **Step 1:** Project scaffold & reference docs (`package.json`, `.gitignore`, `.env.example`, `docs/`)
- [x] **Step 2:** Node.js fake sensor simulator scripts + local mock server (test all alerts offline without AWS!)
- [x] **Step 3:** AWS login & IAM CLI setup (Account `744376313099`, region `ap-southeast-2`)
- [x] **Step 4:** Live SNS email alert topic (`CryoPulseAlerts`) & DynamoDB tables (`CryoPulseReadings` + 90-day TTL, `CryoPulseDevices` seeded with `shop01`)
- [x] **Step 5:** Live Node.js 22 Lambdas (`CryoPulseIngestReading`, `CryoPulseCheckOffline`, `CryoPulseApi`) + least-privilege IAM + EventBridge 1-min schedule
- [x] **Step 6:** Live IoT Core Thing `shop01`, X.509 certs (`./certs/`, git-ignored), `CryoPulseShop01Policy` & `CryoPulseToLambda` rule
- [x] **Step 7:** Verified live end-to-end TLS MQTT (`8883`) → IoT Core → Lambda → DynamoDB (9 rows) → EventBridge `OFFLINE` → API Gateway (`HTTP 200`)
- [x] **Step 8:** Hardware handoff guide & pre-filled git-ignored `secrets.h` ready ([docs/TEAM_HANDOFF.md](docs/TEAM_HANDOFF.md))
- [ ] **Step 9:** Teammate flashes `firmware/cryopulse-esp32/cryopulse-esp32.ino` onto the physical ESP32 + DS18B20

---

## Live AWS Dashboard (No Local Server Required)

Run `npm run server:local` and open:
```text
http://localhost:3001/?api=https://padcs6sjgg.execute-api.ap-southeast-2.amazonaws.com
```
*(Or open `dashboard/index.html` with `?api=https://padcs6sjgg.execute-api.ap-southeast-2.amazonaws.com`.)*

## Quick Links

- Judge prep, BOM & shop-visit script: [docs/JUDGE_PREP.md](docs/JUDGE_PREP.md)
- Teammate hardware handoff guide: [docs/TEAM_HANDOFF.md](docs/TEAM_HANDOFF.md)
- Full design, schemas & alert rules: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Hardware parts, pinout & safety checks: [docs/HARDWARE_WIRING.md](docs/HARDWARE_WIRING.md)
