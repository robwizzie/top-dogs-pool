"use client";

/**
 * "You're on deck" / "You're up" alerts.
 *
 * Shown through the service worker where there is one (required on iOS and
 * Android for a notification while the app is in the background), falling
 * back to the plain Notification API, plus a buzz. These fire while Rack Up is
 * open or backgrounded; reaching a phone with the app fully closed needs a
 * Web Push server, which this deliberately doesn't run.
 */

let registration: Promise<ServiceWorkerRegistration | null> | null = null;

export function registerRackServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return Promise.resolve(null);
  registration ??= navigator.serviceWorker
    .register("/rack-sw.js", { scope: "/rack" })
    .catch(() => null);
  return registration;
}

export function alertsSupported(): boolean {
  return typeof window !== "undefined" && "Notification" in window;
}

export function alertsEnabled(): boolean {
  return alertsSupported() && Notification.permission === "granted";
}

export async function enableAlerts(): Promise<boolean> {
  if (!alertsSupported()) return false;
  await registerRackServiceWorker();
  const result = await Notification.requestPermission();
  return result === "granted";
}

export async function sendAlert(title: string, body: string, url: string, tag: string): Promise<void> {
  try {
    navigator.vibrate?.([180, 80, 180]);
  } catch {
    // Not supported (iOS): fine.
  }
  if (!alertsEnabled()) return;
  const reg = await registerRackServiceWorker();
  const options: NotificationOptions = { body, tag, icon: "/rack/icon-192.png", badge: "/rack/icon-192.png", data: { url } };
  try {
    if (reg) await reg.showNotification(title, options);
    else new Notification(title, options);
  } catch {
    // Some browsers refuse page-created notifications; the in-app banner still shows.
  }
}
