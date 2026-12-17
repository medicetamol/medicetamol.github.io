// Base address of the medicetamol API (Cloudflare Worker + D1).
// Override for local testing with VITE_API_BASE in a .env file.
export const API_BASE: string = (import.meta.env.VITE_API_BASE as string | undefined) ?? "https://api.medicetamol.workers.dev";

export async function apiGet<T>(path: string): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`);
  if (!res.ok) throw new Error(`API ${res.status}`);
  return (await res.json()) as T;
}

export async function apiGetText(path: string): Promise<string> {
  const res = await fetch(`${API_BASE}${path}`);
  if (!res.ok) throw new Error(`API ${res.status}`);
  return await res.text();
}
