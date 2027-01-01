# Step 4 — Amazon SNS Email Alerts & DynamoDB Tables

Region: **Mumbai (`ap-southeast-2`)**

> Run these commands **after** you log in to AWS (`aws sts get-caller-identity` succeeds).  
> All resources here use on-demand / free-tier-friendly settings (`PAY_PER_REQUEST` DynamoDB, standard SNS email).

---

## 1. Create Amazon SNS Topic & Subscribe Your Email

### Via AWS CLI
```powershell
# 1) Create the topic (copy the returned TopicArn)
aws sns create-topic --name CryoPulseAlerts --region ap-southeast-2

# 2) Subscribe your email address (replace with your real email and TopicArn)
aws sns subscribe `
  --topic-arn arn:aws:sns:ap-southeast-2:YOUR_ACCOUNT_ID:CryoPulseAlerts `
  --protocol email `
  --notification-endpoint your-email@example.com `
  --region ap-southeast-2
```

3. Open your email inbox and click **Confirm subscription**.
4. Send a quick test message:
```powershell
aws sns publish `
  --topic-arn arn:aws:sns:ap-southeast-2:YOUR_ACCOUNT_ID:CryoPulseAlerts `
  --subject "CryoPulse Test" `
  --message "SNS email alerts are working!" `
  --region ap-southeast-2
```

### Via AWS Console (alternative)
1. **SNS → Topics → Create topic** → Type: **Standard**, Name: `CryoPulseAlerts`.
2. **Create subscription** → Protocol: **Email**, Endpoint: your email.
3. Confirm the email link in your inbox, then click **Publish message** to test.

---

## 2. Create DynamoDB Tables

### Via AWS CLI (uses JSON templates in this folder)
```powershell
# Readings history table (PK: deviceId, SK: time)
aws dynamodb create-table `
  --cli-input-json file://aws/dynamodb-readings.json `
  --region ap-southeast-2

# Device settings & alert state table (PK: deviceId)
aws dynamodb create-table `
  --cli-input-json file://aws/dynamodb-devices.json `
  --region ap-southeast-2

# Seed shop01 with default 2°C–8°C vaccine limits
aws dynamodb put-item `
  --table-name CryoPulseDevices `
  --item file://aws/seed-device.json `
  --region ap-southeast-2
```

> **Tip for demo mode:** Edit `breachDelayMin` to `2`, `stillUnsafeMin` to `4`, and `offlineAfterMin` to `2` in `CryoPulseDevices` so alerts fire quickly during your live demo!

### Verify tables & enable 90-day TTL (prevents unbounded storage growth)
```powershell
aws dynamodb list-tables --region ap-southeast-2
aws dynamodb get-item --table-name CryoPulseDevices --key '{"deviceId":{"S":"shop01"}}' --region ap-southeast-2

# Optional: auto-delete readings older than 90 days (Lambda sets expiresAt)
aws dynamodb update-time-to-live `
  --table-name CryoPulseReadings `
  --time-to-live-specification "Enabled=true, AttributeName=expiresAt" `
  --region ap-southeast-2
```
