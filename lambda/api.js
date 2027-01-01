/**
 * AWS Lambda handler for CryoPulse HTTP API Gateway (v2 payload format).
 * Reads live readings, devices, and real alert history from DynamoDB.
 *
 * Security:
 *   - POST /api/device-config requires header `x-api-key` matching ADMIN_API_KEY
 *     when ADMIN_API_KEY is configured in Lambda environment variables.
 *   - Uses optimistic locking (version + ConditionExpression) on config updates.
 *
 * Routes:
 *   GET  /api/summary        -> { mode, config, notifiers, devices, readings, alerts }
 *   GET  /devices            -> { count, items }
 *   GET  /readings?deviceId= -> { count, items }
 *   GET  /alerts?deviceId=   -> { count, items }
 *   POST /api/device-config  -> updates minTempC / maxTempC / productLabel (auth required)
 */

const region = process.env.AWS_REGION || 'ap-southeast-2';
const READINGS_TABLE = process.env.READINGS_TABLE || 'CryoPulseReadings';
const DEVICES_TABLE = process.env.DEVICES_TABLE || 'CryoPulseDevices';
const ALERTS_TABLE = process.env.ALERTS_TABLE || 'CryoPulseAlertsHistory';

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

function getHeader(headers, name) {
  if (!headers) return '';
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return String(v ?? '');
  }
  return '';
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
  const alertsTable = env.ALERTS_TABLE || ALERTS_TABLE;
  const adminKey = env.ADMIN_API_KEY || '';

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

    if (method === 'GET' && path === '/alerts') {
      const deviceId = qs.deviceId || 'shop01';
      const limit = Math.min(200, Math.max(1, Number(qs.limit) || 100));
      const res = await ddb.send(
        new sdk.QueryCommand({
          TableName: alertsTable,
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
      const allAlerts = [];
      for (const id of activeIds.slice(0, 10)) {
        const [rRes, aRes] = await Promise.all([
          ddb.send(
            new sdk.QueryCommand({
              TableName: readingsTable,
              KeyConditionExpression: 'deviceId = :id',
              ExpressionAttributeValues: { ':id': id },
              ScanIndexForward: false,
              Limit: 100,
            })
          ),
          ddb.send(
            new sdk.QueryCommand({
              TableName: alertsTable,
              KeyConditionExpression: 'deviceId = :id',
              ExpressionAttributeValues: { ':id': id },
              ScanIndexForward: false,
              Limit: 50,
            })
          ),
        ]);
        if (rRes.Items) allReadings.push(...rRes.Items);
        if (aRes.Items) allAlerts.push(...aRes.Items);
      }

      allReadings.sort((a, b) => String(a.time).localeCompare(String(b.time)));
      allAlerts.sort((a, b) => String(a.time).localeCompare(String(b.time)));

      return respond(200, {
        mode: 'aws',
        authRequiredForConfig: Boolean(adminKey),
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
        alerts: allAlerts,
      });
    }

    if (method === 'POST' && path === '/api/device-config') {
      if (adminKey && getHeader(event?.headers, 'x-api-key') !== adminKey) {
        return respond(401, { error: 'Unauthorized: valid x-api-key required' });
      }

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

      // Optimistic lock retry prevents clobbering concurrent ingest-reading / check-offline writes
      for (let attempt = 0; attempt < 2; attempt++) {
        const existing = await ddb.send(
          new sdk.GetCommand({ TableName: devicesTable, Key: { deviceId } })
        );
        const prev = existing.Item;
        const prevVersion = Number.isInteger(prev?.version) ? prev.version : null;
        const updated = {
          ...(prev || { deviceId, alertState: 'NORMAL', version: 0 }),
          deviceId,
          minTempC,
          maxTempC,
          productLabel: body.productLabel || prev?.productLabel || 'Vaccines',
          version: (prevVersion ?? 0) + 1,
        };

        const putParams = {
          TableName: devicesTable,
          Item: updated,
          ...(prevVersion === null
            ? { ConditionExpression: 'attribute_not_exists(deviceId) OR attribute_not_exists(version)' }
            : {
                ConditionExpression: 'version = :prevVersion',
                ExpressionAttributeValues: { ':prevVersion': prevVersion },
              }),
        };

        try {
          await ddb.send(new sdk.PutCommand(putParams));
          return respond(200, { ok: true, device: updated });
        } catch (err) {
          if (err?.name === 'ConditionalCheckFailedException' && attempt === 0) continue;
          throw err;
        }
      }
    }

    return respond(404, { error: `Route not found: ${method} ${path}` });
  } catch (err) {
    console.error('API error:', err);
    return respond(500, { error: err.message });
  }
}

export const handler = async (event) => handleApiEvent(event);
