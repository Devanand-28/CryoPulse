# Step 5 — Deploy Node.js Lambdas & EventBridge Offline Check

Region: **Mumbai (`ap-southeast-2`)** | Runtime: **`nodejs20.x`** (or `nodejs22.x`)

Both Lambda functions live inside `lambda/` and share the exact same CryoPulse alert engine (`alert-engine-core.js`). No `npm install` is required in `lambda/` because AWS SDK v3 is bundled in Node.js 20+/22+ Lambda runtimes.

---

## 1. Replace `YOUR_ACCOUNT_ID` in `aws/lambda-permissions-policy.json`

Check your account ID with:
```powershell
aws sts get-caller-identity --query Account --output text
```
Then replace `YOUR_ACCOUNT_ID` inside `aws/lambda-permissions-policy.json`.

---

## 2. Create Least-Privilege IAM Role for Lambda

```powershell
aws iam create-role `
  --role-name CryoPulseLambdaRole `
  --assume-role-policy-document file://aws/lambda-trust-policy.json

aws iam put-role-policy `
  --role-name CryoPulseLambdaRole `
  --policy-name CryoPulseLeastPrivilege `
  --policy-document file://aws/lambda-permissions-policy.json
```

---

## 3. Zip the `lambda/` Bundle

```powershell
Compress-Archive -Path lambda\*.js,lambda\package.json -DestinationPath aws\cryopulse-lambda.zip -Force
```

---

## 4. Create Both Lambda Functions

```powershell
# Ingest & Alert Logic Lambda
aws lambda create-function `
  --function-name CryoPulseIngestReading `
  --runtime nodejs20.x `
  --role arn:aws:iam::YOUR_ACCOUNT_ID:role/CryoPulseLambdaRole `
  --handler ingest-reading.handler `
  --zip-file fileb://aws/cryopulse-lambda.zip `
  --timeout 10 `
  --environment "Variables={READINGS_TABLE=CryoPulseReadings,DEVICES_TABLE=CryoPulseDevices,SNS_TOPIC_ARN=arn:aws:sns:ap-southeast-2:YOUR_ACCOUNT_ID:CryoPulseAlerts}" `
  --region ap-southeast-2

# Scheduled Offline Check Lambda
aws lambda create-function `
  --function-name CryoPulseCheckOffline `
  --runtime nodejs20.x `
  --role arn:aws:iam::YOUR_ACCOUNT_ID:role/CryoPulseLambdaRole `
  --handler check-offline.handler `
  --zip-file fileb://aws/cryopulse-lambda.zip `
  --timeout 10 `
  --environment "Variables={DEVICES_TABLE=CryoPulseDevices,SNS_TOPIC_ARN=arn:aws:sns:ap-southeast-2:YOUR_ACCOUNT_ID:CryoPulseAlerts}" `
  --region ap-southeast-2
```

---

## 5. Schedule `CryoPulseCheckOffline` Every 1 Minute (EventBridge)

```powershell
aws events put-rule `
  --name CryoPulseOfflineEveryMinute `
  --schedule-expression "rate(1 minute)" `
  --state ENABLED `
  --region ap-southeast-2

aws lambda add-permission `
  --function-name CryoPulseCheckOffline `
  --statement-id AllowEventBridgeInvoke `
  --action lambda:InvokeFunction `
  --principal events.amazonaws.com `
  --source-arn arn:aws:events:ap-southeast-2:YOUR_ACCOUNT_ID:rule/CryoPulseOfflineEveryMinute `
  --region ap-southeast-2

aws events put-targets `
  --rule CryoPulseOfflineEveryMinute `
  --targets "Id=1,Arn=arn:aws:lambda:ap-southeast-2:YOUR_ACCOUNT_ID:function:CryoPulseCheckOffline" `
  --region ap-southeast-2
```

---

## 6. Quick Test Event (Verify DynamoDB Row + SNS Email)

```json
{
  "deviceId": "shop01",
  "time": "2027-01-10T02:15:00Z",
  "tempC": 12.0,
  "simulated": true
}
```
*(Send once, then again with `"time": "2027-01-10T02:26:00Z"` to cross the 10-minute breach delay and trigger the SNS email!)*
