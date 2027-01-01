/**
 * AWS Lambda handler for CryoPulse HTTP API Gateway (v2 payload format).
 * Reads live data from DynamoDB so the web dashboard shows real AWS readings.
 *
 * Routes:
 *   GET  /api/summary        -> { config, notifiers, devices, readings, alerts }
 *   GET  /devices            -> { count, items }
 *   GET  /readings?deviceId= -> { count, items }
 *   POST /api/device-config  -> updates minTempC / maxTempC / productLabel
 *
 * Configure handler as: api.handler
 */

const region = process.env.AWS_REGION || 'ap-southeast-2';
const READINGS_TABLE = process.env.READINGS_TABLE || 'CryoPulseReadings';
const DEVICES_TABLE = process.env.DEVICES_TABLE || 'CryoPulseDevices';

const CORS_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type,x-api-key',
};

let cachedSdk = null;
async function loadSdk() {
  if (cachedSdk) return cachedSdk;
  const [{ DynamoDBClient }, { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, ScanCommand }] =
    await Promise.all([
      import('@aws-sdk/client-dynamodb'),
      import('@aws-sdk/lib-dynamodb'),
    ]);
  cachedSdk = {
    GetCommand,
    PutCommand,
    QueryCommand,
    ScanCommand,
    ddb: DynamoDBDocumentClient.from(new DynamoDBClient({ region })),
  };
  return cachedSdk;
}

function respond(statusCode, body) {
  return {
    statusCode,
    headers: CORS_HEADERS,
    body: JSON.stringify(body),
  };
}

export async function handleApiEvent(event, clients = null, env = process.env) {
  const method = event?.requestContext?.http?.method || event?.httpMethod || 'GET';
  const rawPath = event?.rawPath || event?.path || '/api/summary';
  const path = rawPath.replace(/\/+$/, '') || '/';
  const qs = event?.queryStringParameters || {};

  if (method === 'OPTIONS') {
    return { statusCode: 204, headers: CORS_HEADERS, body: '' };
  }

  const sdk = clients || (await loadSdk());
  const ddb = sdk.ddb;
  const readingsTable = env.READINGS_TABLE || READINGS_TABLE;
  const devicesTable = env.DEVICES_TABLE || DEVICES_TABLE;

  try {
    if (method === 'GET' && path === '/devices') {
      const res = await ddb.send(new sdk.ScanCommand({ TableName: devicesTable }));
      const items = res.Items || [];
      return respond(200, { count: items.length, items });
    }

    if (method === 'GET' && path === '/readings') {
      const deviceId = qs.deviceId || 'shop01';
      const limit = Math.min(200, Math.max(1, Number(qs.limit) || 100));
      const res = await ddb.send(
        new sdk.QueryCommand({
          TableName: readingsTable,
          KeyConditionExpression: 'deviceId = :id',
          ExpressionAttributeValues: { ':id': deviceId },
          ScanIndexForward: false,
          Limit: limit,
        })
      );
      const items = (res.Items || []).reverse();
      return respond(200, { count: items.length, items });
    }

    if (method === 'GET' && (path === '/api/summary' || path === '/')) {
      const devRes = await ddb.send(new sdk.ScanCommand({ TableName: devicesTable }));
      const devices = devRes.Items || [];
      const activeIds = devices.length > 0 ? devices.map((d) => d.deviceId) : ['shop01'];

      const allReadings = [];
      for (const id of activeIds.slice(0, 10)) {
        const rRes = await ddb.send(
          new sdk.QueryCommand({
            TableName: readingsTable,
            KeyConditionExpression: 'deviceId = :id',
            ExpressionAttributeValues: { ':id': id },
            ScanIndexForward: false,
            Limit: 100,
          })
        );
        if (rRes.Items) allReadings.push(...rRes.Items);
      }
      allReadings.sort((a, b) => String(a.time).localeCompare(String(b.time)));

      // Synthesize active incident items from device states (since SNS emails aren't stored in a separate table yet)
      const alerts = [];
      for (const d of devices) {
        if (d.alertState && d.alertState !== 'NORMAL') {
          alerts.push({
            type: d.alertState,
            severity: 'CRITICAL',
            deviceId: d.deviceId,
            time: d.alertSentAt || d.lastSeen || new Date().toISOString(),
            message: `[CryoPulse] Active ${d.alertState} incident on ${d.deviceId} (last temp ${d.lastTempC ?? '—'}°C). Check Gmail for full SNS history.`,
          });
        }
      }

      return respond(200, {
        mode: 'aws',
        config: {
          minTempC: 2.0,
          maxTempC: 8.0,
          breachDelayMin: 10,
          stillUnsafeMin: 30,
          offlineAfterMin: 5,
        },
        notifiers: {
          sns: Boolean(env.SNS_TOPIC_ARN),
          telegram: false,
          webhook: false,
        },
        devices,
        readings: allReadings,
        alerts,
      });
    }

    if (method === 'POST' && path === '/api/device-config') {
      const body = event.body ? JSON.parse(event.body) : {};
      const deviceId = body.deviceId || 'shop01';
      const minTempC = Number(body.minTempC);
      const maxTempC = Number(body.maxTempC);

      if (
        !Number.isFinite(minTempC) ||
        !Number.isFinite(maxTempC) ||
        minTempC < -55 ||
        maxTempC > 125 ||
        minTempC >= maxTempC
      ) {
        return respond(400, { error: 'Valid minTempC < maxTempC within -55 to 125°C required' });
      }

      const existing = await ddb.send(
        new sdk.GetCommand({ TableName: devicesTable, Key: { deviceId } })
      );
      const prev = existing.Item || { deviceId, alertState: 'NORMAL', version: 0 };
      const updated = {
        ...prev,
        deviceId,
        minTempC,
        maxTempC,
        productLabel: body.productLabel || prev.productLabel || 'Vaccines',
        version: (Number.isInteger(prev.version) ? prev.version : 0) + 1,
      };
      await ddb.send(new sdk.PutCommand({ TableName: devicesTable, Item: updated }));
      return respond(200, { ok: true, device: updated });
    }

    return respond(404, { error: `Route not found: ${method} ${path}` });
  } catch (err) {
    console.error('API error:', err);
    return respond(500, { error: err.message });
  }
}

export const handler = async (event) => handleApiEvent(event);
