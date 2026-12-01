// Tiny fetch wrapper for the ScootMeal backend. Every call sends the login token.
import { Platform } from "react-native";
import { API_URL } from "../config";
import i18n from "i18next";

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

let token: string | null = null;
let clockOffset = 0; // server time minus device time (NFR-2: countdowns run on server time)

export const setToken = (t: string | null) => {
  token = t;
};

export function syncClock(serverNow: unknown) {
  if (typeof serverNow === "number") clockOffset = serverNow - Date.now();
}
/** Current time according to the server. */
export const serverTime = () => Date.now() + clockOffset;

let onUnauthorized: (() => void) | null = null;
export const setOnUnauthorized = (fn: (() => void) | null) => {
  onUnauthorized = fn;
};

const REQUEST_TIMEOUT_MS = 20_000;
const UPLOAD_TIMEOUT_MS = 90_000; // photos and documents over Wi-Fi take longer

export async function api<T = any>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<T> {
  // A request that never answers (weak Wi-Fi) must not hang forever: it would leave buttons spinning and stop polling.
  const controller = new AbortController();
  // A FormData body is a file upload (see shared/util/files.ts): no JSON headers, longer timeout.
  const isForm = typeof FormData !== "undefined" && body instanceof FormData;
  const timer = setTimeout(() => controller.abort(), isForm ? UPLOAD_TIMEOUT_MS : REQUEST_TIMEOUT_MS);
  const url = `${API_URL}/api${path}`;
  const auth: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  let res: { ok: boolean; status: number };
  let data: any;
  try {
    if (isForm && Platform.OS !== "web") {
      ({ res, data } = await uploadOnPhone(method, url, auth, body as FormData, controller.signal));
    } else {
      const r = await fetch(url, {
        method,
        headers: { ...(isForm ? {} : { "Content-Type": "application/json" }), ...auth },
        body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
        signal: controller.signal,
      });
      res = r;
      data = await r.json().catch(() => ({}));
    }
  } catch (e) {
    // TEMP DEBUG (remove once the merchant upload works): the real reason the request failed, in the Expo terminal.
    console.warn(`[api debug] ${method} ${path} failed:`, e instanceof Error ? `${e.name}: ${e.message}` : String(e), isForm ? (Platform.OS !== "web" ? "(file upload via XMLHttpRequest)" : "(file upload via fetch)") : "");
    throw new ApiError(0, i18n.t("errors.noServer", { url: API_URL }));
  } finally {
    clearTimeout(timer);
  }
  if (data && typeof data === "object" && "serverNow" in data) syncClock((data as any).serverNow);
  if (!res.ok) {
    if (res.status === 401 && token) onUnauthorized?.();
    throw new ApiError(res.status, (data as any)?.error ?? i18n.t("errors.generic"));
  }
  return data as T;
}

/**
 * File uploads on a phone. Expo (SDK 58) replaces the phone's fetch with its own, and that one cannot send a file
 * given as { uri, name, type } (it fails with "Unsupported FormDataPart implementation"). React Native's own
 * XMLHttpRequest still can, so uploads go through it. Rejects only when the server could not be reached.
 */
export function uploadOnPhone(method: string, url: string, headers: Record<string, string>, body: FormData, signal?: AbortSignal) {
  return new Promise<{ res: { ok: boolean; status: number }; data: any }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.onload = () => {
      let data: any = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* not JSON */
      }
      resolve({ res: { ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status }, data });
    };
    xhr.onerror = () => reject(new Error("upload failed"));
    xhr.ontimeout = () => reject(new Error("upload timed out"));
    signal?.addEventListener("abort", () => {
      xhr.abort();
      reject(new Error("upload timed out"));
    });
    xhr.send(body);
  });
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : i18n.t("errors.generic"));
