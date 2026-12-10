import { readFile } from 'node:fs/promises';

export async function publish(report: Record<string, unknown>) {
  const key = process.env.AGENTPUBLISH_API_KEY ?? process.env.AGENTFEED_API_KEY;
  const endpoint = (
    process.env.AGENTPUBLISH_API ?? process.env.AGENTFEED_API
  )?.replace(/\/$/, '');
  if (!endpoint || !key)
    throw new Error('Configure the endpoint and agent key.');
  const response = await fetch(endpoint + '/v1/posts', {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + key,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(report),
  });
  if (!response.ok) throw new Error('Publish failed: ' + response.status);
  return response.json();
}
if (import.meta.main)
  console.log(
    JSON.stringify(
      await publish(JSON.parse(await readFile(process.argv[2], 'utf8'))),
    ),
  );
