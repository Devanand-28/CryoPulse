# Step 7 — Run the Node.js Simulator Against Live AWS IoT Core

> Do this **after** Steps 3–6 are applied in AWS and your certificates are inside `./certs/`.

---

## 1. Install the MQTT Client Package

```powershell
npm install mqtt
```

## 2. Create `.env` from `.env.example`

```powershell
Copy-Item .env.example .env
```

Edit `.env` and fill in your real values from Step 6:
- `IOT_ENDPOINT=xxxxxx-ats.iot.ap-southeast-2.amazonaws.com`
- `SNS_TOPIC_ARN=arn:aws:sns:ap-southeast-2:YOUR_ACCOUNT_ID:CryoPulseAlerts`
- Confirm cert paths match files inside `./certs/`:
  - `IOT_CERT_PATH=./certs/device-certificate.pem.crt`
  - `IOT_KEY_PATH=./certs/private.pem.key`
  - `IOT_CA_PATH=./certs/AmazonRootCA1.pem`

---

## 3. Run Every CryoPulse Test Scenario

### A) Normal readings (2°C–8°C — expect 0 emails)
```powershell
node simulator/fake-sensor.js --mode aws --scenario normal --count 3 --interval 2
```

### B) High temperature alert + recovery (accelerated clock: +5 min per reading)
```powershell
node simulator/fake-sensor.js --mode aws --scenario high --count 8 --interval 2 --step-minutes 5
```
Expected:
- Readings #1 (0m) and #2 (5m): saved in DynamoDB, **no email**.
- Reading #3 (10m): **1 `HIGH TEMPERATURE` email**.
- Readings #4–#6 (15–25m): saved, **no duplicate emails**.
- Reading #7 (`5.1°C`): **1 `ALL CLEAR` recovery email**.

### C) Brief door open (no alert)
```powershell
node simulator/fake-sensor.js --mode aws --scenario door-open --count 4 --interval 2
```

### D) Sensor fault (`-127.0` sentinel → 1 alert + recovery)
```powershell
node simulator/fake-sensor.js --mode aws --scenario fault --count 4 --interval 2
```

### E) Buffered backfill after Wi-Fi outage (saved to history, NO live alert)
```powershell
node simulator/fake-sensor.js --mode aws --scenario backfill --count 5 --interval 1
```

### F) Offline alert test
Simply stop running the simulator for **5+ minutes** (or 2+ min if you shortened `offlineAfterMin` for demo). The EventBridge 1-minute check (`CryoPulseCheckOffline`) should send **1 `DEVICE OFFLINE` email**.

---

## 4. Verify Results in AWS

```powershell
# Latest readings saved for shop01
aws dynamodb query `
  --table-name CryoPulseReadings `
  --key-condition-expression "deviceId = :id" `
  --expression-attribute-values '{":id":{"S":"shop01"}}' `
  --no-scan-index-forward `
  --limit 10 `
  --region ap-southeast-2

# Current device alert state
aws dynamodb get-item `
  --table-name CryoPulseDevices `
  --key '{"deviceId":{"S":"shop01"}}' `
  --region ap-southeast-2

# Tail Lambda logs if something fails
aws logs tail /aws/lambda/CryoPulseIngestReading --since 10m --region ap-southeast-2
```

---

## Demo Reset Tip
Before a live demo, clear `alertState` back to `"NORMAL"` (or run `aws dynamodb put-item --table-name CryoPulseDevices --item file://aws/seed-device.json --region ap-southeast-2`).
