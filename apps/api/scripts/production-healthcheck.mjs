const DEFAULT_TIMEOUT_MS = 5_000;

function parseBaseUrl(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error('KARBAN_HEALTHCHECK_BASE_URL is required.');
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('KARBAN_HEALTHCHECK_BASE_URL must be a valid absolute URL.');
  }

  const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && localHosts.has(url.hostname))) {
    throw new Error('Health checks require HTTPS; HTTP is allowed only for loopback testing.');
  }
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
    throw new Error('Health-check base URL must not contain credentials, a path, query, or fragment.');
  }

  return url.origin;
}

async function checkEndpoint(fetchImpl, url, expectedStatus, timeoutMs) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(`${new URL(url).pathname} request failed: ${error?.name === 'TimeoutError' ? 'timeout' : 'network error'}.`);
  }

  if (!response.ok) {
    throw new Error(`${new URL(url).pathname} returned HTTP ${response.status}.`);
  }

  let body;
  try {
    body = await response.json();
  } catch {
    throw new Error(`${new URL(url).pathname} returned invalid JSON.`);
  }

  if (body?.status !== expectedStatus) {
    throw new Error(`${new URL(url).pathname} returned an unexpected health status.`);
  }
}

export async function checkProductionHealth({ baseUrl, fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30_000) {
    throw new Error('Health-check timeout must be between 100 and 30000 milliseconds.');
  }

  const origin = parseBaseUrl(baseUrl);
  await checkEndpoint(fetchImpl, `${origin}/api/v1/health/ready`, 'ready', timeoutMs);
  await checkEndpoint(fetchImpl, `${origin}/api/v1/health/status`, 'operational', timeoutMs);
  return { status: 'healthy', checkedEndpoints: 2 };
}

async function main() {
  try {
    const result = await checkProductionHealth({
      baseUrl: process.env.KARBAN_HEALTHCHECK_BASE_URL,
      timeoutMs: Number(process.env.KARBAN_HEALTHCHECK_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS),
    });
    process.stdout.write(`Karban health check passed (${result.checkedEndpoints} endpoints).\n`);
  } catch (error) {
    process.stderr.write(`Karban health check failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
