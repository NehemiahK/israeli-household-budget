// Sends a fixed message with no bank details: anyone who knows the topic can read it.
const { NTFY_TOPIC: topic, NTFY_SERVER: server = 'https://ntfy.sh' } = process.env;

if (!topic) {
  console.log('NTFY_TOPIC is not set; no notification sent');
} else {
  const response = await fetch(`${server}/${encodeURIComponent(topic)}`, {
    method: 'POST', body: 'Daily sync needs attention', signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`Notification failed: HTTP ${response.status}`);
  console.log('Notification sent');
}
