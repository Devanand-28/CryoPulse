# CryoPulse — Cold-Chain Temperature Alerts for Small Shops

Reference implementation and step-by-step build guide based on the **CryoPulse KAIROS selection proposal** (PSR Engineering College), using **Node.js** for the simulator, local test server, and AWS Lambda functions, and **ESP32 + DS18B20** for the hardware probe.

> **Region:** Mumbai (`ap-south-1`)  
> **Runtime:** Node.js (ESM, v20+ — currently detected `v26.8.1`)  
> **AWS CLI:** Installed (`aws-cli/2.37.11`), not logged in yet.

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
- [ ] **Step 3:** AWS login (account, MFA, budget alert, `ap-south-1` region) — *paused until you're ready to sign in*
- [x] **Step 4:** SNS email alert topic & DynamoDB table templates (`aws/step4-sns-dynamodb.md`)
- [x] **Step 5:** Node.js Lambda functions + least-privilege IAM + EventBridge offline check (`lambda/`, `aws/step5-lambda-eventbridge.md`)
- [x] **Step 6:** IoT Core Thing, X.509 policy & IoT Rule templates (`aws/step6-iot-core.md`)
- [x] **Step 7:** Live AWS IoT Core simulator verification guide (`aws/step7-verify-aws-simulator.md`)
- [x] **Step 8:** Hardware bench test — ESP32 + DS18B20 + 4.7 kΩ resistor (`firmware/probe-test/`)
- [x] **Step 9:** Full ESP32 firmware — AWS IoT Core TLS MQTT + offline buffer (`firmware/cryopulse-esp32/`) **and** free local Wi-Fi mode (`firmware/cryopulse-local-wifi/`)

---

## Quick Links

- Full design, schemas & alert rules: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Hardware parts, pinout & safety checks: [docs/HARDWARE_WIRING.md](docs/HARDWARE_WIRING.md)
