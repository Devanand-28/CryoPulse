# Step 6 — AWS IoT Core Thing, X.509 Certs, Policy & Rule

Region: **Mumbai (`ap-southeast-2`)** | Device: **`shop01`** | Topic: **`cryopulse/shop01/temp`**

> Security rule from the proposal: **each device gets its own X.509 certificate** with a policy restricted to its own MQTT topic (`cryopulse/<deviceId>/temp`).

Replace `YOUR_ACCOUNT_ID` in `aws/iot-device-policy.json` and `aws/iot-topic-rule.json` before running.

---

## 1. Register the Thing (`shop01`)

```powershell
aws iot create-thing --thing-name shop01 --region ap-southeast-2
```

## 2. Create X.509 Certificate & Download Keys into `./certs/`

```powershell
aws iot create-keys-and-certificate `
  --set-as-active `
  --certificate-pem-outfile certs/device-certificate.pem.crt `
  --private-key-outfile certs/private.pem.key `
  --region ap-southeast-2
```
Save the printed `certificateArn`!

Download the Amazon Root CA 1 certificate into `./certs/`:
```powershell
Invoke-WebRequest `
  -Uri https://www.amazontrust.com/repository/AmazonRootCA1.pem `
  -OutFile certs/AmazonRootCA1.pem
```

> These files are automatically ignored by `.gitignore` — **never** commit or share `private.pem.key`.

## 3. Create & Attach the Least-Privilege Device Policy

```powershell
aws iot create-policy `
  --policy-name CryoPulseShop01Policy `
  --policy-document file://aws/iot-device-policy.json `
  --region ap-southeast-2

aws iot attach-policy `
  --policy-name CryoPulseShop01Policy `
  --target YOUR_CERTIFICATE_ARN `
  --region ap-southeast-2

aws iot attach-thing-principal `
  --thing-name shop01 `
  --principal YOUR_CERTIFICATE_ARN `
  --region ap-southeast-2
```

## 4. Get Your IoT Core ATS Endpoint

```powershell
aws iot describe-endpoint --endpoint-type iot:Data-ATS --region ap-southeast-2
```
Copy `endpointAddress` (looks like `xxxxxx-ats.iot.ap-southeast-2.amazonaws.com`) into your `.env` file as `IOT_ENDPOINT=...`.

## 5. Create the IoT Rule → Lambda

```powershell
# Create the rule
aws iot create-topic-rule `
  --rule-name CryoPulseToLambda `
  --topic-rule-payload file://aws/iot-topic-rule.json `
  --region ap-southeast-2

# Allow IoT Core to invoke your Lambda
aws lambda add-permission `
  --function-name CryoPulseIngestReading `
  --statement-id AllowIoTCoreInvoke `
  --action lambda:InvokeFunction `
  --principal iot.amazonaws.com `
  --source-arn arn:aws:iot:ap-southeast-2:YOUR_ACCOUNT_ID:rule/CryoPulseToLambda `
  --region ap-southeast-2
```

## 6. Test in AWS Console MQTT Test Client

1. Open **AWS IoT Core → MQTT test client**.
2. Go to **Publish to a topic** → topic: `cryopulse/shop01/temp`.
3. Publish:
```json
{
  "deviceId": "shop01",
  "time": "2027-01-10T02:15:00Z",
  "tempC": 12.0,
  "simulated": true
}
```
4. Check **DynamoDB → `CryoPulseReadings`** — the new row should appear immediately!
5. Publish a second reading 11+ minutes later (`"2027-01-10T02:26:00Z"`) → check your email for the `HIGH` alert!
