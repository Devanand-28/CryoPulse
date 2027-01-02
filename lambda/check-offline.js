import { evaluateOffline } from './alert-engine.js';

const region = process.env.AWS_REGION || 'ap-south-1';
const DEVICES_TABLE = process.env.DEVICES_TABLE || 'CryoPulseDevices';
const ALERTS_TABLE = process.env.ALERTS_TABLE || 'CryoPulseAlertsHistory';
const SNS_TOPIC_ARN = process.env.SNS_TOPIC_ARN;

let cachedSdk = null;
async function loadSdk() {
  if (cachedSdk) return cachedSdk;
  const [{ DynamoDBClient }, { DynamoDBDocumentClient, PutCommand, ScanCommand }, { PublishCommand, SNSClient }] =
    await Promise.all([
      import('@aws-sdk/client-dynamodb'),
      import('@aws-sdk/lib-dynamodb'),
      import('@aws-sdk/client-sns'),
    ]);
  cachedSdk = {
    ScanCommand,
    PutCommand,
    PublishCommand,
    ddb: DynamoDBDocumentClient.from(new DynamoDBClient({ region })),
    sns: new SNSClient({ region }),
  };
  return cachedSdk;
}

/**
 * Scans all devices and raises OFFLINE alerts for any device silent >= offlineAfterMin.
 * Uses server receipt time (lastServerSeen) so ESP32 clock drift cannot break detection.
 */
export async function runOfflineCheck(
  nowIso = new Date().toISOString(),
  clients = null,
  env = process.env
) {
  const sdk = clients || (await loadSdk());
  const ddb = sdk.ddb;
  const sns = sdk.sns;
  const ScanCmd = sdk.ScanCommand;
  const PutCmd = sdk.PutCommand;
  const PublishCmd = sdk.PublishCommand;

  const devicesTable = env.DEVICES_TABLE || DEVICES_TABLE;
  const alertsTable = env.ALERTS_TABLE || ALERTS_TABLE;
  const snsTopicArn = env.SNS_TOPIC_ARN || SNS_TOPIC_ARN;

  const scanRes = await ddb.send(new ScanCmd({ TableName: devicesTable }));
  const items = scanRes.Items || [];
  const alertsRaised = [];

  for (const device of items) {
    const prevVersion = Number.isInteger(device.version) ? device.version : null;
    const { nextState, alert } = evaluateOffline(device, nowIso, { useServerTime: true });
    if (!alert) continue;

    // Conditional write prevents overwriting a live reading that arrived during the Scan
    const putParams = {
      TableName: devicesTable,
      Item: nextState,
      ...(prevVersion === null
        ? { ConditionExpression: 'attribute_not_exists(version)' }
        : {
            ConditionExpression: 'version = :prevVersion',
            ExpressionAttributeValues: { ':prevVersion': prevVersion },
          }),
    };

    try {
      await ddb.send(new PutCmd(putParams));
    } catch (err) {
      if (err?.name === 'ConditionalCheckFailedException') {
        console.log(`Skipped OFFLINE write for ${device.deviceId}: newer reading arrived concurrently.`);
        continue;
      }
      throw err;
    }

    if (env.WRITE_ALERTS_HISTORY !== 'false') {
      const ttl90d = Math.floor(Date.now() / 1000) + 90 * 24 * 60 * 60;
      await ddb.send(
        new PutCmd({
          TableName: alertsTable,
          Item: { ...alert, expiresAt: ttl90d },
        })
      );
    }

    if (snsTopicArn) {
      await sns.send(
        new PublishCmd({
          TopicArn: snsTopicArn,
          Subject: `CryoPulse OFFLINE: ${alert.deviceId}`.slice(0, 100),
          Message: alert.message,
        })
      );
    }

    if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
      try {
        await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: alert.message }),
        });
      } catch (err) {
        console.warn('Telegram alert failed:', err.message);
      }
    }

    alertsRaised.push(alert);
  }

  return {
    ok: true,
    checkedAt: nowIso,
    devicesChecked: items.length,
    alertsSent: alertsRaised.length,
    alerts: alertsRaised,
  };
}

/**
 * AWS Lambda handler (triggered by EventBridge every 1 minute).
 * Configure handler as: check-offline.handler
 */
export const handler = async (event) => {
  const nowIso = event?.time || new Date().toISOString();
  const summary = await runOfflineCheck(nowIso);
  console.log('Offline check result:', JSON.stringify(summary));
  return summary;
};
