import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  PutCommand,
  ScanCommand,
} from '@aws-sdk/lib-dynamodb';
import { PublishCommand, SNSClient } from '@aws-sdk/client-sns';
import { evaluateOffline } from './alert-engine.js';

const region = process.env.AWS_REGION || 'ap-south-1';
const DEVICES_TABLE = process.env.DEVICES_TABLE || 'CryoPulseDevices';
const SNS_TOPIC_ARN = process.env.SNS_TOPIC_ARN;

const defaultClients = () => ({
  ddb: DynamoDBDocumentClient.from(new DynamoDBClient({ region })),
  sns: new SNSClient({ region }),
});

/**
 * Scans all devices and raises OFFLINE alerts for any device silent >= offlineAfterMin.
 * Extracted for local unit testing with mock clients.
 */
export async function runOfflineCheck(
  nowIso = new Date().toISOString(),
  clients = defaultClients(),
  env = process.env
) {
  const devicesTable = env.DEVICES_TABLE || DEVICES_TABLE;
  const snsTopicArn = env.SNS_TOPIC_ARN || SNS_TOPIC_ARN;

  const scanRes = await clients.ddb.send(
    new ScanCommand({ TableName: devicesTable })
  );
  const items = scanRes.Items || [];
  const alertsRaised = [];

  for (const device of items) {
    const prevVersion = Number.isInteger(device.version) ? device.version : null;
    const { nextState, alert } = evaluateOffline(device, nowIso);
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
      await clients.ddb.send(new PutCommand(putParams));
    } catch (err) {
      if (err?.name === 'ConditionalCheckFailedException') {
        console.log(`Skipped OFFLINE write for ${device.deviceId}: newer reading arrived concurrently.`);
        continue;
      }
      throw err;
    }

    if (snsTopicArn) {
      await clients.sns.send(
        new PublishCommand({
          TopicArn: snsTopicArn,
          Subject: `CryoPulse OFFLINE: ${alert.deviceId}`.slice(0, 100),
          Message: alert.message,
        })
      );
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
