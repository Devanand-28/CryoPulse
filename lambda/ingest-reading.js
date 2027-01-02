import { createInitialDeviceState, evaluateReading } from './alert-engine.js';

const region = process.env.AWS_REGION || 'ap-south-1';
const READINGS_TABLE = process.env.READINGS_TABLE || 'CryoPulseReadings';
const DEVICES_TABLE = process.env.DEVICES_TABLE || 'CryoPulseDevices';
const ALERTS_TABLE = process.env.ALERTS_TABLE || 'CryoPulseAlertsHistory';
const SNS_TOPIC_ARN = process.env.SNS_TOPIC_ARN;

let cachedSdk = null;
async function loadSdk() {
  if (cachedSdk) return cachedSdk;
  const [{ DynamoDBClient }, { DynamoDBDocumentClient, GetCommand, PutCommand }, { PublishCommand, SNSClient }] =
    await Promise.all([
      import('@aws-sdk/client-dynamodb'),
      import('@aws-sdk/lib-dynamodb'),
      import('@aws-sdk/client-sns'),
    ]);
  cachedSdk = {
    GetCommand,
    PutCommand,
    PublishCommand,
    ddb: DynamoDBDocumentClient.from(new DynamoDBClient({ region })),
    sns: new SNSClient({ region }),
  };
  return cachedSdk;
}

/**
 * Core logic extracted so it can be unit-tested locally with mock clients
 * (zero external npm install needed).
 */
export async function processReadingEvent(event, clients = null, env = process.env) {
  const sdk = clients || (await loadSdk());
  const ddb = sdk.ddb;
  const sns = sdk.sns;
  const GetCmd = sdk.GetCommand;
  const PutCmd = sdk.PutCommand;
  const PublishCmd = sdk.PublishCommand;

  const readingsTable = env.READINGS_TABLE || READINGS_TABLE;
  const devicesTable = env.DEVICES_TABLE || DEVICES_TABLE;
  const alertsTable = env.ALERTS_TABLE || ALERTS_TABLE;
  const snsTopicArn = env.SNS_TOPIC_ARN || SNS_TOPIC_ARN;

  if (!event || (!event.deviceId && !event.topicDeviceId)) {
    throw new Error('Incoming payload is missing required field: deviceId');
  }

  // Reject cross-device spoofing if IoT Rule injected topic(2) AS topicDeviceId
  if (event.topicDeviceId && event.deviceId && event.deviceId !== event.topicDeviceId) {
    throw new Error(
      `Security mismatch: payload deviceId "${event.deviceId}" does not match MQTT topic device "${event.topicDeviceId}"`
    );
  }

  const deviceId = event.topicDeviceId || event.deviceId;
  const normalizedEvent = { ...event, deviceId };
  const receivedAt = env.NOW_OVERRIDE || new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

  // 1) Load device configuration & alert state (retry once on optimistic-lock collision)
  let result;
  for (let attempt = 0; attempt < 2; attempt++) {
    const existing = await ddb.send(
      new GetCmd({
        TableName: devicesTable,
        Key: { deviceId },
      })
    );

    const prevItem = existing.Item;
    const prevVersion = Number.isInteger(prevItem?.version) ? prevItem.version : null;
    const prevState = prevItem || createInitialDeviceState(deviceId);

    // 2) Evaluate reading with shared CryoPulse state machine
    result = evaluateReading(prevState, normalizedEvent, { receivedAt });

    // 3) Save reading to history table (including buffered/late readings)
    if (attempt === 0) {
      await ddb.send(
        new PutCmd({
          TableName: readingsTable,
          Item: result.savedRecord,
        })
      );
    }

    // 4) Persist updated device state with optimistic-lock condition (prevents race with check-offline)
    if (result.skippedLiveChecks) break;

    const putParams = {
      TableName: devicesTable,
      Item: result.nextState,
      ...(prevVersion === null
        ? { ConditionExpression: 'attribute_not_exists(deviceId) OR attribute_not_exists(version)' }
        : {
            ConditionExpression: 'version = :prevVersion',
            ExpressionAttributeValues: { ':prevVersion': prevVersion },
          }),
    };

    try {
      await ddb.send(new PutCmd(putParams));
      break;
    } catch (err) {
      if (err?.name === 'ConditionalCheckFailedException' && attempt === 0) {
        console.warn(`Concurrent state update detected for ${deviceId}; retrying once.`);
        continue;
      }
      throw err;
    }
  }

  // 5) Persist alert history and publish to SNS (one email per incident)
  if (result.alerts.length > 0) {
    const ttl90d = Math.floor(Date.now() / 1000) + 90 * 24 * 60 * 60;
    for (const alert of result.alerts) {
      if (env.WRITE_ALERTS_HISTORY !== 'false') {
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
            Subject: `CryoPulse ${alert.type}: ${alert.deviceId}`.slice(0, 100),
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
    }
  }

  return {
    ok: true,
    deviceId,
    savedRecord: result.savedRecord,
    alertState: result.nextState.alertState,
    alertsSent: result.alerts.length,
    alerts: result.alerts,
  };
}

/**
 * AWS Lambda handler (triggered by AWS IoT Core rule).
 * Configure handler as: ingest-reading.handler
 */
export const handler = async (event) => {
  console.log('Received reading event:', JSON.stringify(event));
  const summary = await processReadingEvent(event);
  console.log('Processed result:', JSON.stringify(summary));
  return summary;
};
