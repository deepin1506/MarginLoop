export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

/** Sent when the server says the session is over, so the sign-in screen can take over. */
export const SIGNED_OUT_EVENT = "marginloop:signed-out";

const DATASET_KEY = "marginloop.dataset";

/** Which data the app is showing: an upload's ID, or null for the demo seller. Kept for this tab only. */
export const currentDataset = {
  get: () => sessionStorage.getItem(DATASET_KEY),
  set: (id: string | null) => (id ? sessionStorage.setItem(DATASET_KEY, id) : sessionStorage.removeItem(DATASET_KEY)),
};

async function send<T>(method: "GET" | "POST", url: string, headers: Record<string, string>, body?: BodyInit): Promise<T> {
  const dataset = currentDataset.get();
  const res = await fetch(url, { method, headers: dataset ? { ...headers, "x-dataset-id": dataset } : headers, body });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && url !== "/api/session") window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
  if (!res.ok) throw new ApiError(res.status, data.error ?? res.statusText, data.details);
  return data as T;
}

export const api = {
  get: <T>(url: string) => send<T>("GET", url, {}),
  post: <T>(url: string, body: unknown = {}) => send<T>("POST", url, { "content-type": "application/json" }, JSON.stringify(body)),
  upload: <T>(url: string, file: File) => send<T>("POST", url, { "content-type": "application/octet-stream", "x-file-name": encodeURIComponent(file.name) }, file),
};
