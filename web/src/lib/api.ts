export async function api<T>(path: string, body?: unknown, { strict = false } = {}): Promise<T> {
  const response = await fetch(path, body === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await response.json()
  if (strict && !response.ok) throw new Error(data?.message ?? `request failed (${response.status})`)
  return data as T
}
