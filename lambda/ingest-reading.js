import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
} from '@aws-sdk/lib-dynamodb';
import { PublishCommand, SNSClient } from '@aws-sdk/client-sns';
import { createInitialDeviceState, evaluateReading } from './alert-engine.js';

const region = process.env.AWS_REGION || 'ap-south-1';
const READINGS_TABLE = process.env.READINGS_TABLE || 'CryoPulseReadings';
const DEVICES_TABLE = process.env.DEVICES_TABLE || 'CryoPulseDevices';
const SNS_TOPIC_ARN = process.env.SNS_TOPIC_ARN;

const defaultClients = () => ({
  ddb: DynamoDBDocumentClient.from(new DynamoDBClient({ region })),
  sns: new SNSClient({ region }),
});

/**
 * Core logic extracted so it can be unit-tested locally with mock clients.
 */
export async function processReadingEvent(event, clients = defaultClients(), env = process.env) {
  const readingsTable = env.READINGS_TABLE || READINGS_TABLE;
  const devicesTable = env.DEVICES_TABLE || DEVICES_TABLE;
  const snsTopicArn = env.SNS_TOPIC_ARN || SNS_TOPIC_ARN;

  if (!event || !event.deviceId) {
    throw new Error('Incoming payload is missing required field: deviceId');
  }

  // 1) Load device configuration & alert state
  const existing = await clients.ddb.send(
    new GetCommand({
      TableName: devicesTable,
      Key: { deviceId: event.deviceId },
    })
  );

  const prevState = existing.Item || createInitialDeviceState(event.deviceId);

  // 2) Evaluate reading with shared CryoPulse state machine
  const result = evaluateReading(prevState, event);

  // 3) Save reading to history table (including buffered/late readings)
  await clients.ddb.send(
    new PutCommand({
      TableName: readingsTable,
      Item: result.savedRecord,
    })
  );

  // 4) Persist updated device state (skip overwrite if buffered-only reading)
  if (!result.skippedLiveChecks) {
    await clients.ddb.send(
      new PutCommand({
        TableName: devicesTable,
        Item: result.nextState,
      })
    );
  }

  // 5) Publish any raised alerts to SNS (one email per incident)
  if (result.alerts.length > 0 && snsTopicArn) {
    for (const alert of result.alerts) {
      await clients.sns.send(
        new PublishCommand({
          TopicArn: snsTopicArn,
          Subject: `CryoPulse ${alert.type}: ${alert.deviceId}`.slice(0, 100),
          Message: alert.message,
        })
      );
    }
  }

  return {
    ok: true,
    deviceId: event.deviceId,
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
