/**
 * Optional free alert notifiers for local-server.js (zero external dependencies).
 * Currently supports:
 *   - Console log (always enabled)
 *   - Telegram Bot API (100% free, instant phone alerts, no SMS registration needed!)
 *     Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in .env to enable.
 *   - Generic Webhook (optional, set ALERT_WEBHOOK_URL in .env)
 */

export async function dispatchAlert(alert, env = process.env) {
  console.log(`\n  [SNS EMAIL MOCK] ${alert.type} (${alert.severity})`);
  console.log(`  ${alert.message}\n`);

  const results = { console: true, telegram: false, webhook: false };

  const botToken = env.TELEGRAM_BOT_TOKEN;
  const chatId = env.TELEGRAM_CHAT_ID;
  if (botToken && chatId) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: alert.message,
        }),
      });
      if (res.ok) {
        results.telegram = true;
        console.log('  [TELEGRAM] Alert delivered.');
      } else {
        console.warn(`  [TELEGRAM] Failed (${res.status}): ${await res.text()}`);
      }
    } catch (err) {
      console.warn(`  [TELEGRAM] Error: ${err.message}`);
    }
  }

  const webhookUrl = env.ALERT_WEBHOOK_URL;
  if (webhookUrl) {
    try {
      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(alert),
      });
      results.webhook = res.ok;
    } catch (err) {
      console.warn(`  [WEBHOOK] Error: ${err.message}`);
    }
  }

  return results;
}
